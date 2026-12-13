import type { Settings } from '../../core/config/schema'
import type { DataBundle } from '../../core/model/dataBundle'
import type { Snapshot } from '../../core/model/snapshot'
import { localParts } from '../../core/time/zoned'
import { ViewerQuery } from '../net/flightLogger/queries'
import type { Booking, Viewer } from '../net/flightLogger/types'
import { ignoreError, ignored } from '../ignoredErrors'
import { mapBooking } from './mapping'
import { refreshContext, type RefreshDeps } from './refresh/context'
import { assembleDirectory } from './refresh/directory'
import type { HistoryCache } from './refresh/history'
import { reuseOr } from './refresh/session'
import { startParts } from './refresh/start'
import { catalogSourcesFrom, collectAvailabilities, directoryBundle, instructorFlightsFrom, lastFlightsFrom, lastTrainingsFrom, studentsFrom, weatherFrom, weekBundle } from './refresh/week'

// A homlokzat (refaktor-terv 6.2–6.3): a hívók és a tesztek innen importálnak, a részek a `refresh/` alatt vannak.
export { CATALOG_FULL_REFRESH_DAYS, type LectureCatalogCache, type LectureCatalogCacheStore } from './refresh/catalog'
export type { RefreshDeps } from './refresh/context'
export type { UserDirectoryCache } from './refresh/directory'
export { HISTORY_FULL_REFRESH_DAYS, incremental, PAST_BOOKING_DAYS, type HistoryCache, type HistoryCacheStore, type HistoryEntry } from './refresh/history'
export { splitRange } from './refresh/parts'
export { clearSession, REUSE, type RefreshSession } from './refresh/session'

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
  } catch (error) {
    // Ismeretlen időzóna: nincs figyelmeztetés.
    ignoreError('fallback', error)
    return undefined
  }
  if (same) return undefined
  return `A FlightLogger-profilod foglalási időzónája (${flZone}) eltér a repülőtérétől (${airportZone}). Az import a repülőtér ideje szerint tölti ki a FlightLogger foglalási ablakát, így a felvitt foglalások eltolódhatnak: ellenőrizd az első importált foglalás idejét, vagy állítsd át a profilod időzónáját.`
}

/**
 * Élő adatfrissítés (ADT-01–07): a FlightLoggerből és az Open-Meteóból pillanatképet
 * épít a megadott hétre. Csak olvas. Egy rész hibája nem állítja meg a többit; a hibák
 * az eredményben jelennek meg (13.3: adathiány kezelése).
 */
export async function refreshLive(deps: RefreshDeps, settings: Settings, weekStart: string): Promise<DataBundle> {
  const ctx = refreshContext(deps, settings, weekStart)
  const { client } = deps
  const { tz, errors, weekStartMs, weekEndMs, report } = ctx

  report('Kapcsolódás a FlightLoggerhez', 0, 0)
  const { session, reuse } = ctx
  const fetchViewer = async (): Promise<Viewer> => {
    const user = (await client.query(ViewerQuery, {})).user
    if (!user) throw new Error('A kulcshoz nem tartozik felhasználó.')
    return user
  }
  const viewer = await reuseOr(session.viewer, ctx.nowMs, reuse.listsMs, fetchViewer, (e) => (session.viewer = e))
  const zoneWarning = bookingTimeZoneWarning(viewer.bookingTimeZone, tz, weekStartMs, weekEndMs)
  if (zoneWarning) errors.push(zoneWarning)

  // A részek indítása (szinkron, a régi sorrendben). Innentől minden `await` a régi sorrendben marad: a bevárások
  // ütemezése a hibás frissítés előrehaladási állapotában látszik (a frissítési háló rögzíti), ezért a szakaszok szinkronok.
  const parts = startParts(ctx, viewer.id)

  // ---------- névjegyzék ----------
  // A részek bevárásának sorrendje a régi (a gépek hibája végzetes, azonnal); az összerakás szinkron.
  const fleetOutcome = await parts.fleet
  if (!fleetOutcome.ok) throw new Error(fleetOutcome.error)
  const rooms = await parts.rooms
  const studentsOutcome = await parts.students
  const instructorsOutcome = await parts.instructors
  const classesOutcome = await parts.classes
  const directory = assembleDirectory(
    { aircraft: fleetOutcome.value, rooms, students: studentsOutcome, instructors: instructorsOutcome, classes: classesOutcome },
    session,
    ctx.nowMs,
    errors,
    reuse.listsMs,
  )

  const syllabusLoad = deps.syllabi ?? { syllabi: [], errors: [] }
  if (!ctx.full) {
    // Első beállítás: a névjegyzék elég, a heti adatot a beállítás végén töltjük be.
    return directoryBundle(ctx, viewer.id, directory, syllabusLoad)
  }

  // ---------- heti adatok ----------
  // A le nem töltött foglalás nem „üres FlightLogger” (HJ-003): a párosítás a rögzített tételeket hiányzónak, az import
  // a helyeket szabadnak látná. Ezért a foglalások (a hét eddig eltelt része a korábbiak között van) hibája az egész
  // frissítést meghiúsítja, mint a gépeké: a felületen a korábbi adat marad, és hiányos csomag a gyorsítótárba sem kerül.
  let bookings: Snapshot['bookings'] = []
  let rawBookings: Booking[] = []
  if (parts.bookings) {
    const outcome = await parts.bookings
    if (!outcome.ok) throw new Error(outcome.error)
    rawBookings = outcome.value
    bookings = rawBookings.map(mapBooking)
  }
  let pastEntry: HistoryCache['pastBookings']
  if (parts.past) {
    const outcome = await parts.past
    if (!outcome.ok) throw new Error(outcome.error)
    pastEntry = outcome.value
    const seen = new Set(bookings.map((b) => b.id))
    const windowEnd = parts.pastToMs
    const past = outcome.value.items.filter((b) => !seen.has(b.id) && Date.parse(b.endsAt) > parts.pastFromMs && Date.parse(b.startsAt) < windowEnd).map(mapBooking)
    bookings = [...past, ...bookings]
  }

  // A többi rész bevárása a régi sorrendben; a hibák ebben a sorrendben kerülnek a listába.
  const { availabilities, failed: availabilityFailed } = collectAvailabilities(await Promise.all(parts.availability), parts.availabilityIds, directory, viewer.id, errors)
  const catalogOutcome = await parts.catalog!
  const catalogSources = catalogSourcesFrom(rawBookings, catalogOutcome, errors)
  const progressOutcome = parts.progress ? await parts.progress : undefined
  const flightsOutcome = await parts.flights!

  const nextHistory: { trainings?: HistoryCache['trainings']; flights?: HistoryCache['flights']; pastBookings?: HistoryCache['pastBookings'] } = {}
  if (pastEntry) nextHistory.pastBookings = pastEntry
  if (progressOutcome?.ok) nextHistory.trainings = progressOutcome.value
  if (flightsOutcome.ok) nextHistory.flights = flightsOutcome.value

  // A gyorsítótár hibája nem rontja el a betöltést; a hibás részt a korábbi érték pótolja.
  if (deps.historyCache && (nextHistory.trainings || nextHistory.flights || nextHistory.pastBookings)) {
    const previous = await parts.history
    const trainings = nextHistory.trainings ?? previous?.trainings
    const flights = nextHistory.flights ?? previous?.flights
    const pastBookings = nextHistory.pastBookings ?? previous?.pastBookings
    await deps.historyCache.save({ ...(trainings ? { trainings } : {}), ...(flights ? { flights } : {}), ...(pastBookings ? { pastBookings } : {}) }).catch(ignored('cache'))
  }

  // A haladás vagy a saját repülések hibájánál a legutóbbi sikeres letöltés pótol (HJ-074, HJ-075); ha nincs, végzetes. A
  // sikeresen letöltött részek ilyenkor is a gyorsítótárba kerültek (fent), így a következő frissítés csak a változásokat kéri.
  const cached = progressOutcome?.ok === false || !flightsOutcome.ok ? await parts.history : undefined
  const students = studentsFrom(ctx, catalogSources, syllabusLoad.syllabi, progressOutcome, lastTrainingsFrom(cached, ctx.assigned))
  const instructorFlights = instructorFlightsFrom(ctx, directory.fleet, flightsOutcome, lastFlightsFrom(cached, parts.flightsFromMs))

  const weatherOutcome = parts.weather ? await parts.weather : undefined
  const weather = weatherFrom(weatherOutcome, errors)
  return weekBundle(ctx, viewer.id, directory, { bookings, availabilities, availabilityFailed, students, instructorFlights, weather, syllabusLoad })
}
