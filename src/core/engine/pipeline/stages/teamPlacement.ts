import type { BookingRequest, Decision, DilemmaOption } from '../../../model/planning'
import { acceptedLimitsOf, type Evaluation, type PlanningContext } from '../../context'
import { betterTeamCandidate, teamCandidates, type ActiveTeam, type TeamCandidate, type TeamLayout } from '../../teams'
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
  const { ctx, teamSetup } = env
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
  const isPlaced = (team: ActiveTeam): boolean => team.members.length > 0 && team.members.every((m) => placed.has(m.id))
  for (const [i, team] of teamOrder.entries()) {
    if (isPlaced(team)) continue
    const successors = successorsOf(ctx, team, teamOrder.slice(i + 1).filter((t) => !isPlaced(t)))
    if (successors.length > 0 && (placeChainSpread(env, state, [team, ...successors]) || placeLookingAhead(env, state, team, successors))) continue
    const best = placeBest(env, team)
    if (best.chosen) {
      keepTeam(state, team, best.chosen.layout, best.chosen.evaluations, 'engine')
      continue
    }
    for (const m of team.members) blockedFromLoop.add(m.id)
    teamDilemma(env, state, team, [...best.candidates.filter((c) => !c.clean), ...best.together])
  }
  if (first) for (const r of fixedReserved) ctx.occupancy.release(r.id)
}

/** A sorba kötött csapatórák keresésének lépéskorlátja (a jelöltlisták száma, a futásidő miatt; docs/csapat-elosztas-terv.md B2). */
export const CHAIN_SEARCH_STEPS = 60
/** Egy napon belül ennyi jelölt jön szóba, ha az előbbi a csapattársakkal együtt nem tiszta. */
const CHAIN_TRIES_PER_DAY = 3

/**
 * Keresés a sorba kötött csapatórákra (docs/csapat-elosztas-terv.md B2, a növendék napi elosztása): a lánc (a csapat és a
 * sorbeli utódai, a sor szerint) minden tagja tiszta helyet kap, a lehető legkevesebb dupla nappal (amikor a tagok
 * növendékének aznap már van órája). Először dupla nap nélkül, aztán legfeljebb egy, kettő … dupla nappal. Egy szinten a
 * jelöltek napokként csoportosítva jönnek szóba (a napon belül a rangsor első tiszta helye), a napok a legjobb jelöltjük
 * sorrendjében. Csak akkor fut, ha a súly nem 0; a lépésszám korlátos. `false`: nincs megoldás a korláton belül, a
 * kontextus a hívás előtti állapotú.
 */
function placeChainSpread(env: PlanEnv, state: PlanState, chain: readonly ActiveTeam[]): boolean {
  if (env.input.settings.weights.studentDaySpread <= 0) return false
  let steps = CHAIN_SEARCH_STEPS
  const chosen: Chosen[] = []
  const search = (level: number, doubles: number): boolean | undefined => {
    if (level === chain.length) return true
    if (steps-- <= 0) return undefined
    const team = chain[level]!
    const byDay = new Map<string, TeamCandidate[]>()
    for (const c of sortedClean(teamCandidates(env.ctx, team, env.swapMinutes))) {
      const day = c.evaluations[0]?.date ?? ''
      const list = byDay.get(day)
      if (list) list.push(c)
      else byDay.set(day, [c])
    }
    for (const list of byDay.values()) {
      const isDouble = list[0]!.evaluations.some((e) => e.subScores.studentDaySpread === 0)
      if (isDouble && doubles <= 0) continue
      for (const c of list.slice(0, CHAIN_TRIES_PER_DAY)) {
        const v = placeTeam(env, team, c.layout)
        if (v.hard || v.approval) {
          unplaceTeam(env, team)
          continue
        }
        chosen.push({ layout: c.layout, evaluations: v.evaluations })
        const found = search(level + 1, isDouble ? doubles - 1 : doubles)
        if (found) return true
        chosen.pop()
        unplaceTeam(env, team)
        if (found === undefined) return undefined
        break
      }
    }
    return false
  }
  for (let allowed = 0; allowed < chain.length; allowed++) {
    const found = search(0, allowed)
    if (found) {
      chain.forEach((team, i) => keepTeam(state, team, chosen[i]!.layout, chosen[i]!.evaluations, 'engine'))
      return true
    }
    if (found === undefined) return false
  }
  return false
}

/** Az előrenézés próbáinak felső határa csapatonként (HJ-081; a futásidő miatt). */
export const LOOKAHEAD_ATTEMPTS = 10

interface Chosen {
  readonly layout: TeamLayout
  readonly evaluations: readonly Evaluation[]
}

/**
 * A csapat legjobb helye (KBR-07): a legjobb 5 tiszta jelölt közül az első, amely a csapattársakkal együtt is tiszta.
 * A választott hely a kontextusban elhelyezve marad (az állapotba a hívó teszi). `together`: ami tagonként tiszta, de
 * együtt figyelmeztetéses (például az oktató napi repült ideje), az a dilemmában vállalható helyként jön szóba.
 */
function placeBest(env: PlanEnv, team: ActiveTeam): { chosen?: Chosen; candidates: TeamCandidate[]; together: TeamCandidate[] } {
  const candidates = teamCandidates(env.ctx, team, env.swapMinutes)
  const together: TeamCandidate[] = []
  for (const c of sortedClean(candidates).slice(0, 5)) {
    const v = placeTeam(env, team, c.layout)
    if (!v.hard && !v.approval) return { chosen: { layout: c.layout, evaluations: v.evaluations }, candidates, together }
    if (!v.hard) together.push({ ...c, evaluations: v.evaluations, clean: false })
    unplaceTeam(env, team)
  }
  return { candidates, together }
}

const sortedClean = (candidates: readonly TeamCandidate[]): TeamCandidate[] =>
  candidates.filter((c) => c.clean).sort((a, b) => (betterTeamCandidate(a, b) ? -1 : betterTeamCandidate(b, a) ? 1 : 0))

/** A csapat sorbeli utódai a még hátralévő csapatok közül (közvetve is), a sorrendjükben. */
function successorsOf(ctx: PlanningContext, team: ActiveTeam, rest: readonly ActiveTeam[]): ActiveTeam[] {
  const reach: ActiveTeam[] = [team]
  for (const t of rest) if (reach.some((r) => precedes(ctx, r, t))) reach.push(t)
  return reach.slice(1)
}

/**
 * Előrenézés (HJ-081, ELS-05): a csapat jelöltjei a rangsor szerint, mindegyiknél próbaként az utódok is a mohó módon.
 * Az első jelölt, amely után minden utód elfér, nyer; az utódok a próbahelyükön maradnak. A sikertelen próba végénél nem
 * korábban végződő jelöltek kimaradnak (utánuk még kevesebb hely marad az utódoknak). Ha egyik próba sem teljes, a
 * legtöbb utódot elhelyező próba helye marad (csak a csapaté; az utódok a saját körükben jönnek). `false`: a csapatnak
 * nincs tiszta helye, a hívó a szokásos módon folytatja.
 */
function placeLookingAhead(env: PlanEnv, state: PlanState, team: ActiveTeam, successors: readonly ActiveTeam[]): boolean {
  const clean = sortedClean(teamCandidates(env.ctx, team, env.swapMinutes))
  let failedEnd = Number.POSITIVE_INFINITY
  let best: { candidate: TeamCandidate; count: number } | undefined
  let attempts = 0
  for (const c of clean) {
    if (attempts >= LOOKAHEAD_ATTEMPTS) break
    if (c.layout.endMs >= failedEnd) continue
    attempts++
    const v = placeTeam(env, team, c.layout)
    if (v.hard || v.approval) {
      unplaceTeam(env, team)
      continue
    }
    const kept: Array<{ team: ActiveTeam; chosen: Chosen }> = []
    for (const s of successors) {
      const chosen = placeBest(env, s).chosen
      if (!chosen) break
      kept.push({ team: s, chosen })
    }
    if (kept.length === successors.length) {
      keepTeam(state, team, c.layout, v.evaluations, 'engine')
      for (const k of kept) keepTeam(state, k.team, k.chosen.layout, k.chosen.evaluations, 'engine')
      return true
    }
    if (!best || kept.length > best.count) best = { candidate: c, count: kept.length }
    for (const k of [...kept].reverse()) unplaceTeam(env, k.team)
    unplaceTeam(env, team)
    failedEnd = Math.min(failedEnd, c.layout.endMs)
  }
  if (!best) return false
  const v = placeTeam(env, team, best.candidate.layout)
  keepTeam(state, team, best.candidate.layout, v.evaluations, 'engine')
  return true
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
 * A feladatsorrend akadálya (HJ-081): a tagok sorbeli szomszédai közül a már elhelyezett (vagy lefoglalt) legkésőbbi
 * korábbi és legkorábbi későbbi óra. `undefined`, ha egyik tagnak sincs ilyen.
 */
function orderBlocker(env: PlanEnv, team: ActiveTeam): string | undefined {
  const { occupancy } = env.ctx
  let before: number | undefined
  let after: number | undefined
  for (const m of team.members) {
    const seq = occupancy.sequenceOf(m.id)
    if (!seq) continue
    seq.members.forEach((other, index) => {
      if (index === seq.index) return
      const t = occupancy.sequenceTimes(other)
      if (!t) return
      if (index < seq.index) before = Math.max(before ?? t.startMs, t.startMs)
      else after = Math.min(after ?? t.startMs, t.startMs)
    })
  }
  const parts = [
    ...(before !== undefined ? [`a sorban korábbi óra (${label(env, before)}) után nincs közös hely`] : []),
    ...(after !== undefined ? [`a sorban későbbi óra (${label(env, after)}) előtt nincs közös hely`] : []),
  ]
  return parts.length > 0 ? parts.join(', ') : undefined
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
  const order = orderBlocker(env, team)
  const why = warn
    ? `Együtt csak figyelmeztetéssel fér be (${where}): ${reasons.join('; ') || 'figyelmeztetés'}.`
    : order
      ? `Egyik napon sem fér el együtt a feladatsorrend miatt: ${order}.`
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
