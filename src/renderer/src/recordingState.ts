import type { WeekPlan } from '@core/draft/weekPlan'
import type { PlanResult, Proposal } from '@core/model/planning'
import { toMs } from '@core/time/zoned'

/**
 * A rögzítési lista tételének állapota (9.6, TRV-14, H02):
 * - `open`: még fel kell vinni a FlightLoggerbe (vagy áthelyezés, standby, köztes állapot);
 * - `done`: rögzített, és a terv szerinti hely a rögzítéskori;
 * - `resized`: rögzített, de azóta más az ideje: a FlightLoggerben a meglévő foglalást kell átírni;
 * - `cancelled`: rögzített, de a FlightLoggerben azóta lemondták: nincs meglévő foglalás, amit át
 *   lehetne írni. A motor a helyet a döntésig lezárva tartja (és a mostani időtartamra igazítja), ezért
 *   az időeltérés itt nem átírási feladat; a döntés (újratervezés vagy halasztás) a hét közbeni
 *   figyelés javaslata (TRV-15);
 * - `missing`: rögzített, de a frissítés szerint nincs meg a FlightLoggerben (törölték, másik hétre
 *   került, vagy fel sem vitték). Mint a lemondottnál, a döntés a figyelés javaslata; a „Megvan, marad”
 *   után újra rögzített.
 */
export type RecordingState = 'open' | 'done' | 'resized' | 'cancelled' | 'missing'

/** A rögzített, de a FlightLoggerben (a frissítés szerint) nem található tételek (9.6, FLI-18). */
export interface FlightLoggerGaps {
  readonly cancelled: ReadonlySet<string>
  /** Nem lemondott, csak nem található, és az oktató nem mondta rá, hogy „Megvan, marad”. */
  readonly missing: ReadonlySet<string>
}

export function flightLoggerGaps(result: Pick<PlanResult, 'missingInFlightLogger' | 'cancelledInFlightLogger'>, plan: Pick<WeekPlan, 'recordedSlots' | 'watchDismissals'>): FlightLoggerGaps {
  const cancelled = new Set(result.cancelledInFlightLogger)
  const kept = (id: string): boolean => {
    const slot = plan.recordedSlots?.[id]
    return slot !== undefined && (plan.watchDismissals ?? []).some((d) => d.requestId === id && d.kind === 'missing' && d.from !== undefined && toMs(d.from) === toMs(slot.start))
  }
  return { cancelled, missing: new Set(result.missingInFlightLogger.filter((id) => !cancelled.has(id) && !kept(id))) }
}

export function recordingStateOf(p: Proposal, plan: Pick<WeekPlan, 'recording' | 'recordedSlots'>, gaps: FlightLoggerGaps): RecordingState {
  if (p.standby || p.change || (plan.recording[p.requestId] ?? 'planned') !== 'recorded') return 'open'
  if (gaps.cancelled.has(p.requestId)) return 'cancelled'
  if (gaps.missing.has(p.requestId)) return 'missing'
  const saved = plan.recordedSlots?.[p.requestId]
  return saved && (toMs(saved.start) !== toMs(p.slot.start) || toMs(saved.end) !== toMs(p.slot.end)) ? 'resized' : 'done'
}
