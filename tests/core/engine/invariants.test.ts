import { afterEach, describe, expect, it } from 'vitest'
import type { Evaluation } from '../../../src/core/engine/context'
import { createPlanEnv } from '../../../src/core/engine/pipeline/env'
import { checkStage, invariantViolations, observeInvariants, type InvariantObserver, type InvariantViolation } from '../../../src/core/engine/pipeline/invariants'
import { clearUnplaced, createPlanState, defer, holdAccepted, markUnplaced, recordInFlightLogger, withdraw, type PlanState } from '../../../src/core/engine/pipeline/state'
import type { TraceEntry } from '../../../src/core/engine/pipeline/trace'
import type { BookingRequest } from '../../../src/core/model/planning'
import { at, baseSettings, baseSnapshot, DAYS, flight, theory } from '../../fixtures/syntheticWeek'

/**
 * A tervezési futás invariánsai (refaktor-terv 3.4): az ellenőrző elkapja a szándékosan elrontott állapotot. A teszt
 * a kontextust nem hívja (az a limit-ellenőrzésen át az aranymintába is beírna), csak a helyek műveleteit.
 */

const requests: BookingRequest[] = [flight('a', 'n1'), flight('b', 'n2'), theory('c', ['n1', 'n2'])]
const env = () => createPlanEnv({ snapshot: baseSnapshot(), settings: baseSettings(), requests, decisions: [] }, new Set())
const slot = { start: at(DAYS[1]!, '09:00'), end: at(DAYS[1]!, '11:00') }
/** Kontextus nélküli kiértékelés: a helyek műveleteinek csak az igény és (a lépésnaplóhoz) az ideje kell. */
const evaluation = (id: string): Evaluation =>
  ({ request: requests.find((r) => r.id === id)!, times: { startMs: Date.parse(slot.start), endMs: Date.parse(slot.end), flightStartMs: Date.parse(slot.start), flightEndMs: Date.parse(slot.end), resourceId: 'p1', classroomId: undefined } }) as Evaluation
const rules = (v: readonly InvariantViolation[]): string[] => v.map((x) => `${x.rule} ${x.requestId}${x.places.length ? ` ${x.places.join('+')}` : ''}`)

/** Minden igénynek egy helye van, kontextus nélkül: halasztott, el nem helyezett, FlightLoggerben rögzített. */
function everyoneSomewhere(state: PlanState): void {
  defer(state, 'a')
  markUnplaced(state, { requestId: 'b', reason: 'nincs hely' })
  recordInFlightLogger(state, { requestId: 'c', bookingId: 'x1', slot })
}

describe('a futás invariánsai (3.4)', () => {
  it('menet közben a hiányzó hely nem sértés, a futás végén igen', () => {
    const e = env()
    const state = createPlanState()
    expect(invariantViolations(e, state, false)).toEqual([])
    expect(rules(invariantViolations(e, state, true))).toEqual(['noPlace a', 'noPlace b', 'noPlace c'])
  })

  it('egy helyen minden igény: nincs sértés', () => {
    const e = env()
    const state = createPlanState()
    everyoneSomewhere(state)
    expect(invariantViolations(e, state, true)).toEqual([])
  })

  it('két helyen (vagy ugyanott kétszer) lévő igény: sértés', () => {
    const e = env()
    const state = createPlanState()
    everyoneSomewhere(state)
    markUnplaced(state, { requestId: 'a', reason: 'nincs hely' })
    markUnplaced(state, { requestId: 'b', reason: 'még egyszer' })
    expect(rules(invariantViolations(e, state, false))).toEqual(['twoPlaces a deferred+unplaced', 'twoPlaces b unplaced+unplaced'])
  })

  it('a bemenetben nem szereplő igény: sértés', () => {
    const e = env()
    const state = createPlanState()
    markUnplaced(state, { requestId: 'idegen', reason: 'nincs hely' })
    expect(rules(invariantViolations(e, state, false))).toEqual(['unknownRequest idegen unplaced'])
  })

  it('az elhelyezett igény a kontextusban sincs (és nem vállalt, csak lefoglalt döntés): sértés', () => {
    const e = env()
    const state = createPlanState()
    holdAccepted(state, evaluation('a'), 0)
    expect(rules(invariantViolations(e, state, false))).toEqual(['contextMismatch a placed'])
    // A vállalt figyelmeztetéses döntés a 3b. lépésig csak le van foglalva: ez rendben van.
    state.acceptedLater.push({ index: 0, decision: { kind: 'assign', requestId: 'a', slot, acceptWarnings: true }, request: requests[0]! })
    expect(invariantViolations(e, state, false)).toEqual([])
    withdraw(state, 'a')
    expect(invariantViolations(e, state, false)).toEqual([])
  })

  it('a lépésnaplóból kimaradt vagy oda tévesen került helyváltozás: sértés (3.6)', () => {
    const e = env()
    const state = createPlanState()
    everyoneSomewhere(state)
    const trace = state.trace as TraceEntry[]
    trace.pop()
    trace.push({ event: 'deferred', requestId: 'b' })
    expect(rules(invariantViolations(e, state, false))).toEqual(['traceMismatch c inFlightLogger', 'traceMismatch b unplaced'])
  })

  it('az ismétlő kör kivezeti az el nem helyezettek közül', () => {
    const e = env()
    const state = createPlanState()
    everyoneSomewhere(state)
    markUnplaced(state, { requestId: 'a', reason: 'nincs hely' })
    clearUnplaced(state, 'a')
    expect(invariantViolations(e, state, true)).toEqual([])
  })
})

describe('a figyelő (3.4)', () => {
  let restore: InvariantObserver | undefined
  afterEach(() => {
    observeInvariants(restore)
  })

  it('csak sértésnél szól, a futás végén a hiányzó helyet is jelzi', () => {
    const seen: string[] = []
    restore = observeInvariants((stage, violations) => seen.push(...violations.map((v) => `${stage}: ${v.rule} ${v.requestId}`)))
    const e = env()
    const state = createPlanState()
    everyoneSomewhere(state)
    checkStage('tiers', e, state)
    expect(seen).toEqual([])
    const empty = createPlanState()
    checkStage('standby', e, empty)
    expect(seen).toEqual([])
    checkStage('final', e, empty)
    expect(seen).toEqual(['final: noPlace a', 'final: noPlace b', 'final: noPlace c'])
  })

  it('figyelő nélkül nem ellenőriz', () => {
    restore = observeInvariants(undefined)
    const e = env()
    const state = createPlanState()
    expect(() => checkStage('final', e, state)).not.toThrow()
  })
})
