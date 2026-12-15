import { describe, expect, it } from 'vitest'
import { placeGreedy } from '../../../src/core/engine/pipeline/stages/greedy'
import { repairLocally, retryUnplaced } from '../../../src/core/engine/pipeline/stages/localRepair'
import { makeRoom } from '../../../src/core/engine/pipeline/stages/makeRoom'
import { plan } from '../../../src/core/engine/plan'
import { localParts, toMs } from '../../../src/core/time/zoned'
import type { Settings } from '../../../src/core/config/schema'
import type { BookingRequest, Decision, PlanResult } from '../../../src/core/model/planning'
import { crowdedWorld } from '../../fixtures/randomWorld'
import { at, baseSettings, baseSnapshot, DAYS, existing, flight, INSTRUCTOR, TZ } from '../../fixtures/syntheticWeek'
import { before, setup, violations } from './stages/kit'

/**
 * Átrendezés a kettős foglalás előtt (SZB-04, 7.1, HJ-087). Csak hétfőn van munkaidő, és az oktató délig megbeszélésen
 * van. Délután két repülés fér be egymás után, de csak egy sorrendben:
 * - `a` (n1) csak a c1 géppel repülhet, amely egész nap szabad: 12:25-kor és 13:55-kor is kezdhet;
 * - `b` (n2) csak a p1 géppel, amely más oktatónál van, és csak 12:30–13:15 között szabad: csak 12:00-kor kezdhet.
 * A mohó kör `a`-t teszi le előbb, 12:25-re; `b`-nek így nem marad tiszta helye.
 */
const MON = DAYS[0]!

function tightMonday(change: (s: Settings) => Settings = (s) => s) {
  const s = baseSettings()
  const settings = change({
    ...s,
    instructor: { ...s.instructor, workWindows: { mon: { start: '08:00', end: '18:00' }, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null } },
    students: [
      { userId: 'n1', allowedResources: [{ aircraftId: 'c1' }], priority: 5 },
      { userId: 'n2', allowedResources: [{ aircraftId: 'p1' }], priority: 1 },
    ],
  })
  const other = (id: string, from: string, to: string) =>
    existing(id, { resourceId: 'p1', instructorId: 'masik', participantIds: ['zz'], start: at(MON, from), end: at(MON, to), flightStart: at(MON, from), flightEnd: at(MON, to) })
  const bookings = [existing('mb', { type: 'meeting', instructorId: INSTRUCTOR, participantIds: [INSTRUCTOR], start: at(MON, '08:00'), end: at(MON, '12:00') }), other('x1', '08:00', '12:15'), other('x2', '13:30', '16:30')]
  const requests = [flight('a', 'n1', { durations: { briefing: 45, main: 60, debriefing: 30 } }), flight('b', 'n2', { durations: { briefing: 30, main: 45, debriefing: 15 } })]
  return { snapshot: baseSnapshot({ bookings }), settings, requests, decisions: [] as Decision[] }
}

const hhmm = (iso: string): string => {
  const m = localParts(toMs(iso), TZ).minutes
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}
const places = (r: PlanResult): Record<string, string> => Object.fromEntries(r.proposals.map((p) => [p.requestId, `${hhmm(p.slot.start)}–${hhmm(p.slot.end)} ${p.slot.resourceId}`]))

describe('átrendezés a kettős foglalás előtt (SZB-04, HJ-087)', () => {
  it('előfeltétel: külön-külön mindkettő tisztán befér, `a` a korábbi helyre', () => {
    const w = tightMonday()
    expect(places(plan({ ...w, requests: [w.requests[0]!] }))).toEqual({ a: '12:25–15:00 c1' })
    expect(places(plan({ ...w, requests: [w.requests[1]!] }))).toEqual({ b: '12:00–13:30 p1' })
  })

  it('a motor előbb odébb teszi a másik repülést, és nem kérdez kettős foglalásról', () => {
    const r = plan(tightMonday())
    expect(places(r)).toEqual({ a: '13:55–16:30 c1', b: '12:00–13:30 p1' })
    expect(r.dilemmas).toEqual([])
    expect(r.unplaced).toEqual([])
    expect(r.proposals.flatMap((p) => p.warnings.filter((x) => x.kind === 'doubleBooking'))).toEqual([])
  })
})

describe('az átrendezés korlátai (HJ-087)', () => {
  /** `b` elakad, `a` a 12:25-ös helyén marad: a motor nem nyúlhat hozzá. */
  const staysPut = (r: PlanResult): void => {
    expect(places(r).a).toBe('12:25–15:00 c1')
    expect(r.unplaced.map((u) => u.requestId)).toEqual(['b'])
    expect(r.dilemmas.map((d) => [d.type, d.requestIds])).toEqual([['warningSlot', ['b']]])
  }
  const changed = (a: Partial<BookingRequest>) => {
    const w = tightMonday()
    return { ...w, requests: [{ ...w.requests[0]!, ...a }, w.requests[1]!] }
  }
  const alone = () => plan({ ...tightMonday(), requests: [tightMonday().requests[0]!] }).proposals[0]!.slot

  it('az oktató által elhelyezett repülés a helyén marad', () => {
    staysPut(plan({ ...tightMonday(), decisions: [{ kind: 'assign', requestId: 'a', slot: alone(), acceptWarnings: false }] }))
  })
  it('a FlightLoggerben rögzített repülés a helyén marad', () => {
    staysPut(plan({ ...tightMonday(), recorded: [{ requestId: 'a', slot: alone() }] }))
  })
  it('az importba kiküldött repülés a helyén marad', () => {
    staysPut(plan({ ...tightMonday(), exported: [{ requestId: 'a', slot: alone() }] }))
  })
  it('a fix időpontú repülés a helyén marad', () => {
    staysPut(plan(changed({ timing: { kind: 'fixed', start: at(MON, '12:25') } })))
  })
  it('a preferált időablakában lévő repülés nem kerül ki belőle (TRV-02)', () => {
    staysPut(plan(changed({ timing: { kind: 'preferred', windows: [{ start: at(MON, '12:00'), end: at(MON, '13:00') }] } })))
  })
  it('kevésbé fontos igényért a fontosabb nem mozdul (ELS-02)', () => {
    const w = tightMonday()
    staysPut(plan({ ...w, requests: [w.requests[0]!, { ...w.requests[1]!, priority: 2 }] }))
  })

  it('zsúfolt heteken senki nem szorul ki, verseny-dilemma nem tűnik el, és csak a motor által eldöntött hely változik', () => {
    let resolved = 0
    for (let seed = 1; seed <= 10; seed++) {
      const run = setup(crowdedWorld(seed))
      const { env, state } = run
      before(run, 'tiers')
      const members = new Set(env.requests.map((q) => q.id))
      placeGreedy(env, state, new Set(members))
      repairLocally(env, state, members)
      retryUnplaced(env, state, members)
      const stuck = new Set(state.unplaced.map((u) => u.requestId))
      const competitions = state.dilemmas.filter((d) => d.type === 'competition')
      const was = new Map([...state.placed].map(([id, p]) => [id, { dilemmaId: p.dilemmaId, start: p.evaluation.times.flightStartMs, resource: p.evaluation.times.resourceId }]))

      makeRoom(env, state, members)

      expect(violations(run, true), `mag ${seed}`).toEqual([])
      expect(state.unplaced.filter((u) => !stuck.has(u.requestId)), `mag ${seed}`).toEqual([])
      expect(state.dilemmas.filter((d) => d.type === 'competition'), `mag ${seed}`).toEqual(competitions)
      for (const [id, old] of was) {
        const { times } = state.placed.get(id)!.evaluation
        if (old.dilemmaId) expect([times.flightStartMs, times.resourceId], `mag ${seed}, ${id}`).toEqual([old.start, old.resource])
        const now = env.ctx.reevaluate(id)!
        expect([now.hardViolations, now.needsApproval], `mag ${seed}, ${id}`).toEqual([[], false])
      }
      resolved += stuck.size - state.unplaced.length
    }
    expect(resolved).toBeGreaterThan(0)
  }, 30_000)
})

describe('az átrendezett terv döntésként is megáll (HJ-087)', () => {
  it('a javaslatok elfogadása után ugyanaz a terv, elavult döntés nélkül', () => {
    const w = tightMonday()
    const first = plan(w)
    for (const p of first.proposals) {
      const one = plan({ ...w, decisions: [{ kind: 'assign', requestId: p.requestId, slot: p.slot, acceptWarnings: false }] })
      expect([one.decisionIssues, places(one)]).toEqual([[], places(first)])
    }
    const all = plan({ ...w, decisions: first.proposals.map((p) => ({ kind: 'assign', requestId: p.requestId, slot: p.slot, acceptWarnings: false })) })
    expect([all.decisionIssues, places(all)]).toEqual([[], places(first)])
  })

  it('az igények sorrendje nem számít', () => {
    const w = tightMonday()
    expect(plan({ ...w, requests: [...w.requests].reverse() })).toEqual(plan(w))
  })
})
