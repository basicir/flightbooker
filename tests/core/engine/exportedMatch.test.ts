import { describe, expect, it } from 'vitest'
import { plan, type PlanInput } from '../../../src/core/engine/plan'
import type { ExistingBooking, Slot } from '../../../src/core/model/planning'
import { at, baseSettings, baseSnapshot, DAYS, existing, flight, INSTRUCTOR, theory } from '../../fixtures/syntheticWeek'

/**
 * A FlightLogger-importba kiküldött új foglalások felismerése (FLI-08): visszaigazolás nélkül a
 * frissítés a kiküldött helyen keresi őket, így a feladat nélküli repülést és az elméletet is
 * felismeri (ezeket a növendék és a feladat nem azonosítja). Szintetikus adat.
 */

const TUE = DAYS[1]!
const flightSlot: Slot = { start: at(TUE, '09:00'), end: at(TUE, '10:45'), flightStart: at(TUE, '09:30'), flightEnd: at(TUE, '10:30'), resourceId: 'p1' }
const theorySlot: Slot = { start: at(TUE, '14:00'), end: at(TUE, '15:30'), classroomId: 'r1' }
const f = flight('f1', 'n1')
const t = theory('t1', ['n1', 'n2'])
const flightBooking: ExistingBooking = existing('FL1', { start: flightSlot.start, end: flightSlot.end, flightStart: flightSlot.flightStart!, flightEnd: flightSlot.flightEnd!, resourceId: 'p1', instructorId: INSTRUCTOR, participantIds: ['n1'] })
const theoryBooking: ExistingBooking = existing('FL2', { type: 'meeting', start: theorySlot.start, end: theorySlot.end, classroomId: 'r1', instructorId: INSTRUCTOR, participantIds: [INSTRUCTOR, 'n1', 'n2'] })

const run = (exported: PlanInput['exported'], bookings: ExistingBooking[] = [flightBooking, theoryBooking]) =>
  plan({ snapshot: baseSnapshot({ bookings }), settings: baseSettings(), requests: [f, t], decisions: [], ...(exported ? { exported } : {}) })

describe('a kiküldött új foglalások felismerése (FLI-08)', () => {
  it('a kiküldött helyen talált foglalás az igényé: nem tervezi újra, és nem kell újra felvinni', () => {
    const r = run([
      { requestId: 'f1', slot: flightSlot },
      { requestId: 't1', slot: theorySlot },
    ])
    expect(r.recordedInFlightLogger.map((l) => [l.requestId, l.bookingId, l.detected]).sort()).toEqual([
      ['f1', 'FL1', true],
      ['t1', 'FL2', true],
    ])
    expect(r.proposals.filter((p) => !p.standby)).toEqual([])
  })

  it('kiküldés nélkül a feladat nélküli repülést és az elméletet nem ismeri fel (ezért kell a kiküldött hely)', () => {
    const r = run(undefined)
    expect(r.recordedInFlightLogger).toEqual([])
  })

  it('ha a kiküldött helyen nincs foglalás (nem mentették), az igény továbbra is felviendő', () => {
    const r = run([{ requestId: 'f1', slot: flightSlot }], [theoryBooking])
    expect(r.recordedInFlightLogger.map((l) => l.requestId)).toEqual([])
    expect(r.proposals.some((p) => p.requestId === 'f1')).toBe(true)
  })
})
