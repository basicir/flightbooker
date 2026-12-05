import { flBookingMode } from '@core/config/schema'
import { openImportEntries } from '@core/flImport/importBookings'
import { changesInput, exportedInput, lockedCarriedIds, mondayOf, normalizeChanges, recordedInput, syncDeferred, type WeekPlan } from '@core/draft/weekPlan'
import type { WeekWatch } from '@core/engine/weekWatch'
import type { PlanResult } from '@core/model/planning'
import { routeAirports } from '@core/route/timing'
import { addDays, toIso } from '@core/time/zoned'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { api } from './bridge'
import { buildPlanInput, hasWatchable, prepareRequests } from './planInput'
import { createImportRefresher } from './importRefresh'
import { progressMap } from './progress'
import { DEFAULT_TZ, todayIn } from './state/clock'
import { AppContext } from './state/context'
import {
  EMPTY_ROUTE_WEATHER,
  EMPTY_WATCH,
  IMPORT_REFRESH_MIN_MS,
  WATCH_REFRESH_MS,
  missingRouteAirports,
  pickSideWatch,
  routeWeatherFailed,
  routeWeatherLoaded,
  watchable,
  type KeyedRouteWeather,
} from './state/helpers'
import type { AppContextValue, RouteWeatherState, SideWatch, ScreenId } from './state/types'
import { useWeekPlanStore } from './state/useWeekPlanStore'
import { useWeekPlanSync } from './state/useWeekPlanSync'
import { useDataLoader } from './state/useDataLoader'
import { usePlannerWorker } from './state/usePlannerWorker'
import { usePlanning } from './state/usePlanning'
import { useSettingsStore } from './state/useSettingsStore'

export { useApp } from './state/context'
export { todayIn, useNow } from './state/clock'
export type { RouteWeatherState, ScreenId, SideWatch } from './state/types'

/**
 * Az alkalmazás állapota. A tervet (javaslatok, dilemmák) nem tároljuk: mindig a motor
 * újrafuttatása adja a pillanatképből, a beállításokból és a döntésekből (TRV-08).
 */

export function AppProvider(props: { children: ReactNode }) {
  const { phase, setPhase, settings, setSettings, settingsRef, timezone } = useSettingsStore()
  const [screen, setScreen] = useState<ScreenId>('dashboard')
  const [settingsTab, setSettingsTab] = useState<string | null>(null)
  const { weekStart, setWeekStart, weekPlan, setWeekPlan, nextLocks, setNextLocks, sideWatches, setSideWatches, saveError, savesRef, persist, updatePlan } = useWeekPlanStore()
  const leaveGuard = useRef<(() => boolean) | null>(null)
  const { planner, now } = usePlannerWorker()

  const {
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
  } = useDataLoader({ setPhase, settings, setSettings, settingsRef, weekStart, setWeekStart, setWeekPlan, setNextLocks, setSideWatches, savesRef, persist, setScreen })

  // Útvonal-időjárás (K27, SZB-19): az útvonalas igények repülőtereire külön kérés megy, a
  // bázisé a hét adatában van. Új adatletöltés (más `fetchedAt`) vagy hét után minden újra jön.
  const [routeWeather, setRouteWeather] = useState<KeyedRouteWeather>({ ...EMPTY_ROUTE_WEATHER, key: '' })
  const routeKey = bundle ? `${bundle.snapshot.weekStart}|${bundle.fetchedAt}` : ''
  const neededAirports = weekPlan && bundle?.snapshot.weekStart === weekPlan.weekStart ? routeAirports(weekPlan.requests, settings?.airport?.icaoCode).join(',') : ''
  useEffect(() => {
    if (!settings || !bundle || neededAirports === '') return
    const current = routeWeather.key === routeKey ? routeWeather : { ...EMPTY_ROUTE_WEATHER, key: routeKey }
    const missing = missingRouteAirports(current, neededAirports)
    if (missing.length === 0) return
    // Gépelés közben ne menjen kérés minden betűre.
    const timer = setTimeout(() => {
      setRouteWeather({ ...current, loading: [...current.loading, ...missing] })
      api.fetchRouteWeather(bundle.snapshot.weekStart, missing, settings).then(
        (r) => setRouteWeather((prev) => routeWeatherLoaded(prev, routeKey, missing, r)),
        (error: unknown) => setRouteWeather((prev) => routeWeatherFailed(prev, routeKey, missing, error)),
      )
    }, 500)
    return () => clearTimeout(timer)
  }, [settings, bundle, neededAirports, routeKey, routeWeather])
  const routeWeatherNow: RouteWeatherState = routeWeather.key === routeKey ? routeWeather : EMPTY_ROUTE_WEATHER
  const routeSnapshotWeather = routeWeather.key === routeKey ? routeWeather.weather : EMPTY_ROUTE_WEATHER.weather

  // A motor bemenete, a késleltetett újratervezés (E7) és a terv műveletei. Az `autoResolve` a tervezet legfrissebb
  // állapotát a `weekPlanRef`-ből olvassa (a frissítő effektje a háttérfigyelésnél marad).
  const weekPlanRef = useRef(weekPlan)
  const { planInput, nowIso, planned, planning, planError, result, autoResolve, autoResolving, previewIssues, findOpenings, trialOpening } = usePlanning({
    bundle,
    settings,
    weekPlan,
    nextLocks,
    now,
    routeSnapshotWeather,
    planner,
    updatePlan,
    weekPlanRef,
  })

  // Hét közbeni figyelés (TRV-15): a kiszámolt terv mellett, ugyanazzal a bemenettel.
  const [watched, setWatched] = useState<{ readonly result: PlanResult; readonly watch: WeekWatch } | null>(null)
  const dismissKey = JSON.stringify(weekPlan?.watchDismissals ?? [])
  useEffect(() => {
    if (!planned || !watchable(planned.result)) return
    const r = planned.result
    let cancelled = false
    const dismissals = JSON.parse(dismissKey) as NonNullable<WeekPlan['watchDismissals']>
    // „Van még hely” a következő 2 napra (KIT-07): a haladás a hét adatából.
    const capacity = bundle && bundle.snapshot.weekStart === planned.week ? { catalog: bundle.directory.lectures, progress: progressMap(bundle, planned.input.settings) } : undefined
    planner()
      .watch(planned.input, r, { dismissals, noRestore: nextLocks, ...(capacity ? { capacity } : {}) })
      .then(
        (w) => {
          if (!cancelled) setWatched({ result: r, watch: w })
        },
        () => undefined,
      )
    return () => {
      cancelled = true
    }
  }, [planned, dismissKey, nextLocks, planner, bundle])
  const watch = !result ? null : !watchable(result) ? EMPTY_WATCH : watched?.result === result ? watched.watch : null

  // A tervezet igazítása (E9–E11): FlightLogger-átvétel, dilemma-mérőszám, automatikus feladatválasztás.
  useWeekPlanSync({ bundle, settings, weekPlan, planInput, planned, result, updatePlan })

  const navigate = useCallback((next: ScreenId, options?: { readonly settingsTab?: string }) => {
    if (leaveGuard.current && !leaveGuard.current()) return
    leaveGuard.current = null
    setSettingsTab(options?.settingsTab ?? null)
    setScreen(next)
    // Új képernyő: a tetejéről indul (a görgetés ne öröklődjön az előzőből).
    window.scrollTo({ top: 0 })
  }, [])
  const setLeaveGuard = useCallback((guard: (() => boolean) | null) => {
    leaveGuard.current = guard
  }, [])

  // ---------- Hét közbeni figyelés a háttérben (6. fejezet 9. lépés) ----------
  // Az aktuális és a következő naptári hét közül a nem nyitottat friss adattal a háttérben is
  // végigszámolja, hogy megnyitáskor az indítópult szólhasson. A nyitott hét adata óránként
  // frissül, ha az oktató épp nem szerkeszt (indítópult vagy rögzítési lista, vagy a háttérben).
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
  }, [weekPlan])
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
          const fresh = await api.refreshData(ws, s)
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
    if (phase.kind !== 'ready' || dataLoading || !bundleFetchedAt) return
    void checkOtherWeeks(weekStart)
  }, [phase.kind, dataLoading, bundleFetchedAt, weekStart, checkOtherWeeks])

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
      if (s) void loadDataRef.current(weekStartRef.current, s)
    },
  })
  useEffect(() => {
    if (phase.kind !== 'ready') return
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
  }, [phase.kind, importRefresherRef])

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
  }, [loadData, checkOtherWeeks, settingsRef, bundleWeekRef, loadingRef])
  useEffect(() => {
    if (phase.kind !== 'ready') return
    const id = setInterval(watchTick, 5 * 60_000)
    window.addEventListener('focus', watchTick)
    return () => {
      clearInterval(id)
      window.removeEventListener('focus', watchTick)
    }
  }, [phase.kind, watchTick])

  const sideWatch = useMemo((): SideWatch | null => pickSideWatch(sideWatches, weekStart, timezone), [sideWatches, weekStart, timezone])

  const openSideWatch = useCallback(async () => {
    const s = settingsRef.current
    if (!sideWatch || !s) return
    if (leaveGuard.current && !leaveGuard.current()) return
    leaveGuard.current = null
    await loadWeek(sideWatch.weekStart, s, sideWatch.bundle)
    setSettingsTab(null)
    setScreen('recording')
    window.scrollTo({ top: 0 })
  }, [sideWatch, loadWeek, settingsRef])

  const value: AppContextValue = {
    phase,
    settings,
    bundle,
    dataLoading,
    dataBackground,
    dataProgress,
    dataError,
    routeWeather: routeWeatherNow,
    weekStart,
    weekPlan,
    result,
    watch,
    sideWatch,
    openSideWatch,
    restoreLocked: nextLocks,
    planning,
    planError,
    saveError,
    inventoryChange,
    acknowledgeInventory,
    autoResolve,
    autoResolving,
    resultDecisions: result && planned ? planned.input.decisions : null,
    previewIssues,
    setLeaveGuard,
    planNow: nowIso,
    planInput,
    findOpenings,
    trialOpening,
    screen,
    settingsTab,
    timezone,
    navigate,
    saveSettings,
    finishSetup,
    refresh,
    setWeek,
    updatePlan,
    resetApp,
    markImportSent,
  }
  return <AppContext.Provider value={value}>{props.children}</AppContext.Provider>
}
