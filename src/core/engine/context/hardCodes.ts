import type { HardCode, PlanWarning } from '../../model/planning'
import type { ObstacleCode } from './types'

export const HARD_CODE_LABELS: Readonly<Record<HardCode, string>> = {
  past: 'már elmúlt időpont',
  window: 'a nyitvatartáson vagy a munkaidőn kívül esik',
  blocked: 'tiltott időszakra esik',
  resource: 'a gép nem megfelelő vagy inaktív',
  roomSize: 'a terem kicsi',
  daylight: 'nappali feladat, de sötétben lenne',
  night: 'éjszakai feladat, de a repülés nem a polgári szürkület utánra esik',
  weather: 'az iskolai időjárási minimum alatt',
  instructorBusy: 'az oktató foglalt',
  studentBusy: 'a növendék foglalt',
  aircraftBusy: 'a gép foglalt (repülés vagy fordulóidő)',
  roomBusy: 'a terem foglalt',
  reserve: 'a gép kirepülhető kerete nem elég, vagy a várható karbantartására esne',
  timeWindow: 'a kezdése a megadott időablakokon kívül esik',
  order: 'megbontaná a növendék feladatainak sorrendjét',
}

/** A kizáró feltételek és a jóváhagyást kérő figyelmeztetések neve egy listában (a dilemma magyarázata, HJ-088). */
export const OBSTACLE_LABELS: Readonly<Record<ObstacleCode, string>> = {
  ...HARD_CODE_LABELS,
  instructorUnavailable: 'az oktató nem elérhető',
  studentUnavailable: 'a növendék nem ér rá',
  limit: 'limitet lépne túl',
}

/**
 * Mennyire súlyos egy kizáró feltétel felülbírálása. A „legközelebbi” hely és a kényszerítés
 * ajánlása a legkisebb összegűt választja: a munkaidőn kívüli kezdés enyhe, egy nappali
 * feladat sötétben vagy egy éjszakai nappal érdemben rossz, egy ütközés pedig nem is tartható.
 */
export const HARD_CODE_SEVERITY: Readonly<Record<HardCode, number>> = {
  past: 1000,
  resource: 100,
  roomSize: 100,
  instructorBusy: 40,
  studentBusy: 40,
  aircraftBusy: 40,
  roomBusy: 40,
  daylight: 25,
  night: 25,
  weather: 12,
  timeWindow: 30,
  order: 15,
  reserve: 8,
  blocked: 3,
  window: 2,
}

/** A figyelmeztetések közül a vállalt limit-túllépések szabályai (HJ-012), rendezve: ezeket
 * a „vállalom” döntés viszi magával (`Decision.acceptedLimits`). */
export function acceptedLimitsOf(warnings: readonly PlanWarning[]): string[] {
  return [...new Set(warnings.filter((w) => w.kind === 'limitExceeded' && w.ruleId !== undefined).map((w) => w.ruleId!))].sort()
}

export const severityOf = (codes: readonly HardCode[]): number => codes.reduce((sum, c) => sum + HARD_CODE_SEVERITY[c], 0)
