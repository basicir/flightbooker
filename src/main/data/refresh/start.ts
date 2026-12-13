import { addDays, daysBetween, DAY_MS, localParts, toIso } from '../../../core/time/zoned'
import {
  AircraftQuery,
  BookingsQuery,
  ClassesQuery,
  ClassroomsQuery,
  FlightsQuery,
  UserAvailabilitiesQuery,
} from '../../net/flightLogger/queries'
import type { Booking } from '../../net/flightLogger/types'
import { ignored } from '../../ignoredErrors'
import { fetchPlanningWeather } from '../blendedWeather'
import { mapBooking } from '../mapping'
import { CATALOG_OVERLAP_MS, loadCatalog } from './catalog'
import type { RefreshContext } from './context'
import { usersOfRole } from './directory'
import { incremental, isFresh, PAST_BOOKING_DAYS, type HistoryCache } from './history'
import { partRunner, uniqueById, type Outcome } from './parts'
import { fetchProgress } from './progress'

const iso = (ms: number): string => toIso(ms)

/**
 * A frissítés részeinek indítása (refaktor-terv 6.3), a régi sorrendben: ez az előrehaladás szövege. Szinkron: a
 * részek az indításkor elindulnak (a `partRunner` és a lekérdezések első lépése azonnal fut), a bevárásuk a
 * `refreshLive` dolga, ugyanabban a sorrendben, mint korábban.
 */
export function startParts(ctx: RefreshContext, viewerId: string) {
  const { deps, settings, weekStart, nowMs, tz, weekStartMs, weekEndMs, report, assigned, full } = ctx
  const { client, now } = deps
  // A részek egymástól függetlenek: párhuzamosan futnak, a kliens korlátozza az egyidejű kéréseket.
  const part = partRunner(report)

  const fleetPart = part('Gépek', 'Gépek', () => client.fetchAll(AircraftQuery, {}, (d) => d.aircraft, { pageSize: 25 }))
  const roomsPart = part('Termek', 'Termek', () => client.fetchAll(ClassroomsQuery, {}, (d) => d.classrooms))
  // Névjegyzék: friss memóriabeli példánynál csak az azóta változott felhasználók jönnek le.
  const usersOf = usersOfRole(client, deps.userCache, nowMs)
  const studentsPart = part('Növendékek', 'Növendékek', () => usersOf('STUDENT'))
  const instructorsPart = part('Oktatók', 'Oktatók', () => usersOf('FLIGHT_INSTRUCTOR'))
  const classesPart = part('Osztályok', 'Osztályok', () => client.fetchAll(ClassesQuery, {}, (d) => d.classes))

  // Foglalások (ADT-01–03): a tervezett hétre és az előtte lévő napra (növendéki pihenőidő),
  // a mostani időponttól. A már folyamatban lévőt az `overlap` miatt megkapjuk.
  const bookingsFromMs = Math.max(weekStartMs - DAY_MS, nowMs)
  const bookingsToMs = weekEndMs + DAY_MS
  const bookingsPart =
    full && bookingsFromMs < bookingsToMs
      ? part('Foglalások', 'Foglalások', () => client.fetchAll(BookingsQuery, { from: iso(bookingsFromMs), to: iso(bookingsToMs), all: true, overlap: true }, (d) => d.bookings))
      : undefined

  const history = full && deps.historyCache ? deps.historyCache.load().catch(ignored('cache')) : Promise.resolve(undefined)

  // Korábbi foglalások (H09): a gördülő szolgálati- és pihenőidő-limitek 28 napot néznek
  // vissza. Csak az oktatót és a hozzárendelt növendékeket érintők maradnak meg; a következő
  // frissítés csak a változásokat kéri le (gyorsítótár).
  const pastFromMs = weekStartMs - PAST_BOOKING_DAYS * DAY_MS
  const pastToMs = Math.min(bookingsFromMs, weekEndMs)
  const relevant = new Set([viewerId, ...assigned])
  const isRelevant = (b: Booking): boolean => {
    const m = mapBooking(b)
    return (m.instructorId !== undefined && relevant.has(m.instructorId)) || m.participantIds.some((id) => relevant.has(id))
  }
  const pastPart: Promise<Outcome<NonNullable<HistoryCache['pastBookings']>>> | undefined =
    full && pastFromMs < pastToMs
      ? part('Korábbi foglalások (limitek)', 'Korábbi foglalások', async () => {
          const cached = (await history)?.pastBookings
          const covers = (ids: readonly string[] | undefined): boolean => ids !== undefined && [...relevant].every((id) => ids.includes(id))
          const usable = cached?.to && isFresh(cached, nowMs) && Date.parse(cached.from) <= pastFromMs && covers(cached.userIds) ? { ...cached, to: cached.to } : undefined
          const userIds = [...relevant].sort()
          const fetchRange = (fromMs: number, toMs: number, changedAfter?: string) =>
            client.fetchAll(BookingsQuery, { from: iso(fromMs), to: iso(toMs), all: true, overlap: true, ...(changedAfter ? { changedAfter } : {}) }, (d) => d.bookings)
          const now = iso(nowMs)
          if (!usable) return { fullAt: now, fetchedAt: now, from: iso(pastFromMs), to: iso(pastToMs), userIds, items: (await fetchRange(pastFromMs, pastToMs)).filter(isRelevant) }
          // A letöltéskor már elmúlt szakaszon csak a változások, a többin minden foglalás: a véglegesen törölt (nem
          // lemondott) foglalást a változáslekérdezés nem jelzi, és ez a jövőbeli foglalásoknál fordul elő (HJ-085).
          const cachedTo = Math.min(Date.parse(usable.to), Date.parse(usable.fetchedAt))
          const since = Math.min(Date.parse(usable.fetchedAt), nowMs) - CATALOG_OVERLAP_MS
          const [changed, extension] = await Promise.all([
            fetchRange(Date.parse(usable.from), cachedTo, iso(since)),
            cachedTo < pastToMs ? fetchRange(cachedTo, pastToMs) : Promise.resolve([]),
          ])
          return {
            fullAt: usable.fullAt,
            fetchedAt: now,
            from: usable.from,
            to: iso(Math.max(cachedTo, pastToMs)),
            userIds,
            items: uniqueById([changed, extension, usable.items.filter((b) => Date.parse(b.startsAt) < cachedTo && (cachedTo >= pastToMs || Date.parse(b.endsAt) <= cachedTo))]).filter(isRelevant),
          }
        })
      : undefined

  const availabilityIds = full ? [viewerId, ...assigned] : []
  const availabilityParts = full
    ? availabilityIds.map((id) =>
        part('Ráérések', 'Ráérések', async () => {
          const events = await client.fetchAll(UserAvailabilitiesQuery, { id, from: iso(weekStartMs), to: iso(weekEndMs) }, (d) => d.user?.availabilities)
          return [id, events.map((e) => ({ start: e.startsAt, end: e.endsAt, unavailable: e.unavailable }))] as const
        }),
      )
    : []

  // Feladatlista (SZB-02): az iskolai kulccsal a program szerkezete nem olvasható, ezért az
  // elkönyvelt feladatokból és a foglalások tervezett feladataiból gyűjtjük össze.
  const catalogPart = full ? part('Feladatlista', 'Feladatlista', () => loadCatalog(deps, nowMs)) : undefined

  // A növendékek teljes haladása (nem csak az utolsó hónapok): ebből jön a soron következő
  // feladat. A más oktatóval repült feladatok csak a növendék programjai alatt látszanak (HJ-084).
  const progressPart: Promise<Outcome<{ entry: NonNullable<HistoryCache['trainings']>; incremental: boolean }>> | undefined =
    full && assigned.length > 0
      ? part('Növendékek haladása', 'Haladás', async () => {
          const cached = (await history)?.trainings
          const usable = cached?.allInstructors && isFresh(cached, nowMs) && assigned.every((id) => cached.userIds.includes(id)) ? cached : undefined
          const result = await incremental(usable, nowMs, (changedAfter) => fetchProgress(client, assigned, changedAfter))
          return { entry: { ...result.entry, userIds: usable ? usable.userIds : assigned, allInstructors: true }, incremental: result.incremental }
        })
      : undefined

  // Iskolai kulccsal a myFlightLogger nem érhető el; a saját repülések block time-ja a pótlás
  // (8.3, K37).
  const flightsFromMs = nowMs - 366 * DAY_MS
  const flightsPart: Promise<Outcome<NonNullable<HistoryCache['flights']>>> | undefined = full
    ? part('Saját repülések (limitek)', 'Repülések', async () => {
        const cached = (await history)?.flights
        const result = await incremental(cached && isFresh(cached, nowMs) ? cached : undefined, nowMs, (changedAfter) =>
          client.fetchAll(FlightsQuery, { from: iso(flightsFromMs), to: iso(nowMs), all: false, ...(changedAfter ? { changedAfter } : {}) }, (d) => d.flights),
        )
        // Az egy évnél régebbi repülés kiesik a gyorsítótárból is.
        return { ...result.entry, items: result.entry.items.filter((f) => Date.parse(f.offBlock) >= flightsFromMs) }
      })
    : undefined

  const airport = settings.airport
  const weatherPart =
    full && airport
      ? part('Időjárás', 'Időjárás', async () => {
          const today = localParts(nowMs, tz).date
          const days = Math.min(16, Math.max(1, daysBetween(today, addDays(weekStart, 7)) + 1))
          // A tervezés előrejelzése a modellek pontosság szerint súlyozott együttese (ADT-07).
          return fetchPlanningWeather({ fetchForecast: deps.fetchForecast, ...(deps.skill ? { skill: deps.skill } : {}), now }, { ...airport, timezone: tz }, days)
        })
      : undefined

  return {
    fleet: fleetPart,
    rooms: roomsPart,
    students: studentsPart,
    instructors: instructorsPart,
    classes: classesPart,
    bookings: bookingsPart,
    history,
    past: pastPart,
    availability: availabilityParts,
    /** Kinek a ráérése az `availability` azonos sorszámú része. */
    availabilityIds,
    catalog: catalogPart,
    progress: progressPart,
    flights: flightsPart,
    weather: weatherPart,
    /** A korábbi foglalások ablaka (a hét foglalásaihoz fűzéskor szűr). */
    pastFromMs,
    pastToMs,
    /** A saját repülések ablakának eleje (egy év; a legutóbbi letöltés pótlásánál is ez szűr, HJ-074). */
    flightsFromMs,
  }
}

export type RefreshParts = ReturnType<typeof startParts>
