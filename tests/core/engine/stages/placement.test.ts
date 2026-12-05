import { describe, expect, it } from 'vitest'
import { fixedSpan } from '../../../../src/core/engine/pipeline/helpers'
import { evaluateAll, placeGreedy } from '../../../../src/core/engine/pipeline/stages/greedy'
import { repairLocally, retryUnplaced } from '../../../../src/core/engine/pipeline/stages/localRepair'
import { noCleanSlot } from '../../../../src/core/engine/pipeline/stages/noSlot'
import { placeTeamsOf } from '../../../../src/core/engine/pipeline/stages/teamPlacement'
import { placeByTiers } from '../../../../src/core/engine/pipeline/stages/tiers'
import { commit, withdraw } from '../../../../src/core/engine/pipeline/state'
import type { Settings } from '../../../../src/core/config/schema'
import type { BookingRequest, Slot } from '../../../../src/core/model/planning'
import { at, baseSnapshot, DAYS, flight } from '../../../fixtures/syntheticWeek'
import { before, setup, slotOf, violations, workingOnly, type Run } from './kit'

/**
 * A 2b–3. lépés részei külön-külön (refaktor-terv 3.5): a közös briefing csapatok elhelyezése, a jelöltek
 * értékelése, a mohó kör, a „nincs tiszta hely” dilemmák, a helyi javítás, az ismétlő kör és az elsőbbségi rétegek.
 * Szintetikus adat.
 */

const MON = DAYS[0]!
const TUE = DAYS[1]!

/** Egyetlen hely a héten: hétfő 08:00–10:30 (motorpróbával 125 perc), minden növendéknek csak a p1. */
function singleSlot(): Settings {
  const s = workingOnly({ mon: { start: '08:00', end: '10:30' } })
  return { ...s, students: s.students.map((st) => ({ ...st, allowedResources: [{ aircraftId: 'p1' }] })) }
}
const placedIds = ({ state }: Run): string[] => [...state.placed.keys()].sort()
const dilemmaIds = ({ state }: Run): string[] => state.dilemmas.map((d) => d.id)
const tuesdayMorning: Slot = { start: at(TUE, '08:00'), end: at(TUE, '10:05'), flightStart: at(TUE, '08:50'), flightEnd: at(TUE, '09:50'), resourceId: 'p1' }

describe('a jelöltek értékelése (evaluateAll)', () => {
  it('minden kezdés és erőforrás szerepel, a döntéssel kerülendő hely nem; a kezdések és erőforrások gyorsítótárba kerülnek', () => {
    const free = setup({ requests: [flight('a', 'n1')] })
    before(free, 'tiers')
    const all = evaluateAll(free.env, free.state, free.env.byId.get('a')!)
    expect(free.state.anchorCache.has('a')).toBe(true)
    expect(free.state.resourceCache.get('a')?.map((r) => r.resourceId)).toEqual(['p1', 'p2'])
    const avoided = setup({ requests: [flight('a', 'n1')], decisions: [{ kind: 'avoidSlot', requestId: 'a', slot: tuesdayMorning }] })
    before(avoided, 'tiers')
    const rest = evaluateAll(avoided.env, avoided.state, avoided.env.byId.get('a')!)
    const isAvoided = (t: { startMs: number; resourceId?: string | undefined }): boolean => t.startMs === Date.parse(tuesdayMorning.start) && t.resourceId === 'p1'
    expect(all.filter((e) => isAvoided(e.times))).toHaveLength(1)
    expect(rest.filter((e) => isAvoided(e.times))).toEqual([])
    expect(rest).toHaveLength(all.length - 1)
  })
})

describe('3. mohó elhelyezés (placeGreedy)', () => {
  it('bő helyen minden igény a motor döntéseként a helyére kerül, a `remaining` kiürül', () => {
    const run = setup({ requests: [flight('a', 'n1'), flight('b', 'n2'), flight('c', 'n3')] })
    before(run, 'tiers')
    const remaining = new Set(['a', 'b', 'c'])
    placeGreedy(run.env, run.state, remaining)
    expect(remaining.size).toBe(0)
    expect(placedIds(run)).toEqual(['a', 'b', 'c'])
    expect([...run.state.placed.values()].every((p) => p.decidedBy === 'engine' && !p.dilemmaId)).toBe(true)
    expect(run.state.dilemmas).toEqual([])
    expect(violations(run, true)).toEqual([])
  })

  it('két egyforma igény egy helyért: verseny-dilemma, az ajánlás ideiglenesen a helyén, a másik „nincs hely”', () => {
    const run = setup({ settings: singleSlot(), requests: [flight('a', 'n1'), flight('b', 'n2')] })
    before(run, 'tiers')
    placeGreedy(run.env, run.state, new Set(['a', 'b']))
    const competition = run.state.dilemmas.find((d) => d.type === 'competition')!
    expect(competition.requestIds).toEqual(['a', 'b'])
    const winner = placedIds(run)
    expect(winner).toHaveLength(1)
    expect(run.state.placed.get(winner[0]!)?.dilemmaId).toBe(competition.id)
    expect(competition.recommendedOptionId).toBe(`${competition.id}:${winner[0]}`)
    const loser = winner[0] === 'a' ? 'b' : 'a'
    expect(dilemmaIds(run)).toEqual([competition.id, `none:${loser}`])
    expect(run.state.unplaced.map((u) => u.requestId)).toEqual([loser])
    expect(violations(run, true)).toEqual([])
  })

  it('ugyanannak a növendéknek két igénye között nincs verseny-dilemma (HJ-061)', () => {
    const run = setup({ settings: singleSlot(), requests: [flight('a', 'n1'), flight('b', 'n1')] })
    before(run, 'tiers')
    placeGreedy(run.env, run.state, new Set(['a', 'b']))
    expect(run.state.dilemmas.map((d) => d.type)).toEqual(['noSlot'])
    expect(placedIds(run)).toHaveLength(1)
    expect([...run.state.placed.values()][0]!.dilemmaId).toBeUndefined()
  })

  it('csak figyelmeztetéssel elhelyezhető igény: „Vállalod a figyelmeztetést?” dilemma, enyhe esetben a vállalás az ajánlás', () => {
    // A növendék csak szombaton ér rá, az oktató hétköznap dolgozik: minden hely a ráérésen kívül esik.
    const availabilities = { n1: [{ start: at(DAYS[5]!, '08:00'), end: at(DAYS[5]!, '16:00'), unavailable: false }] }
    const run = setup({ snapshot: baseSnapshot({ availabilities }), requests: [flight('a', 'n1')] })
    before(run, 'tiers')
    const remaining = new Set(['a'])
    placeGreedy(run.env, run.state, remaining)
    expect(remaining.size).toBe(0)
    expect(run.state.placed.size).toBe(0)
    const d = run.state.dilemmas[0]!
    expect([d.id, d.type, d.recommendedOptionId]).toEqual(['warn:a', 'warningSlot', 'warn:a:accept'])
    expect(d.options.find((o) => o.id === 'warn:a:accept')?.decision).toMatchObject({ kind: 'assign', requestId: 'a', acceptWarnings: true })
    expect(run.state.unplaced).toEqual([{ requestId: 'a', reason: expect.stringContaining('csak figyelmeztetéssel fér be'), suggestion: expect.any(Object) }])
    expect(violations(run, true)).toEqual([])
  })
})

describe('3. nincs tiszta hely (noCleanSlot)', () => {
  it('hely nélkül „nincs hely” dilemma: halasztás az ajánlás', () => {
    const run = setup({ settings: workingOnly({}), requests: [flight('a', 'n1')] })
    before(run, 'tiers')
    noCleanSlot(run.env, run.state, 'a', [])
    const d = run.state.dilemmas[0]!
    expect([d.id, d.type, d.recommendedOptionId]).toEqual(['none:a', 'noSlot', 'none:a:defer'])
    expect(d.options[0]!.decision).toEqual({ kind: 'defer', requestId: 'a' })
    expect(run.state.unplaced.map((u) => u.requestId)).toEqual(['a'])
  })

  it('a motor által elhelyezett, azonos fajta igény helyét cserére ajánlja, a kontextust érintetlenül hagyja (9.2)', () => {
    const run = setup({ settings: singleSlot(), requests: [flight('a', 'n1'), flight('b', 'n2')] })
    before(run, 'tiers')
    placeGreedy(run.env, run.state, new Set(['a']))
    const kept = slotOf(run, 'a')
    noCleanSlot(run.env, run.state, 'b', [])
    expect(run.state.dilemmas[0]!.options.map((o) => o.id)).toContain('none:b:csere:a')
    expect(slotOf(run, 'a')).toEqual(kept)
    expect(violations(run, true)).toEqual([])
  })

  it('fontosabb igény helyét nem ajánlja cserére (ELS-03)', () => {
    const run = setup({ settings: singleSlot(), requests: [{ ...flight('a', 'n1'), priority: 1 }, { ...flight('b', 'n2'), priority: 2 }] })
    before(run, 'tiers')
    placeGreedy(run.env, run.state, new Set(['a']))
    noCleanSlot(run.env, run.state, 'b', [])
    expect(run.state.dilemmas[0]!.options.map((o) => o.id).some((id) => id.includes(':csere:'))).toBe(false)
  })
})

describe('helyi javítás és ismétlő kör (repairLocally, retryUnplaced)', () => {
  /** A legrosszabb tiszta helyre tett igény (a motor döntéseként), és a legjobb helyének súlyozott összege. */
  function atWorst(decidedBy: 'engine' | 'instructor' = 'engine'): { run: Run; worst: number; best: number } {
    const run = setup({ requests: [flight('a', 'n1')] })
    before(run, 'tiers')
    const clean = evaluateAll(run.env, run.state, run.env.byId.get('a')!).filter((e) => !e.needsApproval)
    const sorted = [...clean].sort((x, y) => x.weighted.weightedSum - y.weighted.weightedSum)
    commit(run.env, run.state, sorted[0]!, decidedBy, false)
    return { run, worst: sorted[0]!.weighted.weightedSum, best: sorted[sorted.length - 1]!.weighted.weightedSum }
  }

  it('a réteg motor által elhelyezett igényét jobb tiszta helyre teszi át (7.1)', () => {
    const { run, worst, best } = atWorst()
    expect(best).toBeGreaterThan(worst + 1)
    repairLocally(run.env, run.state, new Set(['a']))
    const moved = run.state.placed.get('a')!.evaluation
    expect(moved.weighted.weightedSum).toBeGreaterThan(worst + 1)
    expect(run.env.ctx.occupancy.timesOf('a')?.flightStartMs).toBe(moved.times.flightStartMs)
    expect(violations(run, true)).toEqual([])
  })

  it('a rétegen kívüli és a kézi döntésű igényt nem mozdítja (ELS-02)', () => {
    for (const [decidedBy, members] of [
      ['engine', new Set<string>()],
      ['instructor', new Set(['a'])],
    ] as const) {
      const { run } = atWorst(decidedBy)
      const kept = slotOf(run, 'a')
      repairLocally(run.env, run.state, members)
      expect(slotOf(run, 'a')).toEqual(kept)
    }
  })

  it('a felszabadult helyre az ismétlő kör dilemma nélkül beteszi a réteg „nincs hely” igényét (A1)', () => {
    const make = (): Run => {
      const run = setup({ settings: singleSlot(), requests: [flight('a', 'n1'), flight('b', 'n2')] })
      before(run, 'tiers')
      placeGreedy(run.env, run.state, new Set(['a']))
      noCleanSlot(run.env, run.state, 'b', [])
      run.env.ctx.occupancy.unplace('a')
      withdraw(run.state, 'a')
      return run
    }
    const outside = make()
    retryUnplaced(outside.env, outside.state, new Set(['a']))
    expect(dilemmaIds(outside)).toEqual(['none:b'])
    const run = make()
    retryUnplaced(run.env, run.state, new Set(['b']))
    expect(placedIds(run)).toEqual(['b'])
    expect(run.state.dilemmas).toEqual([])
    expect(run.state.unplaced).toEqual([])
    expect(violations(run)).toEqual([])
  })
})

describe('2b. közös briefing csapatok (placeTeamsOf)', () => {
  const member = (id: string, studentId: string): BookingRequest =>
    flight(id, studentId, { lectureId: 'L7', taskSelectionMode: 'manual', durations: { briefing: 45, main: 60, debriefing: 30 }, briefingTeamId: 'T' })
  const team = [member('t1', 'n1'), member('t2', 'n2')]
  const place = (run: Run, fixedReserved: readonly BookingRequest[] = []): void => {
    const tier = run.env.input.settings.defaults.requestPriority
    placeTeamsOf(run.env, run.state, tier, true, () => tier, fixedReserved)
  }

  it('a csapat együtt, a motor döntéseként kerül a helyére, az elrendezésével (KBR-07, KBR-09)', () => {
    const run = setup({ requests: team })
    before(run, 'tiers')
    place(run)
    expect(placedIds(run)).toEqual(['t1', 't2'])
    expect([...run.state.placed.values()].every((p) => p.decidedBy === 'engine')).toBe(true)
    expect(run.state.teamLayouts.get('T')?.startMs).toBe(Date.parse(at(MON, '08:00')))
    expect(violations(run, true)).toEqual([])
  })

  it('az első rétegben a fix időpontú igények ideje a csapat elől foglalt, utána felszabadul', () => {
    const fx = flight('fx', 'n3', { timing: { kind: 'fixed', start: at(MON, '08:00') } })
    const run = setup({ requests: [...team, fx, flight('z', 'n4')] })
    before(run, 'tiers')
    place(run, [fx])
    const [fs, fe] = fixedSpan(run.env, fx)
    const layout = run.state.teamLayouts.get('T')!
    expect(layout.startMs >= fe || layout.endMs <= fs).toBe(true)
    // A fix időpont ideje a csapatok után ismét szabad: más igény is kaphatná.
    const z = evaluateAll(run.env, run.state, run.env.byId.get('z')!).filter((e) => !e.needsApproval)
    expect(z.some((e) => e.times.startMs === fs)).toBe(true)
  })

  it('ha a csapat a héten nem fér be együtt: dilemma, a tagok kimaradnak a mohó körből', () => {
    const run = setup({ settings: singleSlot(), requests: team })
    before(run, 'tiers')
    place(run)
    expect(run.state.placed.size).toBe(0)
    expect(run.state.dilemmas.map((d) => [d.id, d.type])).toEqual([['csapat:T', 'team']])
    expect(run.state.dilemmas[0]!.options.map((o) => o.id)).toEqual(expect.arrayContaining(['csapat:T:solo', 'csapat:T:defer']))
    expect([...run.state.blockedFromLoop].sort()).toEqual(['t1', 't2'])
    expect(run.state.unplaced.map((u) => u.requestId).sort()).toEqual(['t1', 't2'])
    expect(violations(run, true)).toEqual([])
  })
})

describe('2b–3. elsőbbségi rétegek (placeByTiers)', () => {
  it('a kevésbé fontos réteg nem veheti el a fontosabb igény helyét (ELS-01, ELS-02)', () => {
    // Azonos elsőbbségnél az „a” kapná a helyet (vagy verseny lenne); a fontosabb „b” előbb kerül sorra.
    const run = setup({ settings: singleSlot(), requests: [{ ...flight('a', 'n1'), priority: 2 }, { ...flight('b', 'n2'), priority: 1 }] })
    before(run, 'tiers')
    placeByTiers(run.env, run.state)
    expect(placedIds(run)).toEqual(['b'])
    expect(dilemmaIds(run)).toEqual(['none:a'])
    expect(violations(run, true)).toEqual([])
  })

  it('a fix időpontú igény az első rétegben kerül helyre, elsőbbségtől függetlenül', () => {
    const run = setup({ settings: singleSlot(), requests: [{ ...flight('a', 'n1'), priority: 1 }, { ...flight('fx', 'n2', { timing: { kind: 'fixed', start: at(MON, '08:00') } }), priority: 5 }] })
    before(run, 'tiers')
    placeByTiers(run.env, run.state)
    expect(placedIds(run)).toEqual(['fx'])
    expect(run.state.unplaced.map((u) => u.requestId)).toEqual(['a'])
  })

  it('a fix időpont ütközésének vesztese és a halasztott igény nem kerül a körbe', () => {
    const fixed = (id: string, studentId: string, hhmm: string): BookingRequest => flight(id, studentId, { timing: { kind: 'fixed', start: at(TUE, hhmm) } })
    const run = setup({ requests: [fixed('f1', 'n1', '10:00'), fixed('f2', 'n2', '10:30'), flight('d', 'n3')], decisions: [{ kind: 'defer', requestId: 'd' }] })
    before(run, 'tiers')
    const blocked = [...run.state.blockedFromLoop]
    placeByTiers(run.env, run.state)
    expect(placedIds(run)).toEqual(['f1', 'f2'].filter((id) => !blocked.includes(id)))
    expect([...run.state.deferred]).toEqual(['d'])
    expect(violations(run, true)).toEqual([])
  })
})
