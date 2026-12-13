import { flBookingMode, type Settings } from '@core/config/schema'
import { changesInput, exportedInput, lockedCarriedIds, mondayOf, normalizeChanges, recordedInput, syncDeferred, type WeekPlan } from '@core/draft/weekPlan'
import { openImportEntries } from '@core/flImport/importBookings'
import type { DataBundle } from '@core/model/dataBundle'
import type { PlanResult } from '@core/model/planning'
import { addDays, toIso } from '@core/time/zoned'
import { useCallback, useEffect, useMemo, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react'
import type { RefreshMode } from '../../../shared/api'
import { api } from '../bridge'
import { createImportRefresher, type ImportRefresher } from '../importRefresh'
import { buildPlanInput, hasWatchable, prepareRequests } from '../planInput'
import type { Planner } from '../planner'
import { progressMap } from '../progress'
import { DEFAULT_TZ, todayIn } from './clock'
import { IMPORT_REFRESH_MIN_MS, WATCH_REFRESH_MS, pickSideWatch } from './helpers'
import type { Phase, ScreenId, SideWatch } from './types'

export interface BackgroundWatchInput {
  readonly phaseKind: Phase['kind']
  readonly settings: Settings | null
  readonly settingsRef: RefObject<Settings | null>
  readonly timezone: string
  readonly screen: ScreenId
  readonly setScreen: Dispatch<SetStateAction<ScreenId>>
  readonly setSettingsTab: Dispatch<SetStateAction<string | null>>
  /** Képernyőváltás előtti kérdés (például mentetlen beállításoknál, H16). */
  readonly leaveGuardRef: RefObject<(() => boolean) | null>
  readonly weekStart: string
  readonly weekPlan: WeekPlan | null
  /** A tervezet legfrissebb állapota; a frissítő effektje (E15) itt van. */
  readonly weekPlanRef: RefObject<WeekPlan | null>
  readonly sideWatches: Readonly<Record<string, SideWatch>>
  readonly setSideWatches: Dispatch<SetStateAction<Readonly<Record<string, SideWatch>>>>
  readonly bundle: DataBundle | null
  readonly dataLoading: boolean
  readonly bundleWeekRef: RefObject<string | null>
  readonly loadingRef: RefObject<boolean>
  /** Az importcsomag utáni frissítés; itt jön létre, a betöltés jelez neki. */
  readonly importRefresherRef: RefObject<ImportRefresher | null>
  readonly loadData: (ws: string, s: Settings, mode?: RefreshMode) => Promise<void>
  readonly loadWeek: (ws: string, s: Settings, prefetched?: DataBundle) => Promise<void>
  /** A megjelenített terv (csak a mostani bemenet hetére). */
  readonly result: PlanResult | null
  readonly planner: () => Planner
}

export interface BackgroundWatch {
  readonly sideWatch: SideWatch | null
  readonly openSideWatch: () => Promise<void>
  readonly markImportSent: () => void
}

/**
 * Hét közbeni figyelés a háttérben (refaktor-terv 5.6; koncepció 6. fejezet 9. lépés). Az aktuális és a következő
 * naptári hét közül a nem nyitottat friss adattal a háttérben is végigszámolja, hogy megnyitáskor az indítópult
 * szólhasson. A nyitott hét adata óránként frissül, ha az oktató épp nem szerkeszt (indítópult vagy rögzítési lista,
 * vagy a háttérben); importcsomag után az ablakba visszatérve azonnal (FLI-08). Az effektjei (E12–E21) az
 * `AppProvider` utolsó effektjei.
 */
export function useBackgroundWatch({
  phaseKind,
  settings,
  settingsRef,
  timezone,
  screen,
  setScreen,
  setSettingsTab,
  leaveGuardRef,
  weekStart,
  weekPlan,
  weekPlanRef,
  sideWatches,
  setSideWatches,
  bundle,
  dataLoading,
  bundleWeekRef,
  loadingRef,
  importRefresherRef,
  loadData,
  loadWeek,
  result,
  planner,
}: BackgroundWatchInput): BackgroundWatch {
  const sideRunning = useRef(false)
  const sideWatchesRef = useRef(sideWatches)
  useEffect(() => {
    sideWatchesRef.current = sideWatches
  }, [sideWatches])
  const weekStartRef = useRef(weekStart)
  useEffect(() => {
    weekStartRef.current = weekStart
  }, [weekStart])
  const bundleFetchedAt = bundle?.fetchedAt
  const bundleFetchedAtRef = useRef(bundleFetchedAt)
  useEffect(() => {
    bundleFetchedAtRef.current = bundleFetchedAt
  }, [bundleFetchedAt])
  useEffect(() => {
    weekPlanRef.current = weekPlan
  }, [weekPlan, weekPlanRef])
  const screenRef = useRef(screen)
  useEffect(() => {
    screenRef.current = screen
  }, [screen])
  const checkOtherWeeks = useCallback(
    async (openWeek: string) => {
      const s = settingsRef.current
      if (!s || sideRunning.current || loadingRef.current) return
      sideRunning.current = true
      try {
        const monday = mondayOf(todayIn(s.airport?.timezone ?? DEFAULT_TZ))
        for (const ws of [monday, addDays(monday, 7)]) {
          if (ws === openWeek || loadingRef.current) continue
          const known = sideWatchesRef.current[ws]
          if (known && Date.now() - known.checkedMs < WATCH_REFRESH_MS) continue
          const saved = await api.loadWeekPlan(ws).catch(() => null)
          if (!saved || !hasWatchable(saved)) continue
          const previous = (await api.loadWeekPlan(addDays(ws, -7)).catch(() => null)) ?? undefined
          const locks = lockedCarriedIds(await api.loadWeekPlan(addDays(ws, 7)).catch(() => null), ws)
          // A nyitott hét letöltését nem szakítja meg (a főfolyamat egyszerre egy letöltést futtat).
          if (loadingRef.current) break
          const fresh = await api.refreshData(ws, s, { mode: 'auto' })
          if (weekStartRef.current === ws) continue
          const synced = normalizeChanges(syncDeferred(saved, previous))
          const wp: WeekPlan = { ...synced, requests: prepareRequests(fresh, s, synced) }
          const input = buildPlanInput(fresh, s, { requests: wp.requests, decisions: wp.decisions, previousPlan: wp.previousPlan, recorded: recordedInput(wp), changes: changesInput(wp), exported: exportedInput(wp) }, toIso(Date.now()))
          const base = await planner().plan(input)
          const w = await planner().watch(input, base, { dismissals: wp.watchDismissals ?? [], noRestore: locks, capacity: { catalog: fresh.directory.lectures, progress: progressMap(fresh, s) } })
          setSideWatches((all) => (weekStartRef.current === ws ? all : { ...all, [ws]: { weekStart: ws, watch: w, fetchedAt: fresh.fetchedAt, bundle: fresh, requests: wp.requests, checkedMs: Date.now() } }))
        }
      } catch {
        // A háttérfigyelés hibája (például megszakított letöltés) nem zavarja a munkát; a következő körben újra próbálja.
      } finally {
        sideRunning.current = false
      }
    },
    [planner, settingsRef, setSideWatches, loadingRef],
  )

  // A nyitott hét betöltése után a többi figyelt hét is sorra kerül.
  useEffect(() => {
    if (phaseKind !== 'ready' || dataLoading || !bundleFetchedAt) return
    void checkOtherWeeks(weekStart)
  }, [phaseKind, dataLoading, bundleFetchedAt, weekStart, checkOtherWeeks])

  // Importcsomag után (FLI-08): az ablakba visszatérve azonnal frissít, amíg van nyitott importtétel.
  const importOpen = useMemo(
    () => (settings && result && weekPlan && bundle && flBookingMode(settings) === 'import' ? openImportEntries(result, weekPlan, bundle.snapshot.bookings).length > 0 : false),
    [settings, result, weekPlan, bundle],
  )
  const importSentRef = useRef(false)
  const importOpenRef = useRef(importOpen)
  useEffect(() => {
    importOpenRef.current = importOpen
    if (!importOpen) importSentRef.current = false
  }, [importOpen])
  const markImportSent = useCallback(() => {
    importSentRef.current = true
  }, [])
  const loadDataRef = useRef(loadData)
  useEffect(() => {
    loadDataRef.current = loadData
  }, [loadData])
  // A korláton belül elnyelt visszatérés a korlát lejártakor, a futó letöltés alatti a letöltés végén pótlódik (HJ-033).
  importRefresherRef.current ??= createImportRefresher({
    minIntervalMs: IMPORT_REFRESH_MIN_MS,
    state: () => {
      const fetched = bundleWeekRef.current === weekStartRef.current ? bundleFetchedAtRef.current : undefined
      if (!settingsRef.current || !fetched || !importSentRef.current || !importOpenRef.current) return 'off'
      return loadingRef.current ? 'busy' : 'ready'
    },
    refresh: () => {
      const s = settingsRef.current
      // Csak a foglalások változásai kellenek: a többi részre nem megy kérés (HJ-086).
      if (s) void loadDataRef.current(weekStartRef.current, s, 'bookings')
    },
  })
  useEffect(() => {
    if (phaseKind !== 'ready') return
    const importTick = (): void => importRefresherRef.current?.tick()
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') importTick()
    }
    window.addEventListener('focus', importTick)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('focus', importTick)
      document.removeEventListener('visibilitychange', onVisible)
      importRefresherRef.current?.dispose()
    }
  }, [phaseKind, importRefresherRef])

  // Óránkénti frissítés, ha az oktató épp nem szerkeszt; az ablak előtérbe kerülésekor is.
  const watchTick = useCallback(() => {
    const s = settingsRef.current
    const fetched = bundleWeekRef.current === weekStartRef.current ? bundleFetchedAtRef.current : undefined
    if (!s || loadingRef.current || !fetched) return
    const idle = document.hidden || screenRef.current === 'dashboard' || screenRef.current === 'recording'
    if (idle && Date.now() - Date.parse(fetched) >= WATCH_REFRESH_MS && weekPlanRef.current && hasWatchable(weekPlanRef.current)) {
      void loadData(weekStartRef.current, s)
      return
    }
    void checkOtherWeeks(weekStartRef.current)
  }, [loadData, checkOtherWeeks, settingsRef, bundleWeekRef, loadingRef, weekPlanRef])
  useEffect(() => {
    if (phaseKind !== 'ready') return
    const id = setInterval(watchTick, 5 * 60_000)
    window.addEventListener('focus', watchTick)
    return () => {
      clearInterval(id)
      window.removeEventListener('focus', watchTick)
    }
  }, [phaseKind, watchTick])

  const sideWatch = useMemo((): SideWatch | null => pickSideWatch(sideWatches, weekStart, timezone), [sideWatches, weekStart, timezone])

  const openSideWatch = useCallback(async () => {
    const s = settingsRef.current
    if (!sideWatch || !s) return
    if (leaveGuardRef.current && !leaveGuardRef.current()) return
    leaveGuardRef.current = null
    await loadWeek(sideWatch.weekStart, s, sideWatch.bundle)
    setSettingsTab(null)
    setScreen('recording')
    window.scrollTo({ top: 0 })
  }, [sideWatch, loadWeek, settingsRef, leaveGuardRef, setScreen, setSettingsTab])

  return { sideWatch, openSideWatch, markImportSent }
}
