import { useCallback, useRef, useState, type ReactNode } from 'react'
import { AppContext } from './state/context'
import type { AppContextValue, ScreenId } from './state/types'
import { useBackgroundWatch } from './state/useBackgroundWatch'
import { useDataLoader } from './state/useDataLoader'
import { usePlannerWorker } from './state/usePlannerWorker'
import { usePlanning } from './state/usePlanning'
import { useRouteWeather } from './state/useRouteWeather'
import { useSettingsStore } from './state/useSettingsStore'
import { useWeekPlanStore } from './state/useWeekPlanStore'
import { useWeekPlanSync } from './state/useWeekPlanSync'
import { useWeekWatch } from './state/useWeekWatch'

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
  const leaveGuardRef = useRef<(() => boolean) | null>(null)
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

  // Útvonal-időjárás (E6).
  const { routeWeather, routeSnapshotWeather } = useRouteWeather({ settings, bundle, weekPlan })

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

  // Hét közbeni figyelés a nyitott hétre (E8).
  const watch = useWeekWatch({ planned, result, weekPlan, nextLocks, planner, bundle })

  // A tervezet igazítása (E9–E11): FlightLogger-átvétel, dilemma-mérőszám, automatikus feladatválasztás.
  useWeekPlanSync({ bundle, settings, weekPlan, planInput, planned, result, updatePlan })

  const navigate = useCallback((next: ScreenId, options?: { readonly settingsTab?: string }) => {
    if (leaveGuardRef.current && !leaveGuardRef.current()) return
    leaveGuardRef.current = null
    setSettingsTab(options?.settingsTab ?? null)
    setScreen(next)
    // Új képernyő: a tetejéről indul (a görgetés ne öröklődjön az előzőből).
    window.scrollTo({ top: 0 })
  }, [])
  const setLeaveGuard = useCallback((guard: (() => boolean) | null) => {
    leaveGuardRef.current = guard
  }, [])

  // Hét közbeni figyelés a háttérben, importcsomag utáni és óránkénti frissítés (E12–E21).
  const { sideWatch, openSideWatch, markImportSent } = useBackgroundWatch({
    phaseKind: phase.kind,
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
  })

  const value: AppContextValue = {
    phase,
    settings,
    bundle,
    dataLoading,
    dataBackground,
    dataProgress,
    dataError,
    routeWeather,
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
