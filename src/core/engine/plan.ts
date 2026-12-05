import type { Settings } from '../config/schema'
import type {
  BookingRequest,
  Decision,
  PlannedTeam,
  PlanResult,
  PlanWarning,
  Proposal,
  Slot,
} from '../model/planning'
import { bookingStudentIds } from '../model/bookingStudents'
import type { Snapshot } from '../model/snapshot'
import { addDays, localToMs, MINUTE_MS, overlaps, toIso, toMs } from '../time/zoned'
import type { PlannedChange, RecordedEntry } from './bookingLink'
import { hoursText, type Evaluation, type PlanOptions } from './context'
import { topFactors } from './scoring'
import { teamUnits, type ActiveTeam } from './teams'
import { createPlanEnv } from './pipeline/env'
import { commit, createPlanState } from './pipeline/state'
import { placeRecorded } from './pipeline/stages/recorded'
import { applyDecisions } from './pipeline/stages/decisions'
import { applyTeamDecisions } from './pipeline/stages/teamDecisions'
import { resolveFixedConflicts } from './pipeline/stages/fixedTimes'
import { evaluateAll, placeGreedy } from './pipeline/stages/greedy'
import { placeTeamsOf } from './pipeline/stages/teamPlacement'
import {
  alternativesCount,
  assumptionsFor,
  bestOf,
  dedupe,
  finalEvaluation,
  keepFor,
  label,
  option,
  orderDilemmas,
  priorityOf,
  req,
  SAME_PLACE_TOLERANCE_MS,
  samePlaceAs,
  scarcityOf,
  standbyTimes,
} from './pipeline/helpers'

/**
 * A foglalási motor (7. és 9. fejezet). Egyetlen determinisztikus, tiszta függvény:
 * a dilemmák élő frissítése (TRV-08), a döntés visszavonása (TRV-12) és a hét közbeni
 * újratervezés (TRV-18) mind ugyanennek a függvénynek az újrafuttatása más döntéslistával.
 *
 * Mohó elhelyezés: mindig a legnehezebben elhelyezhető igény kerül sorra (7.1), a
 * legjobb helyére. Ha egy másik igény ugyanazt a helyet akarja, és a súlyozott előny a
 * dilemma-küszöb alatt van, dilemma keletkezik (9.1); az ajánlás ideiglenesen elhelyeződik,
 * hogy a további tervezés következetes maradjon.
 *
 * A szövegekben a `«req:ID»` jelölőt a felület cseréli a növendék nevére és a feladatra.
 */

export interface PlanInput {
  readonly snapshot: Snapshot
  readonly settings: Settings
  readonly requests: readonly BookingRequest[]
  readonly decisions: readonly Decision[]
  /**
   * A rögzítési listán „rögzítve” jelölt igények a rögzítéskori helyükkel (H02). Ha a
   * FlightLoggerben már megvan a foglalás, az igény kimarad a tervezésből; ha még nincs
   * (a frissítés előtt), a hely le van zárva. A párosítás szabályai: `linkBookings`.
   */
  readonly recorded?: readonly RecordedEntry[]
  /**
   * FlightLogger-jelölések (9.7): az igénynek már van FlightLogger-foglalása, amelyet a terv
   * szerinti helyre át kell írni, vagy (halasztott igénynél) le kell mondani. Az igény rendes
   * tervezett tétel; a régi FlightLogger-hely nem foglal.
   */
  readonly changes?: readonly PlannedChange[]
  /**
   * Feladatsorrend (ELS-05): növendékenként az automatikus feladatú igények sorban
   * (`lectureSequences`). A motor időben is ezt a sorrendet tartja.
   */
  readonly sequences?: ReadonlyArray<readonly string[]>
  /** A FlightLogger-importba kiküldött új foglalások helye (FLI-08, `markExported`). */
  readonly exported?: ReadonlyArray<{ readonly requestId: string; readonly slot: Slot }>
  readonly options?: PlanOptions
}

// A bemenetből számolt halasztások és FlightLogger-jelölések (a figyelés és a felület is használja).
export { deferredRequestIds, effectiveChanges } from './pipeline/env'
// A figyelés és a felderítés is használja.
export { differences, orderDilemmas, warningSeverity } from './pipeline/helpers'

export function plan(input: PlanInput): PlanResult {
  // A kézi döntés saját motorpróbája (HJ-008) és gépóra-kerete (HJ-055) az 1. lépésben ideiglenes: mindkettő a mohó
  // körben később elhelyezett, korábbi repülésektől függ. Ha a végleges terv mellett sem tiszta (vállalt döntésnél:
  // tervbeli ütközés), a döntést szigorúan nézzük újra, ahogy a mag-idő előtt: így megdől, nem kerül ütközéssel vagy
  // a keretet túllépve a tervbe. Döntésenként legfeljebb egyszer, ezért véges.
  let firm = new Set<number>()
  for (;;) {
    const run = planOnce(input, firm)
    if (run.kind === 'done') return run.result
    firm = new Set([...firm, ...run.indexes])
  }
}

/** Egy tervezési futás eredménye, vagy a szigorúan újranézendő döntések indexei (HJ-008, HJ-055). */
type PlanRun = { readonly kind: 'done'; readonly result: PlanResult } | { readonly kind: 'firm'; readonly indexes: readonly number[] }

function planOnce(input: PlanInput, firm: ReadonlySet<number>): PlanRun {
  // A futás környezete (FlightLogger-párosítás, kontextus, igények, csapatok) és menet közbeni állapota (3.1).
  const env = createPlanEnv(input, firm)
  const { linked, ctx, requests, byId, teamSetup, teamsById, teamOf } = env
  const state = createPlanState()
  const { placed, deferred, comments, avoided, noStandby, dilemmas, unplaced, issues } = state
  const { blockedFromLoop, recordedInFlightLogger, recordedIds, teamLayouts, acceptedLater, provisional, standbyDecisions, standbys } = state

  // 0. A FlightLoggerben már meglévő igények (H02, 9.6)
  placeRecorded(env, state)

  // 1. Oktatói döntések (TRV-06, TRV-12)
  applyDecisions(env, state)

  // 1b. Csapatdöntések (KBR-07)
  applyTeamDecisions(env, state)

  // 2. Fix időpontok ütközése (9.1)
  resolveFixedConflicts(env, state)

  // Elsőbbség (ELS-01, ELS-02): 1 a legfontosabb. A rétegek a legfontosabbal kezdve sorra kerülnek;
  // ha minden igény azonos elsőbbségű (alapeset), egyetlen réteg van, és a terv a korábbival azonos.
  const requestTiers = [...new Set(requests.map((r) => priorityOf(env, r)))].sort((a, b) => a - b)
  /** A csapat elsőbbsége a legfontosabb tagjáé (ELS-04). */
  const teamTier = (team: ActiveTeam): number => (team.members.length > 0 ? Math.min(...team.members.map((m) => priorityOf(env, m))) : (requestTiers[0] ?? input.settings.defaults.requestPriority))
  const tiers = [...new Set([...requestTiers, ...teamSetup.teams.map(teamTier)])].sort((a, b) => a - b)

  // ---------- 2b. Közös briefing csapatok (KBR-07) ----------
  // A csapat a legnagyobb tétel, ezért a fix időpontok után, a réteg többi igénye előtt kerül helyre. A
  // fix időpontú igények ideje addig le van foglalva (az oktató és a növendék), hogy a csapat ne
  // vegye el. Jelöltek: közös kezdés × gépkiosztás; a legjobb tiszta jelöltek közül az első,
  // amely a csapattársakkal együtt (limitek) is tiszta marad.
  const fixedReserved = requests.filter((r) => r.timing?.kind === 'fixed' && !placed.has(r.id) && !deferred.has(r.id) && !recordedIds.has(r.id) && !blockedFromLoop.has(r.id) && !teamOf.has(r.id))
  /** A helyi javítás után: a bővült szomszédos elhelyezések tiszták maradnak-e (H01). */
  const stillClean = (ids: ReadonlySet<string>, except: string): boolean => {
    for (const other of ids) {
      if (other === except) continue
      const e = ctx.reevaluate(other)
      if (!e) continue
      const before = placed.get(other)?.evaluation
      const newIssue = e.hardViolations.length > (before?.hardViolations.length ?? 0) || (e.needsApproval && !before?.needsApproval)
      if (newIssue) return false
    }
    return true
  }

  // ---------- Elsőbbségi rétegek (ELS-02) ----------
  // Rétegenként, a legfontosabbal kezdve: a réteg csapatai, mohó elhelyezése, helyi javítása és
  // ismétlő köre. Egy kevésbé fontos réteg így nem veheti el egy fontosabb igény helyét, és a
  // helyén sem változtat (a helyi javítás és az ismétlő kör is csak a saját rétegét mozgatja).
  // Az első réteg a fix időpontú igényeket is elhelyezi, elsőbbségtől függetlenül.
  for (const [pass, tier] of tiers.entries()) {
    placeTeamsOf(env, state, tier, pass === 0, teamTier, fixedReserved)
    const remaining = new Set(
      requests
        .filter((r) => !placed.has(r.id) && !deferred.has(r.id) && !blockedFromLoop.has(r.id) && !recordedIds.has(r.id) && !teamOf.has(r.id))
        .filter((r) => (r.timing?.kind === 'fixed' ? pass === 0 : priorityOf(env, r) === tier))
        .map((r) => r.id),
    )
    /** A réteg igényei: a helyi javítás és az ismétlő kör csak ezeket mozgatja. */
    const members = new Set(remaining)

    // 3. Mohó elhelyezés dilemma-felismeréssel (7.1, 9.1)
    placeGreedy(env, state, remaining)

    // ---------- Helyi javítás (7.1) ----------
    // A motor által egyértelműen elhelyezett foglalásokat egyenként újra kipróbálja a többi
    // mellett; ha van legalább 1 súlyozott egységgel jobb tiszta hely, oda teszi át. Ha az
    // áthelyezés miatt egy másik repülés a gép napi első repülésévé válik, és a motorpróbával
    // bővülő ideje ütközne, az áthelyezés elmarad (H01).
    for (const id of [...placed.keys()].sort()) {
      const p = placed.get(id)!
      if (!members.has(id)) continue
      if (p.decidedBy !== 'engine' || p.dilemmaId || p.standby || teamOf.has(id)) continue
      const request = p.evaluation.request
      const original = ctx.timesOf(id) ?? p.evaluation.times
      const before = new Map(ctx.placements.filter((x) => !x.standby).map((x) => [x.request.id, x.times]))
      ctx.unplace(id)
      const options = evaluateAll(env, state, request).filter((e) => !e.needsApproval)
      const scarcity = scarcityOf(alternativesCount(options))
      for (const e of options) ctx.setScarcity(e, scarcity)
      const same = (e: Evaluation): boolean =>
        e.times.flightStartMs === original.flightStartMs && e.times.resourceId === original.resourceId && e.times.classroomId === original.classroomId
      const current = options.find(same)
      const best = bestOf(request, options)
      const next = best && (!current || best.weighted.weightedSum > current.weighted.weightedSum + 1) ? best : current
      if (!next || same(next)) {
        ctx.place({ request, times: original, standby: false, keep: keepFor(request, 'engine') })
        continue
      }
      ctx.place({ request, times: next.times, standby: false, keep: keepFor(request, 'engine') })
      // Az áthelyezés előtti állapothoz képest bővült elhelyezések (a kivételnél és a
      // visszatételnél is bővülhet egy szomszéd motorpróbája).
      const grown = new Set(
        ctx.placements
          .filter((x) => !x.standby && x.request.id !== id)
          .filter((x) => {
            const b = before.get(x.request.id)
            return b !== undefined && (x.times.startMs < b.startMs || x.times.endMs > b.endMs)
          })
          .map((x) => x.request.id),
      )
      if (!stillClean(grown, id)) {
        ctx.unplace(id)
        ctx.place({ request, times: original, standby: false, keep: keepFor(request, 'engine') })
        continue
      }
      placed.set(id, { ...p, evaluation: next })
    }

    // Ismétlő kör (A1): a javítás felszabadíthatott helyet egy korábban „nincs hely” vagy
    // figyelmeztetéses igénynek; ha most van tiszta helye, dilemma nélkül bekerül.
    for (const d of [...dilemmas]) {
      if (d.type !== 'noSlot' && d.type !== 'warningSlot') continue
      const id = d.requestIds[0]!
      if (!members.has(id)) continue
      if (placed.has(id) || deferred.has(id)) continue
      const request = byId.get(id)!
      const clean = evaluateAll(env, state, request).filter((e) => !e.needsApproval)
      const best = bestOf(request, clean)
      if (!best) continue
      commit(env, state, best, 'engine', false)
      dilemmas.splice(dilemmas.indexOf(d), 1)
      const u = unplaced.findIndex((x) => x.requestId === id)
      if (u >= 0) unplaced.splice(u, 1)
    }
  }

  // A vállalt figyelmeztetéses döntések elhelyezése (LIM-02, 8.4)
  for (const { decision, request } of acceptedLater) {
    ctx.release(request.id)
    const e = ctx.evaluate(request, ctx.withRunUp(request, ctx.timesOfDecision(request, decision.slot)), 'forced')!
    commit(env, state, e, decision.auto ? 'autoResolved' : 'instructor', false)
    if (decision.comment) comments.set(request.id, decision.comment)
  }

  // ---------- 4. Standby elmélet bizonytalan napra (SZB-15, súlyozási dok. E16) ----------
  // A standby elmélet a saját idejével a párosított repülés kezdetéhez kerül, és mellette az
  // elméletnek a saját helye is megmarad (Q4): jó időben ott tartják meg. Ütközésből csak a
  // párosított repülés (oktató, növendék) kap felmentést (H06).
  const tryStandby = (theory: BookingRequest, flightId: string, preferredRoom: string | undefined): Evaluation | undefined => {
    const flightTimes = ctx.timesOf(flightId)
    if (!flightTimes) return undefined
    const rooms = ctx.resourcesFor(theory).map((r) => r.classroomId!)
    const ordered = preferredRoom && rooms.includes(preferredRoom) ? [preferredRoom, ...rooms.filter((r) => r !== preferredRoom)] : rooms
    const ignoreRefs = new Set([flightId, theory.id])
    for (const room of ordered) {
      const times = standbyTimes(theory, flightTimes, room)
      if ((avoided.get(theory.id) ?? []).some((a) => a.startMs === times.startMs && a.classroomId === room)) continue
      const ev = ctx.evaluate(theory, times, 'standby', { ignoreRefs })
      if (ev && ev.hardViolations.length === 0 && !ev.needsApproval) return ev
    }
    return undefined
  }
  const pairedFlightOf = (d: Extract<Decision, { kind: 'standby' }>, theory: BookingRequest): string | undefined => {
    if (d.pairedRequestId) return placed.has(d.pairedRequestId) ? d.pairedRequestId : undefined
    // Régi döntés párosítás nélkül: a döntés idejére eső repülés a növendékek közül.
    const t = ctx.timesOfSlot(d.slot)
    for (const [id, p] of placed) {
      const times = ctx.timesOf(id)
      if (!times || p.standby || p.evaluation.request.kind !== 'flight') continue
      if (theory.studentIds.includes(p.evaluation.request.studentIds[0]!) && overlaps(times.startMs, times.endMs, t.startMs, t.endMs)) return id
    }
    return undefined
  }
  for (const { index, decision, request } of standbyDecisions) {
    const pairedId = pairedFlightOf(decision, request)
    const ev = pairedId ? tryStandby(request, pairedId, decision.slot.classroomId) : undefined
    if (!pairedId || !ev) {
      issues.push({
        decisionIndex: index,
        message: pairedId
          ? `${req(request.id)}: a standby elmélet a repülés új idejében nem fér el (terem vagy résztvevő foglalt). A döntés megdőlt.`
          : `${req(request.id)}: a standby mellé párosított repülés már nincs a terven. A döntés megdőlt.`,
      })
      continue
    }
    ctx.place({ request, times: ev.times, standby: true, pairedRequestId: pairedId })
    standbys.push({ evaluation: ev, decidedBy: decision.auto ? 'autoResolved' : 'instructor', pairedRequestId: pairedId, ...(decision.comment ? { comment: decision.comment } : {}) })
  }

  const standbyDecided = new Set(standbyDecisions.map((d) => d.request.id))
  // Elméletenként legfeljebb egy standby-ajánlás: a legkorábbi bizonytalan repüléshez.
  const standbyOffered = new Set<string>()
  const byStart = [...placed].map(([id, p]) => ({ id, p, times: ctx.timesOf(id) ?? p.evaluation.times }))
  byStart.sort((a, b) => a.times.startMs - b.times.startMs || a.id.localeCompare(b.id))
  for (const { id, p, times } of byStart) {
    const e = p.evaluation
    if (p.standby || p.recorded || e.request.kind !== 'flight' || e.leadDays < 3 || e.weatherRaw < 0.3 || e.weatherRaw > 0.7) continue
    const studentId = e.request.studentIds[0]!
    const theory = requests.find(
      (r) =>
        r.kind === 'theory' &&
        r.timing?.kind !== 'fixed' &&
        r.studentIds.includes(studentId) &&
        !deferred.has(r.id) &&
        !recordedIds.has(r.id) &&
        !standbyDecided.has(r.id) &&
        !standbyOffered.has(r.id) &&
        !noStandby.has(r.id),
    )
    if (!theory) continue
    const ev = tryStandby(theory, id, undefined)
    if (!ev) continue
    const slot = ctx.slotOf(ev.times, theory)
    standbyOffered.add(theory.id)
    const dId = `standby:${id}:${theory.id}`
    // Előrejelzés nélküli napon nem „bizonytalan” az idő, csak még nem ismert (A7).
    const why = e.weatherKnown ? `bizonytalan időjárású napra esik (${label(env, times.flightStartMs)})` : `olyan napra esik, amelyre még nincs előrejelzés (${label(env, times.flightStartMs)})`
    dilemmas.push({
      id: dId,
      type: 'standby',
      requestIds: [id, theory.id],
      question: 'Kerüljön mellé standby elmélet?',
      summary: `${req(id)} ${why}. A repülés marad az elsődleges, mellé ${req(theory.id)} ajánlható standbyként; az elmélet saját helye is megmarad.`,
      recommendedOptionId: e.weatherKnown ? `${dId}:igen` : `${dId}:nem`,
      options: [
        option(`${dId}:igen`, 'Standby elmélet a repülés idejére', ['Rossz idő esetén sem vész el az óra.'], ['A terem foglalt marad akkor is, ha repülnek.'], 'Az elmélet standbyként, kommenttel kerül a tervezetbe, és a repüléssel együtt mozog; a saját helye is megmarad.', {
          kind: 'standby',
          requestId: theory.id,
          slot,
          pairedRequestId: id,
          comment: 'STANDBY – rossz idő esetén elmélet',
        }),
        option(`${dId}:nem`, 'Nem kell standby ehhez az elmélethez', ['A terem szabad marad.'], ['Rossz időnél az óra elmarad.'], 'Az elmélet a saját helyén marad; a héten nem ajánlok mellé standbyt.', {
          kind: 'noStandby',
          requestId: theory.id,
        }),
      ],
      impact: 50,
    })
  }

  // ---------- 5. Javaslatok ----------
  // A motorpróba-igazítás közben folyamatos (a kontextus minden változásnál újraszámolja);
  // ahol egy elhelyezés ideje emiatt eltér a kiértékelttől, újraértékeljük, hogy a
  // figyelmeztetések a valós időre szóljanak.
  // A kézi döntéseket mindig a végleges terv mellett nézzük újra (a motorpróbájuk közben dőlt el).
  const placedList = [...placed].map(([id, p]) => ({ ...p, evaluation: finalEvaluation(env, id, p) }))
  const evaluations = placedList.map((x) => x.evaluation)

  // Az ideiglenes ellenőrzéssel megállt döntés: ha a saját motorpróbája a végleges tervben is megmaradt, és emiatt a
  // hely nem tiszta (HJ-008), vagy a végleges terv mellett sem fér a gép keretébe (HJ-055), szigorúan kell újranézni.
  const notFirm: number[] = []
  for (const x of placedList) {
    const p = provisional.get(x.evaluation.request.id)
    if (!p || x.decidedBy === 'engine' || x.standby) continue
    const e = x.evaluation
    const t = e.times
    const runUpKept = p.runUp && t.startMs < t.flightStartMs - e.request.durations.briefing * MINUTE_MS
    const unclean = p.accepted ? e.planClash : e.hardViolations.length > 0 || e.needsApproval
    if ((runUpKept && unclean) || (p.budget && (e.hardCodes.includes('reserve') || e.provisionalReserve !== undefined))) notFirm.push(p.index)
  }
  if (notFirm.length > 0) return { kind: 'firm', indexes: notFirm }

  // Áthelyezendőnek jelölt igény: ha a terv szerinti helye ugyanaz, mint a FlightLogger-foglalásé,
  // nincs mit átírni (a jelölés kész); különben a javaslat jelzi, honnan kell átírni.
  const moveMarks = new Map(linked.plannedMoves.map((m) => [m.requestId, m]))
  const completedMoves: Array<PlanResult['completedChanges'][number]> = []
  // A terv szerinti FlightLogger-foglalás növendékei: a csapattag egységéé (pár vagy egyéni), másnál az igényé.
  const unitStudents = new Map<string, ReadonlySet<string>>()
  for (const [teamId, layout] of teamLayouts) {
    if (!teamsById.has(teamId)) continue
    for (const u of teamUnits(layout)) {
      const students = new Set(u.requestIds.flatMap((id) => byId.get(id)?.studentIds ?? []))
      for (const id of u.requestIds) unitStudents.set(id, students)
    }
  }
  const snapshotBooking = new Map(input.snapshot.bookings.map((b) => [b.id, b]))
  /**
   * Változik-e a foglalás összetétele (KBR-13, FLI-14): a FlightLogger a növendékeket nem engedi
   * átírni, ezért ilyenkor új foglalás kell, és a régi foglalás nem írható át erre a helyre.
   */
  const rebookOf = (request: BookingRequest, bookingId: string): boolean => {
    const b = snapshotBooking.get(bookingId)
    const students = b ? bookingStudentIds(b) : undefined
    if (!students) return false
    const planned = unitStudents.get(request.id) ?? new Set(request.studentIds)
    return students.length !== planned.size || students.some((id) => !planned.has(id))
  }
  const proposals: Proposal[] = placedList.map((p) => {
    const e = p.evaluation
    const comment = comments.get(e.request.id)
    const mark = moveMarks.get(e.request.id)
    const slot = ctx.slotOf(e.times, e.request)
    let change: Proposal['change']
    if (mark && !p.standby) {
      // Új összetételnél a régi foglalás ugyanazon a helyen sem jó (például a felbomló pár ott maradó tagja).
      const rebook = mark.from !== undefined && rebookOf(e.request, mark.bookingId)
      const tolerance = p.decidedBy === 'engine' ? SAME_PLACE_TOLERANCE_MS : 0
      if (mark.from && !rebook && samePlaceAs(slot, mark.from, tolerance)) completedMoves.push({ requestId: mark.requestId, kind: 'move', bookingId: mark.bookingId, slot: mark.from })
      else
        change = {
          kind: 'move',
          bookingId: mark.bookingId,
          ...(mark.from ? { from: mark.from } : {}),
          ...(mark.shared ? { shared: true as const } : {}),
          ...(mark.created ? { created: true as const } : {}),
          ...(rebook ? { rebook: true as const } : {}),
        }
    }
    return {
      requestId: e.request.id,
      slot,
      score: Math.round(e.weighted.score * 10) / 10,
      factors: topFactors(e.weighted.factors, e.weighted.factors.length),
      warnings: dedupe(e.warnings),
      standby: false,
      decidedBy: p.decidedBy,
      ...(p.dilemmaId ? { dilemmaId: p.dilemmaId } : {}),
      assumptions: assumptionsFor(e.request, evaluations),
      ...(comment ? { comment } : {}),
      ...(p.recorded ? { recorded: true } : {}),
      ...(change ? { change } : {}),
      ...(teamOf.has(e.request.id) && !p.standby ? { teamId: teamOf.get(e.request.id)! } : {}),
    }
  })
  for (const s of standbys) {
    const e = s.evaluation
    proposals.push({
      requestId: e.request.id,
      slot: ctx.slotOf(e.times, e.request),
      score: Math.round(e.weighted.score * 10) / 10,
      factors: topFactors(e.weighted.factors, e.weighted.factors.length),
      warnings: dedupe(e.warnings),
      standby: true,
      decidedBy: s.decidedBy,
      assumptions: [],
      pairedRequestId: s.pairedRequestId,
      ...(s.comment ? { comment: s.comment } : {}),
    })
  }
  proposals.sort((a, b) => a.slot.start.localeCompare(b.slot.start) || a.requestId.localeCompare(b.requestId) || Number(a.standby) - Number(b.standby))

  // Általános figyelmeztetések: régen repült növendék (NOV-08), hiányzó óraszám (ERF-05),
  // hiányzó ráérés és engedélyezett gép (A6, A10)
  const horizonEndMs = localToMs(addDays(ctx.horizonEnd, 1), 0, ctx.tz)
  const warnings: PlanWarning[] = []
  for (const s of input.settings.students) {
    if (!Object.hasOwn(input.snapshot.lastFlightAt, s.userId)) continue
    const last = input.snapshot.lastFlightAt[s.userId]
    const threshold = s.longNoFlyDays ?? input.settings.defaults.longNoFlyDays
    const days = last ? (ctx.nowMs - toMs(last)) / 86_400_000 : Number.POSITIVE_INFINITY
    // A héten a FlightLoggerben már lefoglalt (akár más oktatóval) repülés is számít.
    const flyingThisWeek =
      proposals.some((p) => p.slot.flightStart && byId.get(p.requestId)?.kind === 'flight' && byId.get(p.requestId)?.studentIds.includes(s.userId)) ||
      ctx.bookings.some((b) => b.participantIds.includes(s.userId) && b.resourceId !== undefined && ctx.resourceKind(b.resourceId) === 'aircraft' && toMs(b.end) > ctx.nowMs && toMs(b.start) < horizonEndMs)
    if (days >= threshold && !flyingThisWeek) {
      warnings.push({ kind: 'longNoFly', message: `Régen repült növendék: ${Number.isFinite(days) ? `${Math.floor(days)} napja` : 'még nem'} repült, és a héten nincs repülése.`, requestId: s.userId })
    }
  }
  const plannedStudents = [...new Set(requests.flatMap((r) => r.studentIds))].sort()
  for (const id of plannedStudents) {
    if ((input.snapshot.availabilities[id] ?? []).length === 0) {
      warnings.push({ kind: 'missingData', message: 'Nincs megadva ráérés a hétre: a motor szabadnak veszi.', requestId: id })
    }
  }
  for (const r of requests) {
    if (r.kind !== 'flight' || ctx.resourcesFor(r).length > 0) continue
    const sid = r.studentIds[0]!
    if (!warnings.some((w) => w.kind === 'missingData' && w.requestId === sid && w.message.startsWith('Nincs engedélyezett'))) {
      warnings.push({ kind: 'missingData', message: 'Nincs engedélyezett aktív repülőgép: a repülései nem tervezhetők (Beállítások → Növendékek).', requestId: sid })
    }
  }
  for (const a of input.snapshot.fleet) {
    if (a.disabled || ctx.resourceKind(a.id) !== 'aircraft') continue
    const entry = input.settings.aircraftHours[a.id]
    if (!entry || entry.date !== ctx.today) {
      warnings.push({ kind: 'staleData', message: `${a.callSign}: a mai kirepülhető idő még nincs megadva.` })
    }
    const outlook = ctx.maintenanceOutlook(a.id)
    const win = outlook?.projection.window
    if (outlook && win && win.start < horizonEndMs) {
      const { limits, projection } = outlook
      const kind = limits.type === undefined ? 'karbantartás (a fajtája nincs megadva, túlrepüléssel nem számoltam)' : `${limits.type} órás karbantartás`
      // Csak a saját foglalásokat számolja: másokéért nem a program felel (SZB-20).
      const existing = [...projection.blocked].filter((ref) => ref.startsWith('b:') && ctx.isOwnUsage(ref)).length
      warnings.push({
        kind: 'maintenanceDue',
        message:
          `${a.callSign}: a kirepülhető keret (${hoursText(limits.hoursUntilMaintenance)} + ${hoursText(limits.overflyHours)} óra túlrepülés, ${hoursText(limits.bufferHours)} óra pufferrel) a ${ctx.timeText(win.start)}-kor kezdődő repülésnél elfogy; ` +
          `${kind} miatt ${ctx.timeText(win.end)}-ig nem tervezek rá.` +
          (existing > 0 ? ` A FlightLoggerben ${existing} saját foglalásod esik erre az időre.` : ''),
      })
    }
  }

  warnings.push(...teamSetup.warnings)
  const teams: PlannedTeam[] = teamSetup.teams.map((t) => {
    const layout = teamLayouts.get(t.id)
    if (!layout) return { teamId: t.id, requestIds: [...t.recorded.map((r) => r.request.id), ...t.members.map((m) => m.id)], state: 'unplaced', units: [] }
    const units = teamUnits(layout)
    return { teamId: t.id, requestIds: units.flatMap((u) => u.requestIds), state: 'placed', start: toIso(layout.startMs), end: toIso(layout.endMs), units }
  })

  unplaced.sort((a, b) => a.requestId.localeCompare(b.requestId))
  const result: PlanResult = {
    proposals,
    dilemmas: orderDilemmas(dilemmas),
    unplaced,
    deferred: [...deferred].sort(),
    warnings,
    decisionIssues: issues,
    teams,
    recordedInFlightLogger,
    missingInFlightLogger: linked.missing.map((m) => m.requestId).filter((id) => byId.has(id)).sort(),
    cancelledInFlightLogger: linked.cancelled.filter((id) => byId.has(id)),
    supersededBookings: linked.superseded,
    plannedMoves: linked.plannedMoves.filter((m) => byId.has(m.requestId)),
    plannedCancels: linked.plannedCancels.filter((c) => byId.has(c.requestId)),
    completedChanges: [...linked.completedChanges.filter((c) => byId.has(c.requestId)), ...completedMoves],
    deferredStillBooked: linked.deferredStillBooked.filter((l) => byId.has(l.requestId)).map((l) => ({ requestId: l.requestId, bookingId: l.bookingId, slot: l.slot })),
    leftInShared: linked.leftInShared.filter((l) => byId.has(l.requestId)).map((l) => ({ requestId: l.requestId, bookingId: l.bookingId, slot: l.slot })),
  }
  return { kind: 'done', result }
}
