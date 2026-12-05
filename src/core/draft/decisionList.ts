import type { Decision } from '../model/planning'
import type { WeekPlan } from './weekPlan'

/**
 * A döntéslista érték szerinti kezelése a felületnek (TRV-12, 9.3). A felület aszinkron lépések (próbaszámolás,
 * „Versenyek eldöntése az ajánlás szerint”) után módosít; ilyenkor az index már más döntésre mutathat (HJ-030, HJ-031), ezért a döntést
 * a tartalma azonosítja.
 */

/** A döntés tartalma kulcssorrendtől függetlenül. */
export function decisionKey(d: Decision): string {
  return JSON.stringify(d, (_key, value: unknown) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  })
}

/** Két döntéslista tartalomban azonos-e (sorrenddel együtt). */
export function sameDecisions(a: readonly Decision[], b: readonly Decision[]): boolean {
  return a === b || (a.length === b.length && a.every((d, i) => d === b[i] || decisionKey(d) === decisionKey(b[i]!)))
}

/**
 * A tervezet a megadott döntések nélkül: mindegyikből a tartalomban egyező első előfordulás törlődik. A már nem
 * szereplő döntés nem töröl mást (például dupla kattintásnál a második visszavonás).
 */
export function withoutDecisions(plan: WeekPlan, targets: readonly Decision[]): WeekPlan {
  const remaining = new Map<string, number>()
  for (const t of targets) {
    const key = decisionKey(t)
    remaining.set(key, (remaining.get(key) ?? 0) + 1)
  }
  if (remaining.size === 0) return plan
  const decisions = plan.decisions.filter((d) => {
    const key = decisionKey(d)
    const left = remaining.get(key) ?? 0
    if (left === 0) return true
    remaining.set(key, left - 1)
    return false
  })
  return decisions.length === plan.decisions.length ? plan : { ...plan, decisions }
}
