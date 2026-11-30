import { describe, expect, it } from 'vitest'
import {
  adoptFlightLoggerBookings,
  applyCompletedChanges,
  changesInput,
  createWeekPlan,
  exportedInput,
  markExported,
  normalizeChanges,
  planCancel,
  planReplan,
  planTeamMove,
  recordedInput,
  revertChange,
  type WeekPlan,
} from '../../../src/core/draft/weekPlan'
import { importBookingsFor, openImportEntries, type ImportContext } from '../../../src/core/flImport/importBookings'
import { effectiveChanges, plan, type PlanInput } from '../../../src/core/engine/plan'
import { watchWeek, type WatchItem } from '../../../src/core/engine/weekWatch'
import type { AvailabilityEvent } from '../../../src/core/model/snapshot'
import type { BookingRequest, ExistingBooking, PlanResult, Proposal, Slot } from '../../../src/core/model/planning'
import { at, baseSettings, baseSnapshot, DAYS, existing, flight, INSTRUCTOR } from '../../fixtures/syntheticWeek'

/**
 * Kiválás közös (többnövendékes) foglalásból (KBR-13, KBR-10, 9.7), az igényektől indulva: a
 * FlightLoggerben a növendék nem vehető ki a közös foglalásból, ezért az megszűnik, és minden igény
 * a saját foglalását kapja – a bent maradó is, a saját repülési idejével, a briefinget az igénye
 * szerint számolva. Szintetikus adat.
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
const B1cancelled: ExistingBooking = { ...B1, status: 'CANCELLED' }
const slotA: Slot = { start: at(THU, '10:00'), end: at(THU, '15:00'), flightStart: at(THU, '10:50'), flightEnd: at(THU, '12:55'), resourceId: 'p1' }
const slotD: Slot = { start: at(THU, '10:00'), end: at(THU, '15:00'), flightStart: at(THU, '12:55'), flightEnd: at(THU, '15:00'), resourceId: 'p1' }

/** A pár a FlightLoggerben (a frissítés már átvette, FLI-18), egy közös briefing csapatként. */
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

/** A FlightLogger friss adatának átvétele, ahogy az app teszi minden eredmény után (9.7, FLI-18). */
const sync = (w: WeekPlan, r: PlanResult): WeekPlan =>
  normalizeChanges(adoptFlightLoggerBookings(applyCompletedChanges(w, r.completedChanges, NOW), r.recordedInFlightLogger, NOW))

/** A kiküldött új foglalások helye, ahogy a rögzítési lista megjegyzi (FLI-08). */
const exportedOf = (r: PlanResult, w: WeekPlan, bookings: readonly ExistingBooking[]) =>
  openImportEntries(r, w, bookings).flatMap((e) =>
    e.kind === 'single' && !e.update ? [{ requestId: e.proposal.requestId, slot: e.proposal.slot }] : e.kind === 'unit' && !e.update ? e.members.map((m) => ({ requestId: m.request.id, slot: m.proposal.slot })) : [],
  )

/** A FlightLoggerben felvett egynövendékes foglalás a javaslat helyén. */
const bookingAt = (id: string, student: string, p: Proposal): ExistingBooking =>
  existing(id, {
    start: p.slot.start,
    end: p.slot.end,
    flightStart: p.slot.flightStart!,
    flightEnd: p.slot.flightEnd!,
    resourceId: p.slot.resourceId!,
    instructorId: INSTRUCTOR,
    participantIds: [student],
    lessons: [{ studentId: student, lectureId: 'L7', flightMinutes: 120 }],
  })

const kinds = (entries: ReturnType<typeof openImportEntries>): string[] =>
  entries.map((e) => (e.kind === 'cancel' ? `lemond:${e.bookingId}` : e.kind === 'single' ? `${e.request.id}:${e.update ? 'átír' : 'új'}` : `${e.unit.requestIds.join('+')}:${e.update ? 'átír' : 'új'}`))

describe('a rögzített csapattag halasztása (KBR-05, KBR-13, 9.7)', () => {
  it('a bent maradó igénye is áthelyezendő: egyénileg, a saját repülési idejével, a briefing az igénye szerint', () => {
    const deferred = normalizeChanges(planCancel(week(), 'a', 'B1'))
    expect(deferred.flChanges).toEqual({ a: { kind: 'cancel', bookingId: 'B1' }, d: { kind: 'move', bookingId: 'B1', companionOf: 'a' } })
    expect(deferred.decisions.filter((x) => x.requestId === 'd').map((x) => x.kind)).toEqual(['assign', 'teamOff'])
    const r = plan(inputOf(deferred))
    expect(r.dilemmas).toEqual([])
    expect(r.deferred).toEqual(['a'])
    expect(r.teams).toEqual([])
    expect(r.recordedInFlightLogger).toEqual([])
    // A közös foglalás lemondandó (senki sem marad benne), nem „csak kivenni”.
    expect(r.plannedCancels).toEqual([{ requestId: 'a', bookingId: 'B1', slot: expect.anything(), done: false }])
    const p = r.proposals.find((x) => x.requestId === 'd')!
    expect(p.change).toMatchObject({ kind: 'move', bookingId: 'B1', rebook: true })
    expect(p.change?.shared).toBeUndefined()
    // Ugyanaz a repülés (12:55), a hossza és a briefing az igényből: 30 perc briefing + 20 perc
    // motorpróba (a nap első repülése a gépen), nem a közös briefing 10:00-s kezdése.
    expect(p.slot).toMatchObject({ start: at(THU, '12:05'), flightStart: at(THU, '12:55'), flightEnd: at(THU, '14:55'), end: at(THU, '14:55'), resourceId: 'p1' })
  })

  it('az import a közös foglalást lemondja, a bent maradónak új foglalást vesz fel; a frissítés lezárja', () => {
    const deferred = normalizeChanges(planCancel(week(), 'a', 'B1'))
    const r = plan(inputOf(deferred))
    const entries = openImportEntries(r, deferred, [B1])
    expect(kinds(entries)).toEqual(['lemond:B1', 'd:új'])
    const [cancel] = importBookingsFor(ctx, entries[0]!)
    expect(cancel).toMatchObject({ id: 'cancel:B1', requestIds: ['a', 'd'], cancel: { bookingId: 'B1', from: { start: '10:00', end: '15:00' } } })
    expect(cancel!.label).toContain('közös foglalás: Teszt Aladár + Teszt Dóra')
    const [fresh] = importBookingsFor(ctx, entries[1]!)
    expect(fresh).toMatchObject({
      id: 'd',
      flType: 'Single student',
      students: [{ name: 'Teszt Dóra', lesson: 'III./4. Útvonal' }],
      times: { briefing: { time: '12:05' }, start: { time: '12:55' }, end: { time: '14:55' }, debriefing: { time: '14:55' } },
    })
    expect(fresh!.update).toBeUndefined()

    // Kiküldve; a FlightLoggerben előbb a lemondás készül el: a társ új foglalása még felviendő.
    const sent = markExported(deferred, exportedOf(r, deferred, [B1]))
    const half = plan(inputOf(sent, [B1cancelled]))
    expect(half.completedChanges).toEqual([{ requestId: 'a', kind: 'cancel', bookingId: 'B1' }])
    const halfPlan = sync(sent, half)
    expect(halfPlan.flChanges).toEqual({ d: { kind: 'move', bookingId: 'B1', companionOf: 'a' } })
    expect(kinds(openImportEntries(plan(inputOf(halfPlan, [B1cancelled])), halfPlan, [B1cancelled]))).toEqual(['d:új'])

    // Mindkettő kész: a frissítés a társ új foglalását párosítja, és nincs több teendő.
    const B3 = bookingAt('B3', 'n2', r.proposals.find((x) => x.requestId === 'd')!)
    const done = plan(inputOf(halfPlan, [B1cancelled, B3]))
    expect(done.completedChanges).toEqual([{ requestId: 'd', kind: 'move', bookingId: 'B1', slot: expect.anything(), newBookingId: 'B3' }])
    const closed = sync(halfPlan, done)
    expect(closed.flChanges).toEqual({})
    expect(closed.recordedBookings?.['d']).toBe('B3')
    const again = plan(inputOf(closed, [B1cancelled, B3]))
    expect(again.recordedInFlightLogger.map((l) => [l.requestId, l.bookingId])).toEqual([['d', 'B3']])
    expect(openImportEntries(again, closed, [B1cancelled, B3])).toEqual([])
  })

  it('ha a közös foglalás társa nem a hét igénye (például más oktatóé), a foglalás kézi teendő', () => {
    const w: WeekPlan = { ...week(), requests: [a], recording: { a: 'recorded' }, recordedSlots: { a: slotA }, recordedBookings: { a: 'B1' } }
    const other = pairBooking(['n1', 'n9'])
    const deferred = normalizeChanges(planCancel(w, 'a', 'B1'))
    expect(deferred.flChanges).toEqual({ a: { kind: 'cancel', bookingId: 'B1' } })
    const r = plan(inputOf(deferred, [other]))
    expect(r.plannedCancels).toEqual([{ requestId: 'a', bookingId: 'B1', slot: expect.anything(), done: false, shared: true }])
    expect(openImportEntries(r, deferred, [other])).toEqual([])
  })

  it('a kivétel kész, amikor a frissítés szerint a növendék már nincs a foglaláson', () => {
    const deferred = planCancel(week(), 'a', 'B1')
    const r = plan(inputOf(deferred, [pairBooking(['n2'])]))
    expect(r.plannedCancels).toEqual([])
    expect(r.completedChanges).toEqual([{ requestId: 'a', kind: 'cancel', bookingId: 'B1' }])
    expect(r.recordedInFlightLogger.map((l) => [l.requestId, l.bookingId])).toEqual([['d', 'B1']])
  })

  it('a halasztás visszavonásakor a bent maradó jelölése is megszűnik, a pár újra együtt van', () => {
    const deferred = normalizeChanges(planCancel(week(), 'a', 'B1'))
    const undone = normalizeChanges({ ...deferred, decisions: deferred.decisions.filter((x) => x.kind !== 'defer') })
    expect(undone.flChanges).toEqual({})
    expect(undone.decisions).toEqual([])
    const r = plan(inputOf(undone))
    expect(r.deferred).toEqual([])
    expect(r.recordedInFlightLogger.map((l) => l.requestId).sort()).toEqual(['a', 'd'])
  })

  it('a „Mégsem” a bent maradó sorában is a kiválást vonja vissza', () => {
    const deferred = normalizeChanges(planCancel(week(), 'a', 'B1'))
    for (const id of ['a', 'd']) {
      const reverted = normalizeChanges(revertChange(deferred, id))
      expect(reverted.flChanges).toEqual({})
      expect(reverted.decisions).toEqual([])
    }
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

  it('újratervezés: mindketten új foglalást kapnak, a közös foglalás lemondandó; a frissítés lezárja', () => {
    const replanned = normalizeChanges(planReplan(week(), 'a', 'B1', true))
    expect(replanned.decisions.map((x) => [x.kind, x.requestId])).toEqual([
      ['teamOff', 'a'],
      ['assign', 'd'],
      ['teamOff', 'd'],
    ])
    const r = plan(inputOf(replanned))
    expect(r.teams).toEqual([])
    expect(r.recordedInFlightLogger).toEqual([])
    expect(r.plannedMoves.map((m) => [m.requestId, m.bookingId, m.shared ?? false])).toEqual([
      ['a', 'B1', false],
      ['d', 'B1', false],
    ])
    const dilemma = r.dilemmas.find((x) => x.requestIds.includes('a'))
    expect(dilemma?.type).toBe('warningSlot')
    // Amíg a kiváló helye nem dőlt el, a közös foglalás nem mondható le, és a társ új foglalása sem
    // jöhet (a gépen átfedné a még meglévő közös foglalást).
    expect(openImportEntries(r, replanned, [B1])).toEqual([])

    // A figyelmeztetés vállalása: a terv szerinti hely új foglalás (a közöst nem írja át).
    const accept = dilemma!.options.find((o) => o.id.endsWith(':accept'))!
    const accepted = normalizeChanges({ ...replanned, decisions: [...replanned.decisions, accept.decision] })
    const after = plan(inputOf(accepted))
    const pa = after.proposals.find((x) => x.requestId === 'a')!
    expect(pa.change).toMatchObject({ kind: 'move', bookingId: 'B1', rebook: true })
    expect(kinds(openImportEntries(after, accepted, [B1])).sort()).toEqual(['a:új', 'd:új', 'lemond:B1'])

    // Kiküldve; a kiváló új foglalása felkerült, a közös még megvan: a lemondás és a társ új foglalása maradt.
    const sent = markExported(accepted, exportedOf(after, accepted, [B1]))
    const B2 = bookingAt('B2', 'n1', pa)
    const half = plan(inputOf(sent, [B1, B2]))
    expect(half.proposals.find((x) => x.requestId === 'a')?.change).toMatchObject({ created: true, rebook: true })
    expect(kinds(openImportEntries(half, sent, [B1, B2]))).toEqual(['lemond:B1', 'd:új'])

    // Minden kész: a frissítés mindkét áthelyezést az új foglalással zárja le; nincs több importtétel.
    const B3 = bookingAt('B3', 'n2', after.proposals.find((x) => x.requestId === 'd')!)
    const done = plan(inputOf(sent, [B1cancelled, B3, B2]))
    expect(done.completedChanges.map((c) => [c.requestId, c.kind, c.newBookingId])).toEqual([
      ['a', 'move', 'B2'],
      ['d', 'move', 'B3'],
    ])
    const closed = sync(sent, done)
    expect(closed.flChanges).toEqual({})
    expect(closed.recordedBookings).toMatchObject({ a: 'B2', d: 'B3' })
    const again = plan(inputOf(closed, [B1cancelled, B3, B2]))
    expect(again.recordedInFlightLogger.map((l) => [l.requestId, l.bookingId]).sort()).toEqual([
      ['a', 'B2'],
      ['d', 'B3'],
    ])
    expect(openImportEntries(again, closed, [B1cancelled, B3, B2])).toEqual([])
  })

  it('újratervezés után a dilemmában halasztva: a közös foglalás lemondandó, a társ saját foglalást kap', () => {
    const replanned = planReplan(week(), 'a', 'B1', true)
    const deferred = normalizeChanges({ ...replanned, decisions: [...replanned.decisions, { kind: 'defer', requestId: 'a' }] })
    expect(deferred.flChanges).toEqual({ a: { kind: 'cancel', bookingId: 'B1' }, d: { kind: 'move', bookingId: 'B1', companionOf: 'a' } })
    const r = plan(inputOf(deferred))
    expect(r.dilemmas).toEqual([])
    expect(r.plannedCancels).toEqual([{ requestId: 'a', bookingId: 'B1', slot: expect.anything(), done: false }])
    // A „Mégsem” a halasztást és a csapatból kiválást is visszavonja: a pár újra együtt van.
    const reverted = normalizeChanges(revertChange(deferred, 'a'))
    expect(reverted.decisions).toEqual([])
    expect(reverted.flChanges).toEqual({})
    expect(normalizeChanges(revertChange(normalizeChanges(replanned), 'a')).decisions).toEqual([])
  })

  it('a motor a jelölést normalizálás nélkül is lemondásként kezeli', () => {
    expect(effectiveChanges({ changes: [{ kind: 'move', requestId: 'a', bookingId: 'B1' }], decisions: [{ kind: 'defer', requestId: 'a' }] })).toEqual([{ kind: 'cancel', requestId: 'a', bookingId: 'B1' }])
  })
})

describe('a pár felbomlása a csapat áthelyezésekor (KBR-11, FLI-14)', () => {
  it('ugyanakkor, két gépen: a helyén maradó tag sem „kész”, mert a foglalás összetétele változik', () => {
    const mk = (fs: string, fe: string, res: string): Slot => ({ start: at(THU, '10:00'), end: at(THU, '13:00'), flightStart: at(THU, fs), flightEnd: at(THU, fe), resourceId: res })
    const moved = normalizeChanges(
      planTeamMove(
        week(),
        'T',
        [
          { requestId: 'a', bookingId: 'B1', slot: mk('10:50', '12:50', 'p1') },
          { requestId: 'd', bookingId: 'B1', slot: mk('10:50', '12:50', 'p2') },
        ],
        NOW,
      ),
    )
    const r = plan(inputOf(moved, [B1], {}))
    expect(r.completedChanges).toEqual([])
    expect(r.teams[0]?.units.map((u) => [u.requestIds, u.bookingType])).toEqual([
      [['a'], 'singleStudent'],
      [['d'], 'singleStudent'],
    ])
    expect(kinds(openImportEntries(r, moved, [B1]))).toEqual(['lemond:B1', 'a:új', 'd:új'])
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
