import type { BookingRequest, HardCode } from '../../model/planning'
import { addDays, localToMs, MINUTE_MS } from '../../time/zoned'
import type { WeekCalendar } from './calendar'
import type { Catalog } from './catalog'
import type { Evaluator } from './evaluate'
import type { ExistingBookings } from './existing'
import { severityOf } from './hardCodes'
import type { Occupancy } from './occupancy'
import type { Evaluation, Interval, Times } from './types'

/** Időpontok egy kezdő (repülési vagy órakezdési) időpontból: a kontextus `timesAt` művelete. */
export type TimesAt = (request: BookingRequest, anchorMs: number, resourceId: string | undefined, classroomId: string | undefined) => Times

/** A helykeresés bemenetei: a kontextus részei és az időpontok számítása. */
export interface SlotSearchParts {
  readonly calendar: WeekCalendar
  readonly catalog: Catalog
  readonly existing: ExistingBookings
  readonly occupancy: Occupancy
  readonly evaluator: Evaluator
  readonly timesAt: TimesAt
}

/**
 * Helykeresés (refaktor-terv 4.9b): a résekhez igazított kezdőidők a rácson kívül, és a „miért nincs hely”
 * (TRV-16) diagnózis.
 */
export class SlotSearch {
  readonly #calendar: WeekCalendar
  readonly #catalog: Catalog
  readonly #existing: ExistingBookings
  readonly #occupancy: Occupancy
  readonly #evaluator: Evaluator
  readonly #timesAt: TimesAt

  constructor(parts: SlotSearchParts) {
    this.#calendar = parts.calendar
    this.#catalog = parts.catalog
    this.#existing = parts.existing
    this.#occupancy = parts.occupancy
    this.#evaluator = parts.evaluator
    this.#timesAt = parts.timesAt
  }

  /**
   * Résekhez igazított kezdőidők a rácson kívül (5 percre kerekítve). A gép csak a repülés
   * idejére és a fordulóidőre foglalt, ezért egy szűk lyukba úgy fér be a repülés, ha
   * közvetlenül egy gépfoglalás után kezdődik, vagy épp a következő előtt ér véget; az oktató
   * és a növendék foglalásainál ugyanez a briefinggel és a debriefinggel számolva.
   */
  gapAnchorsFor(request: BookingRequest, resourceId: string): number[] {
    if (request.kind === 'theory' || request.timing?.kind === 'fixed') return []
    const d = request.durations
    const step = 5 * MINUTE_MS
    const up = (ms: number): number => Math.ceil(ms / step) * step
    const down = (ms: number): number => Math.floor(ms / step) * step
    const weekStart = localToMs(this.#calendar.weekDays[0]!, 0, this.#calendar.tz)
    const weekEnd = localToMs(addDays(this.#calendar.horizonEnd, 1), 0, this.#calendar.tz)
    const intervals = (key: string): Interval[] => [...(this.#existing.intervals.get(key) ?? []), ...(this.#occupancy.intervals.get(key) ?? [])]
    const result = new Set<number>()
    // A nap első jelöltje a nyitás + briefing + motorpróba (A5): a rács nélkül akár 25
    // perccel később indulna a nap első repülése.
    if (request.kind === 'flight') {
      const runUp = this.#catalog.resource(resourceId).engineRunUpMinutes
      for (const date of this.#calendar.weekDays) {
        const w = date >= this.#calendar.today ? this.#calendar.windowFor(date) : undefined
        if (!w) continue
        const m = Math.ceil((w.start + d.briefing + runUp) / 5) * 5
        if (m + d.main + d.debriefing <= w.end) result.add(localToMs(date, m, this.#calendar.tz))
      }
    }
    const turnaround = this.#catalog.resource(resourceId).turnaroundMinutes * MINUTE_MS
    for (const iv of intervals(`res:${resourceId}`)) {
      result.add(up(iv.end))
      result.add(down(iv.start - turnaround - d.main * MINUTE_MS))
    }
    for (const key of ['instr', ...request.studentIds.map((id) => `stu:${id}`)]) {
      for (const iv of intervals(key)) {
        result.add(up(iv.end + d.briefing * MINUTE_MS))
        result.add(down(iv.start - (d.main + d.debriefing) * MINUTE_MS))
      }
    }
    return [...result]
      .filter((ms) => ms - d.briefing * MINUTE_MS >= Math.max(this.#calendar.nowMs, weekStart) && ms < weekEnd)
      .sort((a, b) => a - b)
  }

  /**
   * Miért nincs hely (TRV-16): minden jelöltet kiértékel a kizáró feltételek gyűjtésével,
   * és megszámolja, melyik feltétel hányszor zárta ki a helyet. A legkevesebb akadállyal
   * járó jelöltet is visszaadja, mert az mutatja meg, mi hiányzik a legkevésbé.
   */
  diagnoseNoSlot(request: BookingRequest):
    | { readonly kind: 'noResource' }
    | { readonly kind: 'noTime' }
    | { readonly kind: 'blocked'; readonly checked: number; readonly counts: ReadonlyArray<readonly [HardCode, number]>; readonly closest?: { readonly times: Times; readonly codes: readonly HardCode[]; readonly details: readonly string[] } } {
    const resources = this.#catalog.resourcesFor(request)
    if (resources.length === 0) return { kind: 'noResource' }
    const base = this.#calendar.anchorsFor(request)
    if (base.length === 0) return { kind: 'noTime' }
    const counts = new Map<HardCode, number>()
    let checked = 0
    let closest: { times: Times; codes: readonly HardCode[]; details: readonly string[] } | undefined
    const consider = (times: Times, e: Evaluation): void => {
      const codes = e.hardCodes
      if (codes.length === 0 || codes.includes('past')) return
      const better = !closest || severityOf(codes) < severityOf(closest.codes) || (severityOf(codes) === severityOf(closest.codes) && codes.length < closest.codes.length)
      if (better) closest = { times, codes, details: [...new Set(e.hardViolations)] }
    }
    // Éjszakai feladatnál a szürkület vége a munkaidőn kívül is jelölt a kényszerítéshez:
    // inkább túlóra, mint éjszakai feladat nappal.
    const duskAnchors: number[] = []
    if (request.kind === 'flight' && !request.daylightOnly && request.timing?.kind !== 'fixed') {
      for (const date of this.#calendar.weekDays) {
        const dusk = date >= this.#calendar.today ? this.#calendar.twilight(date).dusk : undefined
        if (dusk === undefined) continue
        const anchor = Math.ceil(dusk / (5 * MINUTE_MS)) * 5 * MINUTE_MS
        if (anchor - request.durations.briefing * MINUTE_MS >= this.#calendar.nowMs) duskAnchors.push(anchor)
      }
    }
    for (const r of resources) {
      const anchors = r.resourceId ? [...new Set([...base, ...this.gapAnchorsFor(request, r.resourceId)])].sort((a, b) => a - b) : base
      for (const anchor of anchors) {
        const times = this.#timesAt(request, anchor, r.resourceId, r.classroomId)
        const e = this.#evaluator.evaluate(request, times, 'forced', {}, true)
        if (!e) continue
        checked++
        for (const c of e.hardCodes) counts.set(c, (counts.get(c) ?? 0) + 1)
        consider(times, e)
      }
      for (const anchor of duskAnchors) {
        if (anchors.includes(anchor)) continue
        const times = this.#timesAt(request, anchor, r.resourceId, r.classroomId)
        const e = this.#evaluator.evaluate(request, times, 'forced', {}, true)
        if (e) consider(times, e)
      }
    }
    const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    return { kind: 'blocked', checked, counts: sorted, ...(closest ? { closest } : {}) }
  }
}
