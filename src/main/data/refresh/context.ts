import type { Settings } from '../../../core/config/schema'
import type { Syllabus } from '../../../core/progress/syllabus'
import { addDays, localToMs } from '../../../core/time/zoned'
import type { FlightLoggerClient } from '../../net/flightLogger/client'
import type { ForecastRequest, ForecastResponse } from '../../net/openMeteo'
import type { SkillSource } from '../blendedWeather'
import type { LectureCatalogCacheStore } from './catalog'
import type { HistoryCacheStore } from './history'
import { REUSE, weekSession, type RefreshSession, type ReusePolicy, type WeekSession } from './session'

/** A frissítés bemenete és a szakaszok közös környezete (refaktor-terv 6.3). */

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
   * A letöltött részek a főfolyamat memóriájában (fájlba nem kerülnek, mert név van bennük): a
   * névjegyzék, a listák és a hetek részei. Vele a következő frissítés csak az azóta változott
   * felhasználókat kéri le, és a `reuse` szerint a friss részeket nem tölti le újra (HJ-086).
   */
  readonly session?: RefreshSession
  /** Milyen régi részek használhatók fel kérés nélkül; alapból semmi (kézi frissítés). */
  readonly reuse?: ReusePolicy
  /**
   * A növendékek haladásának és az oktató saját repüléseinek gyorsítótára (törölhető, a
   * felhasználói adatmappában; név nincs benne, csak azonosítók). Vele a következő frissítés
   * csak az azóta változott elemeket kéri le, így kevesebb kérés megy a kéréskorlátba.
   */
  readonly historyCache?: HistoryCacheStore
}

/** Egy frissítés közös adatai: a bemenet, a hét és a mostani pillanat, a hibák listája és az előrehaladás jelzése. */
export interface RefreshContext {
  readonly deps: RefreshDeps
  readonly settings: Settings
  readonly weekStart: string
  readonly nowMs: number
  readonly tz: string
  /** A nem végzetes hibák, keletkezésük sorrendjében (a csomagba kerülnek). */
  readonly errors: string[]
  readonly weekStartMs: number
  readonly weekEndMs: number
  readonly report: (stage: string, done: number, total: number) => void
  /** A hozzárendelt növendékek. */
  readonly assigned: string[]
  /** Teljes frissítés (a `directory` módban csak a névjegyzék). */
  readonly full: boolean
  readonly reuse: ReusePolicy
  /** A letöltött részek memóriája (a hívó nélkül üres, és elvész). */
  readonly session: RefreshSession
  /** Ennek a hétnek a letöltött részei. */
  readonly week: WeekSession
}

export function refreshContext(deps: RefreshDeps, settings: Settings, weekStart: string): RefreshContext {
  const { now } = deps
  const nowMs = now.getTime()
  const tz = settings.airport?.timezone ?? 'Europe/Budapest'
  const errors: string[] = []
  const weekStartMs = localToMs(weekStart, 0, tz)
  const weekEndMs = localToMs(addDays(weekStart, 7), 0, tz)

  const report = (stage: string, done: number, total: number): void => deps.onProgress?.({ stage, done, total })
  const assigned = settings.students.map((s) => s.userId)
  const full = deps.scope !== 'directory'
  const session = deps.session ?? {}
  return { deps, settings, weekStart, nowMs, tz, errors, weekStartMs, weekEndMs, report, assigned, full, reuse: deps.reuse ?? REUSE.manual, session, week: weekSession(session, weekStart) }
}
