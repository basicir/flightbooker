import { useCallback, useEffect, useRef } from 'react'
import { createPlanner, type Planner } from '../planner'
import { useNow } from './clock'

export interface PlannerWorker {
  /** A tervező szál (lustán jön létre). */
  readonly planner: () => Planner
  /** A tervezés pillanata (ms), ötpercenként frissítve (H20). */
  readonly now: number
}

/**
 * A tervező szál és a tervezés pillanata (refaktor-terv 5.5). Az effektjei (E3: a szál leállítása, E4: a `useNow`
 * időzítője) a `useWeekPlanStore` után, a `useDataLoader` előtt következnek.
 */
export function usePlannerWorker(): PlannerWorker {
  // A tervező szál lustán jön létre; leváláskor leáll (StrictMode-ban a React egyszer le- és
  // visszacsatol, ezért a következő használat újra létrehozza).
  const plannerRef = useRef<Planner | null>(null)
  const planner = useCallback((): Planner => (plannerRef.current ??= createPlanner()), [])
  useEffect(
    () => () => {
      plannerRef.current?.dispose()
      plannerRef.current = null
    },
    [],
  )
  // A tervezés pillanata a tényleges idő (H20), ötpercenként frissítve.
  const now = useNow(5 * 60_000)
  return { planner, now }
}
