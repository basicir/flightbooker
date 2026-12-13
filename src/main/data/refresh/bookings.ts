import { toIso } from '../../../core/time/zoned'
import type { FlightLoggerClient } from '../../net/flightLogger/client'
import { BookingIdsQuery, BookingsQuery } from '../../net/flightLogger/queries'
import type { Booking } from '../../net/flightLogger/types'
import { mapBooking } from '../mapping'
import { CATALOG_OVERLAP_MS } from './catalog'
import { isFresh, type HistoryCache } from './history'
import { uniqueById } from './parts'
import { isRecent, type WeekSession } from './session'

/** A foglalások letöltése: a hét foglalásai és a korábbiak a limitekhez (ADT-01–03, H09, HJ-086). */

/** A legnagyobb lap, amely az összetettségi korlátba belefér (41 mező × 120 + 5 = 4925 pont). */
export const BOOKINGS_PAGE_SIZE = 120
/** Csak azonosítók: egy mező elemenként. */
const IDS_PAGE_SIZE = 1000

const iso = (ms: number): string => toIso(ms)

const fetchRange = (client: FlightLoggerClient, fromMs: number, toMs: number, changedAfter?: string): Promise<Booking[]> =>
  client.fetchAll(BookingsQuery, { from: iso(fromMs), to: iso(toMs), all: true, overlap: true, ...(changedAfter ? { changedAfter } : {}) }, (d) => d.bookings, { pageSize: BOOKINGS_PAGE_SIZE })

/**
 * A hét foglalásai. Ha a legutóbbi teljes letöltés `maxAgeMs`-nél frissebb (importcsomag utáni gyors frissítés), elég
 * két kérés: a meglévő foglalások azonosítói (a törölt így derül ki) és az azóta módosultak. Ha egy azonosítóhoz nincs
 * adat, a hét teljesen letöltődik.
 */
export async function fetchWeekBookings(client: FlightLoggerClient, week: WeekSession | undefined, nowMs: number, fromMs: number, toMs: number, maxAgeMs: number): Promise<Booking[]> {
  const known = week?.bookings
  if (known && isRecent(known.fullAt, nowMs, maxAgeMs) && known.at <= nowMs && known.fromMs <= fromMs && known.toMs === toMs) {
    const [ids, changed] = await Promise.all([
      client.fetchAll(BookingIdsQuery, { from: iso(fromMs), to: iso(toMs), all: true, overlap: true }, (d) => d.bookings, { pageSize: IDS_PAGE_SIZE }),
      fetchRange(client, fromMs, toMs, iso(known.at - CATALOG_OVERLAP_MS)),
    ])
    const byId = new Map([...known.value, ...changed].map((b) => [b.id, b]))
    const items = ids.map((b) => byId.get(b.id))
    if (items.every((b) => b !== undefined)) {
      week!.bookings = { at: nowMs, fullAt: known.fullAt, fromMs, toMs, value: items }
      return items
    }
  }
  const items = await fetchRange(client, fromMs, toMs)
  if (week) week.bookings = { at: nowMs, fullAt: nowMs, fromMs, toMs, value: items }
  return items
}

type PastBookings = NonNullable<HistoryCache['pastBookings']>

/**
 * A korábbi foglalások (H09): a gördülő szolgálati- és pihenőidő-limitek 28 napot néznek vissza. Csak a `relevant`
 * személyeket érintők maradnak meg. Használható gyorsítótárnál a letöltéskor már elmúlt szakaszon csak a változások
 * jönnek, a többin (a gyorsítótár előtt és után) minden foglalás; `sharedMs`-nél frissebbnél a már lefedett szakaszra
 * egyáltalán nem megy kérés (például a háttérben figyelt hétnél, közvetlenül a nyitott hét után).
 */
export async function fetchPastBookings(
  client: FlightLoggerClient,
  cached: HistoryCache['pastBookings'],
  relevant: ReadonlySet<string>,
  nowMs: number,
  fromMs: number,
  toMs: number,
  sharedMs: number,
): Promise<PastBookings> {
  const isRelevant = (b: Booking): boolean => {
    const m = mapBooking(b)
    return (m.instructorId !== undefined && relevant.has(m.instructorId)) || m.participantIds.some((id) => relevant.has(id))
  }
  const covers = (ids: readonly string[] | undefined): boolean => ids !== undefined && [...relevant].every((id) => ids.includes(id))
  const usable = cached?.to && isFresh(cached, nowMs) && Date.parse(cached.from) <= toMs && covers(cached.userIds) ? { ...cached, to: cached.to } : undefined
  const userIds = [...relevant].sort()
  const now = iso(nowMs)
  if (!usable) return { fullAt: now, fetchedAt: now, from: iso(fromMs), to: iso(toMs), userIds, items: (await fetchRange(client, fromMs, toMs)).filter(isRelevant) }

  const cachedFrom = Date.parse(usable.from)
  const fetchedAt = Date.parse(usable.fetchedAt)
  const recent = isRecent(fetchedAt, nowMs, sharedMs)
  // A letöltéskor már elmúlt szakaszon csak a változások, a többin minden foglalás: a véglegesen törölt (nem
  // lemondott) foglalást a változáslekérdezés nem jelzi, és ez a jövőbeli foglalásoknál fordul elő (HJ-085).
  const cachedTo = recent ? Date.parse(usable.to) : Math.min(Date.parse(usable.to), fetchedAt)
  const since = Math.min(fetchedAt, nowMs) - CATALOG_OVERLAP_MS
  const [before, changed, after] = await Promise.all([
    fromMs < cachedFrom ? fetchRange(client, fromMs, cachedFrom) : [],
    !recent && cachedFrom < cachedTo ? fetchRange(client, cachedFrom, cachedTo, iso(since)) : [],
    cachedTo < toMs ? fetchRange(client, cachedTo, toMs) : [],
  ])
  const kept = usable.items.filter((b) => Date.parse(b.startsAt) < cachedTo && (cachedTo >= toMs || Date.parse(b.endsAt) <= cachedTo))
  return {
    fullAt: usable.fullAt,
    // A kérés nélkül felhasznált szakasz változásait a következő letöltés innen kéri.
    fetchedAt: recent ? usable.fetchedAt : now,
    from: iso(Math.min(cachedFrom, fromMs)),
    to: iso(Math.max(cachedTo, toMs)),
    userIds,
    items: uniqueById([changed, after, before, kept]).filter(isRelevant),
  }
}
