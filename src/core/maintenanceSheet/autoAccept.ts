import { sheetEntryDate } from '../config/operations'
import type { Settings } from '../config/schema'
import type { LocalDate } from '../model/time'
import type { MaintenanceType } from '../model/resources'
import type { SheetReading } from './read'

/**
 * A beillesztett karbantartási fotó magától elfogadható része (ERF-04, a felhasználó döntése
 * 2026-11-30): a felület 5 másodperc után menti, ha a felhasználó addig nem kéri az átnézést.
 *
 * Magától csak a biztos sor mentődik: a gép a flottában van, a lajstromjele biztosan olvasható (HJ-006,
 * HJ-007), az óraszám olvasható, és a „Következő − Aktuális = Hátralévő” összefüggés egyezik (`ok`).
 * Az ellenőrizendő sor átnézésre marad. Ha a táblázat dátuma nem olvasható, vagy nem a közelmúlté,
 * semmi nem mentődik magától.
 * A meglévő, a fotónál újabb értéket nem írja felül.
 */

export interface AutoAcceptRow {
  readonly aircraftId: string
  readonly hours: number
  readonly maintenanceType: MaintenanceType | null
}

export interface AutoAcceptPlan {
  /** Magától menthető sorok (5 mp után). */
  readonly accept: readonly AutoAcceptRow[]
  /** Átnézendő gépek (a beolvasás bizonytalan, vagy a dátum miatt nem menthető magától). */
  readonly review: readonly string[]
  /** A mentés dátuma: a táblázaté (a közelmúltból), különben a mai. */
  readonly date: LocalDate
  /** Miért nem ment magától semmit (ha emiatt). */
  readonly reason?: string
}

export function autoAcceptPlan(reading: SheetReading, stored: Settings['aircraftHours'], today: LocalDate): AutoAcceptPlan {
  const date = sheetEntryDate(reading.date, today)
  const usable = reading.rows.filter(
    (r) => r.aircraftId !== null && r.hours !== null && (r.status === 'ok' || r.status === 'check') && !(reading.date !== null && (stored[r.aircraftId]?.date ?? '') > reading.date),
  )
  const ids = (list: typeof usable): string[] => [...new Set(list.map((r) => r.aircraftId!))]
  if (reading.date === null) return { accept: [], review: ids(usable), date, reason: 'A táblázat dátuma nem olvasható.' }
  if (date !== reading.date) return { accept: [], review: ids(usable), date, reason: `A táblázat dátuma (${reading.date}) nem a közelmúlté.` }
  const seen = new Set<string>()
  const accept: AutoAcceptRow[] = []
  for (const r of usable) {
    if (r.status !== 'ok' || seen.has(r.aircraftId!)) continue
    seen.add(r.aircraftId!)
    accept.push({ aircraftId: r.aircraftId!, hours: r.hours!, maintenanceType: r.maintenanceType })
  }
  return { accept, review: ids(usable.filter((r) => !seen.has(r.aircraftId!))), date }
}

/**
 * A terv a kézzel szerkesztett gép nélkül (HJ-046): a gép kikerül a magától mentett sorok közül, és
 * átnézendő lesz (a kártyán a kézi értékkel menthető); a többi biztos sor mentése marad.
 */
export function withoutAircraft(plan: AutoAcceptPlan, aircraftId: string): AutoAcceptPlan {
  if (!plan.accept.some((r) => r.aircraftId === aircraftId)) return plan
  return { ...plan, accept: plan.accept.filter((r) => r.aircraftId !== aircraftId), review: [...plan.review, aircraftId] }
}
