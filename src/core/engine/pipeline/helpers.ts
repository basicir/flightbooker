import { requestPriorityOf } from '../../config/operations'
import type { Settings } from '../../config/schema'
import { CRITERION_LABELS, type Criterion } from '../../model/criteria'
import type { BookingRequest, Decision, Dilemma, DilemmaOption, HardCode, PlanWarning, Proposal, Slot } from '../../model/planning'
import { theoryHeadcount } from '../../model/planning'
import { WEEKDAY_LABELS } from '../../model/time'
import { localParts, MINUTE_MS, overlaps, toMs } from '../../time/zoned'
import { HARD_CODE_LABELS, type Evaluation, type Times } from '../context'
import { criteriaFor } from '../scoring'
import type { ActiveTeam, TeamLayout } from '../teams'
import type { PlanEnv } from './env'
import type { Placed } from './state'

/**
 * A motor segédfüggvényei (refaktor-terv 3.2): a tervezés lépései (0–5.) közösen használják őket. A futás
 * állapotához (`PlanState`) nem nyúlnak; a fájl végén lévők a futás környezetét (`PlanEnv`) kapják meg.
 */

/** Igényjelölő a szövegekben: a felület a növendék nevére és a feladatra cseréli. */
export const req = (id: string): string => `«req:${id}»`

/** A jóváhagyást igénylő figyelmeztetések súlya (H22): a legenyhébbet ajánljuk. */
export function warningSeverity(e: Evaluation): number {
  let total = 0
  for (const w of e.warnings) {
    if (w.kind === 'limitExceeded') total += 3
    else if (w.kind === 'doubleBooking') total += 2
    else if (w.kind === 'outsideAvailability') total += w.message.includes('nem elérhető') ? 2 : 1
  }
  return total
}

/**
 * A terv szerinti hely ugyanaz-e, mint a FlightLogger-foglalásé (9.7): azonos gép (terem), a kezdés,
 * a vége és a repülés kezdete legfeljebb `toleranceMs`-mal tér el, és a repülés ugyanolyan hosszú.
 * Ilyenkor nincs mit átírni a FlightLoggerben.
 *
 * A motor által választott helynél fél óra eltérés belefér (a terv apró elcsúszásáért nem kell
 * átírni). A kézi döntés (a Dilemmáknál választott vagy a javaslatból tervbe tett hely) szándékos
 * változtatás: ott pontos egyezés kell, különben a választott hely elveszne, és a foglalás a régi
 * helyén maradna (például a pihenőidő miatt 25 perccel későbbre választott hely). Az igény
 * módosított hossza (briefing, repülés, debriefing) sem „ugyanaz a hely”.
 */
export const SAME_PLACE_TOLERANCE_MS = 30 * MINUTE_MS
export function samePlaceAs(planned: Slot, booking: Slot, toleranceMs: number): boolean {
  if (planned.resourceId !== booking.resourceId || planned.classroomId !== booking.classroomId) return false
  const near = (a: string, b: string): boolean => Math.abs(toMs(a) - toMs(b)) <= toleranceMs
  if (!near(planned.start, booking.start) || !near(planned.end, booking.end)) return false
  if (!planned.flightStart || !planned.flightEnd || !booking.flightStart || !booking.flightEnd) return true
  const flightLength = (s: Slot): number => toMs(s.flightEnd!) - toMs(s.flightStart!)
  return near(planned.flightStart, booking.flightStart) && flightLength(planned) === flightLength(booking)
}

/**
 * Az oktató napjának összetételétől függő feltételek: ha két igény ugyanarra a helyre pályázik,
 * ezek a sorrendtől függetlenül ugyanúgy alakulnak (akárki kerül másodiknak, az oktató napja
 * ugyanannyira hosszabb, ugyanúgy folyamatos), ezért a verseny veszteségébe nem számítanak.
 */
export const ORDER_INDEPENDENT: ReadonlySet<Criterion> = new Set<Criterion>(['instructorLoad', 'instructorContinuity', 'avoidFirstFlight'])

/** Fix időpontú igénynél a motor a foglalás kezdetét tartja (Q1); máskor a repülését. */
export const keepFor = (request: BookingRequest, decidedBy: Proposal['decidedBy']): 'flight' | 'start' =>
  decidedBy === 'engine' && request.timing?.kind === 'fixed' ? 'start' : 'flight'

/** A héten maradó, egymást nem átfedő elfogadható helyek száma, a jelöltön kívül (szűkösség). */
export const alternativesCount = (evaluations: readonly Evaluation[]): number => {
  const acceptable = evaluations
    .filter((e) => !e.needsApproval && (e.request.kind !== 'flight' || e.weatherRaw > 0))
    .map((e) => [e.times.startMs, e.times.endMs] as const)
    .sort((a, b) => a[1] - b[1] || a[0] - b[0])
  let count = 0
  let lastEnd = Number.NEGATIVE_INFINITY
  for (const [s, e] of acceptable) {
    if (s >= lastEnd) {
      count++
      lastEnd = e
    }
  }
  return Math.max(0, count - 1)
}

export const better = (a: Evaluation, b: Evaluation): boolean =>
  a.weighted.score !== b.weighted.score
    ? a.weighted.score > b.weighted.score
    : a.times.startMs !== b.times.startMs
      ? a.times.startMs < b.times.startMs
      : (a.times.resourceId ?? a.times.classroomId ?? '') < (b.times.resourceId ?? b.times.classroomId ?? '')

export const bestOf = (request: BookingRequest, list: readonly Evaluation[]): Evaluation | undefined => {
  // Időablakok (TRV-02): az ablakban kezdődő elfogadható helyek elsőbbséget kapnak; a többi
  // csak ezek híján jön szóba (kizáró ablaknál a többi már eleve nem tiszta hely).
  if (request.timing?.kind === 'preferred') {
    const windows = request.timing.windows.map((w) => [toMs(w.start), toMs(w.end)] as const)
    const starting = list.filter((e) => windows.some(([s, end]) => e.times.startMs >= s && e.times.startMs <= end))
    if (starting.length > 0) return starting.reduce((x, y) => (better(x, y) ? x : y))
  }
  return list.length === 0 ? undefined : list.reduce((x, y) => (better(x, y) ? x : y))
}

/** Figyelmeztetéses helyek közül előbb a legenyhébb figyelmeztetés, utána a pont (H22). */
export const mildestOf = (request: BookingRequest, list: readonly Evaluation[]): Evaluation | undefined => {
  if (list.length === 0) return undefined
  const least = Math.min(...list.map(warningSeverity))
  return bestOf(request, list.filter((e) => warningSeverity(e) === least))
}

export const sameGroup = (a: BookingRequest, b: BookingRequest): boolean => a.kind === b.kind
/** Ugyanaz az egy növendék (repülés, szimulátor): köztük nincs verseny (HJ-061). */
export const sameStudent = (a: BookingRequest, b: BookingRequest): boolean =>
  a.kind !== 'theory' && b.kind !== 'theory' && a.studentIds.length === 1 && b.studentIds.length === 1 && a.studentIds[0] === b.studentIds[0]
export const instructorOverlap = (a: Times, b: Times): boolean => overlaps(a.startMs, a.endMs, b.startMs, b.endMs)

/**
 * A zsúfolt hét standby döntései (SZB-15, HJ-072) elméletenként, a legutóbbi; csak a repüléssel párosítottak.
 */
export function crowdedStandbys(decisions: readonly Decision[]): Map<string, Extract<Decision, { kind: 'standby' }> & { readonly pairedRequestId: string }> {
  const out = new Map<string, Extract<Decision, { kind: 'standby' }> & { readonly pairedRequestId: string }>()
  for (const d of decisions) {
    if (d.kind === 'standby' && d.crowded && d.pairedRequestId !== undefined) out.set(d.requestId, { ...d, pairedRequestId: d.pairedRequestId })
    // A későbbi elhelyező döntés felülírja.
    else if ((d.kind === 'assign' || d.kind === 'defer') && out.has(d.requestId)) out.delete(d.requestId)
  }
  return out
}

/** A standby elmélet ideje: a párosított repülés kezdetétől, a saját hosszával (SZB-15). */
export const standbyTimes = (theory: BookingRequest, flight: Times, classroomId: string): Times => {
  const total = (theory.durations.briefing + theory.durations.main + theory.durations.debriefing) * MINUTE_MS
  return { startMs: flight.startMs, endMs: flight.startMs + total, flightStartMs: flight.startMs, flightEndMs: flight.startMs + total, resourceId: undefined, classroomId }
}

export const sameTimes = (a: Times, b: Times): boolean =>
  a.startMs === b.startMs && a.endMs === b.endMs && a.flightStartMs === b.flightStartMs && a.flightEndMs === b.flightEndMs && a.resourceId === b.resourceId && a.classroomId === b.classroomId

/**
 * A dilemmák sorrendje (9.3): hatás szerint, de az összefüggők (közös igényt érintők)
 * egymás után jönnek, hogy az oktató egy helyzetet egyben láthasson.
 */
export function orderDilemmas(list: readonly Dilemma[]): Dilemma[] {
  const sorted = [...list].sort((a, b) => b.impact - a.impact || a.id.localeCompare(b.id))
  const result: Dilemma[] = []
  const used = new Set<string>()
  for (const d of sorted) {
    if (used.has(d.id)) continue
    const group = [d]
    used.add(d.id)
    const ids = new Set(d.requestIds)
    for (let grew = true; grew; ) {
      grew = false
      for (const o of sorted) {
        if (used.has(o.id) || !o.requestIds.some((id) => ids.has(id))) continue
        group.push(o)
        used.add(o.id)
        for (const id of o.requestIds) ids.add(id)
        grew = true
      }
    }
    result.push(...group)
  }
  return result
}

export function scarcityOf(alternatives: number): number {
  return Math.min(1, Math.max(0, 1 - alternatives / 5))
}

export function option(id: string, label: string, pros: string[], cons: string[], consequence: string, decision: Decision): DilemmaOption {
  return { id, label, pros, cons, consequence, decision }
}

/**
 * Pro és kontra érvek: a két lehetőség részpontjainak legnagyobb súlyozott eltérései (9.2),
 * pontban kifejezve (a súlyozott eltérés a súlyösszeghez mérve, 0–100 skálán).
 */
export function differences(a: Evaluation, b: Evaluation, criteria: readonly Criterion[], weights: Settings['weights']): { pros: string[]; cons: string[] } {
  const total = criteria.reduce((sum, c) => sum + weights[c], 0) || 1
  const diffs = criteria
    .map((c) => ({ c, d: weights[c] * ((a.subScores[c] ?? 0) - (b.subScores[c] ?? 0)) }))
    .filter((x) => Math.abs(x.d) >= 0.5)
    .sort((x, y) => Math.abs(y.d) - Math.abs(x.d) || x.c.localeCompare(y.c))
  const text = (x: { c: Criterion; d: number }): string => {
    const points = (100 * x.d) / total
    return `${CRITERION_LABELS[x.c]}: ${points > 0 ? 'jobb' : 'rosszabb'} (${points > 0 ? '+' : '−'}${Math.abs(points).toFixed(1).replace('.', ',')} pont)`
  }
  return { pros: diffs.filter((x) => x.d > 0).slice(0, 3).map(text), cons: diffs.filter((x) => x.d < 0).slice(0, 3).map(text) }
}

export function dedupe(warnings: readonly PlanWarning[]): PlanWarning[] {
  const seen = new Set<string>()
  return warnings.filter((w) => {
    const key = `${w.kind}|${w.message}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** Egymást követő feladatoknál a későbbi a korábbi sikerétől függ (7.5). */
export function assumptionsFor(request: BookingRequest, all: readonly Evaluation[]): string[] {
  if (request.kind === 'theory' || !request.lectureId) return []
  const sid = request.studentIds[0]
  const own = all.find((e) => e.request.id === request.id)
  if (!own) return []
  const earlier = all.filter(
    (e) => e.request.id !== request.id && e.request.kind !== 'theory' && e.request.lectureId && e.request.studentIds[0] === sid && e.times.startMs < own.times.startMs,
  )
  return earlier.length > 0 ? ['Feltételezi, hogy a növendék korábbi feladata ezen a héten sikeres lesz.'] : []
}

// ---------- A futás környezetétől függő segédfüggvények ----------

/** A tevékenység szempontjainak súlyösszege. */
export function weightSum(env: PlanEnv, kind: BookingRequest['kind']): number {
  return criteriaFor(kind, env.ctx.replanning).reduce((sum, c) => sum + env.input.settings.weights[c], 0)
}

/** A dilemma-küszöb repülésre értendő; a többi tevékenységé a súlyösszegével arányos (A4, Q10). */
export function thresholdFor(env: PlanEnv, kind: BookingRequest['kind']): number {
  const flightWeights = weightSum(env, 'flight')
  const base = env.input.settings.planning.dilemmaThreshold
  return flightWeights > 0 ? (base * weightSum(env, kind)) / flightWeights : base
}

/** A verseny ajánlásának indoka: az előny pontban, vagy ha kerekítve nincs, ezt mondja ki (HJ-061). */
export function advantageText(env: PlanEnv, adv: number, kind: BookingRequest['kind']): string {
  const points = ((Math.abs(adv) / Math.max(1, weightSum(env, kind))) * 100).toFixed(1)
  return points === '0.0' ? 'a két lehetőség pontra egyforma' : `előny ${points} pont`
}

/** Az igény elsőbbsége (ELS-01): 1 a legfontosabb. */
export function priorityOf(env: PlanEnv, r: BookingRequest): number {
  return requestPriorityOf(env.input.settings, r)
}

export function clock(env: PlanEnv, ms: number): string {
  const p = localParts(ms, env.ctx.tz)
  return `${String(Math.floor(p.minutes / 60)).padStart(2, '0')}:${String(p.minutes % 60).padStart(2, '0')}`
}

export function label(env: PlanEnv, ms: number): string {
  const p = localParts(ms, env.ctx.tz)
  return `${WEEKDAY_LABELS[p.weekday]} ${p.date.slice(5).replace('-', '.')}. ${clock(env, ms)}`
}

/**
 * Egy hely a dilemmák szövegében (HJ-059): a teljes foglalás (briefinggel, debriefinggel), és ha más, a repülés
 * (szimulátornál a gépidő) kezdete is, hogy a térkép időpontjával (a repülés kezdete) összevethető legyen.
 */
export function slotLabel(env: PlanEnv, times: Times, request: BookingRequest): string {
  const range = `${label(env, times.startMs)}–${clock(env, times.endMs)}`
  if (request.kind === 'theory' || times.flightStartMs === times.startMs) return range
  return `${range} (${request.kind === 'simulator' ? 'gépidő' : 'repülés'} ${clock(env, times.flightStartMs)})`
}

export function callSign(env: PlanEnv, resourceId: string): string {
  return env.ctx.snapshot.fleet.find((a) => a.id === resourceId)?.callSign ?? resourceId
}

/**
 * Emberi nyelvű indoklás, miért nem kapott helyet az igény (TRV-16), és a legkevesebb
 * akadállyal járó hely, amelyre az oktató kézzel ráerőltetheti a foglalást.
 */
export function explainNoSlot(
  env: PlanEnv,
  request: BookingRequest,
): { text: string; closest?: { times: Times; codes: readonly HardCode[]; details: readonly string[] }; blockers?: ReadonlyArray<{ code: HardCode; count: number }>; closestText?: string } {
  const d = env.ctx.slots.diagnoseNoSlot(request)
  if (d.kind === 'noResource') {
    if (request.kind === 'theory') return { text: `Nincs olyan terem, amelybe ${theoryHeadcount(request)} fő (a növendékek és az oktató) befér.` }
    if (request.kind === 'simulator') return { text: 'Nincs aktív szimulátor a flottában.' }
    return { text: 'A növendékhez nincs engedélyezett aktív repülőgép (Beállítások → Növendékek).' }
  }
  const total = request.durations.briefing + request.durations.main + request.durations.debriefing
  if (d.kind === 'noTime') {
    return { text: `A héten egyik napon sem fér be a ${total} perces foglalás (briefing + fő rész + debriefing) a nyitvatartás és a munkaidő metszetébe, vagy a hét már elmúlt.` }
  }
  if (d.checked === 0) return { text: 'A héten nem helyezhető el.' }
  const parts = d.counts.map(([code, n]) => `${HARD_CODE_LABELS[code]} (${n}×)`)
  const blockers = d.counts.map(([code, count]) => ({ code, count }))
  let text = `${d.checked} lehetséges időpontot vizsgált meg${request.kind === 'theory' ? ' teremmel' : ' géppel'} együtt, egyik sem szabad. Akadályok: ${parts.join('; ')}.`
  let closestText: string | undefined
  if (d.closest) {
    const where = d.closest.times.resourceId ? `, ${callSign(env, d.closest.times.resourceId)}` : ''
    closestText = `Legközelebb ez állt: ${slotLabel(env, d.closest.times, request)}${where} – itt csak ez akadályozott: ${d.closest.details.join('; ')}.`
    text += ` ${closestText}`
  }
  return { text, blockers, ...(d.closest ? { closest: d.closest } : {}), ...(closestText ? { closestText } : {}) }
}

/** A fix foglalás ideje; repülésnél a motorpróbával, ha a gép aznap még nem repül (H11). */
export function fixedSpan(env: PlanEnv, r: BookingRequest): [number, number] {
  const { ctx } = env
  const s = r.timing?.kind === 'fixed' ? toMs(r.timing.start) : Number.NaN
  let dur = r.durations.briefing + r.durations.main + r.durations.debriefing
  if (r.kind === 'flight') {
    const flightStart = s + r.durations.briefing * MINUTE_MS
    const runUps = ctx.catalog.resourcesFor(r).map((x) => (x.resourceId && ctx.occupancy.isFirstFlightOfDay(x.resourceId, flightStart, r.id) ? ctx.catalog.resource(x.resourceId).engineRunUpMinutes : 0))
    if (runUps.length > 0) dur += Math.min(...runUps)
  }
  return [s, s + dur * MINUTE_MS]
}

/**
 * A csapat tagjait egyszerre teszi a helyükre a kontextusban, majd együtt értékeli újra: így a limitekben a
 * csapattársak repülése is benne van (KBR-07).
 */
export function placeTeam(env: PlanEnv, team: ActiveTeam, layout: TeamLayout): { evaluations: Evaluation[]; planClash: boolean; hard: boolean; approval: boolean } {
  const { ctx } = env
  for (const m of team.members) ctx.occupancy.place({ request: m, times: layout.times.get(m.id)!, standby: false })
  const evaluations = team.members.map((m) => ctx.reevaluate(m.id)!)
  return {
    evaluations,
    planClash: evaluations.some((e) => e.planClash),
    hard: evaluations.some((e) => e.hardViolations.length > 0),
    approval: evaluations.some((e) => e.needsApproval),
  }
}

export function unplaceTeam(env: PlanEnv, team: ActiveTeam): void {
  for (const m of team.members) env.ctx.occupancy.unplace(m.id)
}

/**
 * Az elhelyezés végleges kiértékelése: ahol a motorpróba-igazítás miatt az ideje eltér a kiértékelttől, újra;
 * a kézi döntéseké mindig a végleges terv mellett (a motorpróbájuk közben dőlt el).
 */
export function finalEvaluation(env: PlanEnv, id: string, p: Placed): Evaluation {
  const times = env.ctx.occupancy.timesOf(id)
  if (!times || (p.decidedBy === 'engine' && sameTimes(times, p.evaluation.times))) return p.evaluation
  return env.ctx.reevaluate(id) ?? p.evaluation
}
