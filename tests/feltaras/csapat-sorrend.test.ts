import { describe, expect, it } from 'vitest'
import type { Settings } from '../../src/core/config/schema'
import { plan, type PlanInput } from '../../src/core/engine/plan'
import type { BookingRequest, PlanResult } from '../../src/core/model/planning'
import { localParts, toMs } from '../../src/core/time/zoned'
import { baseSettings, baseSnapshot, DAYS, TZ, weekWeather } from '../fixtures/syntheticWeek'

/**
 * Hibafeltárás: közös briefing csapatok és a feladatsorrend (KBR-07, ELS-05). Két növendék sorban
 * egymás utáni szimulátoros órái közös briefinges csapatokban (óránként egy csapat). A munkaidőbe
 * (8–16) naponta egy csapat fér (60 + 120 + 10 + 120 + 20 perc), a héten öt munkanap van, így minden
 * csapatnak van helye sorrendben. A hibák leírása: `docs/hibajegyzek.md`, HJ-080 és HJ-081.
 * Csak szintetikus adat.
 */

const settings: Settings = baseSettings()
const DURATIONS = { briefing: 60, main: 120, debriefing: 20 }
const sim = (id: string, studentId: string, lectureId: string, team: string): BookingRequest => ({
  id,
  kind: 'simulator',
  studentIds: [studentId],
  taskSelectionMode: 'automatic',
  lectureId,
  durations: DURATIONS,
  daylightOnly: false,
  origin: 'manual',
  briefingTeamId: team,
})
const dateOf = (r: PlanResult, id: string): string | undefined => {
  const p = r.proposals.find((x) => x.requestId === id && !x.standby)
  return p ? localParts(toMs(p.slot.start), TZ).date : undefined
}
/** Rossz idő csak a megadott napon: a szimulátornak ez a legjobb nap (rossz idő illesztése). */
const badOnly = (day: string): Partial<PlanInput> => ({ snapshot: baseSnapshot({ weather: weekWeather((d) => d === day) }) })

describe('közös briefing csapatok a feladatsorrendben (KBR-07, ELS-05)', () => {
  it('HJ-080: a csapatok a feladatsor szerint kerülnek sorra, a későbbi óra csapata nem veszi el a korábbi helyét', () => {
    // Azonosító szerint a 2. óra csapata („T-a”) jönne előbb, mint az 1. óráé („T-b”).
    const requests = [sim('a1', 'n1', 'L1', 'T-b'), sim('b1', 'n2', 'L1', 'T-b'), sim('a2', 'n1', 'L2', 'T-a'), sim('b2', 'n2', 'L2', 'T-a')]
    const r = plan({ settings, requests, decisions: [], sequences: [['a1', 'a2'], ['b1', 'b2']], ...badOnly(DAYS[0]!) } as PlanInput)
    // A javítás előtt a 2. óra csapata hétfőre (a legjobb napra) került, az 1. óráé így sehová.
    for (const id of ['a1', 'b1', 'a2', 'b2']) expect(dateOf(r, id), id).toBeDefined()
    expect(dateOf(r, 'a1')).toBe(DAYS[0])
    expect(dateOf(r, 'a1')! < dateOf(r, 'a2')!).toBe(true)
  })

  it('HJ-080: ellentétes sorrend két csapat között (kör) nem akasztja meg a tervezést', () => {
    // n1-nél a1 < a2, n2-nél b2 < b1, de a1 és b1 egy csapatban, a2 és b2 a másikban: mindkét csapat „előbb” a másiknál.
    const requests = [sim('a1', 'n1', 'L1', 'T-x'), sim('b1', 'n2', 'L2', 'T-x'), sim('a2', 'n1', 'L2', 'T-y'), sim('b2', 'n2', 'L1', 'T-y')]
    const r = plan({ settings, requests, decisions: [], sequences: [['a1', 'a2'], ['b2', 'b1']], ...badOnly(DAYS[0]!) } as PlanInput)
    // Csak az egyik csapat fér be (a másiknak a sorrend miatt nincs helye), de a terv elkészül.
    expect(r.proposals.filter((p) => !p.standby).length).toBeGreaterThanOrEqual(2)
  })

  it.fails('HJ-081: a sorban első csapat a hét legjobb helyére kerül, és a későbbi óráknak nem marad hely utána', () => {
    // Péntek a legjobb nap (rossz idő), az 1. óra csapata oda kerül; a 2. és 3. óra csak utána jöhetne.
    const requests = [1, 2, 3].flatMap((k) => [sim(`a${k}`, 'n1', `L${k}`, `T${k}`), sim(`b${k}`, 'n2', `L${k}`, `T${k}`)])
    const r = plan({ settings, requests, decisions: [], sequences: [['a1', 'a2', 'a3'], ['b1', 'b2', 'b3']], ...badOnly(DAYS[4]!) } as PlanInput)
    for (const id of ['a1', 'a2', 'a3', 'b1', 'b2', 'b3']) expect(dateOf(r, id), id).toBeDefined()
  })

  it('a hiba nem a hely hiánya: sorrend nélkül mindhárom csapat elfér a héten', () => {
    const requests = [1, 2, 3].flatMap((k) => [sim(`a${k}`, 'n1', `L${k}`, `T${k}`), sim(`b${k}`, 'n2', `L${k}`, `T${k}`)])
    const r = plan({ settings, requests, decisions: [], ...badOnly(DAYS[4]!) } as PlanInput)
    for (const id of ['a1', 'a2', 'a3', 'b1', 'b2', 'b3']) expect(dateOf(r, id), id).toBeDefined()
  })
})
