import type { BookingRequest } from '../../../model/planning'
import { MINUTE_MS, toMs } from '../../../time/zoned'
import type { Evaluation, Times } from '../../context'
import type { PlanEnv } from '../env'
import { alternativesCount, bestOf, instructorOverlap, keepFor, scarcityOf, warningSeverity } from '../helpers'
import { clearUnplaced, commit, movePlaced, type PlanState } from '../state'
import { evaluateAll } from './greedy'

/** Egy helyért legfeljebb ennyi igény tehető át. */
const MAX_MOVED = 2
/** Elakadt igényenként ennyi hely próbálható ki. */
const MAX_TRIALS = 40
/** Rétegenként összesen ennyi próba: a keresés ideje túlzsúfolt héten is korlátos (óra nélkül, a futás determinisztikus). */
const MAX_TIER_TRIALS = 160
/** Ennyi sikeres elrendezés közül választja a legjobbat. */
const MAX_HITS = 3
/** Ennél közelebbi kezdés (bármelyik géppel) nem új próba, ha ugyanazokat kellene áttenni hozzá. */
const NEAR_MS = 15 * MINUTE_MS

/** Egy igény a javasolt új helyén. */
interface Move {
  readonly id: string
  readonly to: Evaluation
}

/** Egy működő elrendezés: az elakadt igény helye és a hozzá áttett igényeké. `gain`: a pontok változásának összege. */
interface Arrangement {
  readonly own: Evaluation
  readonly moves: readonly Move[]
  readonly gain: number
}

/**
 * Átrendezés a kettős foglalás előtt (SZB-04, 7.1, HJ-087). Amikor egy igénynek nem maradt tiszta helye, a motor megnézi,
 * felszabadítható-e neki egy a saját, korábban elhelyezett igényei áttételével; a figyelmeztetéses és a „nincs hely”
 * dilemma csak akkor marad, ha nem. A korlátok:
 * - csak a réteg igényeit (`members`) mozgatja (ELS-02), és közülük is csak azt, amelynek a helyéről a motor maga
 *   döntött: a döntéssel elhelyezett, a rögzített, az importba kiküldött, a fix időpontú, a csapattag, a standby és a
 *   nyitott dilemma ideiglenes helyén álló igény a helyén marad;
 * - senki nem szorul ki: minden áttett igény tiszta helyet kap, a preferált időablakából nem kerül ki (TRV-02), és
 *   repülhető időből nem repülhetőbe nem kerül, és más kedvéért nem tehető át újabb;
 * - a terv többi foglalása sem romlik (motorpróba, limitek, gépóra-keret, feladatsorrend).
 */
export function makeRoom(env: PlanEnv, state: PlanState, members: ReadonlySet<string>): void {
  const { placed, deferred, dilemmas } = state
  const budget = { trials: MAX_TIER_TRIALS }
  for (const d of [...dilemmas]) {
    if (d.type !== 'noSlot' && d.type !== 'warningSlot') continue
    const id = d.requestIds[0]!
    if (!members.has(id) || placed.has(id) || deferred.has(id)) continue
    const found = findArrangement(env, state, env.byId.get(id)!, movableIds(env, state, members), budget)
    if (!found) continue
    applyArrangement(env, state, found)
    dilemmas.splice(dilemmas.indexOf(d), 1)
    clearUnplaced(state, id)
  }
}

/**
 * A réteg szabadon áttehető igényei, azonosító szerint. A döntéssel elhelyezett, a rögzített és a csapattag igény eleve
 * nincs a `members` között; a fix időpontúnak csak egy kezdése van, ezért másnak nem tud helyet adni.
 */
function movableIds(env: PlanEnv, state: PlanState, members: ReadonlySet<string>): string[] {
  const exported = new Set((env.input.exported ?? []).map((x) => x.requestId))
  return [...state.placed]
    .filter(([id, p]) => members.has(id) && p.decidedBy === 'engine' && !p.dilemmaId && !p.standby && !exported.has(id))
    .map(([id]) => id)
    .sort()
}

/**
 * Elrendezés, amelyben az elakadt igénynek is van tiszta helye: az áttehetők nélkül tiszta helyeit pont szerint sorra
 * veszi, kiteszi azokat, akik ott vannak, és megnézi, kapnak-e másik helyet. A legkevesebb áttétellel járó nyer, azon
 * belül a jobb pontú. A kontextus a végén ugyanaz, mint az elején. `budget`: a réteg hátralévő próbái.
 */
function findArrangement(env: PlanEnv, state: PlanState, request: BookingRequest, movable: readonly string[], budget: { trials: number }): Arrangement | undefined {
  const { ctx } = env
  const { occupancy } = ctx
  const before = issuesOf(env)
  const original = new Map(movable.map((id) => [id, occupancy.timesOf(id)!]))
  const restore = (ids: readonly string[]): void => ids.forEach((id) => put(env, id, original.get(id)!))
  // Nem repülhető időbe a motor nem tesz át repülést más kedvéért sem.
  const usable = (e: Evaluation): boolean => !e.needsApproval && (request.kind !== 'flight' || e.weatherRaw > 0)

  for (const id of movable) occupancy.unplace(id)
  const slots = cleanSlots(env, state, request).filter(usable).sort(byScore)
  restore(movable)

  const tried: Array<{ readonly flightStartMs: number; readonly out: string }> = []
  let best: Arrangement | undefined
  let hits = 0
  for (const { times } of slots) {
    if (hits >= MAX_HITS || tried.length >= MAX_TRIALS || budget.trials <= 0) break
    const out = movable.filter((id) => instructorOverlap(original.get(id)!, times))
    if (out.length > MAX_MOVED) continue
    const key = out.join('|')
    if (tried.some((t) => t.out === key && Math.abs(t.flightStartMs - times.flightStartMs) < NEAR_MS)) continue
    tried.push({ flightStartMs: times.flightStartMs, out: key })
    budget.trials--

    for (const id of out) occupancy.unplace(id)
    // A motorpróba a többiek nélkül számolt helyhez képest változhat, ezért a hely újra.
    const own = ctx.candidates.evaluate(request, ctx.timesAt(request, times.flightStartMs, times.resourceId, times.classroomId))
    if (own && usable(own)) {
      put(env, request.id, own.times)
      const moves = resettle(env, state, out)
      if (moves) {
        if (nothingWorse(env, before)) {
          const gain = own.weighted.score + moves.reduce((sum, m) => sum + m.to.weighted.score - state.placed.get(m.id)!.evaluation.weighted.score, 0)
          if (!best || moves.length < best.moves.length || (moves.length === best.moves.length && gain > best.gain)) best = { own, moves, gain }
          hits++
        }
        for (const m of moves) occupancy.unplace(m.id)
      }
      occupancy.unplace(request.id)
    }
    restore(out)
  }
  return best
}

/**
 * A kitett igények új helye, a legnehezebben elhelyezhetővel kezdve. Sikernél az igények az új helyükön maradnak; ha
 * egynek nincs tiszta helye, egyik sem kerül vissza, és az eredmény `undefined`.
 */
function resettle(env: PlanEnv, state: PlanState, out: readonly string[]): Move[] | undefined {
  const moves: Move[] = []
  const waiting = new Set(out)
  while (waiting.size > 0) {
    let hardest: { readonly id: string; readonly clean: readonly Evaluation[] } | undefined
    for (const id of waiting) {
      const clean = cleanSlots(env, state, env.byId.get(id)!).filter((e) => keepsQuality(state, id, e))
      if (!hardest || clean.length < hardest.clean.length) hardest = { id, clean }
      // Akinek nincs helye, az eldönti a próbát: a többit felesleges kiszámolni.
      if (clean.length === 0) break
    }
    const { id, clean } = hardest!
    const to = bestOf(env.byId.get(id)!, clean)
    if (!to) {
      for (const m of moves) env.ctx.occupancy.unplace(m.id)
      return undefined
    }
    put(env, id, to.times)
    moves.push({ id, to })
    waiting.delete(id)
  }
  return moves
}

/** Az elrendezés véglegesítése: az áttettek az új helyükre, az elakadt igény a felszabadult helyre kerül. */
function applyArrangement(env: PlanEnv, state: PlanState, found: Arrangement): void {
  for (const m of found.moves) env.ctx.occupancy.unplace(m.id)
  commit(env, state, found.own, 'engine', false)
  for (const m of found.moves) {
    put(env, m.id, m.to.times)
    movePlaced(state, m.id, { ...state.placed.get(m.id)!, evaluation: m.to })
  }
}

const put = (env: PlanEnv, id: string, times: Times): void => {
  const request = env.byId.get(id)!
  env.ctx.occupancy.place({ request, times, standby: false, keep: keepFor(request, 'engine') })
}

/** Az igény tiszta helyei, a szűkösség pontjával (mint a mohó körben). */
function cleanSlots(env: PlanEnv, state: PlanState, request: BookingRequest): Evaluation[] {
  const clean = evaluateAll(env, state, request).filter((e) => !e.needsApproval)
  const scarcity = scarcityOf(alternativesCount(clean))
  for (const e of clean) env.ctx.evaluator.setScarcity(e, scarcity)
  return clean
}

const byScore = (a: Evaluation, b: Evaluation): number =>
  b.weighted.score - a.weighted.score || a.times.startMs - b.times.startMs || (a.times.resourceId ?? a.times.classroomId ?? '').localeCompare(b.times.resourceId ?? b.times.classroomId ?? '')

/** Az áttett igény nem kerülhet ki a preferált időablakából (TRV-02), és repülhető időből nem repülhetőbe. */
function keepsQuality(state: PlanState, id: string, to: Evaluation): boolean {
  const { request, times, weatherRaw } = state.placed.get(id)!.evaluation
  if (request.kind === 'flight' && to.weatherRaw <= 0 && weatherRaw > 0) return false
  if (request.timing?.kind !== 'preferred') return true
  const { windows } = request.timing
  const inside = (t: Times): boolean => windows.some((w) => t.startMs >= toMs(w.start) && t.startMs <= toMs(w.end))
  return !inside(times) || inside(to.times)
}

/** A tervben lévő foglalások gondjai: a kizáró sértések száma és a jóváhagyást kérő figyelmeztetések súlya. */
function issuesOf(env: PlanEnv): Map<string, { readonly hard: number; readonly warning: number }> {
  const ids = env.ctx.occupancy.placements.filter((p) => !p.standby).map((p) => p.request.id)
  return new Map(
    ids.flatMap((id) => {
      const e = env.ctx.reevaluate(id)
      return e ? [[id, { hard: e.hardViolations.length, warning: warningSeverity(e) }] as const] : []
    }),
  )
}

/** Egyik foglalásnak sincs több gondja, mint az átrendezés előtt; az új helyen lévő igénynek semmi. */
function nothingWorse(env: PlanEnv, before: ReadonlyMap<string, { readonly hard: number; readonly warning: number }>): boolean {
  for (const [id, now] of issuesOf(env)) {
    const was = before.get(id)
    if (now.hard > (was?.hard ?? 0) || now.warning > (was?.warning ?? 0)) return false
  }
  return true
}
