import type { BookingRequest, PlanWarning } from '../../model/planning'
import { localParts } from '../../time/zoned'
import type { WeekCalendar } from './calendar'
import type { Evaluator } from './evaluate'
import type { LimitBook } from './limits'
import type { Occupancy } from './occupancy'
import type { Evaluation, Times } from './types'

/**
 * A jelöltek gyorsítótára (H04, refaktor-terv 4.9b).
 * A mohó kör minden elhelyezés után minden hátralévő igény minden jelöltjét újra megnézi.
 * Egy elhelyezés csak az azonos napra, gépre (teremre) vagy növendékre eső jelölteket
 * érinti; a többi eredménye megtartható. A limitek több napra nyúlnak, ezért azokat minden
 * körben frissen számoljuk. A változásokat a foglaltság verziószámai jelzik.
 */
export class CandidateCache {
  readonly #calendar: WeekCalendar
  readonly #limits: LimitBook
  readonly #occupancy: Occupancy
  readonly #evaluator: Evaluator
  /** Limit-figyelmeztetések igényenként és időpontonként; a limitek változásakor ürül. */
  readonly #limitCache = new Map<string, { warnings: PlanWarning[]; exceeded: boolean }>()
  #limitCacheVersion = -1
  /** Igényenként, géppenként (teremenként), a repülés kezdete szerint. */
  readonly #candidateCache = new Map<string, Map<string, Map<number, { readonly dv: number; readonly pv: number; readonly sv: number; readonly startMs: number; readonly endMs: number; readonly base: Evaluation | undefined; lv: number; full: Evaluation | undefined }>>>()

  constructor(calendar: WeekCalendar, limits: LimitBook, occupancy: Occupancy, evaluator: Evaluator) {
    this.#calendar = calendar
    this.#limits = limits
    this.#occupancy = occupancy
    this.#evaluator = evaluator
  }

  /** A jelöltek eredményeinek ürítése (csapatok, standby párok vagy feladatsor megadása után). */
  clear(): void {
    this.#candidateCache.clear()
  }

  /**
   * Jelölt kiértékelése `normal` módban, gyorsítótárral. Ugyanazt adja, mint az
   * `evaluate(…, 'normal')`, csak a változatlan jelölteket nem számolja újra.
   */
  evaluate(request: BookingRequest, times: Times): Evaluation | undefined {
    let byPlace = this.#candidateCache.get(request.id)
    if (!byPlace) this.#candidateCache.set(request.id, (byPlace = new Map()))
    const placeKey = times.resourceId ?? times.classroomId ?? ''
    let byStart = byPlace.get(placeKey)
    if (!byStart) byPlace.set(placeKey, (byStart = new Map()))
    const v = this.#occupancy.versions
    const dv = v.date.get(localParts(times.startMs, this.#calendar.tz).date) ?? 0
    const pv = (times.resourceId ? (v.place.get(times.resourceId) ?? 0) : 0) + (times.classroomId ? (v.place.get(times.classroomId) ?? 0) : 0)
    let sv = 0
    for (const id of request.studentIds) sv += v.student.get(id) ?? 0
    let hit = byStart.get(times.flightStartMs)
    if (!hit || hit.dv !== dv || hit.pv !== pv || hit.sv !== sv || hit.startMs !== times.startMs || hit.endMs !== times.endMs) {
      hit = { dv, pv, sv, startMs: times.startMs, endMs: times.endMs, base: this.#evaluator.evaluate(request, times, 'normal', {}, false), lv: -1, full: undefined }
      byStart.set(times.flightStartMs, hit)
    }
    if (!hit.base) return undefined
    if (hit.lv !== this.#occupancy.limitsVersion) {
      // A limit csak az időponttól függ, a géptől nem: az azonos idejű jelöltek osztoznak rajta.
      if (this.#limitCacheVersion !== this.#occupancy.limitsVersion) {
        this.#limitCache.clear()
        this.#limitCacheVersion = this.#occupancy.limitsVersion
      }
      const limitKey = `${request.id}|${times.startMs}|${times.endMs}|${times.flightStartMs}|${times.flightEndMs}`
      let limits = this.#limitCache.get(limitKey)
      if (!limits) this.#limitCache.set(limitKey, (limits = this.#limits.warnings(request, times)))
      const base = hit.base
      hit.full = limits.warnings.length === 0 ? base : { ...base, subScores: { ...base.subScores }, warnings: [...base.warnings, ...limits.warnings], needsApproval: base.needsApproval || limits.exceeded }
      hit.lv = this.#occupancy.limitsVersion
    }
    return hit.full
  }
}
