import { describe, expect, it } from 'vitest'
import { autoResolveDecisions } from '../../../src/core/engine/autoResolve'
import { plan, type PlanInput } from '../../../src/core/engine/plan'
import { trialPlan, withoutDeferral } from '../../../src/core/engine/trial'
import { watchWeek } from '../../../src/core/engine/weekWatch'
import type { Decision, PlanResult, Slot } from '../../../src/core/model/planning'
import { addDays } from '../../../src/core/time/zoned'
import { richWorld, type RichWorld } from '../../fixtures/randomWorld'
import { at, badHour, baseSettings, baseSnapshot, DAYS, existing, flight, INSTRUCTOR, rng } from '../../fixtures/syntheticWeek'

/**
 * Aranyminta-hetek (refaktor-terv 0.1 és 0.4). Gazdag, véletlen, de rögzített magú szintetikus hetek,
 * több döntési úton: döntés nélkül, „a többit döntse el a rendszer”, ellenkező döntésekkel (a nem
 * ajánlott lehetőség, kézi mozgatás, halasztás, elavult döntés), újratervezéssel és hét közbeni
 * figyeléssel. A kimenetet a hívásnapló-aranyminta (`tests/golden/`) rögzíti; itt csak azt nézzük,
 * ami minden héten igaz kell legyen.
 */

const SEEDS = Array.from({ length: 48 }, (_, i) => i + 1)

const input = (world: RichWorld, decisions: readonly Decision[] = []): PlanInput => ({ ...world, decisions })

/** Minden igény sorsa egyértelmű, és egy igény legfeljebb egyszer kap javaslatot (H17; a standby elmélet is, HJ-072). */
function fateProblems(world: RichWorld, result: PlanResult): string[] {
  const problems: string[] = []
  const handled = new Set([
    ...result.proposals.map((p) => p.requestId),
    ...result.unplaced.map((u) => u.requestId),
    ...result.deferred,
    ...result.recordedInFlightLogger.map((b) => b.requestId),
    ...result.missingInFlightLogger,
  ])
  for (const q of world.requests) {
    if (!handled.has(q.id)) problems.push(`${q.id}: sehol nem szerepel`)
    const own = result.proposals.filter((p) => p.requestId === q.id).length
    if (own > 1) problems.push(`${q.id}: ${own} javaslat`)
  }
  return problems
}

/** Ellenkező döntések (több körben): a nem ajánlott lehetőség, és néhány kézi beavatkozás. */
function contrarian(world: RichWorld, seed: number): Decision[] {
  const r = rng(seed * 31 + 7)
  let decisions: Decision[] = []
  for (let round = 0; round < 4; round++) {
    const result = plan(input(world, decisions))
    const next: Decision[] = []
    for (const d of result.dilemmas) {
      const option = d.options.find((o) => o.id !== d.recommendedOptionId) ?? d.options[0]
      if (option) next.push(option.decision, ...(option.also ?? []))
    }
    if (round === 0) {
      const placed = result.proposals.filter((p) => !p.standby && !p.recorded)
      const theoryIds = world.requests.filter((q) => q.kind === 'theory').map((q) => q.id)
      const teamMember = world.requests.find((q) => q.briefingTeamId)
      const [a, b, c, d] = placed
      if (a && r() < 0.5) next.push({ kind: 'assign', requestId: a.requestId, slot: a.slot, acceptWarnings: true, comment: 'kézzel ide' })
      if (b && r() < 0.4) next.push({ kind: 'avoidSlot', requestId: b.requestId, slot: b.slot })
      if (c && r() < 0.4) next.push({ kind: 'defer', requestId: c.requestId, ...(r() < 0.5 ? { auto: true } : {}) })
      if (theoryIds[0] && r() < 0.3) next.push({ kind: 'noStandby', requestId: theoryIds[0] })
      if (teamMember && r() < 0.35) next.push({ kind: 'teamOff', requestId: teamMember.id })
      if (r() < 0.2) next.push({ kind: 'assign', requestId: 'nincs-ilyen', slot: { start: at(DAYS[1]!, '09:00'), end: at(DAYS[1]!, '10:00') }, acceptWarnings: false })
      if (d && r() < 0.25) {
        const past: Slot = { ...d.slot, start: at(addDays(DAYS[0]!, -1), '09:00'), end: at(addDays(DAYS[0]!, -1), '10:45') }
        next.push({ kind: 'assign', requestId: d.requestId, slot: past, acceptWarnings: r() < 0.5 })
      }
      if (a && b && r() < 0.3) next.push({ kind: 'assign', requestId: a.requestId, slot: b.slot, acceptWarnings: r() < 0.5, fromDraft: true })
      if (b && r() < 0.3) next.push({ kind: 'comment', requestId: b.requestId, comment: 'megjegyzés' })
    }
    if (round === 0) {
      // Lemondandónak jelölt igény (9.7): a halasztással lesz a terv része.
      for (const c of world.changes ?? []) if (c.kind === 'cancel' && r() < 0.8) next.push({ kind: 'defer', requestId: c.requestId })
    }
    if (next.length === 0) break
    decisions = [...decisions, ...next]
  }
  // Elavult döntések: a standby párja vagy a standby elmélet halasztva, a csapatdöntés ideje elmúlt.
  const extras: Decision[] = []
  const standby = decisions.find((d): d is Extract<Decision, { kind: 'standby' }> => d.kind === 'standby')
  if (standby) {
    if (standby.pairedRequestId && r() < 0.5) extras.push({ kind: 'defer', requestId: standby.pairedRequestId })
    else if (r() < 0.5) extras.push({ kind: 'avoidSlot', requestId: standby.requestId, slot: standby.slot })
    if (r() < 0.4) {
      const { pairedRequestId: _paired, ...rest } = standby
      extras.push({ ...rest, comment: 'standby kézzel' })
    }
    if (r() < 0.3) extras.push({ kind: 'defer', requestId: standby.requestId })
  }
  const teamAssign = decisions.find((d): d is Extract<Decision, { kind: 'assign' }> => d.kind === 'assign' && d.team !== undefined)
  if (teamAssign && r() < 0.5) {
    extras.push({ ...teamAssign, slot: { ...teamAssign.slot, start: at(addDays(DAYS[0]!, -1), '09:00') }, auto: true, comment: 'régi csapatdöntés' })
  }
  return [...decisions, ...extras]
}

describe('aranyminta-hetek: döntési utak', () => {
  it.each(SEEDS)('mag %i: döntés nélkül, „döntse el a rendszer”, ellenkező döntésekkel', (seed) => {
    const world = richWorld(seed)
    const base = plan(input(world))
    expect(fateProblems(world, base)).toEqual([])
    // Ugyanaz a bemenet ugyanazt adja (a hívásnapló ezt minden hívásnál ellenőrzi).
    plan(input(world))

    const auto = autoResolveDecisions(input(world))
    const resolved = plan(input(world, auto))
    expect(fateProblems(world, resolved)).toEqual([])

    const decisions = contrarian(world, seed)
    const contra = plan(input(world, decisions))
    expect(fateProblems(world, contra)).toEqual([])

    // A halasztás visszavonása (TRV-12) és a próbaterv (a felület mozgatásnál ezt hívja).
    const deferred = decisions.find((d) => d.kind === 'defer')
    if (deferred) {
      const next = withoutDeferral(input(world, decisions), deferred.requestId)
      trialPlan({ input: input(world, decisions), result: contra }, next, deferred.requestId)
    }
  })
})

describe('aranyminta-hetek: újratervezés és hét közbeni figyelés', () => {
  it.each(SEEDS.filter((s) => s % 3 === 0))('mag %i: a korábbi terv mellett romló időjárás', (seed) => {
    const world = richWorld(seed)
    const first = plan(input(world))
    const previousPlan = Object.fromEntries(first.proposals.filter((p) => !p.standby).map((p) => [p.requestId, p.slot]))
    const worseDay = DAYS[1 + (seed % 3)]!
    const weather = world.snapshot.weather.map((h) => (h.time >= at(worseDay, '07:00') && h.time < at(worseDay, '15:00') ? badHour(h.time) : h))
    const later: RichWorld = { ...world, snapshot: { ...world.snapshot, weather, previousPlan, generatedAt: at(DAYS[0]!, '06:00') } }
    const replanned = plan(input(later))
    expect(fateProblems(later, replanned)).toEqual([])
    watchWeek(input(later), first)
  })
})

/**
 * Célzott határesetek (refaktor-terv 0.6): a mutációs próba szerint ezeket a határokat a véletlen hetek
 * nem érték el. A kimenetet itt is a hívásnapló rögzíti; az elvárások a mai viselkedést írják le.
 */
describe('aranyminta: célzott határesetek', () => {
  const MON = DAYS[0]!
  const monOnly = (world: RichWorld): RichWorld => {
    const s = world.settings
    const workday = { start: '08:00', end: '14:00' }
    return { ...world, settings: { ...s, instructor: { ...s.instructor, workWindows: { mon: workday, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null } } } }
  }
  const shift = (iso: string, minutes: number): string => new Date(Date.parse(iso) + minutes * 60_000).toISOString()
  const base = (): RichWorld => ({ snapshot: baseSnapshot(), settings: baseSettings(), requests: [flight('f1', 'n1', { lectureId: 'L1', taskSelectionMode: 'manual' })] })

  it.each([0, 15, 30, 31, 45])('áthelyezendő foglalás a tervezett helytől %i percre: ugyanaz a hely, ha legfeljebb 30 perc (9.7)', (minutes) => {
    const world = base()
    const planned = plan(input(world)).proposals.find((p) => p.requestId === 'f1')!.slot
    const booking = existing('FL1', {
      start: shift(planned.start, minutes),
      end: shift(planned.end, minutes),
      flightStart: shift(planned.flightStart!, minutes),
      flightEnd: shift(planned.flightEnd!, minutes),
      resourceId: planned.resourceId!,
      instructorId: INSTRUCTOR,
      participantIds: ['n1'],
      lectureId: 'L1',
    })
    const moved: RichWorld = { ...world, snapshot: baseSnapshot({ bookings: [booking] }), changes: [{ kind: 'move', requestId: 'f1', bookingId: 'FL1' }] }
    const result = plan(input(moved))
    expect(result.completedChanges.some((c) => c.requestId === 'f1')).toBe(minutes <= 30)
  })

  it.each([
    ['11 óra 30 perces', '06:30', '18:00'],
    ['12 óra 30 perces', '06:00', '18:30'],
  ])('%s foglalás a növendék egyetlen gépén, egyetlen munkanapon (hosszú foglalás = kiesés)', (_label, from, to) => {
    const s = baseSettings()
    const world = monOnly({
      ...base(),
      settings: { ...s, students: s.students.map((st) => (st.userId === 'n1' ? { ...st, allowedResources: [{ aircraftId: 'p1' }] } : st)) },
      snapshot: baseSnapshot({ bookings: [existing('B1', { type: 'rental', resourceId: 'p1', instructorId: 'masik', participantIds: ['zz'], start: at(MON, from), end: at(MON, to) })] }),
    })
    const result = plan(input(world))
    expect(result.proposals.filter((p) => !p.standby)).toEqual([])
  })

  it('más oktató foglalásával ütköző gép csak figyelmeztetés (kettős foglalás), a saját repülés ütközése kizáró', () => {
    const s = baseSettings()
    const world = monOnly({
      ...base(),
      settings: { ...s, students: s.students.map((st) => (st.userId === 'n1' ? { ...st, allowedResources: [{ aircraftId: 'c1' }] } : st)) },
      snapshot: baseSnapshot({
        bookings: [
          existing('G1', { resourceId: 'c1', instructorId: 'masik', participantIds: ['zz'], start: at(MON, '07:30'), end: at(MON, '10:00'), flightStart: at(MON, '07:30'), flightEnd: at(MON, '10:00') }),
          existing('M1', { resourceId: 'p2', instructorId: INSTRUCTOR, participantIds: ['zz'], start: at(MON, '10:00'), end: at(MON, '14:00'), flightStart: at(MON, '10:30'), flightEnd: at(MON, '13:30') }),
        ],
      }),
    })
    const result = plan(input(world))
    expect(result.proposals.filter((p) => !p.standby)).toEqual([])
    expect(result.dilemmas.map((d) => d.type)).toEqual(['warningSlot'])
    expect(result.unplaced[0]?.reason).toContain('Kettős foglalás: gép')
  })
})
