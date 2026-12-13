import type { Booking, Classroom, FleetAircraft, SchoolClass, Viewer } from '../../net/flightLogger/types'
import type { RefreshMode } from '../../../shared/api'
import type { PlanningWeather } from '../blendedWeather'
import type { UserDirectoryCache } from './directory'

/**
 * A FlightLogger-kérések takarékossága (HJ-086): a már letöltött részek a főfolyamat memóriájában, az alkalmazás
 * futásáig, és a szabály, hogy melyik frissítés mit használhat fel belőlük. Fájlba semmi nem kerül (név és komment is
 * lehet bennük); a gyorsítótár törlése és a kulcs cseréje üríti.
 */

/** Egy letöltött rész és a letöltés kezdete (ms). */
export interface Timed<T> {
  readonly at: number
  readonly value: T
}

/** Egy ráérési esemény a pillanatkép alakjában. */
export type AvailabilityEvents = ReadonlyArray<{ readonly start: string; readonly end: string; readonly unavailable: boolean }>

/** Egy hét letöltött részei (csak az importcsomag utáni gyors frissítés használja fel). */
export interface WeekSession {
  /** A hét foglalásai az ablakkal; a `fullAt` az utolsó teljes letöltés ideje. */
  bookings?: Timed<readonly Booking[]> & { readonly fullAt: number; readonly fromMs: number; readonly toMs: number }
  readonly availability: Map<string, Timed<AvailabilityEvents>>
  /** Az időjárás a repülőtérrel együtt (más repülőtérre nem jó). */
  weather?: Timed<PlanningWeather> & { readonly place: string }
}

export interface RefreshSession extends UserDirectoryCache {
  viewer?: Timed<Viewer>
  aircraft?: Timed<readonly FleetAircraft[]>
  classrooms?: Timed<readonly Classroom[]>
  classes?: Timed<readonly SchoolClass[]>
  weeks?: Map<string, WeekSession>
}

/** Milyen régi letöltött rész használható még fel kérés nélkül (ms); 0: mindig új kérés. */
export interface ReusePolicy {
  /** Ritkán változó listák: a kulcs tulajdonosa, gépek, termek, személyek, osztályok, feladatlista. */
  readonly listsMs: number
  /** A hetek közös részei: haladás, saját repülések, korábbi foglalások. */
  readonly sharedMs: number
  /** A hét saját részei: foglalások (az újabbakkal és a törlésekkel kiegészítve), ráérések, időjárás. */
  readonly weekMs: number
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE

/**
 * A frissítés fajtái (`RefreshMode`):
 * - `manual`: a felhasználó kérte (Frissítés gomb): minden rész friss;
 * - `auto`: hétváltás, óránkénti és háttérfrissítés: a hét foglalásai, ráérései és időjárása mindig friss;
 * - `bookings`: importcsomag után visszatérve (FLI-08): csak az új, módosított és törölt foglalások kellenek.
 */
export const REUSE: Readonly<Record<RefreshMode, ReusePolicy>> = {
  manual: { listsMs: 0, sharedMs: 0, weekMs: 0 },
  auto: { listsMs: 4 * HOUR, sharedMs: 10 * MINUTE, weekMs: 0 },
  bookings: { listsMs: 4 * HOUR, sharedMs: HOUR, weekMs: HOUR },
}

/** Felhasználható-e még a `at` időpontban letöltött rész. */
export function isRecent(at: number, nowMs: number, maxAgeMs: number): boolean {
  return Number.isFinite(at) && at <= nowMs && nowMs - at < maxAgeMs
}

/** A megőrzött rész, ha elég friss; különben letöltés, és a siker megőrzése. */
export async function reuseOr<T>(known: Timed<T> | undefined, nowMs: number, maxAgeMs: number, fetch: () => Promise<T>, keep: (entry: Timed<T>) => void): Promise<T> {
  if (known && isRecent(known.at, nowMs, maxAgeMs)) return known.value
  const value = await fetch()
  keep({ at: nowMs, value })
  return value
}

/** Ennyi hét részei maradnak a memóriában. */
const MAX_WEEKS = 6

export function weekSession(session: RefreshSession, weekStart: string): WeekSession {
  const weeks = (session.weeks ??= new Map())
  const week = weeks.get(weekStart) ?? { availability: new Map() }
  // A legutóbb használt a végére kerül, a legrégebbi kiesik.
  weeks.delete(weekStart)
  weeks.set(weekStart, week)
  for (const key of weeks.keys()) {
    if (weeks.size <= MAX_WEEKS) break
    weeks.delete(key)
  }
  return week
}

/** Minden megőrzött rész eldobása (gyorsítótár törlése, kulcscsere). */
export function clearSession(session: RefreshSession): void {
  delete session.value
  delete session.viewer
  delete session.aircraft
  delete session.classrooms
  delete session.classes
  delete session.weeks
}
