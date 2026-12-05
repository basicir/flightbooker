import { defaultWeekStart, normalizeChanges, normalizeTeams, type WeekPlan } from '@core/draft/weekPlan'
import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { flushSync } from 'react-dom'
import { api } from '../bridge'
import { createPendingSaves, type PendingSaves } from '../pendingSaves'
import { DEFAULT_TZ, todayIn } from './clock'
import type { SideWatch } from './types'

export interface WeekPlanStore {
  readonly weekStart: string
  readonly setWeekStart: Dispatch<SetStateAction<string>>
  readonly weekPlan: WeekPlan | null
  readonly setWeekPlan: Dispatch<SetStateAction<WeekPlan | null>>
  /** A következő hét már eldöntött halasztott másolatainak forrása (nem hozható vissza, H07). */
  readonly nextLocks: readonly string[]
  readonly setNextLocks: Dispatch<SetStateAction<readonly string[]>>
  /** A háttérben figyelt hetek eredménye hetenként (hét közbeni figyelés). */
  readonly sideWatches: Readonly<Record<string, SideWatch>>
  readonly setSideWatches: Dispatch<SetStateAction<Readonly<Record<string, SideWatch>>>>
  /** A tervezet mentése nem sikerült (H14). */
  readonly saveError: string | null
  /** A tervezet mentése hetenként késleltetve; hétváltáskor és bezárás előtt azonnal kiíródik (HJ-029). */
  readonly savesRef: RefObject<PendingSaves | null>
  /** Azonnali mentés (például a hét megnyitásakor szinkronizált tervezeté). */
  readonly persist: (plan: WeekPlan) => void
  /** A tervezet módosítása; a csapatok és a FlightLogger-jelölések igazodnak, a mentés késleltetve indul. */
  readonly updatePlan: (change: (plan: WeekPlan) => WeekPlan) => void
}

/**
 * A nyitott hét és a tervezete, a késleltetett mentéssel (refaktor-terv 5.3). Az effektje (E2, bezárás előtti
 * mentés) a `useSettingsStore` után következik.
 */
export function useWeekPlanStore(): WeekPlanStore {
  const [weekStart, setWeekStart] = useState(() => defaultWeekStart(todayIn(DEFAULT_TZ)))
  const [weekPlan, setWeekPlan] = useState<WeekPlan | null>(null)
  const [nextLocks, setNextLocks] = useState<readonly string[]>([])
  const [sideWatches, setSideWatches] = useState<Readonly<Record<string, SideWatch>>>({})
  const [saveError, setSaveError] = useState<string | null>(null)
  const saves = useRef<PendingSaves | null>(null)
  saves.current ??= createPendingSaves({
    save: (plan) => api.saveWeekPlan(plan),
    delayMs: 300,
    onSaved: () => setSaveError(null),
    onError: (error) => setSaveError(`A tervezet mentése nem sikerült: ${error instanceof Error ? error.message : String(error)}`),
  })
  useEffect(
    () =>
      api.onCloseRequest(async () => {
        // A fókuszban lévő mező (például a megjegyzés) a kilépéskor kerül a tervbe: bezárás előtt ki kell lépni belőle.
        flushSync(() => {
          const active = document.activeElement
          if (active instanceof HTMLElement) active.blur()
        })
        await saves.current?.flush()
      }),
    [],
  )

  const persist = useCallback((plan: WeekPlan) => {
    void saves.current?.saveNow(plan)
  }, [])

  const updatePlan = useCallback(
    (change: (plan: WeekPlan) => WeekPlan) => {
      setWeekPlan((current) => {
        if (!current) return current
        // A tag nélkül maradt csapat eltűnik, az ismeretlen csapatra hivatkozó igény kézi csapatot kap (KBR-05);
        // a FlightLogger-jelölések a döntésekhez igazodnak (9.7).
        const now = new Date().toISOString()
        const next = { ...normalizeChanges(normalizeTeams(change(current), now)), updatedAt: now }
        saves.current?.schedule(next)
        return next
      })
    },
    [],
  )

  return { weekStart, setWeekStart, weekPlan, setWeekPlan, nextLocks, setNextLocks, sideWatches, setSideWatches, saveError, savesRef: saves, persist, updatePlan }
}
