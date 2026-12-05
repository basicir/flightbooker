import { workWindowOn } from '../../config/operations'
import type { Settings } from '../../config/schema'
import type { BookingRequest } from '../../model/planning'
import type { Snapshot } from '../../model/snapshot'
import type { LocalDate } from '../../model/time'
import { localTimeToMinutes, WEEKDAY_LABELS } from '../../model/time'
import { civilTwilight, sunEvents } from '../../time/solar'
import { addDays, localParts, localToMs, MINUTE_MS, overlaps, toMs, weekdayIndex } from '../../time/zoned'
import { shortDate } from './format'
import type { PlanOptions } from './types'

/**
 * A tervezett hét naptára (refaktor-terv 4.2): időzóna, a tervezés pillanata, a hét napjai és a jelöltek rácsa, az
 * időszövegek, a munkaidő-ablak, a tiltott időszakok, a napkelte–napnyugta és a polgári szürkület. A foglalásoktól
 * független; a gyorsítótárai csak a pillanatképből és a beállításokból számolt értékeket tartják.
 */
export class WeekCalendar {
  readonly tz: string
  readonly nowMs: number
  readonly today: LocalDate
  readonly weekDays: readonly LocalDate[]
  readonly horizonEnd: LocalDate
  readonly stepMinutes: number
  readonly #snapshot: Snapshot
  readonly #settings: Settings

  constructor(snapshot: Snapshot, settings: Settings, options: PlanOptions = {}) {
    this.#snapshot = snapshot
    this.#settings = settings
    this.tz = snapshot.timezone
    this.nowMs = Math.max(toMs(snapshot.generatedAt), options.now ? toMs(options.now) : Number.NEGATIVE_INFINITY)
    this.today = localParts(this.nowMs, this.tz).date
    this.weekDays = Array.from({ length: 7 }, (_, i) => addDays(snapshot.weekStart, i))
    this.horizonEnd = this.weekDays[6]!
    this.stepMinutes = options.stepMinutes ?? 30
  }

  timeText(ms: number): string {
    const p = localParts(ms, this.tz)
    return `${shortDate(p.date)} ${String(Math.floor(p.minutes / 60)).padStart(2, '0')}:${String(p.minutes % 60).padStart(2, '0')}`
  }

  /** Rövid időpont az indokláshoz: „csütörtök 10:45”. */
  shortLabel(ms: number): string {
    const p = localParts(ms, this.tz)
    return `${WEEKDAY_LABELS[p.weekday]} ${String(Math.floor(p.minutes / 60)).padStart(2, '0')}:${String(p.minutes % 60).padStart(2, '0')}`
  }

  /** Az operációs idő és a munkaidő-ablak metszete a napon (ERF-09, SZB-13), percben. */
  windowFor(date: LocalDate): { start: number; end: number } | undefined {
    return workWindowOn(this.#settings, date)
  }

  /** Tiltott időszak (SZB-14, K35): a motor soha nem használja. */
  blockedPeriodHit(startMs: number, endMs: number): string | undefined {
    for (const p of this.#settings.instructor.blockedPeriods) {
      if (p.kind === 'once') {
        if (overlaps(startMs, endMs, toMs(p.start), toMs(p.end))) return p.note ?? 'tiltott időszak'
        continue
      }
      for (const day of this.weekDays) {
        if ((['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const)[weekdayIndex(day)] !== p.weekday) continue
        if ((p.validFrom && day < p.validFrom) || (p.validTo && day > p.validTo)) continue
        const s = localToMs(day, localTimeToMinutes(p.start), this.tz)
        const e = localToMs(day, localTimeToMinutes(p.end), this.tz)
        if (overlaps(startMs, endMs, s, e)) return p.note ?? 'tiltott időszak'
      }
    }
    return undefined
  }

  readonly #daylightCache = new Map<LocalDate, { readonly sunrise: number; readonly sunset: number } | null>()
  /**
   * Napkelte és napnyugta: az Open-Meteo adata, hiányában a repülőtér koordinátáiból számolva
   * (H03). Repülőtér nélkül `undefined`.
   */
  daylight(date: LocalDate): { readonly sunrise: number; readonly sunset: number } | undefined {
    let d = this.#daylightCache.get(date)
    if (d === undefined) {
      const known = this.#snapshot.daylight[date]
      const a = this.#settings.airport
      if (known) d = { sunrise: toMs(known.sunrise), sunset: toMs(known.sunset) }
      else if (a) {
        const e = sunEvents(date, a.latitude, a.longitude, -0.833)
        d = e.rise !== undefined && e.set !== undefined ? { sunrise: e.rise, sunset: e.set } : null
      } else d = null
      this.#daylightCache.set(date, d)
    }
    return d ?? undefined
  }

  readonly #twilightCache = new Map<LocalDate, { readonly dawn?: number; readonly dusk?: number }>()

  /** Polgári szürkület a repülőtéren (a beállított koordinátákból); repülőtér nélkül üres. */
  twilight(date: LocalDate): { readonly dawn?: number; readonly dusk?: number } {
    let t = this.#twilightCache.get(date)
    if (!t) {
      const a = this.#settings.airport
      t = a ? civilTwilight(date, a.latitude, a.longitude) : {}
      this.#twilightCache.set(date, t)
    }
    return t
  }

  /** Az esti polgári szürkület vége a napon (éjszakai repülés legkorábbi kezdete), ha ismert. */
  duskOf(date: LocalDate): number | undefined {
    return this.twilight(date).dusk
  }

  /** Jelölt kezdő időpontok a héten: a rács pontjai az operációs időn belül. */
  anchorsFor(request: BookingRequest): number[] {
    const d = request.durations
    if (request.timing?.kind === 'fixed') {
      return [toMs(request.timing.start) + d.briefing * MINUTE_MS]
    }
    const anchors: number[] = []
    for (const date of this.weekDays) {
      if (date < this.today) continue
      const window = this.windowFor(date)
      if (!window) continue
      const first = Math.ceil((window.start + d.briefing) / this.stepMinutes) * this.stepMinutes
      const minutes: number[] = []
      for (let m = first; m + d.main + d.debriefing <= window.end; m += this.stepMinutes) minutes.push(m)
      // Éjszakai repülésnél a szürkület vége (5 percre felkerekítve) is jelölt: a rács nélkül
      // akár fél órát is várna utána.
      const dusk = request.kind === 'flight' && !request.daylightOnly ? this.twilight(date).dusk : undefined
      if (dusk !== undefined) {
        const local = localParts(dusk, this.tz)
        const m = Math.ceil(local.minutes / 5) * 5
        if (local.date === date && m - d.briefing >= window.start && m + d.main + d.debriefing <= window.end && !minutes.includes(m)) minutes.push(m)
      }
      for (const m of minutes.sort((a, b) => a - b)) {
        const ms = localToMs(date, m, this.tz)
        if (ms - d.briefing * MINUTE_MS >= this.nowMs) anchors.push(ms)
      }
    }
    return anchors
  }
}
