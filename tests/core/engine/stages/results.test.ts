import { describe, expect, it } from 'vitest'
import type { Settings } from '../../../../src/core/config/schema'
import type { Evaluation } from '../../../../src/core/engine/context'
import { orderDilemmas } from '../../../../src/core/engine/pipeline/helpers'
import { assemble } from '../../../../src/core/engine/pipeline/stages/assemble'
import { buildProposals, finalPlacements, unfirmDecisions } from '../../../../src/core/engine/pipeline/stages/proposals'
import { applyStandbyDecisions, offerStandbys } from '../../../../src/core/engine/pipeline/stages/standby'
import { planWarnings } from '../../../../src/core/engine/pipeline/stages/warnings'
import { defer, markUnplaced, type Placed, type PlanState } from '../../../../src/core/engine/pipeline/state'
import type { BookingRequest, Decision, Dilemma, Proposal, Slot } from '../../../../src/core/model/planning'
import { localParts, toMs } from '../../../../src/core/time/zoned'
import { at, baseSettings, baseSnapshot, DAYS, existing, flight, goodHour, INSTRUCTOR, PLANNED_AT, theory, TZ, weekWeather } from '../../../fixtures/syntheticWeek'
import { before, setup, violations, workingOnly, type Run } from './kit'

/**
 * A tervezési futás utolsó szakaszai külön-külön (refaktor-terv 3.5): 4. standby döntések és ajánlások, 5. a
 * végleges értékelés, a szigorúan újranézendő döntések és a javaslatok, az általános figyelmeztetések és az eredmény
 * összeállítása. Szintetikus adat.
 */

const TUE = DAYS[1]!
const THU = DAYS[3]!
const flightAt = (day: string): Slot => ({ start: at(day, '08:00'), end: at(day, '10:05'), flightStart: at(day, '08:50'), flightEnd: at(day, '09:50'), resourceId: 'p1' })
const assign = (requestId: string, slot: Slot): Decision => ({ kind: 'assign', requestId, slot, acceptWarnings: false })

/** Szerdától bizonytalan idő: mérsékelt oldalszél (a nyers érték 0,3 és 0,7 közé esik). */
const marginalFromWednesday = () =>
  weekWeather().map((h) => (localParts(toMs(h.time), TZ).date >= DAYS[2]! ? { ...goodHour(h.time), windSpeedKt: 14, windDirectionDeg: 131, windGustKt: 16 } : h))

/** Zsúfolt hét standby döntése (SZB-15, HJ-072): a `th` elmélet a repülés idejében. */
const standbyFor = (pairedRequestId: string, crowded = true): Decision => ({
  kind: 'standby',
  requestId: 'th',
  slot: { start: at(THU, '08:00'), end: at(THU, '09:30'), classroomId: 'r1' },
  pairedRequestId,
  comment: 'STANDBY – rossz idő esetén elmélet',
  ...(crowded ? { crowded: true as const } : {}),
})

describe('4. standby döntések (applyStandbyDecisions, SZB-15, HJ-072)', () => {
  it('a standby elmélet egyetlen helye a repülés idejében; a mohó kör kihagyja', () => {
    const run = setup({ requests: [flight('f', 'n1'), theory('th', ['n1'])], decisions: [assign('f', flightAt(THU)), standbyFor('f')] })
    before(run, 'standby')
    expect(run.state.placed.has('th')).toBe(false)
    expect(run.state.unplaced).toEqual([])
    applyStandbyDecisions(run.env, run.state)
    expect(run.state.placed.get('th')).toMatchObject({ standby: true, pairedRequestId: 'f', decidedBy: 'instructor' })
    const sb = run.env.ctx.occupancy.placements.filter((p) => p.request.id === 'th')
    expect(sb.map((p) => [p.standby, p.pairedRequestId, p.times.startMs])).toEqual([[true, 'f', run.env.ctx.occupancy.timesOf('f')!.startMs]])
    expect(run.state.comments.get('th')).toBe('STANDBY – rossz idő esetén elmélet')
    expect(run.state.issues).toEqual([])
    expect(violations(run, true)).toEqual([])
  })

  it('ha a repülés már nincs a terven, a döntés megdől, és az elmélet a szokásos módon kap helyet (TRV-12)', () => {
    const run = setup({ requests: [flight('f', 'n1'), theory('th', ['n1'])], decisions: [{ kind: 'defer', requestId: 'f' }, standbyFor('f')] })
    before(run, 'standby')
    applyStandbyDecisions(run.env, run.state)
    expect(run.state.issues).toEqual([{ decisionIndex: 1, message: expect.stringContaining('már nincs a terven') }])
    expect(run.state.placed.get('th')).toMatchObject({ standby: false, decidedBy: 'engine' })
    expect(violations(run, true)).toEqual([])
  })

  it('a FlightLoggerben már rögzített repülés idejébe is kerülhet: a foglalása nem ütközés', () => {
    const booking = existing('fl-1', { ...flightAt(THU), instructorId: INSTRUCTOR, participantIds: ['n1'] })
    const run = setup({
      snapshot: baseSnapshot({ bookings: [booking] }),
      requests: [flight('f', 'n1'), theory('th', ['n1'])],
      recorded: [{ requestId: 'f', slot: flightAt(THU) }],
      decisions: [standbyFor('f')],
    })
    before(run, 'standby')
    expect(run.state.recordedInFlightLogger.map((r) => r.requestId)).toEqual(['f'])
    applyStandbyDecisions(run.env, run.state)
    expect(run.state.issues).toEqual([])
    expect(run.state.placed.get('th')).toMatchObject({ standby: true, pairedRequestId: 'f' })
    expect(run.state.placed.get('th')!.evaluation.times.startMs).toBe(toMs(flightAt(THU).start))
  })

  it('a régi, bizonytalan időjárás miatti standby döntés nem érvényes: üzenet, és az elmélet a saját helyét kapja', () => {
    const run = setup({ requests: [flight('f', 'n1'), theory('th', ['n1'])], decisions: [assign('f', flightAt(THU)), standbyFor('f', false), { kind: 'noStandby', requestId: 'th' }] })
    before(run, 'standby')
    applyStandbyDecisions(run.env, run.state)
    expect(run.state.issues).toEqual([{ decisionIndex: 1, message: expect.stringContaining('nem érvényes') }])
    expect(run.state.placed.get('th')).toMatchObject({ standby: false, decidedBy: 'engine' })
    expect(run.env.ctx.occupancy.placements.filter((p) => p.standby)).toEqual([])
  })

  it('elméletenként a legutóbbi standby döntés számít', () => {
    const run = setup({
      requests: [flight('f', 'n2'), flight('g', 'n3'), theory('th', ['n1'])],
      decisions: [assign('f', flightAt(THU)), assign('g', flightAt(TUE)), standbyFor('f'), standbyFor('g')],
    })
    before(run, 'standby')
    applyStandbyDecisions(run.env, run.state)
    expect(run.state.placed.get('th')).toMatchObject({ standby: true, pairedRequestId: 'g' })
    expect(run.state.placed.get('th')!.evaluation.times.startMs).toBe(run.env.ctx.occupancy.timesOf('g')!.startMs)
    expect(run.state.issues).toEqual([])
  })
})

describe('4. standby lehetőség zsúfolt héten (offerStandbys, SZB-15, HJ-072)', () => {
  const noSlotOf = (run: Run, id: string): Dilemma => run.state.dilemmas.find((d) => (d.type === 'noSlot' || d.type === 'warningSlot') && d.requestIds.includes(id))!
  /** Egyetlen munkaidő-sáv csütörtökön: abban csak egy feladat fér el. */
  const thursdayOnly = (): Settings => workingOnly({ thu: { start: '08:00', end: '10:30' } })

  it('bizonytalan idő miatt nem ajánl standbyt, ha az elmélet külön helyet kap', () => {
    const run = setup({ snapshot: baseSnapshot({ weather: marginalFromWednesday() }), requests: [flight('f', 'n1'), theory('th', ['n1'])], decisions: [assign('f', flightAt(THU))] })
    before(run, 'standby')
    offerStandbys(run.env, run.state)
    expect(run.state.dilemmas).toEqual([])
    expect(run.state.placed.get('th')).toMatchObject({ standby: false })
  })

  it('a helyet nem kapó elméletnek a „nincs hely” dilemma az oktató bármelyik repülésének idejét is felajánlja', () => {
    // Egyetlen munkaidő-sáv, abban az n1 repülése: az n2 elmélete külön helyet nem kap.
    const run = setup({ settings: thursdayOnly(), requests: [flight('f', 'n1'), theory('th', ['n2'])], decisions: [assign('f', flightAt(THU))] })
    before(run, 'standby')
    offerStandbys(run.env, run.state)
    const none = noSlotOf(run, 'th')
    const option = none.options.find((o) => o.decision.kind === 'standby')!
    expect(option.decision).toEqual({ kind: 'standby', requestId: 'th', slot: expect.objectContaining({ start: flightAt(THU).start, classroomId: 'r1' }), pairedRequestId: 'f', comment: 'STANDBY – rossz idő esetén elmélet', crowded: true })
    // A kézi döntéssel elhelyezett repülést nem kell külön rögzíteni; az ajánlás nem változik, a kényszerítés az utolsó.
    expect(option.also).toBeUndefined()
    expect(none.recommendedOptionId).not.toBe(option.id)
    expect(none.options.at(-1)!.id.endsWith(':force') || none.options.at(-1) === option).toBe(true)
  })

  it('a motor által tervezett repülést a döntés a helyén tartja; a döntés után az elmélet standbyként kerül be', () => {
    const run = setup({ settings: thursdayOnly(), requests: [flight('f', 'n1'), theory('th', ['n2'])] })
    before(run, 'standby')
    offerStandbys(run.env, run.state)
    expect(run.state.placed.get('f')).toMatchObject({ decidedBy: 'engine' })
    const option = noSlotOf(run, 'th').options.find((o) => o.decision.kind === 'standby')!
    const fSlot = run.env.ctx.slotOf(run.env.ctx.occupancy.timesOf('f')!, run.env.byId.get('f')!)
    expect(option.also).toEqual([{ kind: 'assign', requestId: 'f', slot: fSlot, acceptWarnings: false }])

    const decided = setup({ settings: thursdayOnly(), requests: [flight('f', 'n1'), theory('th', ['n2'])], decisions: [option.decision, ...option.also!] })
    before(decided, 'final')
    expect(decided.state.issues).toEqual([])
    expect(decided.state.placed.get('th')).toMatchObject({ standby: true, pairedRequestId: 'f' })
    expect(decided.state.dilemmas).toEqual([])
  })

  it('a helyet nem kapó repülés egy tervezett elmélet idejébe kerülhet, az elmélet standbyként', () => {
    // Az elmélet a fontosabb (1. réteg), így előbb kap helyet; a repülésnek már nem marad.
    const requests = [flight('f', 'n1', { priority: 3 }), theory('th', ['n2'], { priority: 1 })]
    const run = setup({ settings: thursdayOnly(), requests })
    before(run, 'standby')
    expect(run.state.placed.get('th')).toMatchObject({ standby: false })
    offerStandbys(run.env, run.state)
    const option = noSlotOf(run, 'f').options.find((o) => o.id.includes(':standby:'))!
    expect(option.decision).toMatchObject({ kind: 'assign', requestId: 'f', acceptWarnings: false })
    expect(option.also).toEqual([expect.objectContaining({ kind: 'standby', requestId: 'th', pairedRequestId: 'f', crowded: true })])

    const decided = setup({ settings: thursdayOnly(), requests, decisions: [option.decision, ...option.also!] })
    before(decided, 'final')
    expect(decided.state.issues).toEqual([])
    expect(decided.state.placed.get('f')).toMatchObject({ standby: false, decidedBy: 'instructor' })
    expect(decided.state.placed.get('th')).toMatchObject({ standby: true, pairedRequestId: 'f' })
    expect(decided.state.placed.get('th')!.evaluation.times.startMs).toBe(decided.env.ctx.occupancy.timesOf('f')!.startMs)
  })

  it('a fix időpontú elmélet nem kap standby lehetőséget: az ideje adott', () => {
    const run = setup({ settings: thursdayOnly(), requests: [flight('f', 'n1'), theory('th', ['n2'], { timing: { kind: 'fixed', start: at(THU, '08:00') } })], decisions: [assign('f', flightAt(THU))] })
    before(run, 'standby')
    offerStandbys(run.env, run.state)
    expect(run.state.dilemmas.flatMap((d) => d.options).filter((o) => o.decision.kind === 'standby')).toEqual([])
  })
})

describe('5. a szigorúan újranézendő döntések (unfirmDecisions)', () => {
  const request = flight('f', 'n1')
  /** Kontextus nélküli kiértékelés: csak a vizsgált mezők. */
  const evaluation = (extra: Partial<Evaluation> = {}, runUpKept = false): Evaluation =>
    ({
      request,
      times: { startMs: runUpKept ? 0 : 20 * 60_000, endMs: 0, flightStartMs: 50 * 60_000, flightEndMs: 0, resourceId: 'p1', classroomId: undefined },
      hardViolations: [],
      hardCodes: [],
      needsApproval: false,
      planClash: false,
      ...extra,
    }) as unknown as Evaluation
  const placed = (e: Evaluation, decidedBy: Placed['decidedBy'] = 'instructor'): Placed => ({ evaluation: e, decidedBy, standby: false })
  const withProvisional = (p: { accepted: boolean; runUp: boolean; budget: boolean }): PlanState => {
    const { state } = setup({ requests: [request] })
    state.provisional.set('f', { index: 4, ...p })
    return state
  }

  it('a megmaradt saját motorpróba miatt nem tiszta kézi döntés (HJ-008)', () => {
    const state = withProvisional({ accepted: false, runUp: true, budget: false })
    expect(unfirmDecisions(state, [placed(evaluation({ hardViolations: ['ütközik'] }, true))])).toEqual([4])
    expect(unfirmDecisions(state, [placed(evaluation({}, true))])).toEqual([])
    // Ha a motorpróba nem maradt meg (a gép napi első repülése más lett), nincs mit újranézni.
    expect(unfirmDecisions(state, [placed(evaluation({ hardViolations: ['ütközik'] }))])).toEqual([])
  })

  it('a vállalt figyelmeztetéses döntésnél csak a tervbeli ütközés számít', () => {
    const state = withProvisional({ accepted: true, runUp: true, budget: false })
    expect(unfirmDecisions(state, [placed(evaluation({ needsApproval: true }, true))])).toEqual([])
    expect(unfirmDecisions(state, [placed(evaluation({ planClash: true }, true))])).toEqual([4])
  })

  it('a végleges terv mellett sem férő gépóra-keret (HJ-055)', () => {
    const state = withProvisional({ accepted: false, runUp: false, budget: true })
    expect(unfirmDecisions(state, [placed(evaluation({ provisionalReserve: 'keret' }))])).toEqual([4])
    expect(unfirmDecisions(state, [placed(evaluation({ hardCodes: ['reserve'] }))])).toEqual([4])
    expect(unfirmDecisions(state, [placed(evaluation())])).toEqual([])
  })

  it('a motor döntései és a standby nem kerülnek újranézésre', () => {
    const state = withProvisional({ accepted: false, runUp: false, budget: true })
    expect(unfirmDecisions(state, [placed(evaluation({ provisionalReserve: 'keret' }), 'engine')])).toEqual([])
    expect(unfirmDecisions(state, [{ ...placed(evaluation({ provisionalReserve: 'keret' })), standby: true }])).toEqual([])
  })
})

describe('5. javaslatok (finalPlacements, buildProposals)', () => {
  it('a javaslatok időrendben: elhelyezések és standby elméletek, a kommenttel és a rögzítés jelével', () => {
    const later = new Date(Date.parse(PLANNED_AT) + 3_600_000).toISOString()
    const run = setup({
      requests: [flight('a', 'n1'), flight('b', 'n2'), flight('c', 'n3'), theory('th', ['n2'])],
      recorded: [{ requestId: 'c', slot: flightAt(TUE), at: later }],
      decisions: [assign('a', flightAt(THU)), { kind: 'comment', requestId: 'b', comment: 'kérés' }, standbyFor('b')],
    })
    before(run, 'final')
    const placedList = finalPlacements(run.env, run.state)
    expect(placedList.map((p) => p.evaluation.request.id)).toEqual([...run.state.placed.keys()])
    expect(unfirmDecisions(run.state, placedList)).toEqual([])
    const { proposals, completedMoves } = buildProposals(run.env, run.state, placedList)
    expect(completedMoves).toEqual([])
    const starts = proposals.map((p) => toMs(p.slot.start))
    expect(starts).toEqual([...starts].sort((x, y) => x - y))
    // A standby elmélet az elmélet egyetlen javaslata (HJ-072).
    expect(proposals.map((p) => p.requestId).sort()).toEqual(['a', 'b', 'c', 'th'])
    const by = (id: string, standby = false): Proposal => proposals.find((p) => p.requestId === id && p.standby === standby)!
    expect(by('a')).toMatchObject({ decidedBy: 'instructor', slot: flightAt(THU) })
    expect(by('b')).toMatchObject({ decidedBy: 'engine', comment: 'kérés' })
    expect(by('c')).toMatchObject({ recorded: true, slot: flightAt(TUE) })
    expect(by('th', true)).toMatchObject({ pairedRequestId: 'b', decidedBy: 'instructor', comment: 'STANDBY – rossz idő esetén elmélet', slot: { start: by('b').slot.start } })
    expect(proposals.flatMap((p) => p.warnings).filter((w) => w.kind === 'hardConstraintOverridden')).toEqual([])
  })

  it('HJ-071: a kézi döntésű repülést a saját standby elmélete nem teszi ütközővé', () => {
    const run = setup({ requests: [flight('b', 'n2'), theory('th', ['n2'])], decisions: [assign('b', flightAt(THU)), standbyFor('b')] })
    before(run, 'final')
    const b = finalPlacements(run.env, run.state).find((p) => p.evaluation.request.id === 'b')!
    // A standby a párosított repülés idejére esik (SZB-15), az ugyanazon növendék miatt nem ütközés (H06).
    expect(b.evaluation.hardViolations).toEqual([])
  })
})

describe('általános figyelmeztetések (planWarnings)', () => {
  const proposalOf = (requestId: string): Proposal => ({ requestId, slot: flightAt(TUE) }) as Proposal

  it('régen repült növendék, ha a héten nincs repülése (NOV-08)', () => {
    const { env } = setup({ snapshot: baseSnapshot({ lastFlightAt: { n1: '2026-10-01T10:00:00.000Z', n2: '2026-11-10T10:00:00.000Z' } }), requests: [flight('a', 'n1')] })
    expect(planWarnings(env, []).filter((w) => w.kind === 'longNoFly').map((w) => w.requestId)).toEqual(['n1'])
    expect(planWarnings(env, [proposalOf('a')]).filter((w) => w.kind === 'longNoFly')).toEqual([])
  })

  it('a ráérés nélküli növendékek, egyszer, rendezve (A6)', () => {
    const availabilities = { n2: [{ start: at(TUE, '08:00'), end: at(TUE, '16:00'), unavailable: false }] }
    const { env } = setup({ snapshot: baseSnapshot({ availabilities }), requests: [flight('a', 'n3'), flight('b', 'n1'), flight('c', 'n2'), flight('d', 'n1')] })
    expect(planWarnings(env, []).filter((w) => w.kind === 'missingData').map((w) => w.requestId)).toEqual(['n1', 'n3'])
  })

  it('a le nem jött ráérés külön szöveggel, az oktatóra is; a meg nem adottól megkülönböztetve (HJ-076)', () => {
    const availabilities = { n2: [{ start: at(TUE, '08:00'), end: at(TUE, '16:00'), unavailable: false }] }
    const snapshot = baseSnapshot({ availabilities, availabilityFailed: [INSTRUCTOR, 'n3'] })
    const { env } = setup({ snapshot, requests: [flight('a', 'n3'), flight('b', 'n1'), flight('c', 'n2')] })
    const failed = 'A ráérése nem jött le a FlightLoggerből, ezért a motor szabadnak veszi: frissítsd újra az adatokat.'
    const missing = planWarnings(env, []).filter((w) => w.kind === 'missingData').map((w) => [w.requestId, w.message])
    expect(missing).toEqual([
      [INSTRUCTOR, failed],
      ['n1', 'Nincs megadva ráérés a hétre: a motor szabadnak veszi.'],
      ['n3', failed],
    ])
    // Igény nélkül az oktató ráérésének hibája nem figyelmeztetés: nincs mit tervezni.
    expect(planWarnings(setup({ snapshot, requests: [] }).env, []).filter((w) => w.kind === 'missingData')).toEqual([])
  })

  it('az engedélyezett gép nélküli növendék egyszer (A10), a mai óraszám nélküli gépek (ERF-05)', () => {
    const s = baseSettings()
    const settings = { ...s, students: s.students.map((st) => (st.userId === 'n1' ? { ...st, allowedResources: [] } : st)) }
    const { env } = setup({ settings, requests: [flight('a', 'n1'), flight('b', 'n1')], options: { now: at(TUE, '07:00') } })
    const warnings = planWarnings(env, [])
    expect(warnings.filter((w) => w.message.startsWith('Nincs engedélyezett')).map((w) => w.requestId)).toEqual(['n1'])
    expect(warnings.filter((w) => w.kind === 'staleData').map((w) => w.message.split(':')[0])).toEqual(['HA-XPA', 'HA-XPB', 'HA-XCA'])
  })
})

describe('az eredmény összeállítása (assemble)', () => {
  const team = (id: string, studentId: string): BookingRequest =>
    flight(id, studentId, { lectureId: 'L7', taskSelectionMode: 'manual', durations: { briefing: 45, main: 60, debriefing: 30 }, briefingTeamId: 'T' })
  const dilemma = (id: string, impact: number): Dilemma => ({ id, type: 'noSlot', requestIds: [id], question: '?', summary: '', recommendedOptionId: '', options: [], impact })

  it('rendezett listák, a dilemmák sorrendje (9.3), a helyet nem kapott csapat', () => {
    const run = setup({ requests: [flight('b', 'n3'), flight('a', 'n4'), flight('z', 'n5'), team('t1', 'n1'), team('t2', 'n2')] })
    markUnplaced(run.state, { requestId: 'b', reason: 'x' })
    markUnplaced(run.state, { requestId: 'a', reason: 'y' })
    defer(run.state, 'z')
    run.state.dilemmas.push(dilemma('b', 50), dilemma('a', 300))
    const result = assemble(run.env, run.state, [], [], [])
    expect(result.unplaced.map((u) => u.requestId)).toEqual(['a', 'b'])
    expect(result.deferred).toEqual(['z'])
    expect(result.dilemmas).toEqual(orderDilemmas(run.state.dilemmas))
    expect(result.dilemmas.map((d) => d.id)).toEqual(['a', 'b'])
    expect(result.teams).toEqual([{ teamId: 'T', requestIds: ['t1', 't2'], state: 'unplaced', units: [] }])
  })

  it('a teljes futás után az elhelyezett csapat elrendezése (KBR-09)', () => {
    const run: Run = setup({ requests: [team('t1', 'n1'), team('t2', 'n2')] })
    before(run, 'final')
    const result = assemble(run.env, run.state, [], [], [])
    expect(result.teams).toEqual([expect.objectContaining({ teamId: 'T', state: 'placed', requestIds: ['t1', 't2'], start: at(DAYS[0]!, '08:00') })])
    expect(violations(run, true)).toEqual([])
  })
})
