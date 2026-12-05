import type { PlanEnv } from './env'
import type { PlanState } from './state'

/**
 * A tervezési futás invariánsai (refaktor-terv 3.4). A program maga nem ellenőrzi őket; a tesztek és a
 * Foglalástervező DEV árnyékszála kapcsolja be a figyelést (`observeInvariants`), és a `planOnce` minden
 * szakasz után szól, ha valamelyik sérül. A figyelő nélkül a futás ugyanaz, mint előtte.
 *
 * - Egy igény legfeljebb egy helyen van: elhelyezett, zárolt, FlightLoggerben rögzített, halasztott vagy el nem
 *   helyezett; a futás végén pontosan egy helyen.
 * - A helyeken csak a bemenet igényei szerepelnek.
 * - A `recordedIds` pontosan a zárolt és a FlightLoggerben rögzített igények halmaza.
 * - Az elhelyezett igények és a tervezési kontextus elhelyezései egyeznek: minden elhelyezett igény pontosan egyszer
 *   van a kontextusban (a standby elmélet standbyként, HJ-072), kivéve a vállalt figyelmeztetéses döntést, amíg csak le
 *   van foglalva (3b).
 * - A lépésnapló (3.6) visszajátszva pontosan a jelenlegi helyeket adja: minden helyváltozás benne van.
 */

/** A futás szakaszai, amelyek után az ellenőrzés fut; a `final` a javaslatok után, az eredmény előtt. */
export type PlanStage = 'recorded' | 'decisions' | 'teamDecisions' | 'fixedTimes' | 'tiers' | 'acceptedLater' | 'standby' | 'final'

/** Az igény helye a futásban. */
export type RequestPlace = 'placed' | 'locked' | 'inFlightLogger' | 'deferred' | 'unplaced'

export type InvariantRule =
  /** Az igény egyszerre több helyen (vagy ugyanott kétszer) van. */
  | 'twoPlaces'
  /** A futás végén az igénynek nincs helye. */
  | 'noPlace'
  /** A helyen olyan igény van, amely nincs a bemenetben. */
  | 'unknownRequest'
  /** A `recordedIds` és a zárolt meg a FlightLoggerben rögzített igények eltérnek. */
  | 'recordedMismatch'
  /** Az elhelyezett igény és a kontextus elhelyezése eltér. */
  | 'contextMismatch'
  /** A lépésnapló visszajátszva más helyet ad, mint az állapot (egy helyváltozás kimaradt belőle). */
  | 'traceMismatch'

export interface InvariantViolation {
  readonly rule: InvariantRule
  readonly requestId: string
  /** Az igény helyei (a `twoPlaces`, a `contextMismatch` és a `traceMismatch` magyarázatához). */
  readonly places: readonly RequestPlace[]
}

/** Az igények helyei a futás állapotából, igényenként a megtalálás sorrendjében. */
function placesOf(state: PlanState): Map<string, RequestPlace[]> {
  const out = new Map<string, RequestPlace[]>()
  const add = (id: string, place: RequestPlace): void => {
    const list = out.get(id)
    if (list) list.push(place)
    else out.set(id, [place])
  }
  for (const [id, p] of state.placed) add(id, p.recorded ? 'locked' : 'placed')
  for (const r of state.recordedInFlightLogger) add(r.requestId, 'inFlightLogger')
  for (const id of state.deferred) add(id, 'deferred')
  for (const u of state.unplaced) add(u.requestId, 'unplaced')
  return out
}

/** Az igények helyei a lépésnapló visszajátszásával (3.6), a helyek műveleteinek szabályai szerint. */
function placesFromTrace(state: PlanState): Map<string, RequestPlace[]> {
  const out = new Map<string, RequestPlace[]>()
  for (const t of state.trace) {
    const list = out.get(t.requestId) ?? []
    out.set(t.requestId, list)
    // Az elhelyezettek egy azonosítónként egyszer szereplő gyűjtemény: az újabb elhelyezés felülírja a korábbit.
    const at = list.findIndex((p) => p === 'placed' || p === 'locked')
    const setPlaced = (place: 'placed' | 'locked'): void => {
      if (at >= 0) list.splice(at, 1, place)
      else list.push(place)
    }
    switch (t.event) {
      case 'placed':
      case 'team':
      case 'held':
        setPlaced('placed')
        break
      case 'locked':
        setPlaced('locked')
        break
      case 'moved':
        if (at < 0) list.push('placed')
        break
      case 'withdrawn':
        if (at >= 0) list.splice(at, 1)
        break
      case 'deferred':
        if (!list.includes('deferred')) list.push('deferred')
        break
      case 'inFlightLogger':
        list.push('inFlightLogger')
        break
      case 'unplaced':
        list.push('unplaced')
        break
      case 'retried': {
        const u = list.indexOf('unplaced')
        if (u >= 0) list.splice(u, 1)
        break
      }
    }
  }
  return out
}

/** Az invariánsok sértései a futás jelenlegi állapotában; `final`: a futás végén (minden igénynek helye van). */
export function invariantViolations(env: PlanEnv, state: PlanState, final: boolean): InvariantViolation[] {
  const violations: InvariantViolation[] = []
  const places = placesOf(state)
  for (const [requestId, list] of places) {
    if (!env.byId.has(requestId)) violations.push({ rule: 'unknownRequest', requestId, places: list })
    if (list.length > 1) violations.push({ rule: 'twoPlaces', requestId, places: list })
  }
  if (final) for (const r of env.requests) if (!places.has(r.id)) violations.push({ rule: 'noPlace', requestId: r.id, places: [] })

  const recorded = new Set([...places].filter(([, list]) => list.includes('locked') || list.includes('inFlightLogger')).map(([id]) => id))
  for (const id of new Set([...state.recordedIds, ...recorded])) {
    if (state.recordedIds.has(id) !== recorded.has(id)) violations.push({ rule: 'recordedMismatch', requestId: id, places: places.get(id) ?? [] })
  }

  const inContext = new Map<string, { count: number; standby: boolean }>()
  for (const p of env.ctx.occupancy.placements) inContext.set(p.request.id, { count: (inContext.get(p.request.id)?.count ?? 0) + 1, standby: p.standby })
  const held = new Set(state.acceptedLater.map((x) => x.request.id))
  for (const id of new Set([...state.placed.keys(), ...inContext.keys()])) {
    const c = inContext.get(id)
    const p = state.placed.get(id)
    const ok = p ? (c?.count === 1 && c.standby === p.standby) || (!c && held.has(id)) : false
    if (!ok) violations.push({ rule: 'contextMismatch', requestId: id, places: places.get(id) ?? [] })
  }

  const replayed = placesFromTrace(state)
  const key = (list: readonly RequestPlace[] | undefined): string => [...(list ?? [])].sort().join(',')
  for (const id of new Set([...places.keys(), ...replayed.keys()])) {
    if (key(places.get(id)) !== key(replayed.get(id))) violations.push({ rule: 'traceMismatch', requestId: id, places: places.get(id) ?? [] })
  }
  return violations
}

/** A sértés rövid leírása: csak az igény azonosítója és a helyek, név vagy komment nem. */
export function describeViolation(stage: PlanStage, v: InvariantViolation): string {
  const where = v.places.length > 0 ? ` (${v.places.join(', ')})` : ''
  return `${stage}: ${v.rule} ${v.requestId}${where}`
}

export type InvariantObserver = (stage: PlanStage, violations: readonly InvariantViolation[]) => void

let observer: InvariantObserver | undefined

/**
 * A figyelő be- és kikapcsolása (a tesztek és a DEV árnyékszála); `undefined`: nincs ellenőrzés. Az előző figyelőt
 * adja vissza, hogy a hívó visszaállíthassa.
 */
export function observeInvariants(next: InvariantObserver | undefined): InvariantObserver | undefined {
  const previous = observer
  observer = next
  return previous
}

/** A szakasz utáni ellenőrzés: csak figyelő mellett fut, és csak sértésnél szól. */
export function checkStage(stage: PlanStage, env: PlanEnv, state: PlanState): void {
  if (!observer) return
  const violations = invariantViolations(env, state, stage === 'final')
  if (violations.length > 0) observer(stage, violations)
}
