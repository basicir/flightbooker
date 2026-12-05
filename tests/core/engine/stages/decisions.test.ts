import { describe, expect, it } from 'vitest'
import { applyDecisions, placeAcceptedLater } from '../../../../src/core/engine/pipeline/stages/decisions'
import { resolveFixedConflicts } from '../../../../src/core/engine/pipeline/stages/fixedTimes'
import { placeRecorded } from '../../../../src/core/engine/pipeline/stages/recorded'
import { applyTeamDecisions } from '../../../../src/core/engine/pipeline/stages/teamDecisions'
import type { BookingRequest, Decision, Slot } from '../../../../src/core/model/planning'
import { at, baseSnapshot, DAYS, existing, flight, INSTRUCTOR, PLANNED_AT, theory } from '../../../fixtures/syntheticWeek'
import { before, setup, slotOf, violations, type Run } from './kit'

/**
 * A tervezési futás első szakaszai külön-külön (refaktor-terv 3.5): 0. a FlightLoggerben már meglévő igények,
 * 1. az oktatói döntések, 1b. a csapatdöntések, 2. a fix időpontok ütközése és 3b. a vállalt figyelmeztetéses
 * döntések. Minden teszt a vizsgált szakasz előtti szakaszokat futtatja, utána csak a vizsgáltat. Szintetikus adat.
 */

const MON = DAYS[0]!
const TUE = DAYS[1]!
/** A gép napi első repülése: 30 perc briefing, 20 perc motorpróba, 60 perc repülés, 15 perc debriefing. */
const tuesdayMorning: Slot = { start: at(TUE, '08:00'), end: at(TUE, '10:05'), flightStart: at(TUE, '08:50'), flightEnd: at(TUE, '09:50'), resourceId: 'p1' }
const assign = (requestId: string, slot: Slot, extra: Partial<Extract<Decision, { kind: 'assign' }>> = {}): Decision => ({ kind: 'assign', requestId, slot, acceptWarnings: false, ...extra })
const contextIds = ({ env }: Run): string[] => env.ctx.occupancy.placements.filter((p) => !p.standby).map((p) => p.request.id)

describe('0. a FlightLoggerben már meglévő igények (placeRecorded)', () => {
  it('a FlightLoggerben megtalált foglalás rögzítettként áll, a motor nem tervezi', () => {
    const booking = existing('fl-1', { ...tuesdayMorning, resourceId: 'p1', instructorId: INSTRUCTOR, participantIds: ['n1'] })
    const run = setup({ snapshot: baseSnapshot({ bookings: [booking] }), requests: [flight('a', 'n1'), flight('b', 'n2')], recorded: [{ requestId: 'a', slot: tuesdayMorning }] })
    placeRecorded(run.env, run.state)
    expect(run.state.recordedInFlightLogger).toEqual([{ requestId: 'a', bookingId: 'fl-1', slot: tuesdayMorning }])
    expect([...run.state.recordedIds]).toEqual(['a'])
    expect(run.state.placed.size).toBe(0)
    expect(contextIds(run)).toEqual([])
    expect(violations(run)).toEqual([])
  })

  it('a FlightLoggerben még nem látható rögzített igény helye le van zárva (H02)', () => {
    const later = new Date(Date.parse(PLANNED_AT) + 3_600_000).toISOString()
    const run = setup({ requests: [flight('a', 'n1'), flight('b', 'n2')], recorded: [{ requestId: 'a', slot: tuesdayMorning, at: later }] })
    placeRecorded(run.env, run.state)
    expect(run.state.recordedInFlightLogger).toEqual([])
    expect(run.state.placed.get('a')).toMatchObject({ decidedBy: 'instructor', standby: false, recorded: true })
    expect([...run.state.recordedIds]).toEqual(['a'])
    expect(slotOf(run, 'a')).toEqual(tuesdayMorning)
    expect(violations(run)).toEqual([])
  })

  it('a rögzített standby elmélet a repülésével egy időben, standbyként zárolva (SZB-15, HJ-072)', () => {
    const later = new Date(Date.parse(PLANNED_AT) + 3_600_000).toISOString()
    const theorySlot: Slot = { start: tuesdayMorning.start, end: at(TUE, '09:30'), classroomId: 'r1' }
    const run = setup({
      requests: [flight('a', 'n1'), theory('th', ['n1', 'n2'])],
      recorded: [
        { requestId: 'a', slot: tuesdayMorning, at: later },
        { requestId: 'th', slot: theorySlot, at: later },
      ],
      decisions: [{ kind: 'standby', requestId: 'th', slot: theorySlot, pairedRequestId: 'a', comment: 'STANDBY – rossz idő esetén elmélet', crowded: true }],
    })
    placeRecorded(run.env, run.state)
    expect(run.state.placed.get('th')).toMatchObject({ standby: true, pairedRequestId: 'a', recorded: true })
    expect(run.state.placed.get('a')).toMatchObject({ standby: false, recorded: true })
    // A repülés kiértékelésében a saját standby elmélete nem ütközés.
    expect(run.env.ctx.reevaluate('a')?.hardViolations ?? []).toEqual([])
    expect(violations(run)).toEqual([])
  })
})

describe('1. oktatói döntések (applyDecisions)', () => {
  it('a tiszta helyre szóló döntés a helyére kerül a kommentjével; az automatikus döntés külön jelölve', () => {
    const wed = { ...tuesdayMorning, start: at(DAYS[2]!, '08:00'), end: at(DAYS[2]!, '10:05'), flightStart: at(DAYS[2]!, '08:50'), flightEnd: at(DAYS[2]!, '09:50') }
    const run = setup({ requests: [flight('a', 'n1'), flight('b', 'n2')], decisions: [assign('a', tuesdayMorning, { comment: 'kérés' }), assign('b', wed, { auto: true })] })
    before(run, 'decisions')
    applyDecisions(run.env, run.state)
    expect(run.state.placed.get('a')?.decidedBy).toBe('instructor')
    expect(run.state.placed.get('b')?.decidedBy).toBe('autoResolved')
    expect(run.state.comments.get('a')).toBe('kérés')
    expect(slotOf(run, 'a')).toEqual(tuesdayMorning)
    expect(run.state.issues).toEqual([])
    expect(violations(run)).toEqual([])
  })

  it('a vállalt figyelmeztetéses döntés csak lefoglalja a helyet; a 3b. lépés teszi a kontextusba', () => {
    const run = setup({ requests: [flight('a', 'n1')], decisions: [assign('a', tuesdayMorning, { acceptWarnings: true })] })
    before(run, 'decisions')
    applyDecisions(run.env, run.state)
    expect(run.state.placed.has('a')).toBe(true)
    expect(run.state.acceptedLater.map((x) => x.request.id)).toEqual(['a'])
    expect(contextIds(run)).toEqual([])
    expect(violations(run)).toEqual([])
    placeAcceptedLater(run.env, run.state)
    expect(contextIds(run)).toEqual(['a'])
    expect(slotOf(run, 'a')).toEqual(tuesdayMorning)
    expect(violations(run)).toEqual([])
  })

  it('a későbbi halasztás visszavonja a korábbi elhelyezést, a lefoglalt helyet is (H17)', () => {
    for (const acceptWarnings of [false, true]) {
      const run = setup({ requests: [flight('a', 'n1')], decisions: [assign('a', tuesdayMorning, { acceptWarnings }), { kind: 'defer', requestId: 'a' }] })
      before(run, 'decisions')
      applyDecisions(run.env, run.state)
      expect(run.state.placed.has('a')).toBe(false)
      expect([...run.state.deferred]).toEqual(['a'])
      expect(run.state.acceptedLater).toEqual([])
      expect(contextIds(run)).toEqual([])
      expect(violations(run, true)).toEqual([])
    }
  })

  it('a nem alkalmazható döntés a döntés sorszámával hibaként jelenik meg (TRV-12)', () => {
    const busy = existing('masik', { start: at(TUE, '07:00'), end: at(TUE, '12:00'), instructorId: INSTRUCTOR, participantIds: ['x'] })
    const run = setup({
      snapshot: baseSnapshot({ bookings: [busy] }),
      requests: [flight('a', 'n1'), flight('b', 'n2')],
      decisions: [assign('torolt', tuesdayMorning), assign('a', tuesdayMorning), { kind: 'defer', requestId: 'b' }, assign('b', tuesdayMorning)],
    })
    before(run, 'decisions')
    applyDecisions(run.env, run.state)
    expect(run.state.issues.map((i) => i.decisionIndex)).toEqual([0, 1, 3])
    expect(run.state.issues[0]!.message).toContain('már nincs a listában')
    expect(run.state.issues[1]!.message).toContain('már nem szabad')
    expect(run.state.issues[2]!.message).toContain('már el van helyezve vagy halasztva')
    expect(run.state.placed.size).toBe(0)
    expect(violations(run)).toEqual([])
  })

  it('a korábbi döntéssel ütköző döntés megdől', () => {
    const run = setup({ requests: [flight('a', 'n1'), flight('b', 'n2')], decisions: [assign('a', tuesdayMorning), assign('b', { ...tuesdayMorning, resourceId: 'p2' })] })
    before(run, 'decisions')
    applyDecisions(run.env, run.state)
    expect([...run.state.placed.keys()]).toEqual(['a'])
    expect(run.state.issues).toEqual([{ decisionIndex: 1, message: expect.stringContaining('egy korábbi döntés miatt') }])
  })

  it('az elmúlt helyre szóló döntés csendben elmarad: az igény újra sorra kerül', () => {
    const run = setup({ requests: [flight('a', 'n1')], decisions: [assign('a', tuesdayMorning)], options: { now: at(TUE, '12:00') } })
    before(run, 'decisions')
    applyDecisions(run.env, run.state)
    expect(run.state.placed.size).toBe(0)
    expect(run.state.issues).toEqual([])
  })

  it('a rögzített igényre csak a komment hat', () => {
    const later = new Date(Date.parse(PLANNED_AT) + 3_600_000).toISOString()
    const run = setup({
      requests: [flight('a', 'n1')],
      recorded: [{ requestId: 'a', slot: tuesdayMorning, at: later }],
      decisions: [{ kind: 'defer', requestId: 'a' }, { kind: 'comment', requestId: 'a', comment: 'megjegyzés' }],
    })
    before(run, 'decisions')
    applyDecisions(run.env, run.state)
    expect(run.state.deferred.size).toBe(0)
    expect(run.state.placed.get('a')?.recorded).toBe(true)
    expect(run.state.comments.get('a')).toBe('megjegyzés')
  })

  it('a kerülendő hely és a zsúfolt hét standby döntése a későbbi szakaszoknak marad; a „standby nélkül” hatástalan (HJ-072)', () => {
    const theorySlot: Slot = { start: at(TUE, '08:00'), end: at(TUE, '09:30'), classroomId: 'r1' }
    const run = setup({
      requests: [flight('a', 'n1'), flight('b', 'n2'), { ...flight('c', 'n3'), kind: 'theory', durations: { briefing: 0, main: 90, debriefing: 0 }, daylightOnly: false }],
      decisions: [
        { kind: 'avoidSlot', requestId: 'a', slot: tuesdayMorning },
        { kind: 'noStandby', requestId: 'c' },
        { kind: 'standby', requestId: 'c', slot: theorySlot, pairedRequestId: 'b', crowded: true },
      ],
    })
    before(run, 'decisions')
    applyDecisions(run.env, run.state)
    expect(run.state.avoided.get('a')?.map((t) => t.startMs)).toEqual([Date.parse(tuesdayMorning.start)])
    expect(run.state.standbyDecisions.map((x) => [x.index, x.request.id])).toEqual([[2, 'c']])
    expect(run.state.blockedFromLoop.has('c')).toBe(true)
    expect(run.state.issues).toEqual([])
    expect(run.state.placed.size).toBe(0)
  })

  it('a bizonytalan időjárás miatti (régi) standby döntés nem érvényes: döntési hiba, az elmélet a saját helyét kapja (HJ-072)', () => {
    const theorySlot: Slot = { start: at(TUE, '08:00'), end: at(TUE, '09:30'), classroomId: 'r1' }
    const run = setup({
      requests: [flight('b', 'n2'), { ...flight('c', 'n3'), kind: 'theory', durations: { briefing: 0, main: 90, debriefing: 0 }, daylightOnly: false }],
      decisions: [{ kind: 'standby', requestId: 'c', slot: theorySlot, pairedRequestId: 'b' }],
    })
    before(run, 'decisions')
    applyDecisions(run.env, run.state)
    expect(run.state.standbyDecisions).toEqual([])
    expect(run.state.blockedFromLoop.has('c')).toBe(false)
    expect(run.state.issues.map((i) => i.decisionIndex)).toEqual([0])
  })
})

describe('1b. csapatdöntések (applyTeamDecisions)', () => {
  const member = (id: string, studentId: string): BookingRequest =>
    flight(id, studentId, { lectureId: 'L7', taskSelectionMode: 'manual', durations: { briefing: 45, main: 60, debriefing: 30 }, briefingTeamId: 'T' })
  const team = [member('t1', 'n1'), member('t2', 'n2')]
  const teamSlot = (resourceId: string): Slot => ({ start: at(MON, '08:00'), end: at(MON, '12:00'), resourceId })
  const teamDecisions: Decision[] = [assign('t1', teamSlot('p1'), { team: 'T', comment: 'együtt' }), assign('t2', teamSlot('p1'), { team: 'T' })]

  it('a csapat a döntés szerinti közös kezdéssel, együtt kerül a helyére (KBR-07)', () => {
    const run = setup({ requests: team, decisions: teamDecisions })
    before(run, 'teamDecisions')
    expect(run.state.teamDecisions.get('T')?.size).toBe(2)
    applyTeamDecisions(run.env, run.state)
    expect([...run.state.placed.keys()].sort()).toEqual(['t1', 't2'])
    expect([...run.state.placed.values()].every((p) => p.decidedBy === 'instructor')).toBe(true)
    expect(run.state.teamLayouts.get('T')?.startMs).toBe(Date.parse(at(MON, '08:00')))
    expect(run.state.comments.get('t1')).toBe('együtt')
    expect(run.state.issues).toEqual([])
    expect(violations(run)).toEqual([])
  })

  it('a csapattag egyéni döntése nem alkalmazható', () => {
    const run = setup({ requests: team, decisions: [assign('t1', tuesdayMorning)] })
    before(run, 'decisions')
    applyDecisions(run.env, run.state)
    expect(run.state.issues).toEqual([{ decisionIndex: 0, message: expect.stringContaining('közös briefing csapat tagja') }])
    expect(run.state.teamDecisions.size).toBe(0)
  })

  it('a foglalt helyre szóló csapatdöntés megdől, a csapat újra sorra kerül', () => {
    const busy = existing('masik', { start: at(MON, '07:00'), end: at(MON, '16:00'), instructorId: INSTRUCTOR, participantIds: ['x'] })
    const run = setup({ snapshot: baseSnapshot({ bookings: [busy] }), requests: team, decisions: teamDecisions })
    before(run, 'teamDecisions')
    applyTeamDecisions(run.env, run.state)
    expect(run.state.placed.size).toBe(0)
    expect(contextIds(run)).toEqual([])
    expect(run.state.issues).toEqual([{ decisionIndex: 1, message: expect.stringContaining('választott helye már nem szabad') }])
    expect(violations(run)).toEqual([])
  })

  it('az elmúlt kezdésű csapatdöntés nem érvényes', () => {
    const run = setup({ requests: team, decisions: teamDecisions, options: { now: at(TUE, '12:00') } })
    before(run, 'teamDecisions')
    applyTeamDecisions(run.env, run.state)
    expect(run.state.placed.size).toBe(0)
    expect(run.state.issues).toEqual([])
  })
})

describe('2. fix időpontok ütközése (resolveFixedConflicts)', () => {
  const fixed = (id: string, studentId: string, hhmm: string): BookingRequest => flight(id, studentId, { timing: { kind: 'fixed', start: at(TUE, hhmm) } })

  it('két ütköző fix időpontból az ajánlott marad, a másik kimarad a mohó körből (HJ-034)', () => {
    const run = setup({ requests: [fixed('f1', 'n1', '10:00'), fixed('f2', 'n2', '10:30'), fixed('f3', 'n3', '14:00')] })
    before(run, 'fixedTimes')
    resolveFixedConflicts(run.env, run.state)
    expect(run.state.dilemmas.map((d) => [d.id, d.type, d.requestIds])).toEqual([['fix:f1:f2', 'fixedConflict', ['f1', 'f2']]])
    const moved = [...run.state.blockedFromLoop]
    expect(moved).toHaveLength(1)
    expect(run.state.unplaced.map((u) => u.requestId)).toEqual(moved)
    // Az ajánlott lehetőség a helyén maradót tartja meg, a kimaradót halasztja.
    const recommended = run.state.dilemmas[0]!.options.find((o) => o.id === run.state.dilemmas[0]!.recommendedOptionId)!
    expect(recommended.decision).toEqual({ kind: 'defer', requestId: moved[0] })
    expect(violations(run)).toEqual([])
  })

  it('három egymást átfedő fix időpontból egy marad, két dilemmával', () => {
    const run = setup({ requests: [fixed('f1', 'n1', '10:00'), fixed('f2', 'n2', '10:30'), fixed('f3', 'n3', '11:00')] })
    before(run, 'fixedTimes')
    resolveFixedConflicts(run.env, run.state)
    expect(run.state.dilemmas).toHaveLength(2)
    expect(run.state.blockedFromLoop.size).toBe(2)
    expect(run.state.unplaced).toHaveLength(2)
    expect(violations(run)).toEqual([])
  })

  it('a halasztott fix időpontú igény nem ütközik', () => {
    const run = setup({ requests: [fixed('f1', 'n1', '10:00'), fixed('f2', 'n2', '10:30')], decisions: [{ kind: 'defer', requestId: 'f2' }] })
    before(run, 'fixedTimes')
    resolveFixedConflicts(run.env, run.state)
    expect(run.state.dilemmas).toEqual([])
    expect(run.state.unplaced).toEqual([])
  })
})
