import type { Proposal } from '../../model/planning'
import { toIso } from '../../time/zoned'
import type { PlanEnv } from './env'
import { checkStage, type PlanStage } from './invariants'
import type { PlanState } from './state'

/**
 * A tervezési futás lépésnaplója (refaktor-terv 3.6): melyik szakaszban hova került egy igény, és miért – ki döntött,
 * melyik döntés vagy dilemma alapján. Az igények helyét író műveletek (`state.ts`) jegyzik fel, a szakasz végén
 * (`endStage`) a bejegyzések megkapják a szakasz nevét. A futás eredményét nem befolyásolja, és abba nem kerül bele: a
 * figyelő (`observeTrace`, a Foglalástervező DEV árnyékszála és a tesztek) a futás végén kapja meg.
 *
 * Csak azonosítók, idő és kódok kerülnek bele: név, e-mail, komment vagy indoklásszöveg nem.
 */

export type TraceEvent =
  /** A FlightLoggerben már megvan (9.6): a motor nem tervezi. */
  | 'inFlightLogger'
  /** Rögzített, de a FlightLoggerben még nem látható: a helye le van zárva (H02). */
  | 'locked'
  /** Elhelyezve (döntés, mohó kör, ismétlő kör, vállalt figyelmeztetés 3b.). */
  | 'placed'
  /** A közös briefing csapattal együtt elhelyezve (KBR-07). */
  | 'team'
  /** Vállalt figyelmeztetéses döntés: a 3b. lépésig csak lefoglalva (LIM-02). */
  | 'held'
  /** A helyi javítás jobb helyre tette (7.1). */
  | 'moved'
  /** A későbbi halasztás kivette a helyéről (H17). */
  | 'withdrawn'
  | 'deferred'
  /** Nem kapott helyet (a dilemmája szerint). */
  | 'unplaced'
  /** Az ismétlő kör mégis helyet talált neki (A1). */
  | 'retried'

/** A hely a bejegyzéskor: a foglalás kezdete és az erőforrás. */
export interface TracePlace {
  readonly startMs: number
  readonly resourceId?: string | undefined
  readonly classroomId?: string | undefined
}

export interface TraceEntry {
  /** A szakasz, amelyben történt (a szakasz végén kerül rá). */
  readonly stage?: PlanStage
  readonly event: TraceEvent
  readonly requestId: string
  /** Ki döntött az elhelyezésről. */
  readonly by?: Proposal['decidedBy']
  /** Az oktatói döntés sorszáma a döntéslistában. */
  readonly decision?: number
  /** A dilemma, amelynek ajánlásaként elhelyezve van, vagy amely miatt kimaradt. */
  readonly dilemmaId?: string
  readonly teamId?: string
  /** A FlightLogger-foglalás azonosítója. */
  readonly bookingId?: string
  readonly place?: TracePlace
}

export type TraceObserver = (trace: readonly TraceEntry[]) => void

let observer: TraceObserver | undefined

/** A lépésnapló figyelője (a tesztek és a DEV árnyékszála); `undefined`: senki. Az előzőt adja vissza. */
export function observeTrace(next: TraceObserver | undefined): TraceObserver | undefined {
  const previous = observer
  observer = next
  return previous
}

/**
 * A szakasz vége: a szakaszban keletkezett bejegyzések megkapják a nevét, és lefut az invariánsok ellenőrzése (3.4,
 * csak figyelő mellett). A futás végén (`final`) a figyelő megkapja a lépésnaplót.
 */
export function endStage(stage: PlanStage, env: PlanEnv, state: PlanState): void {
  const trace = state.trace as TraceEntry[]
  for (let i = trace.length - 1; i >= 0 && trace[i]!.stage === undefined; i--) trace[i] = { ...trace[i]!, stage }
  checkStage(stage, env, state)
  if (stage === 'final' && observer) observer(state.trace)
}

/** A bejegyzés egy sorban, például `tiers: placed req-7 engine 2026-11-17T08:05:00.000Z p1 [verseny:…]`. */
export function describeTraceEntry(e: TraceEntry): string {
  const parts: string[] = [`${e.stage ?? '?'}: ${e.event} ${e.requestId}`]
  if (e.by) parts.push(e.by)
  if (e.decision !== undefined) parts.push(`döntés #${e.decision}`)
  if (e.place) parts.push(toIso(e.place.startMs), ...[e.place.resourceId, e.place.classroomId].filter((x): x is string => x !== undefined))
  if (e.teamId) parts.push(`csapat ${e.teamId}`)
  if (e.bookingId) parts.push(`foglalás ${e.bookingId}`)
  if (e.dilemmaId) parts.push(`[${e.dilemmaId}]`)
  return parts.join(' ')
}
