import type { BookingRequest, Decision, DilemmaOption } from '../../../model/planning'
import { acceptedLimitsOf, type PlanningContext } from '../../context'
import { betterTeamCandidate, teamCandidates, type ActiveTeam, type TeamCandidate } from '../../teams'
import type { PlanEnv } from '../env'
import { callSign, fixedSpan, label, option, placeTeam, req, unplaceTeam, warningSeverity } from '../helpers'
import { keepTeam, markUnplaced, type PlanState } from '../state'

/**
 * 2b. Közös briefing csapatok elhelyezése rétegenként (KBR-07). A réteg közös briefing csapatai
 * (ELS-04: a csapat elsőbbsége a legfontosabb tagjáé). Az első rétegnél a fix időpontú igények ideje
 * addig le van foglalva, amíg a csapatok helyet kapnak. Tagonként tiszta jelöltek közül az első, amely
 * a csapattársakkal együtt is tiszta; ha nincs, dilemma.
 */
export function placeTeamsOf(env: PlanEnv, state: PlanState, tier: number, first: boolean, teamTier: (team: ActiveTeam) => number, fixedReserved: readonly BookingRequest[]): void {
  const { ctx, teamSetup, swapMinutes } = env
  const { placed, blockedFromLoop } = state
  if (first) {
    for (const r of fixedReserved) {
      const [s, e] = fixedSpan(env, r)
      ctx.occupancy.reserve({ request: r, times: { startMs: s, endMs: e, flightStartMs: s, flightEndMs: e, resourceId: undefined, classroomId: undefined }, standby: false })
    }
  }
  const teamOrder = orderTeamsBySequence(
    ctx,
    teamSetup.teams.filter((t) => teamTier(t) === tier).sort((a, b) => b.members.length - a.members.length || a.id.localeCompare(b.id)),
  )
  for (const team of teamOrder) {
    if (team.members.length > 0 && team.members.every((m) => placed.has(m.id))) continue
    const candidates = teamCandidates(ctx, team, swapMinutes)
    const clean = candidates.filter((c) => c.clean).sort((a, b) => (betterTeamCandidate(a, b) ? -1 : betterTeamCandidate(b, a) ? 1 : 0))
    let done = false
    // Ami tagonként tiszta, de a csapattársakkal együtt figyelmeztetéses (például az oktató napi
    // repült ideje), az a dilemmában vállalható helyként jön szóba.
    const together: TeamCandidate[] = []
    for (const c of clean.slice(0, 5)) {
      const v = placeTeam(env, team, c.layout)
      if (!v.hard && !v.approval) {
        keepTeam(state, team, c.layout, v.evaluations, 'engine')
        done = true
        break
      }
      if (!v.hard) together.push({ ...c, evaluations: v.evaluations, clean: false })
      unplaceTeam(env, team)
    }
    if (done) continue
    for (const m of team.members) blockedFromLoop.add(m.id)
    teamDilemma(env, state, team, [...candidates.filter((c) => !c.clean), ...together])
  }
  if (first) for (const r of fixedReserved) ctx.occupancy.release(r.id)
}

/** Az `a` csapat előbb van-e a `b`-nél: egy tagja ugyanannak a növendéknek a feladatsorában korábbi (ELS-05). */
function precedes(ctx: PlanningContext, a: ActiveTeam, b: ActiveTeam): boolean {
  return a.members.some((x) => {
    const sx = ctx.occupancy.sequenceOf(x.id)
    return sx !== undefined && b.members.some((y) => ctx.occupancy.sequenceOf(y.id)?.members === sx.members && ctx.occupancy.sequenceOf(y.id)!.index > sx.index)
  })
}

/**
 * A csapatok elhelyezési sorrendje a feladatsor szerint (HJ-080, ELS-05): a sorban korábbi óra csapata előbb kerül
 * sorra. Stabil: egyébként (és körnél, ellentétes sorrendű tagoknál) a bemenő sorrend dönt.
 */
export function orderTeamsBySequence(ctx: PlanningContext, teams: readonly ActiveTeam[]): ActiveTeam[] {
  const remaining = [...teams]
  const result: ActiveTeam[] = []
  while (remaining.length > 0) {
    const free = remaining.findIndex((t) => !remaining.some((o) => o !== t && precedes(ctx, o, t)))
    result.push(...remaining.splice(free >= 0 ? free : 0, 1))
  }
  return result
}

/**
 * A csapat a héten nem fér be együtt tisztán (KBR-07): dilemma. Lehetőségek: a legenyhébb
 * figyelmeztetéses hely vállalása, a tagok egyéni tervezése ezen a héten, vagy halasztás.
 */
function teamDilemma(env: PlanEnv, state: PlanState, team: ActiveTeam, candidates: readonly TeamCandidate[]): void {
  const { ctx, byId } = env
  const { dilemmas } = state
  const ids = team.members.map((m) => m.id)
  const names = ids.map(req).join(', ')
  const dId = `csapat:${team.id}`
  const severity = (c: TeamCandidate): number => Math.max(0, ...c.evaluations.map(warningSeverity))
  const warn = candidates
    .filter((c) => !c.clean)
    .reduce<TeamCandidate | undefined>((x, c) => (!x || severity(c) < severity(x) || (severity(c) === severity(x) && betterTeamCandidate(c, x)) ? c : x), undefined)
  const approvalKinds = new Set(['limitExceeded', 'doubleBooking', 'outsideAvailability'])
  const reasons = warn ? [...new Set(warn.evaluations.flatMap((e) => e.warnings.filter((w) => approvalKinds.has(w.kind)).map((w) => w.message)))] : []
  const where = warn ? `${label(env, warn.layout.startMs)}${warn.resources[0] ? `, ${callSign(env, warn.resources[0])}` : ''}` : ''
  const why = warn
    ? `Együtt csak figyelmeztetéssel fér be (${where}): ${reasons.join('; ') || 'figyelmeztetés'}.`
    : 'Egyik napon sem fér el együtt: a közös briefing, az egymás utáni repülések és a közös debriefing nem fér a munkaidőbe, vagy valamelyik tag minden időpontban akadályba ütközik.'
  for (const id of ids) markUnplaced(state, { requestId: id, reason: `A közös briefing csapat a héten nem fér be együtt. ${why}` }, dId)
  const each = (make: (id: string) => Decision): { decision: Decision; also: Decision[] } => ({ decision: make(ids[0]!), also: ids.slice(1).map(make) })
  const options: DilemmaOption[] = []
  if (warn) {
    const accepted = acceptedLimitsOf(warn.evaluations.flatMap((e) => e.warnings))
    const accept = each((id) => ({ kind: 'assign', requestId: id, slot: ctx.slotOf(warn.layout.times.get(id)!, byId.get(id)!), acceptWarnings: true, acceptedLimits: accepted, team: team.id }))
    options.push({ ...option(`${dId}:accept`, `Együtt, ${where}, a figyelmeztetés vállalásával`, ['A csapat együtt marad, a közös briefing megvan.'], reasons, 'A csapat a figyelmeztetéssel együtt kerül a tervezetbe.', accept.decision), also: accept.also })
  }
  const solo = each((id) => ({ kind: 'teamOff', requestId: id }))
  options.push({
    ...option(`${dId}:solo`, 'Ezen a héten egyénileg', ['Mindenki a saját legjobb helyére kerül.'], ['Nincs közös briefing: több oktatói idő.'], 'A tagok ezen a héten egyénileg kerülnek a tervbe; a csapat megmarad.', solo.decision),
    also: solo.also,
  })
  const later = each((id) => ({ kind: 'defer', requestId: id }))
  options.push({
    ...option(`${dId}:defer`, 'Halasztás mindenkinek a következő hétre', ['A többi foglalás változatlan marad.'], ['A csapat egy héttel később repül.'], 'A tagok igényei a következő heti listába kerülnek.', later.decision),
    also: later.also,
  })
  dilemmas.push({
    id: dId,
    type: 'team',
    requestIds: ids,
    question: 'Mi legyen a közös briefing csapattal?',
    summary: `A közös briefing csapat (${names}) a héten nem fér be együtt. ${why}`,
    headline: `A közös briefing csapat (${names}) a héten nem fér be együtt.`,
    recommendedOptionId: warn && severity(warn) <= 1 ? `${dId}:accept` : `${dId}:solo`,
    options,
    impact: 250,
  })
}
