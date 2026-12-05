import type { Settings } from '../../core/config/schema'
import type { DataBundle } from '../../core/model/dataBundle'
import { mergeCatalog, type LectureInfo, type StudentProgress, type TrainingRecord } from '../../core/progress/lectures'
import { briefingLookup, resolveProgress, syllabusLectures, type Syllabus } from '../../core/progress/syllabus'
import type { FlownActivity, Snapshot } from '../../core/model/snapshot'
import { addDays, daysBetween, DAY_MS, localParts, localToMs, toIso } from '../../core/time/zoned'
import type { FlightLoggerClient } from '../net/flightLogger/client'
import {
  AircraftQuery,
  BookingsQuery,
  ClassesQuery,
  ClassroomsQuery,
  FlightsQuery,
  TrainingsQuery,
  UserAvailabilitiesQuery,
  ViewerQuery,
} from '../net/flightLogger/queries'
import type { ForecastRequest, ForecastResponse } from '../net/openMeteo'
import { fetchPlanningWeather, type SkillSource } from './blendedWeather'
import type { Booking } from '../net/flightLogger/types'
import { lastFlights, lecturesFromBookings, lecturesFromTrainings, mapBooking, studentFlightsFrom, trainingRecordsByStudent } from './mapping'
import { CATALOG_OVERLAP_MS, loadCatalog, type LectureCatalogCacheStore } from './refresh/catalog'
import { assembleDirectory, usersOfRole, type UserDirectoryCache } from './refresh/directory'
import { incremental, isFresh, PAST_BOOKING_DAYS, type HistoryCache, type HistoryCacheStore } from './refresh/history'
import { partRunner, uniqueById, type Outcome } from './refresh/parts'

// A homlokzat (refaktor-terv 6.2): a hívók és a tesztek innen importálnak, a részek a `refresh/` alatt vannak.
export { CATALOG_FULL_REFRESH_DAYS, type LectureCatalogCache, type LectureCatalogCacheStore } from './refresh/catalog'
export type { UserDirectoryCache } from './refresh/directory'
export { HISTORY_FULL_REFRESH_DAYS, incremental, PAST_BOOKING_DAYS, type HistoryCache, type HistoryCacheStore, type HistoryEntry } from './refresh/history'
export { splitRange } from './refresh/parts'

/**
 * Élő adatfrissítés (ADT-01–07): a FlightLoggerből és az Open-Meteóból pillanatképet
 * épít a megadott hétre. Csak olvas. Egy rész hibája nem állítja meg a többit; a hibák
 * az eredményben jelennek meg (13.3: adathiány kezelése).
 */

export interface RefreshDeps {
  readonly client: FlightLoggerClient
  readonly fetchForecast: (request: ForecastRequest) => Promise<ForecastResponse>
  /** A modellek METAR-ral mért pontossága (ADT-07); nélküle az induló súlyok. */
  readonly skill?: SkillSource
  readonly now: Date
  /** A betöltött feladatsorok (SZB-02). */
  readonly syllabi?: { readonly syllabi: readonly Syllabus[]; readonly errors: readonly string[] }
  /**
   * `directory`: csak a névjegyzék (gépek, termek, felhasználók, osztályok) – az első
   * beállításhoz ennyi kell, és sokkal gyorsabb. `full`: a tervezéshez szükséges minden adat.
   */
  readonly scope?: 'full' | 'directory'
  /** Előrehaladás a felületnek (melyik rész töltődik). */
  readonly onProgress?: (progress: { readonly stage: string; readonly done: number; readonly total: number }) => void
  /**
   * A feladatkatalógus helyi gyorsítótára. Személyes adat nincs benne (feladatnevek és
   * tervezett percek); vele a két évnyi elkönyvelt feladat helyett csak a változások jönnek.
   */
  readonly catalogCache?: LectureCatalogCacheStore
  /**
   * A felhasználók névjegyzéke a főfolyamat memóriájában (fájlba nem kerül, mert név van
   * benne). Vele a következő frissítés csak az azóta változott felhasználókat kéri le.
   */
  readonly userCache?: UserDirectoryCache
  /**
   * A növendékek haladásának és az oktató saját repüléseinek gyorsítótára (törölhető, a
   * felhasználói adatmappában; név nincs benne, csak azonosítók). Vele a következő frissítés
   * csak az azóta változott elemeket kéri le, így kevesebb kérés megy a kéréskorlátba.
   */
  readonly historyCache?: HistoryCacheStore
}

/**
 * A kulcs tulajdonosának FlightLogger-beli foglalási időzónája eltér-e a repülőtérétől (HJ-028): az importcsomag és a
 * szkript a repülőtér ideje szerint tölti ki a FlightLogger foglalási ablakát. A hét néhány pillanatában (téli és
 * nyári idő) összeveti a helyi időt; a fel nem ismert időzóna-nevet nem jelzi (a városnév egyezése elég).
 */
export function bookingTimeZoneWarning(flZone: string | null | undefined, airportZone: string, fromMs: number, toMs: number): string | undefined {
  if (!flZone || flZone === airportZone) return undefined
  const city = (zone: string): string => (zone.split('/').pop() ?? zone).replace(/_/g, ' ').toLowerCase()
  if (city(flZone) === city(airportZone)) return undefined
  const instants = [fromMs, Math.round((fromMs + toMs) / 2), toMs - 1]
  let same: boolean
  try {
    same = instants.every((ms) => {
      const a = localParts(ms, flZone)
      const b = localParts(ms, airportZone)
      return a.date === b.date && a.minutes === b.minutes
    })
  } catch {
    return undefined
  }
  if (same) return undefined
  return `A FlightLogger-profilod foglalási időzónája (${flZone}) eltér a repülőtérétől (${airportZone}). Az import a repülőtér ideje szerint tölti ki a FlightLogger foglalási ablakát, így a felvitt foglalások eltolódhatnak: ellenőrizd az első importált foglalás idejét, vagy állítsd át a profilod időzónáját.`
}

export async function refreshLive(deps: RefreshDeps, settings: Settings, weekStart: string): Promise<DataBundle> {
  const { client, now } = deps
  const nowMs = now.getTime()
  const tz = settings.airport?.timezone ?? 'Europe/Budapest'
  const errors: string[] = []
  const iso = (ms: number): string => toIso(ms)
  const weekStartMs = localToMs(weekStart, 0, tz)
  const weekEndMs = localToMs(addDays(weekStart, 7), 0, tz)

  const report = (stage: string, done: number, total: number): void => deps.onProgress?.({ stage, done, total })
  report('Kapcsolódás a FlightLoggerhez', 0, 0)
  const viewer = (await client.query(ViewerQuery, {})).user
  if (!viewer) throw new Error('A kulcshoz nem tartozik felhasználó.')
  const zoneWarning = bookingTimeZoneWarning(viewer.bookingTimeZone, tz, weekStartMs, weekEndMs)
  if (zoneWarning) errors.push(zoneWarning)

  // A részek egymástól függetlenek: párhuzamosan futnak, a kliens korlátozza az egyidejű kéréseket.
  const part = partRunner(report)
  const assigned = settings.students.map((s) => s.userId)
  const full = deps.scope !== 'directory'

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

  const history = full && deps.historyCache ? deps.historyCache.load().catch(() => undefined) : Promise.resolve(undefined)

  // Korábbi foglalások (H09): a gördülő szolgálati- és pihenőidő-limitek 28 napot néznek
  // vissza. Csak az oktatót és a hozzárendelt növendékeket érintők maradnak meg; a következő
  // frissítés csak a változásokat kéri le (gyorsítótár).
  const pastFromMs = weekStartMs - PAST_BOOKING_DAYS * DAY_MS
  const pastToMs = Math.min(bookingsFromMs, weekEndMs)
  const relevant = new Set([viewer.id, ...assigned])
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
          // A már letöltött ablakban a változások, a korábban még jövőbeli szakaszon minden foglalás.
          const cachedTo = Date.parse(usable.to)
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
            items: uniqueById([changed, extension, usable.items]).filter(isRelevant),
          }
        })
      : undefined

  const availabilityParts = full
    ? [viewer.id, ...assigned].map((id) =>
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
  // feladat. Növendékenként külön, párhuzamosan; minden elkönyvelt feladat egy növendéké.
  const progressPart: Promise<Outcome<{ entry: NonNullable<HistoryCache['trainings']>; incremental: boolean }>> | undefined =
    full && assigned.length > 0
      ? part('Növendékek haladása', 'Haladás', async () => {
          const cached = (await history)?.trainings
          const usable = cached && isFresh(cached, nowMs) && assigned.every((id) => cached.userIds.includes(id)) ? cached : undefined
          const result = await incremental(usable, nowMs, (changedAfter) =>
            client.fetchAll(TrainingsQuery, { userIds: assigned, all: true, ...(changedAfter ? { changedAfter } : {}) }, (d) => d.trainings),
          )
          return { entry: { ...result.entry, userIds: usable ? usable.userIds : assigned }, incremental: result.incremental }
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

  // ---------- névjegyzék ----------
  // A részek bevárásának sorrendje a régi (a gépek hibája végzetes, azonnal); az összerakás szinkron.
  const fleetOutcome = await fleetPart
  if (!fleetOutcome.ok) throw new Error(fleetOutcome.error)
  const rooms = await roomsPart
  const studentsOutcome = await studentsPart
  const instructorsOutcome = await instructorsPart
  const classesOutcome = await classesPart
  const { fleet, classroomIds, classroomNames, people, classes } = assembleDirectory(
    { aircraft: fleetOutcome.value, rooms, students: studentsOutcome, instructors: instructorsOutcome, classes: classesOutcome },
    deps.userCache,
    nowMs,
    errors,
  )

  const syllabusLoad = deps.syllabi ?? { syllabi: [], errors: [] }
  if (!full) {
    // Első beállítás: a névjegyzék elég, a heti adatot a beállítás végén töltjük be.
    return {
      source: 'live',
      fetchedAt: now.toISOString(),
      snapshot: { generatedAt: now.toISOString(), weekStart, timezone: tz, instructorId: viewer.id, fleet, classroomIds, bookings: [], availabilities: {}, lastFlightAt: {}, instructorFlights: [], weather: [], daylight: {} },
      directory: { people, classrooms: classroomNames, lectures: {}, classes },
      progress: {},
      syllabi: syllabusLoad.syllabi,
      syllabusErrors: [...syllabusLoad.errors],
      trainingRecords: {},
      errors,
    }
  }

  // ---------- heti adatok ----------
  // A le nem töltött foglalás nem „üres FlightLogger” (HJ-003): a párosítás a rögzített tételeket hiányzónak, az import
  // a helyeket szabadnak látná. Ezért a foglalások (a hét eddig eltelt része a korábbiak között van) hibája az egész
  // frissítést meghiúsítja, mint a gépeké: a felületen a korábbi adat marad, és hiányos csomag a gyorsítótárba sem kerül.
  let bookings: Snapshot['bookings'] = []
  let rawBookings: Booking[] = []
  if (bookingsPart) {
    const outcome = await bookingsPart
    if (!outcome.ok) throw new Error(outcome.error)
    rawBookings = outcome.value
    bookings = rawBookings.map(mapBooking)
  }
  let pastEntry: HistoryCache['pastBookings']
  if (pastPart) {
    const outcome = await pastPart
    if (!outcome.ok) throw new Error(outcome.error)
    pastEntry = outcome.value
    const seen = new Set(bookings.map((b) => b.id))
    const windowEnd = pastToMs
    const past = outcome.value.items.filter((b) => !seen.has(b.id) && Date.parse(b.endsAt) > pastFromMs && Date.parse(b.startsAt) < windowEnd).map(mapBooking)
    bookings = [...past, ...bookings]
  }

  const availabilities: Record<string, Snapshot['availabilities'][string]> = {}
  let availabilityError: string | undefined
  for (const outcome of await Promise.all(availabilityParts)) {
    if (outcome.ok) availabilities[outcome.value[0]] = outcome.value[1]
    else availabilityError ??= outcome.error
  }
  if (availabilityError) errors.push(availabilityError)

  let lastFlightAt: Record<string, string | null> = {}
  const catalogSources: LectureInfo[][] = [lecturesFromBookings(rawBookings)]
  const catalogOutcome = await catalogPart!
  if (catalogOutcome.ok) catalogSources.push([...catalogOutcome.value])
  else errors.push(catalogOutcome.error)

  const syllabi = syllabusLoad.syllabi
  let apiLectures: Record<string, LectureInfo> = mergeCatalog(...catalogSources)
  let records: Record<string, TrainingRecord[]> = {}
  let studentFlights: Record<string, FlownActivity[]> | undefined
  const nextHistory: { trainings?: HistoryCache['trainings']; flights?: HistoryCache['flights']; pastBookings?: HistoryCache['pastBookings'] } = {}
  if (pastEntry) nextHistory.pastBookings = pastEntry
  if (progressPart) {
    const outcome = await progressPart
    if (outcome.ok) {
      nextHistory.trainings = outcome.value.entry
      // A gyorsítótárban a korábbi növendékek elkönyvelései is lehetnek: csak a hozzárendeltek kellenek.
      const assignedSet = new Set(assigned)
      const trainings = outcome.value.entry.items.filter((t) => !t.student || assignedSet.has(t.student.id))
      lastFlightAt = lastFlights(trainings, assigned)
      apiLectures = mergeCatalog(lecturesFromTrainings(trainings), ...catalogSources)
      records = trainingRecordsByStudent(trainings)
      studentFlights = studentFlightsFrom(trainings, assigned, nowMs - 366 * DAY_MS)
    } else errors.push(outcome.error)
  }
  // A feladatsorok feladatai a katalógusba; a briefing/debriefing az API-ból, ha ismert.
  const briefing = briefingLookup(Object.values(apiLectures), { briefing: settings.defaults.briefingMinutes, debriefing: settings.defaults.debriefingMinutes })
  const lectures: Record<string, LectureInfo> = { ...apiLectures, ...Object.fromEntries(syllabi.flatMap((s) => syllabusLectures(s, briefing)).map((l) => [l.id, l])) }
  const progress: Record<string, StudentProgress> = {}
  for (const id of assigned) {
    const chosen = settings.students.find((s) => s.userId === id)?.syllabusId
    progress[id] = resolveProgress(records[id] ?? [], apiLectures, lectures, syllabi, chosen)
  }

  const simulatorIds = new Set(fleet.filter((a) => (settings.resources[a.id]?.kind ?? (a.aircraftClass === 'SIMULATOR' ? 'simulator' : 'aircraft')) === 'simulator').map((a) => a.id))
  let instructorFlights: FlownActivity[] = []
  const flightsOutcome = await flightsPart!
  if (flightsOutcome.ok) nextHistory.flights = flightsOutcome.value
  if (flightsOutcome.ok) instructorFlights = flightsOutcome.value.items.map((f) => ({ start: f.offBlock, end: f.onBlock, simulator: f.aircraft ? simulatorIds.has(f.aircraft.id) : false }))
  else errors.push(flightsOutcome.error)

  // A gyorsítótár hibája nem rontja el a betöltést; a hibás részt a korábbi érték pótolja.
  if (deps.historyCache && (nextHistory.trainings || nextHistory.flights || nextHistory.pastBookings)) {
    const previous = await history
    const trainings = nextHistory.trainings ?? previous?.trainings
    const flights = nextHistory.flights ?? previous?.flights
    const pastBookings = nextHistory.pastBookings ?? previous?.pastBookings
    await deps.historyCache.save({ ...(trainings ? { trainings } : {}), ...(flights ? { flights } : {}), ...(pastBookings ? { pastBookings } : {}) }).catch(() => undefined)
  }

  let weather: Snapshot['weather'] = []
  let daylight: Snapshot['daylight'] = {}
  let weatherSource: Snapshot['weatherSource']
  if (weatherPart) {
    const outcome = await weatherPart
    if (outcome.ok) {
      weather = outcome.value.hours
      daylight = outcome.value.daylight
      weatherSource = {
        kind: 'blend',
        models: outcome.value.models,
        measuredHours: outcome.value.skill.measuredHours,
        ...(outcome.value.staleModels.length > 0 ? { staleModels: outcome.value.staleModels } : {}),
      }
      if (outcome.value.skill.error) errors.push(`Időjárás – modellpontosság: ${outcome.value.skill.error}`)
    } else errors.push(outcome.error)
  } else {
    errors.push('Időjárás: nincs megadva a repülőtér.')
  }

  return {
    source: 'live',
    fetchedAt: now.toISOString(),
    snapshot: {
      generatedAt: now.toISOString(),
      weekStart,
      timezone: tz,
      instructorId: viewer.id,
      fleet,
      classroomIds,
      bookings,
      availabilities,
      lastFlightAt,
      instructorFlights,
      ...(studentFlights ? { studentFlights } : {}),
      weather,
      ...(weatherSource ? { weatherSource } : {}),
      daylight,
    },
    directory: { people, classrooms: classroomNames, lectures, classes },
    progress,
    syllabi,
    syllabusErrors: [...syllabusLoad.errors],
    trainingRecords: records,
    errors,
  }
}
