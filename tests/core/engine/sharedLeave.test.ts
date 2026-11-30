import { describe, expect, it } from 'vitest'
import { applyCompletedChanges, changesInput, createWeekPlan, exportedInput, markExported, normalizeChanges, planCancel, planReplan, recordedInput, revertChange, type WeekPlan } from '../../../src/core/draft/weekPlan'
import { importBookingsFor, openImportEntries, type ImportContext } from '../../../src/core/flImport/importBookings'
import { effectiveChanges, plan, type PlanInput } from '../../../src/core/engine/plan'
import { watchWeek, type WatchItem } from '../../../src/core/engine/weekWatch'
import type { AvailabilityEvent } from '../../../src/core/model/snapshot'
import type { BookingRequest, ExistingBooking, Slot } from '../../../src/core/model/planning'
import { at, baseSettings, baseSnapshot, DAYS, existing, flight, INSTRUCTOR } from '../../fixtures/syntheticWeek'

/**
 * Kiválás közös (többnövendékes) foglalásból (KBR-13, KBR-10, 9.7): a rögzített közös
 * briefinges pár egyik növendéke a foglalás idejére nem elérhető. Szintetikus adat.
 */

const THU = DAYS[3]!
const DUR = { briefing: 30, main: 120, debriefing: 0 }
const a: BookingRequest = flight('a', 'n1', { lectureId: 'L7', taskSelectionMode: 'manual', durations: DUR, briefingTeamId: 'T' })
const d: BookingRequest = flight('d', 'n2', { lectureId: 'L7', taskSelectionMode: 'manual', durations: DUR, briefingTeamId: 'T' })
const pairBooking = (students: readonly string[]): ExistingBooking =>
  existing('B1', {
    type: 'multiStudent',
    start: at(THU, '10:00'),
    end: at(THU, '15:00'),
    flightStart: at(THU, '10:50'),
    flightEnd: at(THU, '15:00'),
    resourceId: 'p1',
    instructorId: INSTRUCTOR,
    participantIds: [...students],
    lessons: students.map((studentId) => ({ studentId, lectureId: 'L7', flightMinutes: 120 })),
  })
const B1 = pairBooking(['n1', 'n2'])
/** Az import után: a közös foglalás lemondva, a társ (n2) új, egynövendékes foglalása ugyanarra az időre. */
const B1cancelled: ExistingBooking = { ...B1, status: 'CANCELLED' }
const B3: ExistingBooking = existing('B3', {
  start: at(THU, '10:00'),
  end: at(THU, '15:00'),
  flightStart: at(THU, '12:55'),
  flightEnd: at(THU, '15:00'),
  resourceId: 'p1',
  instructorId: INSTRUCTOR,
  participantIds: ['n2'],
  lessons: [{ studentId: 'n2', lectureId: 'L7', flightMinutes: 120 }],
})
const slotA: Slot = { start: at(THU, '10:00'), end: at(THU, '15:00'), flightStart: at(THU, '10:50'), flightEnd: at(THU, '12:55'), resourceId: 'p1' }
const slotD: Slot = { start: at(THU, '10:00'), end: at(THU, '15:00'), flightStart: at(THU, '12:55'), flightEnd: at(THU, '15:00'), resourceId: 'p1' }

/** A pár a FlightLoggerben, mindkettő rögzítettnek jelölve, egy közös briefing csapatként. */
function week(): WeekPlan {
  return {
    ...createWeekPlan(DAYS[0]!, '2026-11-15T08:00:00.000Z'),
    requests: [a, d],
    briefingTeams: [{ id: 'T', origin: 'auto', createdAt: '2026-11-15T08:00:00.000Z' }],
    recording: { a: 'recorded', d: 'recorded' },
    recordedSlots: { a: slotA, d: slotD },
    recordedAt: { a: '2026-11-15T08:30:00.000Z', d: '2026-11-15T08:30:00.000Z' },
    recordedBookings: { a: 'B1', d: 'B1' },
  }
}

const NOW = '2026-11-15T10:00:00.000Z'
const ctx: ImportContext = {
  timezone: 'Europe/Budapest',
  person: (id) => ({ n1: { name: 'Teszt Aladár' }, n2: { name: 'Teszt Dóra' } })[id] ?? { name: id },
  program: () => 'Teszt program',
  lesson: (id) => (id === 'L7' ? 'III./4. Útvonal' : undefined),
  aircraft: (id) => ({ id, callSign: id === 'p1' ? 'HA-XPA' : 'HA-XPB' }),
  classroom: () => undefined,
  leavingName: (id) => (id === 'a' ? 'Teszt Aladár' : undefined),
}

/** n1 csak csütörtökre adott meg ráérést, és arra is nem elérhető: máshol csak figyelmeztetéssel fér be. */
const onlyThursday: AvailabilityEvent[] = [
  { start: at(THU, '08:00'), end: at(THU, '16:00'), unavailable: false },
  { start: at(THU, '00:00'), end: at(DAYS[4]!, '00:00'), unavailable: true },
]

const inputOf = (w: WeekPlan, bookings: readonly ExistingBooking[] = [B1], availabilities: Record<string, AvailabilityEvent[]> = { n1: onlyThursday }): PlanInput => ({
  snapshot: baseSnapshot({ bookings: [...bookings], availabilities }),
  settings: baseSettings(),
  requests: w.requests,
  decisions: w.decisions,
  recorded: recordedInput(w),
  changes: changesInput(w),
  exported: exportedInput(w),
})

describe('a rögzített csapattag halasztása (KBR-05, 9.7)', () => {
  it('nem keletkezik csapat-dilemma: a halasztott tag kimarad, a társa a közös foglalásban marad', () => {
    const deferred = normalizeChanges(planCancel(week(), 'a', 'B1'))
    const r = plan(inputOf(deferred))
    expect(r.dilemmas).toEqual([])
    expect(r.deferred).toEqual(['a'])
    expect(r.teams).toEqual([])
    expect(r.recordedInFlightLogger.map((l) => [l.requestId, l.bookingId])).toEqual([['d', 'B1']])
    // A közös foglalást nem kell lemondani, csak a növendéket kivenni belőle.
    expect(r.plannedCancels).toEqual([{ requestId: 'a', bookingId: 'B1', slot: expect.anything(), done: false, shared: true }])
  })

  it('az import a közös foglalást lemondja, és a bent maradónak újra felveszi; a frissítés lezárja', () => {
    const deferred = normalizeChanges(planCancel(week(), 'a', 'B1'))
    const r = plan(inputOf(deferred))
    const entries = openImportEntries(r, deferred, [B1])
    expect(entries.map((e) => e.kind)).toEqual(['leave'])
    // A FlightLoggerben a növendék nem vehető ki: előbb a közös foglalás lemondása, utána a társnak új,
    // egynövendékes foglalás ugyanarra az időre.
    const [cancel, recreate] = importBookingsFor(ctx, entries[0]!)
    expect(cancel).toMatchObject({ id: 'cancel:B1', requestIds: ['a'], cancel: { bookingId: 'B1', from: { start: '10:00', end: '15:00' } } })
    expect(cancel!.label).toContain('Teszt Aladár kiválik')
    expect(recreate).toMatchObject({
      id: 'leave:B1',
      requestIds: ['d'],
      flType: 'Single student',
      students: [{ name: 'Teszt Dóra', lesson: 'III./4. Útvonal' }],
      // A bent maradó növendék ideje marad: közös kezdés, az ő repülése, közös vég.
      times: { briefing: { time: '10:00' }, start: { time: '12:55' }, end: { time: '15:00' }, debriefing: { time: '15:00' } },
    })
    expect(recreate!.update).toBeUndefined()
    expect(recreate!.cancel).toBeUndefined()
    // A lemondás és az új foglalás ugyanakkor kezdődik: a szkript a lemondást veszi előre.
    expect(cancel!.minutes.start).toBe(recreate!.minutes.start)

    // A FlightLoggerben lemondva, és a társnak újra felvéve: a frissítés lezárja, a társ az új
    // foglalásához kerül, és nincs több importtétel.
    const after = plan(inputOf(deferred, [B1cancelled, B3]))
    expect(after.completedChanges).toEqual([{ requestId: 'a', kind: 'cancel', bookingId: 'B1' }])
    expect(after.recordedInFlightLogger.map((l) => [l.requestId, l.bookingId])).toEqual([['d', 'B3']])
    const closed = applyCompletedChanges(deferred, after.completedChanges, NOW)
    expect(closed.flChanges).toEqual({})
    expect(closed.recording['d']).toBe('recorded')
    const again = plan(inputOf(closed, [B1cancelled, B3]))
    expect(again.recordedInFlightLogger.map((l) => [l.requestId, l.bookingId])).toEqual([['d', 'B3']])
    expect(openImportEntries(again, closed, [B1cancelled, B3])).toEqual([])
  })

  it('ha a közös foglaláson más is marad, aki nem a hét igénye, az átírás kézi teendő', () => {
    const deferred = normalizeChanges(planCancel(week(), 'a', 'B1'))
    const three = { ...B1, participantIds: ['n1', 'n2', 'n3'], lessons: [...B1.lessons!, { studentId: 'n3', lectureId: 'L7', flightMinutes: 120 }] }
    const r = plan(inputOf(deferred, [three]))
    expect(openImportEntries(r, deferred, [three])).toEqual([])
  })

  it('a kivétel kész, amikor a frissítés szerint a növendék már nincs a foglaláson', () => {
    const deferred = planCancel(week(), 'a', 'B1')
    const r = plan(inputOf(deferred, [pairBooking(['n2'])]))
    expect(r.plannedCancels).toEqual([])
    expect(r.completedChanges).toEqual([{ requestId: 'a', kind: 'cancel', bookingId: 'B1' }])
    expect(r.recordedInFlightLogger.map((l) => [l.requestId, l.bookingId])).toEqual([['d', 'B1']])
  })

  it('a halasztás visszavonásakor a lemondási jelölés is megszűnik, a pár újra együtt van', () => {
    const deferred = planCancel(week(), 'a', 'B1')
    const undone = normalizeChanges({ ...deferred, decisions: deferred.decisions.filter((x) => x.kind !== 'defer') })
    expect(undone.flChanges).toEqual({})
    const r = plan(inputOf(undone))
    expect(r.deferred).toEqual([])
    expect(r.recordedInFlightLogger.map((l) => l.requestId).sort()).toEqual(['a', 'd'])
  })
})

describe('kockázatos csapattag: leválasztás és újratervezés (TRV-15, KBR-11)', () => {
  const watchOf = (w: WeekPlan) => {
    const input = inputOf(w)
    return watchWeek(input, plan(input))
  }

  it('a javaslat megmutatja a legközelebbi lehetőséget és ami ott akadályoz', () => {
    const items = watchOf(week()).items
    expect(items).toHaveLength(1)
    const item = items[0] as Extract<WatchItem, { kind: 'atRisk' }>
    expect(item).toMatchObject({ kind: 'atRisk', requestId: 'a', bookingId: 'B1', detached: { teamId: 'T' } })
    expect(item.reasons).toEqual(['Ráérésen kívül: növendék, nem elérhetőnek jelölt időszak'])
    expect(item.closest?.reasons).toEqual(['Ráérésen kívül: növendék, a ráérésén kívül'])
  })

  it('újratervezés: a tag kiválik a csapatból, a motor figyelmeztetéssel ajánl helyet; elfogadva új foglalás kell, a régiből csak kivenni', () => {
    const replanned = normalizeChanges(planReplan(week(), 'a', 'B1', true))
    expect(replanned.decisions).toEqual([{ kind: 'teamOff', requestId: 'a' }])
    const r = plan(inputOf(replanned))
    expect(r.teams).toEqual([])
    expect(r.recordedInFlightLogger.map((l) => [l.requestId, l.bookingId])).toEqual([['d', 'B1']])
    expect(r.plannedMoves).toEqual([{ requestId: 'a', bookingId: 'B1', from: expect.anything(), shared: true }])
    const dilemma = r.dilemmas.find((x) => x.requestIds.includes('a'))
    expect(dilemma?.type).toBe('warningSlot')

    // A figyelmeztetés vállalása: a terv szerinti hely új foglalás, a közös foglalást nem írja át.
    const accept = dilemma!.options.find((o) => o.id.endsWith(':accept'))!
    const accepted = normalizeChanges({ ...replanned, decisions: [...replanned.decisions, accept.decision] })
    const after = plan(inputOf(accepted))
    const p = after.proposals.find((x) => x.requestId === 'a')!
    expect(p.change).toMatchObject({ kind: 'move', bookingId: 'B1', shared: true })
    const entries = openImportEntries(after, accepted, [B1])
    expect(entries.map((e) => e.kind).sort()).toEqual(['leave', 'single'])
    const single = entries.find((e) => e.kind === 'single')!
    expect(single).toMatchObject({ proposal: { requestId: 'a' } })
    expect(single.kind === 'single' && single.update).toBeUndefined()
    expect(entries.find((e) => e.kind === 'leave')).toMatchObject({ request: { id: 'd' }, leaving: ['a'], cancel: { bookingId: 'B1' } })

    // Kiküldve: az új foglalás helye megjegyezve (FLI-08).
    const sent = markExported(accepted, [{ requestId: 'a', slot: p.slot }])
    const B2: ExistingBooking = existing('B2', {
      start: p.slot.start,
      end: p.slot.end,
      flightStart: p.slot.flightStart!,
      flightEnd: p.slot.flightEnd!,
      resourceId: p.slot.resourceId!,
      instructorId: INSTRUCTOR,
      participantIds: ['n1'],
      lessons: [{ studentId: 'n1', lectureId: 'L7', flightMinutes: 120 }],
    })

    // Az új foglalás felkerült, de a közösből még nem vették ki: az import már csak a kivételt kínálja.
    const half = plan(inputOf(sent, [B1, B2]))
    expect(half.proposals.find((x) => x.requestId === 'a')?.change).toMatchObject({ shared: true, created: true })
    expect(openImportEntries(half, sent, [B1, B2]).map((e) => e.kind)).toEqual(['leave'])

    // Mindkettő kész (a közös lemondva, a társnak újra felvéve): a frissítés lezárja az áthelyezést az
    // új foglalással; nincs több importtétel.
    const done = plan(inputOf(sent, [B1cancelled, B3, B2]))
    expect(done.completedChanges).toEqual([{ requestId: 'a', kind: 'move', bookingId: 'B1', slot: expect.anything(), newBookingId: 'B2' }])
    expect(done.recordedInFlightLogger.map((l) => [l.requestId, l.bookingId]).sort()).toEqual([
      ['a', 'B2'],
      ['d', 'B3'],
    ])
    const closed = applyCompletedChanges(sent, done.completedChanges, NOW)
    expect(closed.flChanges).toEqual({})
    expect(closed.recordedBookings?.['a']).toBe('B2')
    const again = plan(inputOf(closed, [B1cancelled, B3, B2]))
    expect(again.recordedInFlightLogger.map((l) => [l.requestId, l.bookingId]).sort()).toEqual([
      ['a', 'B2'],
      ['d', 'B3'],
    ])
    expect(openImportEntries(again, closed, [B1cancelled, B3, B2])).toEqual([])
  })

  it('újratervezés után a dilemmában halasztva: lemondás lesz belőle (a közös foglalásból kivétel)', () => {
    const replanned = planReplan(week(), 'a', 'B1', true)
    const deferred = normalizeChanges({ ...replanned, decisions: [...replanned.decisions, { kind: 'defer', requestId: 'a' }] })
    expect(deferred.flChanges).toEqual({ a: { kind: 'cancel', bookingId: 'B1' } })
    const r = plan(inputOf(deferred))
    expect(r.dilemmas).toEqual([])
    expect(r.plannedCancels).toMatchObject([{ requestId: 'a', bookingId: 'B1', shared: true }])
    // A „Mégsem” a halasztást és a csapatból kiválást is visszavonja: a pár újra együtt van.
    const reverted = revertChange(deferred, 'a')
    expect(reverted.decisions.filter((x) => x.requestId === 'a')).toEqual([])
    expect(reverted.flChanges).toEqual({})
    expect(revertChange(replanned, 'a').decisions).toEqual([])
  })

  it('a motor a jelölést normalizálás nélkül is lemondásként kezeli', () => {
    expect(effectiveChanges({ changes: [{ kind: 'move', requestId: 'a', bookingId: 'B1' }], decisions: [{ kind: 'defer', requestId: 'a' }] })).toEqual([{ kind: 'cancel', requestId: 'a', bookingId: 'B1' }])
  })
})

describe('közös foglalásban maradt növendék (KBR-13)', () => {
  it('ha az igénye már máshol van, de a régi közös foglalásból nem vették ki, a figyelés szól', () => {
    const fri = DAYS[4]!
    const B2 = existing('B2', {
      start: at(fri, '09:00'),
      end: at(fri, '11:30'),
      flightStart: at(fri, '09:30'),
      flightEnd: at(fri, '11:30'),
      resourceId: 'p2',
      instructorId: INSTRUCTOR,
      participantIds: ['n1'],
      lessons: [{ studentId: 'n1', lectureId: 'L7', flightMinutes: 120 }],
    })
    const slotB2: Slot = { start: B2.start, end: B2.end, flightStart: B2.flightStart!, flightEnd: B2.flightEnd!, resourceId: 'p2' }
    const w: WeekPlan = { ...week(), recordedSlots: { a: slotB2, d: slotD }, recordedBookings: { d: 'B1' }, requests: [{ ...a, briefingTeamId: undefined } as BookingRequest, d] }
    const input = inputOf(w, [B1, B2], {})
    const r = plan(input)
    expect(r.recordedInFlightLogger.map((l) => [l.requestId, l.bookingId]).sort()).toEqual([
      ['a', 'B2'],
      ['d', 'B1'],
    ])
    expect(r.leftInShared).toEqual([{ requestId: 'a', bookingId: 'B1', slot: expect.anything() }])
    expect(watchWeek(input, r).items.filter((i) => i.kind === 'leftInShared').map((i) => [i.requestId, 'bookingId' in i ? i.bookingId : ''])).toEqual([['a', 'B1']])
  })
})
