import type { Settings } from '@core/config/schema'
import { mondayOf, type WeekPlan } from '@core/draft/weekPlan'
import type { PlanInput } from '@core/engine/plan'
import type { WeekWatch } from '@core/engine/weekWatch'
import type { DataBundle } from '@core/model/dataBundle'
import type { PlanResult } from '@core/model/planning'
import { addDays } from '@core/time/zoned'
import type { RouteWeatherResult } from '../../../shared/api'
import { todayIn } from './clock'
import type { RouteWeatherState, SideWatch } from './types'

/** Az alkalmazás állapotának tiszta segédei és állandói (refaktor-terv 5.1). */

export const EMPTY_WATCH: WeekWatch = { items: [], watched: { booked: 0, deferred: 0 } }
/** Van-e a tervben mit figyelni: FlightLoggerben lévő, hiányzó vagy halasztott igény. */
export const watchable = (r: PlanResult): boolean =>
  r.recordedInFlightLogger.length > 0 || r.deferred.length > 0 || r.missingInFlightLogger.length > 0 || r.deferredStillBooked.length > 0 || r.plannedCancels.length > 0

/** A figyelt adat ennyi idő után frissül a háttérben (hét közbeni figyelés). */
export const WATCH_REFRESH_MS = 60 * 60_000
/** Importcsomag után az ablakba visszatérve legfeljebb ilyen gyakran frissít (FLI-08). */
export const IMPORT_REFRESH_MIN_MS = 30_000
/** A háttérben letöltött hét adata ennyi ideig használható megnyitáskor újratöltés nélkül. */
export const SIDE_BUNDLE_FRESH_MS = 10 * 60_000

export const EMPTY_ROUTE_WEATHER: RouteWeatherState = { weather: {}, errors: {}, loading: [] }

/** Az útvonal-időjárás állapota a hét adatának kulcsával (hét és letöltési idő, K27). */
export type KeyedRouteWeather = RouteWeatherState & { readonly key: string }

/** A szükséges útvonal-repülőterek (vesszővel elválasztva) közül azok, amelyekről még nincs adat, hiba vagy futó kérés. */
export function missingRouteAirports(current: RouteWeatherState, needed: string): string[] {
  return needed.split(',').filter((c) => !(c in current.weather) && !(c in current.errors) && !current.loading.includes(c))
}

/** A megérkezett útvonal-előrejelzés beírása; ha közben új adat vagy hét jött, a régi válasz elvész. */
export function routeWeatherLoaded(prev: KeyedRouteWeather, routeKey: string, missing: readonly string[], r: RouteWeatherResult): KeyedRouteWeather {
  return prev.key !== routeKey && prev.key !== ''
    ? prev
    : { key: routeKey, weather: { ...prev.weather, ...r.weather }, errors: { ...prev.errors, ...r.errors }, loading: prev.loading.filter((c) => !missing.includes(c)) }
}

/** A sikertelen útvonal-kérés: a kért repülőterek mindegyike a hibát kapja. */
export function routeWeatherFailed(prev: KeyedRouteWeather, routeKey: string, missing: readonly string[], error: unknown): KeyedRouteWeather {
  return {
    key: routeKey,
    weather: prev.weather,
    errors: { ...prev.errors, ...Object.fromEntries(missing.map((c) => [c, error instanceof Error ? error.message : String(error)])) },
    loading: prev.loading.filter((c) => !missing.includes(c)),
  }
}

/** A beállítások azon része, amelynek változása új adatletöltést kíván (H16). */
export function dataAffecting(s: Settings): string {
  return JSON.stringify([s.airport, s.students.map((st) => [st.userId, st.syllabusId ?? null]).sort(), s.resources])
}

/** A hét adatában látott gépek és termek listája, a változásjelzés viszonyítási alapja (ADT-06). */
export function lastSeenOf(b: DataBundle, at: string): NonNullable<Settings['lastSeen']> {
  return { at, aircraftIds: b.snapshot.fleet.filter((a) => !a.disabled).map((a) => a.id), classroomIds: [...b.snapshot.classroomIds] }
}

/** A gépek és termek listájának változása a legutóbb látotthoz képest (ADT-06); csak élő adatnál. */
export function inventoryDiff(bundle: DataBundle | null, settings: Settings | null): { missing: string[]; added: string[] } | null {
  if (!bundle || !settings?.lastSeen || bundle.source !== 'live') return null
  const fleet = bundle.snapshot.fleet.filter((a) => !a.disabled).map((a) => a.id)
  const rooms = bundle.snapshot.classroomIds
  const seen = new Set([...settings.lastSeen.aircraftIds, ...settings.lastSeen.classroomIds])
  const now = new Set([...fleet, ...rooms])
  const missing = [...seen].filter((id) => !now.has(id))
  const added = [...now].filter((id) => !seen.has(id))
  return missing.length > 0 || added.length > 0 ? { missing, added } : null
}

/**
 * A háttérben figyelt hetek közül (az aktuális és a következő naptári hét) az első nem nyitott, amelyben van
 * javaslat vagy FlightLoggerben lévő foglalás.
 */
export function pickSideWatch(sideWatches: Readonly<Record<string, SideWatch>>, weekStart: string, timezone: string): SideWatch | null {
  const monday = mondayOf(todayIn(timezone))
  for (const ws of [monday, addDays(monday, 7)]) {
    const w = ws === weekStart ? undefined : sideWatches[ws]
    if (w && (w.watch.items.length > 0 || w.watch.watched.booked > 0)) return w
  }
  return null
}

/** Akinek a visszahozását elutasították, az kimarad a „Van még hely?” keresésből (KIT-03). */
export function restoreDismissedStudents(input: PlanInput, weekPlan: WeekPlan): string[] {
  const dismissed = new Set((weekPlan.watchDismissals ?? []).filter((d) => d.kind === 'restore').map((d) => d.requestId))
  return [...new Set(input.requests.filter((r) => dismissed.has(r.id)).flatMap((r) => r.studentIds))]
}
