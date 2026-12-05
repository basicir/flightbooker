import type { Settings } from '@core/config/schema'
import { adoptFlightLoggerBookings, applyCompletedChanges, type WeekPlan } from '@core/draft/weekPlan'
import type { PlanInput } from '@core/engine/plan'
import type { DataBundle } from '@core/model/dataBundle'
import type { PlanResult } from '@core/model/planning'
import { useEffect } from 'react'
import { prepareRequests } from '../planInput'
import type { Planned } from './types'

export interface WeekPlanSyncInput {
  readonly bundle: DataBundle | null
  readonly settings: Settings | null
  readonly weekPlan: WeekPlan | null
  readonly planInput: PlanInput | null
  readonly planned: Planned | null
  /** A megjelenített terv (csak a mostani bemenet hetére). */
  readonly result: PlanResult | null
  readonly updatePlan: (change: (plan: WeekPlan) => WeekPlan) => void
}

/**
 * A tervezet igazítása a friss adathoz és a kiszámolt tervhez (refaktor-terv 5.3): FlightLogger-átvétel,
 * dilemma-mérőszám, automatikus feladatválasztás (E9–E11, ebben a sorrendben, a `useWeekWatch` után).
 */
export function useWeekPlanSync({ bundle, settings, weekPlan, planInput, planned, result, updatePlan }: WeekPlanSyncInput): void {
  // A FlightLogger friss adatának átvétele a tervezetbe, csak a mostani bemenet eredményéből (egy
  // közben módosított tervezetre ne kerüljön vissza régi párosítás):
  // - a FlightLoggerben (a frissítés szerint) már elvégzett tervbe tett változtatások lezárása (9.7);
  // - a megtalált foglalások rögzítettek lesznek, és onnantól az azonosítójuk szerint követjük őket
  //   (FLI-18): az ott átírt foglalás nem lesz újra felviendő, a lemondott eltérésként jelenik meg.
  useEffect(() => {
    if (!result || !weekPlan || !planned || planned.week !== weekPlan.weekStart || planned.input !== planInput) return
    const generatedAt = planned.input.snapshot.generatedAt
    const sync = (p: WeekPlan): WeekPlan => adoptFlightLoggerBookings(applyCompletedChanges(p, result.completedChanges, new Date().toISOString()), result.recordedInFlightLogger, generatedAt)
    if (sync(weekPlan) !== weekPlan) updatePlan(sync)
  }, [result, weekPlan, planned, planInput, updatePlan])

  // Mérőszám (U10): a legtöbb egyszerre nyitott dilemma.
  const dilemmaCount = result?.dilemmas.length ?? 0
  useEffect(() => {
    if (weekPlan?.metrics && dilemmaCount > weekPlan.metrics.maxDilemmas) {
      updatePlan((p) => (p.metrics && dilemmaCount > p.metrics.maxDilemmas ? { ...p, metrics: { ...p.metrics, maxDilemmas: dilemmaCount } } : p))
    }
  }, [dilemmaCount, weekPlan?.metrics, updatePlan])

  // Automatikus feladatválasztás (7.5, SZB-02): az automatikus módú igények feladata a
  // haladáshoz igazodik (adatfrissítés, revízióváltás, igény felvétele vagy törlése után).
  // A nem kézi briefing- és debriefing-idők a beállításokat és a feladatot követik.
  // A FlightLoggerben már lefoglalt igény a foglalás feladatát tartja (9.6).
  useEffect(() => {
    if (!bundle || !settings || !weekPlan || bundle.snapshot.weekStart !== weekPlan.weekStart) return
    const next = prepareRequests(bundle, settings, weekPlan)
    if (next.some((r, i) => r !== weekPlan.requests[i])) updatePlan((p) => ({ ...p, requests: prepareRequests(bundle, settings, p) }))
  }, [bundle, settings, weekPlan, updatePlan])
}
