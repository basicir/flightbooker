import type { DataBundle } from '@core/model/dataBundle'
import type { PlanResult } from '@core/model/planning'

/**
 * A figyelmeztetések száma (10. fejezet, HJ-068): pontosan a Figyelmeztetések oldal tételei – általános, foglaláshoz
 * kötött, adatfrissítési hiba és megdőlt döntés. Az oldalsáv, a Tervezet és a Rögzítési lista is ezt mutatja.
 */
export function warningTotal(result: Pick<PlanResult, 'warnings' | 'proposals' | 'decisionIssues'> | null, bundle: Pick<DataBundle, 'errors'> | null): number {
  if (!result) return bundle?.errors.length ?? 0
  return result.warnings.length + result.proposals.reduce((n, p) => n + p.warnings.length, 0) + result.decisionIssues.length + (bundle?.errors.length ?? 0)
}
