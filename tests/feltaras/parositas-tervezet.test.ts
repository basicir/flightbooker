import { describe, expect, it } from 'vitest'
import { paidTime } from '../../src/core/draft/paidTime'
import { createWeekPlan, removeRequest, syncDeferred, type WeekPlan } from '../../src/core/draft/weekPlan'
import { linkBookings, type RecordedEntry } from '../../src/core/engine/bookingLink'
import { plan } from '../../src/core/engine/plan'
import type { ExistingBooking, Slot } from '../../src/core/model/planning'
import { at, baseSettings, baseSnapshot, DAYS, existing, flight, INSTRUCTOR, theory, WEEK_START } from '../fixtures/syntheticWeek'

/**
 * Feltárás – C terület: a FlightLogger-foglalások párosítása (`bookingLink.ts`), a közös briefing
 * csapatok és a heti tervezet állapotgépe (`src/core/draft/`). A refaktor 1. fázisának bizonyító
 * tesztjei: minden `it.fails` egy megerősített hibát mutat, és a helyes viselkedést várja el (javítás
 * után `it`-re vált). A hibák leírása a `docs/hibajegyzek.md`-ben van (HJ-015 …). Csak szintetikus adat.
 */

const MON = DAYS[0]!
const TUE = DAYS[1]!
/** A rögzítés ideje: a frissítés (PLANNED_AT) előtt, így az adat nem régebbi a rögzítésnél. */
const RECORDED_AT = '2026-11-15T08:00:00.000Z'

const flightBooking = (id: string, date: string, lectureId: string, extra: Partial<ExistingBooking> = {}): ExistingBooking =>
  existing(id, {
    start: at(date, '10:00'),
    end: at(date, '12:00'),
    flightStart: at(date, '10:30'),
    flightEnd: at(date, '11:30'),
    resourceId: 'p1',
    instructorId: INSTRUCTOR,
    participantIds: ['n1'],
    lectureId,
    ...extra,
  })
const slotOf = (date: string): Slot => ({ start: at(date, '10:00'), end: at(date, '12:00'), flightStart: at(date, '10:30'), flightEnd: at(date, '11:30'), resourceId: 'p1' })

describe('HJ-015: azonosító szerinti párosítás és helyen talált foglalás sorrendje (bookingLink 1. a)', () => {
  // Egy növendék két órája (L1, L2) a FlightLoggerben helyet cserélt: az L2-es foglalás (X, a „b” igényé
  // az azonosítója szerint) most hétfőn van, az L1-es (Y) kedden. Az „a” igény még azonosító nélkül
  // rögzített a hétfői helyén (az „Áthelyeztem” vagy a rögzítés jelzése után, a frissítés előtt).
  const X = flightBooking('X', MON, 'L2')
  const Y = flightBooking('Y', TUE, 'L1')
  const snapshot = baseSnapshot({ bookings: [X, Y] })
  const run = (aId: string, bId: string) =>
    linkBookings({
      snapshot,
      requests: [flight(aId, 'n1', { lectureId: 'L1' }), flight(bId, 'n1', { lectureId: 'L2' })],
      recorded: [
        { requestId: aId, slot: slotOf(MON), at: RECORDED_AT },
        { requestId: bId, slot: slotOf(TUE), at: RECORDED_AT, bookingId: 'X' },
      ] satisfies RecordedEntry[],
    })
  const pairs = (r: ReturnType<typeof run>): Record<string, string> => Object.fromEntries(r.links.map((l) => [l.requestId, l.bookingId]))

  it('ha az azonosítóval követett igény az ábécében hátrébb van, helyes a párosítás (a hiba sorrendfüggő)', () => {
    expect(pairs(run('z', 'b'))).toEqual({ b: 'X', z: 'Y' })
  })

  it('HJ-015: a helyen talált foglalás nem viheti el egy másik igény azonosítóval követett foglalását', () => {
    // Most: az „a” a hétfői helyen az X-et kapja (a „b” foglalását, más feladattal), a „b” pedig a keddi Y-t.
    expect(pairs(run('a', 'b'))).toEqual({ a: 'Y', b: 'X' })
  })

  describe('a rögzített helyen más feladatú foglalás (HJ-015)', () => {
    const link = (recorded: RecordedEntry[], bookings: ExistingBooking[], ids = ['a', 'b']) =>
      linkBookings({ snapshot: baseSnapshot({ bookings }), requests: [flight(ids[0]!, 'n1', { lectureId: 'L1' }), flight(ids[1]!, 'n1', { lectureId: 'L2' })], recorded })
    const how = (r: ReturnType<typeof run>): Record<string, string> => Object.fromEntries(r.links.map((l) => [l.requestId, `${l.bookingId}/${l.how}`]))

    it('azonosító nélkül, helyet cserélt órák: mindkettő a feladata szerinti foglalást kapja, ábécérendtől függetlenül', () => {
      const recorded = (a: string, b: string): RecordedEntry[] => [
        { requestId: a, slot: slotOf(MON), at: RECORDED_AT },
        { requestId: b, slot: slotOf(TUE), at: RECORDED_AT },
      ]
      expect(how(link(recorded('a', 'b'), [X, Y]))).toEqual({ a: 'Y/lecture', b: 'X/lecture' })
      expect(how(link(recorded('z', 'b'), [X, Y], ['z', 'b']))).toEqual({ z: 'Y/lecture', b: 'X/lecture' })
    })

    it('a helyén maradt, de más feladatúra írt foglalás az igényé, ha a feladata szerint máshol nincs', () => {
      const changed = flightBooking('W', MON, 'L9')
      const r = link([{ requestId: 'a', slot: slotOf(MON), at: RECORDED_AT }], [changed])
      expect(how(r)).toEqual({ a: 'W/slot' })
      expect(r.missing).toEqual([])
    })

    it('a más feladatú foglalást előbb a feladata szerinti igény kapja, a helyén lévő csak utána', () => {
      // Csak X (L2) van meg, az „a” (L1) rögzített helyén. A „b” (L2) kedden volt rögzítve: X az övé, az „a” hiányzik.
      const r = link(
        [
          { requestId: 'a', slot: slotOf(MON), at: RECORDED_AT },
          { requestId: 'b', slot: slotOf(TUE), at: RECORDED_AT },
        ],
        [X],
      )
      expect(how(r)).toEqual({ b: 'X/lecture' })
      expect(r.missing.map((m) => m.requestId)).toEqual(['a'])
    })
  })
})

describe('HJ-016: a következő hétről törölt halasztott másolat visszajön (syncDeferred)', () => {
  const previous: WeekPlan = {
    ...createWeekPlan('2026-11-09', '2026-11-08T08:00:00.000Z'),
    requests: [flight('a', 'n1')],
    selectedStudentIds: ['n1'],
    decisions: [{ kind: 'defer', requestId: 'a' }],
  }

  it('HJ-016: a törölt (vagy a növendékkel együtt levett) halasztott másolat a hét újranyitásakor nem kerül vissza', () => {
    const opened = createWeekPlan(WEEK_START, '2026-11-15T08:00:00.000Z', previous)
    expect(opened.requests.map((r) => r.id)).toEqual(['a-h'])
    // Az oktató a Heti igényeken kiveszi a növendéket a hétről (az igénye törlődik, a növendék kikerül).
    const removed: WeekPlan = { ...removeRequest(opened, 'a-h'), selectedStudentIds: [] }
    // A hét következő megnyitása (loadWeek, háttérfigyelés) szinkronizál az előző héttel.
    const reopened = syncDeferred(removed, previous)
    expect(reopened.requests.map((r) => r.id)).toEqual([])
    expect(reopened.selectedStudentIds).toEqual([])
  })

  it('a törölt másolat után halasztott másik igény átjön, és a visszavont, majd újra halasztott is', () => {
    const opened = createWeekPlan(WEEK_START, '2026-11-15T08:00:00.000Z', previous)
    const removed = removeRequest(opened, 'a-h')
    // Az előző héten később a „b” is halasztás lett: átjön, az „a” törölt másolata nem.
    const later: WeekPlan = { ...previous, requests: [...previous.requests, flight('b', 'n2')], decisions: [...previous.decisions, { kind: 'defer', requestId: 'b' }] }
    const synced = syncDeferred(removed, later)
    expect(synced.requests.map((r) => r.id)).toEqual(['b-h'])
    // Az „a” halasztását visszavonja, majd újra halasztja: a másolat ismét átjön.
    const withdrawnA = syncDeferred(synced, { ...later, decisions: later.decisions.filter((d) => d.requestId !== 'a') })
    expect(withdrawnA.requests.map((r) => r.id)).toEqual(['b-h'])
    expect(syncDeferred(withdrawnA, later).requests.map((r) => r.id).sort()).toEqual(['a-h', 'b-h'])
  })

  it('változás nélkül ugyanazt a tervezetet adja', () => {
    const opened = createWeekPlan(WEEK_START, '2026-11-15T08:00:00.000Z', previous)
    expect(syncDeferred(opened, previous)).toBe(opened)
    const removed = removeRequest(opened, 'a-h')
    expect(syncDeferred(removed, previous)).toBe(removed)
  })
})

describe('HJ-017: más oktatóhoz került foglalás a fizetett időben (paidTime)', () => {
  it.fails('HJ-017: a FlightLoggerben másik oktatóhoz átírt, azonosító szerint követett foglalás nem az ő fizetett ideje', () => {
    // A rögzített igény foglalását (X) a FlightLoggerben átírták egy másik oktatóra (azonosítója marad).
    const X = flightBooking('X', MON, 'L1', { instructorId: 'oktato-2' })
    const snapshot = baseSnapshot({ bookings: [X] })
    const settings = baseSettings()
    const requests = [flight('a', 'n1', { lectureId: 'L1' })]
    const result = plan({ snapshot, settings, requests, decisions: [], recorded: [{ requestId: 'a', slot: slotOf(MON), at: RECORDED_AT, bookingId: 'X' }] })
    expect(result.recordedInFlightLogger.map((l) => l.bookingId)).toEqual(['X'])
    const paid = paidTime({ snapshot, settings, requests, result, catalog: {} })
    // Most: a másik oktató 60 perces repülése az ő fizetett idejébe számít.
    expect(paid.flightMinutes).toBe(0)
    expect(paid.items.map((i) => i.bookingId)).toEqual([])
  })
})

describe('HJ-018: halasztott igény kiküldött (FLI-08) foglalása (bookingLink 3. lépés)', () => {
  it('HJ-018: a halasztott igény importtal felvitt foglalása a kiküldött helyén is „még foglalt” eltérés', () => {
    // Feladat nélküli repülés: importba kiküldve, a FlightLoggerben elmentve, a frissítés előtt halasztva.
    const E = existing('E', { start: at(MON, '10:00'), end: at(MON, '12:00'), flightStart: at(MON, '10:30'), flightEnd: at(MON, '11:30'), resourceId: 'p1', instructorId: INSTRUCTOR, participantIds: ['n1'] })
    const r = linkBookings({
      snapshot: baseSnapshot({ bookings: [E] }),
      requests: [flight('a', 'n1')],
      deferred: new Set(['a']),
      exported: [{ requestId: 'a', slot: slotOf(MON) }],
    })
    // Most: nincs jelzés, a foglalás csendben megmarad, az igény pedig átmegy a következő hétre (dupla foglalás).
    expect(r.deferredStillBooked.map((l) => [l.requestId, l.bookingId])).toEqual([['a', 'E']])
  })
})

describe('HJ-019: kiküldött elmélet párosítása idegen foglalással (bookingLink 2. lépés, atSlot)', () => {
  it('HJ-019: a kiküldött helyen álló, más résztvevőjű saját termes foglalás nem az elméleti igényé', () => {
    // A T elmélet (n1, n2) a kiküldött helyén nincs felvéve; ugyanott az oktató egy másik osztálynak tart órát.
    const F = existing('F', { type: 'classTheory', start: at(MON, '13:00'), end: at(MON, '14:30'), classroomId: 'r1', instructorId: INSTRUCTOR, classId: 'K9', participantIds: ['n5'] })
    const r = linkBookings({
      snapshot: baseSnapshot({ bookings: [F] }),
      requests: [theory('T', ['n1', 'n2'])],
      exported: [{ requestId: 'T', slot: { start: at(MON, '13:00'), end: at(MON, '14:30'), classroomId: 'r1' } }],
    })
    // Most: T a F-hez párosul, a frissítés rögzítettnek veszi (FLI-18), és onnantól az F azonosítóját követi.
    expect(r.links).toEqual([])
  })

  it('a kiküldött helyen az elmélet a saját növendékes vagy osztályú foglalásához párosul', () => {
    const sent = { start: at(MON, '13:00'), end: at(MON, '14:30'), classroomId: 'r1' }
    const withStudent = existing('G', { type: 'classTheory', start: sent.start, end: sent.end, classroomId: 'r1', instructorId: INSTRUCTOR, participantIds: ['n2'] })
    const byStudent = linkBookings({ snapshot: baseSnapshot({ bookings: [withStudent] }), requests: [theory('T', ['n1', 'n2'])], exported: [{ requestId: 'T', slot: sent }] })
    expect(byStudent.links.map((l) => [l.requestId, l.bookingId])).toEqual([['T', 'G']])
    const withClass = existing('H', { type: 'classTheory', start: sent.start, end: sent.end, classroomId: 'r1', instructorId: INSTRUCTOR, classId: 'K1', participantIds: [] })
    const byClass = linkBookings({ snapshot: baseSnapshot({ bookings: [withClass] }), requests: [theory('T', ['n1', 'n2'], { classId: 'K1' })], exported: [{ requestId: 'T', slot: sent }] })
    expect(byClass.links.map((l) => [l.requestId, l.bookingId])).toEqual([['T', 'H']])
  })
})
