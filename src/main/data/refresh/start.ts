import { addDays, daysBetween, DAY_MS, localParts, toIso } from '../../../core/time/zoned'
import { ClassesQuery, ClassroomsQuery, FleetQuery, FlightsQuery } from '../../net/flightLogger/queries'
import { ignored } from '../../ignoredErrors'
import { fetchPlanningWeather } from '../blendedWeather'
import { availabilityLoader } from './availability'
import { fetchPastBookings, fetchWeekBookings } from './bookings'
import { loadCatalog } from './catalog'
import type { RefreshContext } from './context'
import { usersOfRole } from './directory'
import { incremental, isFresh, PAST_BOOKING_DAYS, type HistoryCache } from './history'
import { partRunner, type Outcome } from './parts'
import { loadProgress } from './progress'
import { isRecent, reuseOr } from './session'

/** Repülésenként hét mező: egy lapra belefér egy év saját repülése (HJ-086). */
const FLIGHTS_PAGE_SIZE = 500

const iso = (ms: number): string => toIso(ms)

/**
 * A frissítés részeinek indítása (refaktor-terv 6.3), a régi sorrendben: ez az előrehaladás szövege. Szinkron: a
 * részek az indításkor elindulnak (a `partRunner` és a lekérdezések első lépése azonnal fut), a bevárásuk a
 * `refreshLive` dolga, ugyanabban a sorrendben, mint korábban.
 */
export function startParts(ctx: RefreshContext, viewerId: string) {
  const { deps, settings, weekStart, nowMs, tz, weekStartMs, weekEndMs, report, assigned, full, reuse, session, week } = ctx
  const { client, now } = deps
  // A részek egymástól függetlenek: párhuzamosan futnak, a kliens korlátozza az egyidejű kéréseket.
  const part = partRunner(report)

  // A ritkán változó listák az automatikus frissítésnél a memóriából is jöhetnek (HJ-086).
  const fleetPart = part('Gépek', 'Gépek', () => reuseOr(session.aircraft, nowMs, reuse.listsMs, () => client.fetchAll(FleetQuery, {}, (d) => d.aircraft), (e) => (session.aircraft = e)))
  const roomsPart = part('Termek', 'Termek', () => reuseOr(session.classrooms, nowMs, reuse.listsMs, () => client.fetchAll(ClassroomsQuery, {}, (d) => d.classrooms), (e) => (session.classrooms = e)))
  // Névjegyzék: friss memóriabeli példánynál csak az azóta változott felhasználók jönnek le.
  const usersOf = usersOfRole(client, session, nowMs, reuse.listsMs)
  const studentsPart = part('Növendékek', 'Növendékek', () => usersOf('STUDENT'))
  const instructorsPart = part('Oktatók', 'Oktatók', () => usersOf('FLIGHT_INSTRUCTOR'))
  const classesPart = part('Osztályok', 'Osztályok', () => reuseOr(session.classes, nowMs, reuse.listsMs, () => client.fetchAll(ClassesQuery, {}, (d) => d.classes), (e) => (session.classes = e)))

  // Foglalások (ADT-01–03): a tervezett hétre és az előtte lévő napra (növendéki pihenőidő),
  // a mostani időponttól. A már folyamatban lévőt az `overlap` miatt megkapjuk.
  const bookingsFromMs = Math.max(weekStartMs - DAY_MS, nowMs)
  const bookingsToMs = weekEndMs + DAY_MS
  const bookingsPart =
    full && bookingsFromMs < bookingsToMs
      ? part('Foglalások', 'Foglalások', () => fetchWeekBookings(client, week, nowMs, bookingsFromMs, bookingsToMs, reuse.weekMs))
      : undefined

  const history = full && deps.historyCache ? deps.historyCache.load().catch(ignored('cache')) : Promise.resolve(undefined)

  // Korábbi foglalások (H09): a gördülő szolgálati- és pihenőidő-limitek 28 napot néznek
  // vissza. Csak az oktatót és a hozzárendelt növendékeket érintők maradnak meg; a következő
  // frissítés csak a változásokat kéri le (gyorsítótár).
  const pastFromMs = weekStartMs - PAST_BOOKING_DAYS * DAY_MS
  const pastToMs = Math.min(bookingsFromMs, weekEndMs)
  const relevant = new Set([viewerId, ...assigned])
  const pastPart =
    full && pastFromMs < pastToMs
      ? part('Korábbi foglalások (limitek)', 'Korábbi foglalások', async () => fetchPastBookings(client, (await history)?.pastBookings, relevant, nowMs, pastFromMs, pastToMs, reuse.sharedMs))
      : undefined

  const availabilityIds = full ? [viewerId, ...assigned] : []
  const availabilityOf = availabilityLoader(client, availabilityIds, { fromMs: weekStartMs, toMs: weekEndMs }, week, nowMs, reuse.weekMs)
  const availabilityParts = availabilityIds.map((id) => part('Ráérések', 'Ráérések', async () => [id, await availabilityOf(id)] as const))

  // Feladatlista (SZB-02): az iskolai kulccsal a program szerkezete nem olvasható, ezért az
  // elkönyvelt feladatokból és a foglalások tervezett feladataiból gyűjtjük össze.
  const catalogPart = full ? part('Feladatlista', 'Feladatlista', () => loadCatalog(deps, nowMs, reuse.listsMs)) : undefined

  // A növendékek teljes haladása (nem csak az utolsó hónapok): ebből jön a soron következő
  // feladat. A más oktatóval repült feladatok csak a növendék programjai alatt látszanak (HJ-084).
  const progressPart =
    full && assigned.length > 0 ? part('Növendékek haladása', 'Haladás', async () => loadProgress(client, (await history)?.trainings, assigned, nowMs, reuse.sharedMs)) : undefined

  // Iskolai kulccsal a myFlightLogger nem érhető el; a saját repülések block time-ja a pótlás
  // (8.3, K37).
  const flightsFromMs = nowMs - 366 * DAY_MS
  const flightsPart: Promise<Outcome<NonNullable<HistoryCache['flights']>>> | undefined = full
    ? part('Saját repülések (limitek)', 'Repülések', async () => {
        const cached = (await history)?.flights
        if (cached && isFresh(cached, nowMs) && isRecent(Date.parse(cached.fetchedAt), nowMs, reuse.sharedMs)) return cached
        const result = await incremental(cached && isFresh(cached, nowMs) ? cached : undefined, nowMs, (changedAfter) =>
          client.fetchAll(FlightsQuery, { from: iso(flightsFromMs), to: iso(nowMs), all: false, ...(changedAfter ? { changedAfter } : {}) }, (d) => d.flights, { pageSize: FLIGHTS_PAGE_SIZE }),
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
          const place = JSON.stringify([airport.icaoCode, airport.latitude, airport.longitude, tz])
          const known = week.weather?.place === place ? week.weather : undefined
          // A tervezés előrejelzése a modellek pontosság szerint súlyozott együttese (ADT-07).
          return reuseOr(
            known,
            nowMs,
            reuse.weekMs,
            () => fetchPlanningWeather({ fetchForecast: deps.fetchForecast, ...(deps.skill ? { skill: deps.skill } : {}), now }, { ...airport, timezone: tz }, days),
            (e) => (week.weather = { ...e, place }),
          )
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
