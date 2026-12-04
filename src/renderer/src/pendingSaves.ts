import type { WeekPlan } from '@core/draft/weekPlan'

/**
 * A tervezet késleltetett mentése hetenként (HJ-029). A módosítások sorozata egy mentés lesz, de egy hét függő
 * mentését más hét módosítása nem veti el; hétváltáskor és bezárás előtt a `flush` mindet azonnal kiírja, és a
 * folyamatban lévőket is megvárja.
 */
export interface PendingSaves {
  /** Késleltetett mentés: a hét korábbi függő mentését felváltja. */
  schedule(plan: WeekPlan): void
  /** Azonnali mentés (a hét függő mentése helyett). */
  saveNow(plan: WeekPlan): Promise<void>
  /** Minden függő mentés azonnal; a folyamatban lévőkkel együtt teljesül. */
  flush(): Promise<void>
  /** A függő mentések elvetése (teljes visszaállításkor). */
  cancelAll(): void
}

export interface PendingSavesOptions {
  readonly save: (plan: WeekPlan) => Promise<void>
  readonly delayMs: number
  readonly onSaved?: () => void
  readonly onError?: (error: unknown) => void
}

export function createPendingSaves(options: PendingSavesOptions): PendingSaves {
  const pending = new Map<string, { readonly plan: WeekPlan; readonly timer: ReturnType<typeof setTimeout> }>()
  const inFlight = new Set<Promise<void>>()

  const write = (plan: WeekPlan): Promise<void> => {
    const p = options.save(plan).then(
      () => options.onSaved?.(),
      (error: unknown) => options.onError?.(error),
    )
    inFlight.add(p)
    void p.finally(() => inFlight.delete(p))
    return p
  }

  const take = (week: string): WeekPlan | undefined => {
    const entry = pending.get(week)
    if (!entry) return undefined
    clearTimeout(entry.timer)
    pending.delete(week)
    return entry.plan
  }

  return {
    schedule(plan) {
      take(plan.weekStart)
      const timer = setTimeout(() => {
        const due = take(plan.weekStart)
        if (due) void write(due)
      }, options.delayMs)
      pending.set(plan.weekStart, { plan, timer })
    },
    saveNow(plan) {
      take(plan.weekStart)
      return write(plan)
    },
    async flush() {
      for (const week of [...pending.keys()]) {
        const plan = take(week)
        if (plan) void write(plan)
      }
      await Promise.all([...inFlight])
    },
    cancelAll() {
      for (const week of [...pending.keys()]) take(week)
    },
  }
}
