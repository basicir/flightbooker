import { afterEach, describe, expect, it } from 'vitest'
import type { Settings } from '../../../../src/core/config/schema'
import { placeRecorded } from '../../../../src/core/engine/pipeline/stages/recorded'
import { evaluateAll, placeGreedy } from '../../../../src/core/engine/pipeline/stages/greedy'
import { repairLocally, retryUnplaced } from '../../../../src/core/engine/pipeline/stages/localRepair'
import { noCleanSlot } from '../../../../src/core/engine/pipeline/stages/noSlot'
import { commit, withdraw } from '../../../../src/core/engine/pipeline/state'
import { describeTraceEntry, endStage, observeTrace, type TraceEntry, type TraceObserver } from '../../../../src/core/engine/pipeline/trace'
import type { BookingRequest, Decision, Slot } from '../../../../src/core/model/planning'
import { at, baseSnapshot, DAYS, existing, flight, INSTRUCTOR, PLANNED_AT } from '../../../fixtures/syntheticWeek'
import { before, setup, violations, workingOnly, type Run } from './kit'

/**
 * A lépésnapló (refaktor-terv 3.6): minden helyváltozás bekerül, a szakasz nevével, a döntés sorszámával, a dilemmával
 * és a hellyel. Hogy a napló teljes, azt a futás invariánsa (`traceMismatch`) minden tesztben minden szakasz után
 * ellenőrzi; itt a bejegyzések tartalma a kérdés. Szintetikus adat.
 */

const MON = DAYS[0]!
const TUE = DAYS[1]!
const WED = DAYS[2]!
const morning = (day: string): Slot => ({ start: at(day, '08:00'), end: at(day, '10:05'), flightStart: at(day, '08:50'), flightEnd: at(day, '09:50'), resourceId: 'p1' })
const assign = (requestId: string, slot: Slot, acceptWarnings = false): Decision => ({ kind: 'assign', requestId, slot, acceptWarnings })
const later = new Date(Date.parse(PLANNED_AT) + 3_600_000).toISOString()

/** Egyetlen hely a héten: hétfő 08:00–10:30, minden növendéknek csak a p1. */
function singleSlot(): Settings {
  const s = workingOnly({ mon: { start: '08:00', end: '10:30' } })
  return { ...s, students: s.students.map((st) => ({ ...st, allowedResources: [{ aircraftId: 'p1' }] })) }
}
/** Az igény bejegyzései a lényeges mezőkkel. */
const of = ({ state }: Run, id: string): Array<Partial<TraceEntry>> =>
  state.trace.filter((t) => t.requestId === id).map(({ stage, event, by, decision, dilemmaId, teamId, bookingId }) => ({ stage, event, by, decision, dilemmaId, teamId, bookingId }))
/** A teljes futás a végső szakasz végéig. */
const full = (run: Run): Run => {
  before(run, 'final')
  endStage('final', run.env, run.state)
  return run
}

describe('a lépésnapló bejegyzései', () => {
  it('a rögzített, a döntéssel elhelyezett, a halasztott és a vállalt figyelmeztetéses igény a szakaszával és a döntés sorszámával', () => {
    const run = full(
      setup({
        requests: [flight('a', 'n1'), flight('b', 'n2'), flight('c', 'n3'), flight('d', 'n4')],
        recorded: [{ requestId: 'c', slot: morning(MON), at: later }],
        decisions: [assign('a', morning(TUE)), { kind: 'defer', requestId: 'd' }, assign('b', morning(WED), true)],
      }),
    )
    expect(of(run, 'c')).toEqual([{ stage: 'recorded', event: 'locked', by: 'instructor' }])
    expect(of(run, 'a')).toEqual([{ stage: 'decisions', event: 'placed', by: 'instructor', decision: 0 }])
    expect(of(run, 'd')).toEqual([{ stage: 'decisions', event: 'deferred', decision: 1 }])
    expect(of(run, 'b')).toEqual([
      { stage: 'decisions', event: 'held', by: 'instructor', decision: 2 },
      { stage: 'acceptedLater', event: 'placed', by: 'instructor', decision: 2 },
    ])
    expect(run.state.trace.find((t) => t.requestId === 'a')!.place).toEqual({ startMs: Date.parse(morning(TUE).start), resourceId: 'p1', classroomId: undefined })
    expect(run.state.trace.every((t) => t.stage !== undefined)).toBe(true)
  })

  it('a FlightLoggerben megtalált foglalás a foglalás azonosítójával; a későbbi halasztás kivétele', () => {
    const booking = existing('fl-1', { ...morning(TUE), instructorId: INSTRUCTOR, participantIds: ['n1'] })
    const run = full(
      setup({
        snapshot: baseSnapshot({ bookings: [booking] }),
        requests: [flight('a', 'n1'), flight('b', 'n2')],
        recorded: [{ requestId: 'a', slot: morning(TUE) }],
        decisions: [assign('b', morning(WED)), { kind: 'defer', requestId: 'b' }],
      }),
    )
    expect(of(run, 'a')).toEqual([{ stage: 'recorded', event: 'inFlightLogger', bookingId: 'fl-1' }])
    expect(of(run, 'b').map((t) => [t.event, t.decision])).toEqual([
      ['placed', 0],
      ['withdrawn', 1],
      ['deferred', 1],
    ])
  })

  it('a verseny nyertese a dilemmájával, a vesztes a „nincs hely” dilemmájával', () => {
    const run = full(setup({ settings: singleSlot(), requests: [flight('a', 'n1'), flight('b', 'n2')] }))
    const competition = run.state.dilemmas.find((d) => d.type === 'competition')!
    const winner = [...run.state.placed.keys()][0]!
    const loser = winner === 'a' ? 'b' : 'a'
    expect(of(run, winner)).toEqual([{ stage: 'tiers', event: 'placed', by: 'engine', dilemmaId: competition.id }])
    expect(of(run, loser)).toEqual([{ stage: 'tiers', event: 'unplaced', dilemmaId: `none:${loser}` }])
  })

  it('a közös briefing csapat tagjai a csapattal', () => {
    const member = (id: string, studentId: string): BookingRequest =>
      flight(id, studentId, { lectureId: 'L7', taskSelectionMode: 'manual', durations: { briefing: 45, main: 60, debriefing: 30 }, briefingTeamId: 'T' })
    const run = full(setup({ requests: [member('t1', 'n1'), member('t2', 'n2')] }))
    expect([...of(run, 't1'), ...of(run, 't2')]).toEqual([
      { stage: 'tiers', event: 'team', by: 'engine', teamId: 'T' },
      { stage: 'tiers', event: 'team', by: 'engine', teamId: 'T' },
    ])
  })

  it('a helyi javítás és az ismétlő kör', () => {
    const run = setup({ settings: singleSlot(), requests: [flight('a', 'n1'), flight('b', 'n2')] })
    before(run, 'tiers')
    placeGreedy(run.env, run.state, new Set(['a']))
    noCleanSlot(run.env, run.state, 'b', [])
    run.env.ctx.occupancy.unplace('a')
    withdraw(run.state, 'a')
    retryUnplaced(run.env, run.state, new Set(['b']))
    endStage('tiers', run.env, run.state)
    expect(of(run, 'b').map((t) => t.event)).toEqual(['unplaced', 'placed', 'retried'])

    const repair = setup({ requests: [flight('a', 'n1')] })
    before(repair, 'tiers')
    const clean = evaluateAll(repair.env, repair.state, repair.env.byId.get('a')!).filter((e) => !e.needsApproval)
    commit(repair.env, repair.state, [...clean].sort((x, y) => x.weighted.weightedSum - y.weighted.weightedSum)[0]!, 'engine', false)
    repairLocally(repair.env, repair.state, new Set(['a']))
    endStage('tiers', repair.env, repair.state)
    expect(of(repair, 'a').map((t) => t.event)).toEqual(['placed', 'moved'])
    expect(repair.state.trace.at(-1)!.place?.startMs).toBe(repair.state.placed.get('a')!.evaluation.times.startMs)
    expect(violations(repair, true)).toEqual([])
  })
})

describe('a szakasz vége és a figyelő', () => {
  let restore: TraceObserver | undefined
  afterEach(() => {
    observeTrace(restore)
  })

  it('a bejegyzések a szakasz végén kapják meg a szakaszt; a figyelő csak a futás végén kap', () => {
    const seen: Array<readonly TraceEntry[]> = []
    restore = observeTrace((trace) => seen.push(trace))
    const run = setup({ requests: [flight('a', 'n1')], recorded: [{ requestId: 'a', slot: morning(TUE), at: later }] })
    placeRecorded(run.env, run.state)
    expect(run.state.trace.map((t) => t.stage)).toEqual([undefined])
    endStage('recorded', run.env, run.state)
    expect(run.state.trace.map((t) => t.stage)).toEqual(['recorded'])
    expect(seen).toEqual([])
    const whole = full(setup({ requests: [flight('a', 'n1')], recorded: [{ requestId: 'a', slot: morning(TUE), at: later }] }))
    expect(seen).toEqual([whole.state.trace])
  })

  it('egy sorban: szakasz, esemény, azonosítók és hely, szöveg nélkül', () => {
    const line = describeTraceEntry({ stage: 'tiers', event: 'placed', requestId: 'a', by: 'engine', place: { startMs: Date.parse('2026-11-17T08:00:00.000Z'), resourceId: 'p1' }, dilemmaId: 'verseny:a:b:1' })
    expect(line).toBe('tiers: placed a engine 2026-11-17T08:00:00.000Z p1 [verseny:a:b:1]')
    expect(describeTraceEntry({ event: 'deferred', requestId: 'd', decision: 3 })).toBe('?: deferred d döntés #3')
    expect(describeTraceEntry({ stage: 'recorded', event: 'inFlightLogger', requestId: 'c', bookingId: 'fl-1', teamId: 'T' })).toBe('recorded: inFlightLogger c csapat T foglalás fl-1')
  })
})
