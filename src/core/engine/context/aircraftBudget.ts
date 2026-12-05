import type { Settings } from '../../config/schema'
import type { BookingRequest } from '../../model/planning'
import { HOUR_MS, localToMs } from '../../time/zoned'
import { maintenanceLimits, projectMaintenance, type MaintenanceLimits, type MaintenanceProjection, type UsageInterval } from '../maintenance'
import { reserveScore } from '../scoring'
import type { WeekCalendar } from './calendar'
import type { Catalog } from './catalog'
import type { ExistingBookings } from './existing'
import { hoursText, shortDate } from './format'
import type { Placement, Times } from './types'

/**
 * A gépóra-keret (refaktor-terv 4.7, SZB-06, SZB-20): a gép kirepülhető kerete, a keretet fogyasztó repülések (a
 * FlightLogger-foglalások és a terv), a várható karbantartás, és egy repülés keret-ellenőrzése. A terv repüléseit a
 * kontextus adja (`planned`: az elhelyezések, utána a beszámított lefoglalások), minden hívásnál a jelenlegi állapottal.
 */
export class AircraftBudget {
  readonly #settings: Settings
  readonly #calendar: WeekCalendar
  readonly #catalog: Catalog
  readonly #existing: ExistingBookings
  readonly #planned: () => readonly Placement[]

  constructor(settings: Settings, calendar: WeekCalendar, catalog: Catalog, existing: ExistingBookings, planned: () => readonly Placement[]) {
    this.#settings = settings
    this.#calendar = calendar
    this.#catalog = catalog
    this.#existing = existing
    this.#planned = planned
  }

  /** A gép kerete; `undefined`, ha a kirepülhető idő nincs megadva. */
  maintenanceLimitsOf(resourceId: string): MaintenanceLimits | undefined {
    const entry = this.#settings.aircraftHours[resourceId]
    return entry ? maintenanceLimits(this.#settings, entry, this.#catalog.resource(resourceId).minReserveHours) : undefined
  }

  /**
   * A gép repülései a kirepülhető idő megadásának napjától: meglévő foglalások és a tervezett
   * (nem tartalék) elhelyezések, a kizárt igény nélkül.
   */
  #usage(resourceId: string, excludeRequestId?: string): UsageInterval[] {
    const entry = this.#settings.aircraftHours[resourceId]
    const from = entry ? localToMs(entry.date, 0, this.#calendar.tz) : this.#calendar.nowMs
    const list = this.#existing.usageOf(resourceId).filter((iv) => (iv.kind === 'flight' ? iv.start >= from : iv.end > from))
    for (const p of this.#planned()) {
      if (p.standby || p.times.resourceId !== resourceId || p.request.id === excludeRequestId || p.request.kind !== 'flight') continue
      list.push({ start: p.times.flightStartMs, end: p.times.flightEndMs, kind: 'flight', ref: `p:${p.request.id}` })
    }
    return list
  }

  /** A gép várható karbantartása a jelenlegi terv szerint. */
  maintenanceOutlook(resourceId: string): { limits: MaintenanceLimits; projection: MaintenanceProjection } | undefined {
    const limits = this.maintenanceLimitsOf(resourceId)
    if (!limits) return undefined
    return { limits, projection: projectMaintenance(this.#usage(resourceId), limits, this.#calendar.nowMs) }
  }

  /**
   * A repülés a gép keretének tételei között: a saját tervezett repülés vagy az oktató
   * FlightLogger-foglalása. A többi (más oktató vagy növendék foglalása) a keretet fogyasztja,
   * de a védelme nem az oktató dolga (SZB-20).
   */
  isOwnUsage(ref: string): boolean {
    return ref.startsWith('p:') || this.#existing.isOwnUsageRef(ref)
  }

  /**
   * Belefér-e a repülés a gép keretébe. Kizáró, ha a repülés a várható karbantartásra esik,
   * vagy ha miatta a karbantartás előrébb kerülne, és az oktató egy eddig lerepülhető saját
   * foglalása vagy tervezett repülése esne rá. Más foglalása ilyenkor nem akadály és nem
   * figyelmeztetés: a program ebből a szempontból önző (SZB-20); a mások repülései a keretbe
   * ettől még beszámítanak, ha a vizsgált repülés előtt repülnek.
   */
  maintenanceCheck(request: BookingRequest, t: Times): { violation?: string; reserve: number } | undefined {
    const resourceId = t.resourceId!
    const limits = this.maintenanceLimitsOf(resourceId)
    if (!limits) return undefined
    const usage = this.#usage(resourceId, request.id)
    const baseline = projectMaintenance(usage, limits, this.#calendar.nowMs)
    const ref = `p:${request.id}`
    const own = (t.flightEndMs - t.flightStartMs) / HOUR_MS
    const withOwn = projectMaintenance([...usage, { start: t.flightStartMs, end: t.flightEndMs, kind: 'flight', ref }], limits, this.#calendar.nowMs)
    const entry = this.#settings.aircraftHours[resourceId]!
    const typePart =
      limits.type === undefined ? '; a karbantartás fajtája nincs megadva, túlrepülés nélkül)' : `) + ${hoursText(limits.overflyHours)} óra túlrepülés (${limits.type} órás karbantartás előtt)`
    // A keretbe számított repülések a vizsgált előtt és után (a karbantartás kezdetéig). A
    // `usedHours` a karbantartás kezdetéig mindent tartalmaz, ezért „előtte” csak a vizsgált
    // repülésig összegzett rész lehet.
    const ownIndex = withOwn.counted.findIndex((c) => c.ref === ref)
    const sum = (list: ReadonlyArray<{ readonly hours: number }>): number => list.reduce((acc, c) => acc + c.hours, 0)
    const before = ownIndex < 0 ? withOwn.usedHours : sum(withOwn.counted.slice(0, ownIndex))
    const after = ownIndex < 0 ? 0 : sum(withOwn.counted.slice(ownIndex + 1))
    const afterPart = after > 1e-9 ? `, utána a karbantartásig: ${hoursText(after)} óra` : ''
    const breakdown = `keret: ${hoursText(limits.hoursUntilMaintenance)} óra (megadva: ${shortDate(entry.date)}${typePart}, puffer: ${hoursText(limits.bufferHours)} óra, előtte foglalt és tervezett: ${hoursText(before)} óra, ez a repülés: ${hoursText(own)} óra${afterPart}`
    const win = withOwn.window
    const windowText = win ? `${this.#calendar.timeText(win.start)} – ${this.#calendar.timeText(win.end)}` : ''
    if (win && withOwn.crossingRef === ref) {
      // Ez a repülés már nem fér bele: az oktató ebből dönti el, vállalja-e (SZB-06).
      const remaining = limits.limitHours - before - own
      const why =
        remaining < -1e-9
          ? `a gép ${hoursText(-remaining)} órával túllépné a karbantartási határt (a túlrepüléssel együtt)`
          : `a gépben ${hoursText(remaining)} óra maradna a karbantartásig, a biztonsági puffer ${hoursText(limits.bufferHours)} óra`
      return { violation: `${why}; várható karbantartás: ${windowText} – ${breakdown}`, reserve: 0 }
    }
    if (win && withOwn.blocked.has(ref)) {
      return { violation: `a gép várható karbantartására esne (${windowText}) – ${breakdown}`, reserve: 0 }
    }
    // Csak az oktató saját foglalása és tervezett repülése számít (SZB-20).
    const pushed = [...withOwn.blocked].filter((r) => !baseline.blocked.has(r) && this.isOwnUsage(r))
    if (win && pushed.length > 0) {
      return { violation: `a gép karbantartása előrébb kerülne (${windowText}), és ${pushed.length} saját foglalásod vagy tervezett repülésed esne rá – ${breakdown}`, reserve: 0 }
    }
    // A (várható vagy FlightLoggerben rögzített) karbantartás utáni repülésnél a keret újraindul.
    if (win && t.flightStartMs >= win.end) return { reserve: 1 }
    if (withOwn.scheduledEnd !== undefined && t.flightStartMs >= withOwn.scheduledEnd) return { reserve: 1 }
    return { reserve: reserveScore(limits.limitHours - withOwn.usedHours, limits.bufferHours) }
  }
}
