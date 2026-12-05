import type { Slot } from '@core/model/planning'
import { toMs } from '@core/time/zoned'
import type { CSSProperties } from 'react'

/** Az idővonal léptéke, sorai, a húzás állapota és az eltolt hely (refaktor-terv 5.9). */

export const DAY_START = 6 * 60
const DAY_END = 23 * 60
export const RANGE = DAY_END - DAY_START
export const SNAP = 15
/** Az óránkénti rácsvonalak száma a sávokban (CSS `--hours`). */
export const HOUR_GRID = { '--hours': RANGE / 60 } as CSSProperties
/** Vékony függőleges vonal minden egész óránál; a szürkület fölött, a foglalások alatt. */
export const hourGrid = <span className="hour-grid" aria-hidden="true" />

export interface Row {
  readonly id: string
  readonly label: string
  readonly group: 'aircraft' | 'simulator' | 'classroom'
}

export interface Drag {
  readonly requestId: string
  readonly startX: number
  readonly group: Row['group']
  readonly trackWidth: number
  deltaMin: number
  rowId: string
  moved: boolean
}

/** A hely eltolva `deltaMin` perccel, a megadott sorba (gépre vagy terembe) téve. */
export const shifted = (slot: Slot, deltaMin: number, rowId: string, group: Row['group']): Slot => {
  const move = (iso: string | undefined): string | undefined => (iso ? new Date(toMs(iso) + deltaMin * 60_000).toISOString() : undefined)
  const next: Slot = { start: move(slot.start)!, end: move(slot.end)! }
  return {
    ...next,
    ...(slot.flightStart ? { flightStart: move(slot.flightStart)!, flightEnd: move(slot.flightEnd)! } : {}),
    ...(group === 'classroom' ? { classroomId: rowId } : { resourceId: rowId }),
  }
}
