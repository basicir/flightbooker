import type { Settings } from '@core/config/schema'
import { sameDecisions } from '@core/draft/decisionList'
import { changesInput, exportedInput, recordedInput, type WeekPlan } from '@core/draft/weekPlan'
import type { PlanInput } from '@core/engine/plan'
import type { DataBundle } from '@core/model/dataBundle'
import type { Decision, DecisionIssue, PlanResult } from '@core/model/planning'
import type { AirportWeather } from '@core/model/route'
import { toIso } from '@core/time/zoned'
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { OpeningsList, TrialView } from '../openingsSession'
import { buildPlanInput } from '../planInput'
import type { Planner } from '../planner'
import { progressMap } from '../progress'
import { restoreDismissedStudents } from './helpers'
import type { Planned } from './types'

export interface PlanningInput {
  readonly bundle: DataBundle | null
  readonly settings: Settings | null
  readonly weekPlan: WeekPlan | null
  /** A következő hét már eldöntött halasztott másolatainak forrása (nem hozható vissza, H07). */
  readonly nextLocks: readonly string[]
  /** A tervezés pillanata (ms, a `usePlannerWorker`-ből). */
  readonly now: number
  /** Az útvonal-repülőterek előrejelzése a mostani hét adatához. */
  readonly routeSnapshotWeather: Readonly<Record<string, AirportWeather>>
  readonly planner: () => Planner
  readonly updatePlan: (change: (plan: WeekPlan) => WeekPlan) => void
  /** A tervezet legfrissebb állapota (az `autoResolve` az eredmény elavulását ezen méri, HJ-031). */
  readonly weekPlanRef: RefObject<WeekPlan | null>
}

export interface Planning {
  readonly planInput: PlanInput | null
  /** A tervezés pillanata ISO-időként (ötpercre lefelé kerekítve). */
  readonly nowIso: string
  readonly planned: Planned | null
  readonly planning: boolean
  readonly planError: string | null
  /** A megjelenített terv: csak a mostani bemenet hetére. */
  readonly result: PlanResult | null
  readonly autoResolve: () => Promise<number>
  readonly autoResolving: boolean
  readonly previewIssues: (decisions: readonly Decision[]) => Promise<readonly DecisionIssue[]>
  readonly findOpenings: (options?: { readonly days?: number }) => Promise<OpeningsList | null>
  readonly trialOpening: (token: number, studentId: string, key: string) => Promise<TrialView>
}

/**
 * A motor bemenete, a késleltetett újratervezés és a terv műveletei (refaktor-terv 5.5). Az effektje (E7) az
 * útvonal-időjárás (E6) után, a nyitott hét figyelése (E8) előtt következik.
 */
export function usePlanning({ bundle, settings, weekPlan, nextLocks, now, routeSnapshotWeather, planner, updatePlan, weekPlanRef }: PlanningInput): Planning {
  /** Az utolsó kiszámolt terv, a hete és a bemenete (más hét terve nem látszik). */
  const [planned, setPlanned] = useState<Planned | null>(null)
  const [planning, setPlanning] = useState(false)
  const [planError, setPlanError] = useState<string | null>(null)

  // A motor bemenete csak a tervet érintő részekből áll (H04): a rögzítési állapot vagy a
  // mentés ideje nem indít újratervezést, a rögzítve jelölt helyek viszont igen (H02).
  const requests = weekPlan?.requests
  const decisions = weekPlan?.decisions
  const previousPlan = weekPlan?.previousPlan
  const recordedKey = weekPlan ? JSON.stringify(recordedInput(weekPlan)) : ''
  // A foglalási tervbe tett FlightLogger-változtatások (9.7) is a terv bemenetei.
  const changesKey = weekPlan ? JSON.stringify(changesInput(weekPlan)) : ''
  // Az importba kiküldött új foglalások helye: a frissítés ezen a helyen keresi őket (FLI-08).
  const exportedKey = weekPlan ? JSON.stringify(exportedInput(weekPlan)) : ''
  const planWeek = weekPlan?.weekStart
  const nowIso = toIso(Math.floor(now / 300_000) * 300_000)
  const planInput = useMemo((): PlanInput | null => {
    if (!bundle || !settings || !requests || !decisions || bundle.snapshot.weekStart !== planWeek) return null
    const recorded = JSON.parse(recordedKey || '[]') as NonNullable<PlanInput['recorded']>
    const changes = JSON.parse(changesKey || '[]') as NonNullable<PlanInput['changes']>
    const exported = JSON.parse(exportedKey || '[]') as NonNullable<PlanInput['exported']>
    return buildPlanInput(bundle, settings, { requests, decisions, previousPlan, recorded, changes, exported }, nowIso, routeSnapshotWeather)
  }, [bundle, settings, requests, decisions, previousPlan, recordedKey, changesKey, exportedKey, planWeek, nowIso, routeSnapshotWeather])

  // Késleltetett újratervezés: gépelés közben (időtartam, megjegyzés) nem indul minden betűnél.
  useEffect(() => {
    if (!planInput) return
    let cancelled = false
    const timer = setTimeout(() => {
      setPlanning(true)
      planner()
        .plan(planInput)
        .then(
          (r) => {
            if (cancelled) return
            setPlanned({ week: planInput.snapshot.weekStart, result: r, input: planInput })
            setPlanError(null)
          },
          (error: unknown) => {
            if (!cancelled) setPlanError(error instanceof Error ? error.message : String(error))
          },
        )
        .finally(() => {
          if (!cancelled) setPlanning(false)
        })
    }, 120)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [planInput, planner])

  const result = planInput && planned?.week === planInput.snapshot.weekStart ? planned.result : null

  const autoResolveRunning = useRef(false)
  const [autoResolving, setAutoResolving] = useState(false)
  const autoResolve = useCallback(async (): Promise<number> => {
    if (!planInput || autoResolveRunning.current) return 0
    autoResolveRunning.current = true
    setAutoResolving(true)
    const week = planInput.snapshot.weekStart
    const base = planInput.decisions
    try {
      const added = await planner().autoResolve(planInput)
      // Ha a számolás alatt hetet váltott, vagy közben döntött, az eredmény elavult: nem kerül a tervezetbe (HJ-031).
      const current = (p: WeekPlan): boolean => p.weekStart === week && sameDecisions(p.decisions, base)
      if (added.length === 0) return 0
      const latest = weekPlanRef.current
      updatePlan((p) => (current(p) ? { ...p, decisions: [...p.decisions, ...added] } : p))
      return latest && current(latest) ? added.length : 0
    } finally {
      autoResolveRunning.current = false
      setAutoResolving(false)
    }
  }, [planInput, updatePlan, planner, weekPlanRef])

  const previewIssues = useCallback(
    async (next: readonly Decision[]): Promise<readonly DecisionIssue[]> => (planInput ? planner().issues({ ...planInput, decisions: next }) : []),
    [planInput, planner],
  )

  // „Van még hely?” (KIT-01–04): csak a mostani bemenet kész tervéhez keres, hogy a lista és a próba
  // ugyanazt a tervet lássa. Akinek a visszahozását elutasították, az kimarad (KIT-03).
  const findOpenings = useCallback(
    async (options?: { readonly days?: number }): Promise<OpeningsList | null> => {
      if (!planned || !planInput || planned.input !== planInput || !bundle || !weekPlan) return null
      const s = planned.input.settings
      const excludeStudents = restoreDismissedStudents(planned.input, weekPlan)
      return planner().openings({
        input: planned.input,
        result: planned.result,
        catalog: bundle.directory.lectures,
        progress: progressMap(bundle, s),
        ...(options?.days !== undefined ? { days: options.days } : {}),
        ...(excludeStudents.length > 0 ? { excludeStudents } : {}),
        ...(nextLocks.length > 0 ? { restoreLocked: nextLocks } : {}),
      })
    },
    [planned, planInput, bundle, weekPlan, nextLocks, planner],
  )
  const trialOpening = useCallback((token: number, studentId: string, key: string) => planner().trial(token, studentId, key), [planner])

  return { planInput, nowIso, planned, planning, planError, result, autoResolve, autoResolving, previewIssues, findOpenings, trialOpening }
}
