import { pruneBlockedPeriods } from '@core/config/blockedPeriods'
import { createDefaultSettings } from '@core/config/defaults'
import type { Settings } from '@core/config/schema'
import { createWeekPlan, defaultWeekStart, lockedCarriedIds, normalizeChanges, syncDeferred, type WeekPlan } from '@core/draft/weekPlan'
import type { DataBundle } from '@core/model/dataBundle'
import { addDays } from '@core/time/zoned'
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react'
import type { RefreshMode, RefreshProgress } from '../../../shared/api'
import { api } from '../bridge'
import type { ImportRefresher } from '../importRefresh'
import type { PendingSaves } from '../pendingSaves'
import { DEFAULT_TZ, todayIn } from './clock'
import { SIDE_BUNDLE_FRESH_MS, dataAffecting, inventoryDiff, lastSeenOf } from './helpers'
import type { Phase, ScreenId, SideWatch } from './types'

export interface DataLoaderInput {
  readonly setPhase: Dispatch<SetStateAction<Phase>>
  readonly settings: Settings | null
  readonly setSettings: Dispatch<SetStateAction<Settings | null>>
  readonly settingsRef: RefObject<Settings | null>
  readonly weekStart: string
  readonly setWeekStart: Dispatch<SetStateAction<string>>
  readonly setWeekPlan: Dispatch<SetStateAction<WeekPlan | null>>
  readonly setNextLocks: Dispatch<SetStateAction<readonly string[]>>
  readonly setSideWatches: Dispatch<SetStateAction<Readonly<Record<string, SideWatch>>>>
  readonly savesRef: RefObject<PendingSaves | null>
  readonly persist: (plan: WeekPlan) => void
  readonly setScreen: Dispatch<SetStateAction<ScreenId>>
}

export interface DataLoader {
  readonly bundle: DataBundle | null
  readonly dataLoading: boolean
  /** A frissítés a háttérben fut (a hétre már van megjelenített adat). */
  readonly dataBackground: boolean
  readonly dataProgress: RefreshProgress | null
  readonly dataError: string | null
  /** A megjelenített adat hete (a háttérfrissítés eldöntéséhez). */
  readonly bundleWeekRef: RefObject<string | null>
  /** Fut-e a nyitott hét letöltése (a háttérfigyelés ilyenkor nem indul, hogy ne szakítsa meg). */
  readonly loadingRef: RefObject<boolean>
  /** Importcsomag utáni frissítés (FLI-08, HJ-033): a háttérfigyelés hozza létre, minden letöltés végén jelzünk neki. */
  readonly importRefresherRef: RefObject<ImportRefresher | null>
  readonly loadData: (ws: string, s: Settings, mode?: RefreshMode) => Promise<void>
  readonly loadWeek: (ws: string, s: Settings, prefetched?: DataBundle) => Promise<void>
  readonly saveSettings: (s: Settings) => Promise<void>
  readonly finishSetup: (s: Settings) => Promise<void>
  readonly refresh: (mode?: RefreshMode) => Promise<void>
  readonly setWeek: (ws: string) => Promise<void>
  readonly resetApp: (options?: { clearApiKey?: boolean }) => Promise<void>
  /** A gépek és termek listájának változása a legutóbb látotthoz képest (ADT-06). */
  readonly inventoryChange: { readonly missing: readonly string[]; readonly added: readonly string[] } | null
  readonly acknowledgeInventory: () => Promise<void>
}

/**
 * A hét adatának és tervezetének betöltése, az indulás és a beállítások mentése (refaktor-terv 5.4). Az effektje (E5,
 * indulás) a tervező szál és a `useNow` után, az útvonal-időjárás előtt következik.
 */
export function useDataLoader({
  setPhase,
  settings,
  setSettings,
  settingsRef,
  weekStart,
  setWeekStart,
  setWeekPlan,
  setNextLocks,
  setSideWatches,
  savesRef,
  persist,
  setScreen,
}: DataLoaderInput): DataLoader {
  const [bundle, setBundle] = useState<DataBundle | null>(null)
  const [dataLoading, setDataLoading] = useState(false)
  const [dataBackground, setDataBackground] = useState(false)
  /** A legutóbb indított frissítés sorszáma: a korábbi (például másik hétre szóló) eredmény elvész. */
  const refreshToken = useRef(0)
  /** A legutóbb indított hétváltás sorszáma (HJ-032): a korábbi hét később érkező tervezete és adata nem írja felül. */
  const weekToken = useRef(0)
  /** Importcsomag utáni frissítés (FLI-08, HJ-033): minden letöltés végén jelzünk neki. */
  const importRefresherRef = useRef<ImportRefresher | null>(null)
  /** A megjelenített adat hete (a háttérfrissítés eldöntéséhez). */
  const bundleWeekRef = useRef<string | null>(null)
  /** Fut-e a nyitott hét letöltése (a háttérfigyelés ilyenkor nem indul, hogy ne szakítsa meg). */
  const loadingRef = useRef(false)
  const [dataProgress, setDataProgress] = useState<RefreshProgress | null>(null)
  const [dataError, setDataError] = useState<string | null>(null)

  const showBundle = useCallback((b: DataBundle) => {
    bundleWeekRef.current = b.snapshot.weekStart
    setBundle(b)
  }, [])

  /**
   * Friss adat letöltése. Ha a hétre már van megjelenített adat (például a gyorsítótárból),
   * a letöltés a háttérben fut, és a felület közben használható; egyébként blokkol. A `mode` szerint a
   * nemrég letöltött részekre nem megy új FlightLogger-kérés (HJ-086).
   */
  const loadData = useCallback(
    async (ws: string, s: Settings, mode: RefreshMode = 'auto') => {
      const token = ++refreshToken.current
      loadingRef.current = true
      setDataLoading(true)
      setDataBackground(bundleWeekRef.current === ws)
      setDataError(null)
      setDataProgress(null)
      const unsubscribe = api.onRefreshProgress((p) => {
        if (token === refreshToken.current) setDataProgress(p)
      })
      try {
        const fresh = await api.refreshData(ws, s, { mode })
        if (token === refreshToken.current) showBundle(fresh)
        // Az első élő letöltés után a gépek és termek listája lesz a viszonyítási alap (ADT-06).
        const latest = settingsRef.current ?? s
        if (fresh.source === 'live' && latest.lastSeen === null && fresh.snapshot.fleet.length > 0) {
          const next: Settings = { ...latest, lastSeen: lastSeenOf(fresh, new Date().toISOString()) }
          await api.saveSettings(next)
          setSettings(next)
        }
      } catch (error) {
        if (token === refreshToken.current) setDataError(error instanceof Error ? error.message : String(error))
      } finally {
        unsubscribe()
        if (token === refreshToken.current) {
          loadingRef.current = false
          setDataLoading(false)
          setDataBackground(false)
          setDataProgress(null)
          importRefresherRef.current?.refreshEnded()
        }
      }
    },
    [showBundle, setSettings, settingsRef],
  )

  const loadWeek = useCallback(
    async (ws: string, s: Settings, prefetched?: DataBundle) => {
      const token = ++weekToken.current
      /** Közben újabb hétváltás indult: ennek a betöltésnek az eredménye már nem kell (HJ-032). */
      const superseded = (): boolean => token !== weekToken.current
      // Az előző hét függő mentése most íródik ki (HJ-029).
      void savesRef.current?.flush()
      setWeekStart(ws)
      // A nyitott hét figyelése élőben megy; a háttéreredménye elavulna.
      setSideWatches((all) => {
        if (!(ws in all)) return all
        const { [ws]: _drop, ...rest } = all
        return rest
      })
      const existing = await api.loadWeekPlan(ws)
      const previous = (await api.loadWeekPlan(addDays(ws, -7))) ?? undefined
      const following = await api.loadWeekPlan(addDays(ws, 7)).catch(() => null)
      if (superseded()) return
      // A következő héten már eldöntött halasztott másolat nem hozható vissza (H07).
      setNextLocks(lockedCarriedIds(following, ws))
      // A halasztások a hét minden megnyitásakor szinkronizálódnak az előző héttel (H07); a FlightLogger-
      // jelölések a döntésekhez igazodnak (9.7; például a régebbi tervezet közös foglalásának társa, KBR-13).
      const next = existing ? normalizeChanges(syncDeferred(existing, previous)) : createWeekPlan(ws, new Date().toISOString(), previous)
      setWeekPlan(next)
      if (next !== existing) persist(next)
      // A háttérben épp letöltött adat újratöltés nélkül használható.
      if (prefetched && prefetched.snapshot.weekStart === ws && Date.now() - Date.parse(prefetched.fetchedAt) < SIDE_BUNDLE_FRESH_MS) {
        // A még futó (másik heti) letöltés eredménye már nem kell: leáll, és a betöltés állapota is.
        if (loadingRef.current) void api.cancelRefresh()
        refreshToken.current++
        loadingRef.current = false
        setDataLoading(false)
        setDataBackground(false)
        setDataProgress(null)
        setDataError(null)
        showBundle(prefetched)
        return
      }
      // Az utoljára letöltött adat azonnal megjelenik; a friss a háttérben jön.
      const cached = await api.loadCachedData(ws).catch(() => null)
      if (superseded()) return
      if (cached) showBundle(cached)
      await loadData(ws, s)
    },
    [loadData, showBundle, persist, savesRef, setNextLocks, setSideWatches, setWeekPlan, setWeekStart],
  )

  useEffect(() => {
    void (async () => {
      const loaded = await api.loadSettings()
      if (loaded.status === 'invalid') {
        setPhase({ kind: 'error', errors: [`A beállítási fájl hibás, a másolata: ${loaded.backupPath}`, ...loaded.errors] })
        return
      }
      if (loaded.status === 'missing') {
        setPhase({ kind: 'setup', draft: loaded.settings })
        return
      }
      // Az elmúlt tiltott időszakok nem foglalnak helyet: betöltéskor törlődnek (SZB-14).
      const settings = pruneBlockedPeriods(loaded.settings, Date.now())
      if (settings !== loaded.settings) await api.saveSettings(settings).catch(() => undefined)
      setSettings(settings)
      setPhase({ kind: 'ready' })
      const tz = settings.airport?.timezone ?? DEFAULT_TZ
      await loadWeek(defaultWeekStart(todayIn(tz)), settings)
    })()
  }, [loadWeek, setPhase, setSettings])

  const saveSettings = useCallback(
    async (s: Settings) => {
      await api.saveSettings(s)
      const before = settings
      setSettings(s)
      // Adatot érintő változásnál (növendékek, adatforrás, repülőtér, feladatsorok) a hét
      // adata újratöltődik (H16); a motor különben a hiányzó ráérést szabadnak venné.
      if (before && dataAffecting(before) !== dataAffecting(s)) await loadData(weekStart, s)
    },
    [settings, loadData, weekStart, setSettings],
  )

  const finishSetup = useCallback(
    async (s: Settings) => {
      await api.saveSettings(s)
      setSettings(s)
      setPhase({ kind: 'ready' })
      await loadWeek(defaultWeekStart(todayIn(s.airport?.timezone ?? DEFAULT_TZ)), s)
    },
    [loadWeek, setPhase, setSettings],
  )

  const refresh = useCallback(async (mode: RefreshMode = 'manual') => {
    if (settings) await loadData(weekStart, settings, mode)
  }, [loadData, settings, weekStart])

  const setWeek = useCallback(
    async (ws: string) => {
      if (settings) await loadWeek(ws, settings)
    },
    [loadWeek, settings],
  )

  const resetApp = useCallback(async (options?: { clearApiKey?: boolean }) => {
    savesRef.current?.cancelAll()
    await api.resetAll(options)
    setSettings(null)
    bundleWeekRef.current = null
    setBundle(null)
    setWeekPlan(null)
    setScreen('dashboard')
    const fresh = createDefaultSettings()
    setPhase({ kind: 'setup', draft: fresh })
  }, [setPhase, setSettings, savesRef, setWeekPlan, setScreen])

  // A gépek és termek listájának változása (ADT-06): az eltűnt vagy új gép jelzést kap.
  const inventoryChange = useMemo(() => inventoryDiff(bundle, settings), [bundle, settings])

  const rememberInventory = useCallback(
    async (b: DataBundle, s: Settings) => {
      const next: Settings = { ...s, lastSeen: lastSeenOf(b, new Date().toISOString()) }
      await api.saveSettings(next)
      setSettings(next)
    },
    [setSettings],
  )
  const acknowledgeInventory = useCallback(async () => {
    if (bundle && settings) await rememberInventory(bundle, settings)
  }, [bundle, settings, rememberInventory])

  return {
    bundle,
    dataLoading,
    dataBackground,
    dataProgress,
    dataError,
    bundleWeekRef,
    loadingRef,
    importRefresherRef,
    loadData,
    loadWeek,
    saveSettings,
    finishSetup,
    refresh,
    setWeek,
    resetApp,
    inventoryChange,
    acknowledgeInventory,
  }
}
