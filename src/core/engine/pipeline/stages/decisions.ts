import { MINUTE_MS } from '../../../time/zoned'
import type { PlanEnv } from '../env'
import { req } from '../helpers'
import { commit, defer, holdAccepted, withdraw, type PlanState } from '../state'

/**
 * 1. Oktatói döntések (TRV-06, TRV-12).
 */
export function applyDecisions(env: PlanEnv, state: PlanState): void {
  const { input, firm, ctx, byId, teamOf } = env
  const { placed, deferred, comments, avoided, issues, recordedIds, teamDecisions, acceptedLater, provisional, standbyDecisions, blockedFromLoop } = state
  // A vállalt figyelmeztetéses helyek a mohó kör után kerülnek a tervbe, hogy ne vegyék el
  // más igények tiszta helyét; addig az időpontjuk le van foglalva. A standby döntések a
  // párosított repülés végső helyéhez igazodnak, ezért a 4. lépésben kerülnek a tervbe.
  input.decisions.forEach((d, index) => {
    const request = byId.get(d.requestId)
    if (!request) {
      issues.push({ decisionIndex: index, message: 'A döntés olyan igényre hivatkozik, amely már nincs a listában.' })
      return
    }
    if (recordedIds.has(request.id) && d.kind !== 'comment') return
    switch (d.kind) {
      case 'defer': {
        // A későbbi halasztás visszavonja a korábbi elhelyezést (H17).
        if (placed.has(request.id)) {
          const later = acceptedLater.findIndex((x) => x.request.id === request.id)
          if (later >= 0) {
            ctx.occupancy.release(request.id)
            acceptedLater.splice(later, 1)
          } else ctx.occupancy.unplace(request.id)
          withdraw(state, request.id, index)
        }
        defer(state, request.id, index)
        return
      }
      case 'comment':
        comments.set(request.id, d.comment)
        return
      case 'noStandby':
        // A bizonytalan időjárás miatti standby-ajánlás megszűnt (HJ-072): a régi elutasításnak nincs hatása.
        return
      case 'teamOff':
        return
      case 'avoidSlot': {
        if (teamOf.has(request.id)) return
        const list = avoided.get(request.id) ?? []
        list.push(ctx.timesOfSlot(d.slot))
        avoided.set(request.id, list)
        return
      }
      case 'standby': {
        if (!d.crowded) {
          // A 2026-12-05 előtti standby a saját helye mellé került; a szabály azóta más (SZB-15, HJ-072).
          issues.push({ decisionIndex: index, message: `${req(request.id)}: a bizonytalan időjárás miatti standby a szabály változása óta (2026. december 5.) nem érvényes; az elmélet a saját helyét kapja.` })
          return
        }
        if (placed.has(request.id) || deferred.has(request.id)) {
          issues.push({ decisionIndex: index, message: `${req(request.id)} már el van helyezve vagy halasztva; ez a döntés nem alkalmazható.` })
          return
        }
        // Elméletenként a legutóbbi standby döntés számít; az elmélet a mohó körből kimarad.
        const earlier = standbyDecisions.findIndex((x) => x.request.id === request.id)
        if (earlier >= 0) standbyDecisions.splice(earlier, 1)
        standbyDecisions.push({ index, decision: d, request })
        blockedFromLoop.add(request.id)
        return
      }
      case 'assign': {
        const team = teamOf.get(request.id)
        if (team !== undefined) {
          // A csapattag a csapattal együtt kerül helyre (KBR-07): a csapatdöntések a kör után.
          if (d.team !== team) {
            issues.push({ decisionIndex: index, message: `${req(request.id)} közös briefing csapat tagja: az egyéni döntés nem alkalmazható, a csapattal együtt kerül helyre.` })
            return
          }
          const list = teamDecisions.get(team) ?? new Map()
          list.set(request.id, { index, decision: d })
          teamDecisions.set(team, list)
          return
        }
        if (placed.has(request.id) || deferred.has(request.id)) {
          issues.push({ decisionIndex: index, message: `${req(request.id)} már el van helyezve vagy halasztva; ez a döntés nem alkalmazható.` })
          return
        }
        // A kézi döntés a repülés kezdetét rögzíti; a foglalás kezdete a motorpróbával igazodik (H12).
        const times = ctx.occupancy.withRunUp(request, ctx.timesOfDecision(request, d.slot))
        // Elmúlt helyre a vállalt figyelmeztetés sem tesz: ami nem került a FlightLoggerbe, az
        // nem történt meg, a motor újra sorra veszi.
        if (times.startMs < ctx.nowMs) return
        const strict = firm.has(index)
        // A vállalt döntésnél a keret-sértés nem dönt (csak a tervbeli ütközés), ezért ott a keret szigorú marad.
        const e = ctx.evaluate(request, times, 'forced', { provisionalRunUp: true, provisionalOwnRunUp: !strict, provisionalBudget: !strict && !d.acceptWarnings })!
        const ownRunUp = !strict && request.kind === 'flight' && times.startMs < times.flightStartMs - request.durations.briefing * MINUTE_MS
        if (e.planClash) {
          const clash = e.hardViolations.find((v) => v.startsWith('ütközik') || v.includes('(terv)')) ?? 'ütközik egy tervezett foglalással'
          issues.push({ decisionIndex: index, message: `${req(request.id)}: egy korábbi döntés miatt ${clash}. A döntés megdőlt.` })
          return
        }
        if (d.acceptWarnings) {
          // Valódi repülés: a mohó kör alatt is beszámít a gép keretébe (HJ-005) és – a vállalt limitek kivételével – a
          // limitekbe (HJ-012).
          ctx.occupancy.reserve({ request, times, standby: false }, { counted: true, ...(d.acceptedLimits ? { acceptedLimits: d.acceptedLimits } : {}) })
          acceptedLater.push({ index, decision: d, request })
          holdAccepted(state, e, index)
          if (ownRunUp) provisional.set(request.id, { index, accepted: true, runUp: true, budget: false })
          return
        }
        // Figyelmeztetés vállalása nélküli döntés csak tiszta helyen áll meg (H08): ha a helyre
        // azóta karbantartás vagy más foglalás került, a döntés megdől, és az igény újra sorra kerül.
        if (e.hardViolations.length > 0 || e.needsApproval) {
          const why = [...e.hardViolations, ...e.warnings.filter((w) => w.kind === 'limitExceeded' || w.kind === 'doubleBooking' || w.kind === 'outsideAvailability').map((w) => w.message)]
          issues.push({ decisionIndex: index, message: `${req(request.id)}: a választott hely már nem szabad (${[...new Set(why)].join('; ')}). A döntés megdőlt, az igény újra sorra kerül.` })
          return
        }
        commit(env, state, e, d.auto ? 'autoResolved' : 'instructor', false, undefined, { decision: index })
        const budget = e.provisionalReserve !== undefined
        if (ownRunUp || budget) provisional.set(request.id, { index, accepted: false, runUp: ownRunUp, budget })
        if (d.comment) comments.set(request.id, d.comment)
        return
      }
    }
  })
}

/**
 * 3b. A vállalt figyelmeztetéses döntések elhelyezése (LIM-02, 8.4): a mohó kör után kerülnek a tervbe, a saját
 * motorpróbájukkal, kényszerített értékeléssel.
 */
export function placeAcceptedLater(env: PlanEnv, state: PlanState): void {
  const { ctx } = env
  const { comments, acceptedLater } = state
  for (const { index, decision, request } of acceptedLater) {
    ctx.occupancy.release(request.id)
    const e = ctx.evaluate(request, ctx.occupancy.withRunUp(request, ctx.timesOfDecision(request, decision.slot)), 'forced')!
    commit(env, state, e, decision.auto ? 'autoResolved' : 'instructor', false, undefined, { decision: index })
    if (decision.comment) comments.set(request.id, decision.comment)
  }
}
