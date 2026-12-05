import type { WeekPlan } from '@core/draft/weekPlan'
import type { WeekWatch } from '@core/engine/weekWatch'
import type { DataBundle } from '@core/model/dataBundle'
import type { PlanResult } from '@core/model/planning'
import { useEffect, useState } from 'react'
import type { Planner } from '../planner'
import { progressMap } from '../progress'
import { EMPTY_WATCH, watchable } from './helpers'
import type { Planned } from './types'

export interface WeekWatchInput {
  readonly planned: Planned | null
  /** A megjelenített terv (csak a mostani bemenet hetére). */
  readonly result: PlanResult | null
  readonly weekPlan: WeekPlan | null
  readonly nextLocks: readonly string[]
  readonly planner: () => Planner
  readonly bundle: DataBundle | null
}

/**
 * Hét közbeni figyelés a nyitott hétre (refaktor-terv 5.6, TRV-15). Az effektje (E8) a késleltetett újratervezés
 * (E7) után, a tervezet igazítása (E9–E11) előtt következik. `null`, amíg számol, vagy nincs terv.
 */
export function useWeekWatch({ planned, result, weekPlan, nextLocks, planner, bundle }: WeekWatchInput): WeekWatch | null {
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
  return watch
}
