import { describe, expect, it } from 'vitest'
import { plan, type PlanInput } from '../../../src/core/engine/plan'
import type { BookingRequest, PlanResult } from '../../../src/core/model/planning'
import { toMs } from '../../../src/core/time/zoned'
import { baseSettings, baseSnapshot, DAYS, flight, weekWeather } from '../../fixtures/syntheticWeek'

/**
 * Feladatsorrend döntetlennél (a felhasználó döntése, 2026-12-08): a kézzel választott feladatok sorrendje nem kötelező,
 * de ahol a növendék két órájának helye egyenértékű, a feladatsor dönt (`lectureOrder`, pipeline/stages/lectureOrder.ts).
 * Csak szintetikus adat.
 */

const DURATIONS = { briefing: 60, main: 120, debriefing: 20 }
const teamSim = (id: string, studentId: string, lectureId: string, team: string, durations = DURATIONS): BookingRequest => ({
  id,
  kind: 'simulator',
  studentIds: [studentId],
  taskSelectionMode: 'manual',
  lectureId,
  durations,
  daylightOnly: false,
  origin: 'manual',
  briefingTeamId: team,
})
const startOf = (r: PlanResult, id: string): number | undefined => {
  const p = r.proposals.find((x) => x.requestId === id && !x.standby)
  return p ? toMs(p.slot.start) : undefined
}
const scoreOf = (r: PlanResult, id: string): number | undefined => r.proposals.find((x) => x.requestId === id && !x.standby)?.score
// Szerdán, csütörtökön és pénteken rossz az idő: a szimulátornak ezek a legjobb napok.
const snapshot = baseSnapshot({ weather: weekWeather((d) => d === DAYS[2] || d === DAYS[3] || d === DAYS[4]) })
// A csapat-azonosítók fordított sorrendben: az 5. óra csapata kerül sorra először (a mohó elhelyezés azonosító szerint halad).
const teams = [1, 2, 3].flatMap((k) => [teamSim(`a${k}`, 'n1', `L${k}`, `T-${4 - k}`), teamSim(`b${k}`, 'n2', `L${k}`, `T-${4 - k}`)])
const order = [['a1', 'a2', 'a3'], ['b1', 'b2', 'b3']]

describe('feladatsorrend döntetlennél', () => {
  it('egyenértékű helyeken a közös briefing csapatok a feladatsor szerint követik egymást, a pontjuk nem változik', () => {
    const without = plan({ snapshot, settings: baseSettings(), requests: teams, decisions: [] } as PlanInput)
    // Feladatsorrend nélkül a mohó elhelyezés fordított sorrendet ad (ez a kiinduló helyzet).
    expect(startOf(without, 'a3')!).toBeLessThan(startOf(without, 'a1')!)
    const ordered = plan({ snapshot, settings: baseSettings(), requests: teams, decisions: [], lectureOrder: order } as PlanInput)
    for (const s of ['a', 'b']) {
      expect(startOf(ordered, `${s}1`)!).toBeLessThan(startOf(ordered, `${s}2`)!)
      expect(startOf(ordered, `${s}2`)!).toBeLessThan(startOf(ordered, `${s}3`)!)
    }
    // A csapat együtt marad: a tagok közös kezdéssel.
    for (const k of [1, 2, 3]) expect(startOf(ordered, `a${k}`)).toBe(startOf(ordered, `b${k}`))
    // Ugyanazok a helyek, más sorrendben, változatlan pontokkal.
    const places = (r: PlanResult): number[] => teams.map((t) => startOf(r, t.id)!).sort((x, y) => x - y)
    expect(places(ordered)).toEqual(places(without))
    for (const t of teams) expect(scoreOf(ordered, t.id)).toBe(scoreOf(without, t.id))
  })

  it('ahol a fordított sorrend jobb (a későbbi óra csak szerdán lehet), ott marad', () => {
    const wednesday = { kind: 'preferred' as const, onlyWithin: true, windows: [{ start: `${DAYS[2]}T05:00:00.000Z`, end: `${DAYS[2]}T15:00:00.000Z` }] }
    const requests = [flight('s1', 'n1', { kind: 'simulator', daylightOnly: false, taskSelectionMode: 'manual', lectureId: 'L1', durations: DURATIONS }), flight('s2', 'n1', { kind: 'simulator', daylightOnly: false, taskSelectionMode: 'manual', lectureId: 'L2', durations: DURATIONS, timing: wednesday })]
    const r = plan({ snapshot, settings: baseSettings(), requests, decisions: [], lectureOrder: [['s1', 's2']] } as PlanInput)
    expect(startOf(r, 's1')!).toBeGreaterThan(startOf(r, 's2')!)
    expect(r.dilemmas).toEqual([])
  })

  it('eltérő hosszú órákat nem cserél', () => {
    const long = { briefing: 60, main: 180, debriefing: 20 }
    const mixed = teams.map((t) => (t.lectureId === 'L1' ? { ...t, durations: long } : t))
    const without = plan({ snapshot, settings: baseSettings(), requests: mixed, decisions: [] } as PlanInput)
    const ordered = plan({ snapshot, settings: baseSettings(), requests: mixed, decisions: [], lectureOrder: order } as PlanInput)
    for (const t of mixed.filter((x) => x.lectureId === 'L1')) expect(startOf(ordered, t.id)).toBe(startOf(without, t.id))
  })
})
