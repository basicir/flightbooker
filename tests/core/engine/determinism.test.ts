import { describe, expect, it } from 'vitest'
import { plan, type PlanInput } from '../../../src/core/engine/plan'
import type { PlanResult, Slot } from '../../../src/core/model/planning'
import { richWorld, type RichWorld } from '../../fixtures/randomWorld'
import { at, baseSettings, baseSnapshot, DAYS, existing, flight, INSTRUCTOR, PLANNED_AT } from '../../fixtures/syntheticWeek'
import { canonical } from '../../golden/canonical'

/**
 * Determinizmus (refaktor-terv 0.3): a bemeneti listák sorrendje nem változtathatja meg a tervet. A
 * FlightLogger a foglalásokat, az időjárás-szolgáltató az órákat tetszőleges sorrendben adhatja, a
 * beállításokban a növendékek sorrendje a felhasználóé. Ugyanarra a bemenetre ugyanaz a kimenet: ezt
 * a hívásnapló-aranyminta minden hívásnál ellenőrzi.
 */

const SEEDS = Array.from({ length: 48 }, (_, i) => i + 1)
const run = (world: RichWorld): PlanResult => plan({ ...world, decisions: [] })
/** Az általános figyelmeztetések a növendékek beállítási sorrendjét követik (megjelenítési sorrend). */
const withoutWarningOrder = (r: PlanResult): string => canonical({ ...r, warnings: [...r.warnings].map((w) => canonical(w)).sort() })

describe('determinizmus: a bemeneti sorrend nem számít', () => {
  it.each(SEEDS)('mag %i: igények, időjárás-órák, rögzítések és jelölések fordított sorrendben', (seed) => {
    const world = richWorld(seed)
    const base = canonical(run(world))
    expect(canonical(run({ ...world, requests: [...world.requests].reverse() }))).toBe(base)
    expect(canonical(run({ ...world, snapshot: { ...world.snapshot, weather: [...world.snapshot.weather].reverse() } }))).toBe(base)
    const marks: Pick<PlanInput, 'recorded' | 'changes' | 'exported'> = {
      ...(world.recorded ? { recorded: [...world.recorded].reverse() } : {}),
      ...(world.changes ? { changes: [...world.changes].reverse() } : {}),
      ...(world.exported ? { exported: [...world.exported].reverse() } : {}),
    }
    expect(canonical(run({ ...world, ...marks }))).toBe(base)
  })

  it.each(SEEDS)('mag %i: a növendékek sorrendje a beállításokban csak a figyelmeztetések sorrendjét változtatja', (seed) => {
    const world = richWorld(seed)
    const reversed: RichWorld = { ...world, settings: { ...world.settings, students: [...world.settings.students].reverse() } }
    expect(withoutWarningOrder(run(reversed))).toBe(withoutWarningOrder(run(world)))
  })

  it.each(SEEDS.filter((s) => s !== 5))('mag %i: a FlightLogger-foglalások fordított sorrendben', (seed) => {
    const world = richWorld(seed)
    const reversed: RichWorld = { ...world, snapshot: { ...world.snapshot, bookings: [...world.snapshot.bookings].reverse() } }
    expect(canonical(run(reversed))).toBe(canonical(run(world)))
  })
})

describe('HJ-001: a FlightLogger-párosítás a foglalások sorrendjétől függ', () => {
  // Ugyanannak a növendéknek ugyanazon a napon két feladat nélküli repülése van. Az egyiket a saját
  // helyére rögzítette az oktató, a másikat az importtal küldte ki. A rögzített igény foglalása pontosan a
  // rögzített helyen van, mégis a FlightLogger sorrendjétől függ, melyik foglalás jut neki.
  const TUE = DAYS[1]!
  const recordedSlot: Slot = { start: at(TUE, '13:00'), end: at(TUE, '14:30'), flightStart: at(TUE, '13:15'), flightEnd: at(TUE, '14:15'), resourceId: 'p1' }
  const exportedSlot: Slot = { start: at(TUE, '12:00'), end: at(TUE, '13:15'), flightStart: at(TUE, '12:15'), flightEnd: at(TUE, '13:00'), resourceId: 'p1' }
  const booking = (id: string, s: Slot) =>
    existing(id, { start: s.start, end: s.end, flightStart: s.flightStart!, flightEnd: s.flightEnd!, resourceId: 'p1', instructorId: INSTRUCTOR, participantIds: ['n1'] })
  const input = (bookings: ReturnType<typeof booking>[]): PlanInput => ({
    snapshot: baseSnapshot({ bookings }),
    settings: baseSettings(),
    requests: [flight('a', 'n1', { durations: { briefing: 15, main: 60, debriefing: 15 } }), flight('b', 'n1', { durations: { briefing: 15, main: 45, debriefing: 15 } })],
    decisions: [],
    recorded: [{ requestId: 'a', slot: recordedSlot, at: PLANNED_AT }],
    exported: [{ requestId: 'b', slot: exportedSlot }],
  })
  const pairs = (r: PlanResult): string[] => r.recordedInFlightLogger.map((l) => `${l.requestId}=${l.bookingId}${l.moved ? ' (áthelyezve)' : ''}`).sort()

  it('a rögzített helyen lévő foglalás a rögzített igényé (a FlightLogger sorrendjében)', () => {
    expect(pairs(plan(input([booking('FL-R', recordedSlot), booking('FL-E', exportedSlot)])))).toEqual(['a=FL-R', 'b=FL-E'])
  })

  it.fails('HJ-001: fordított sorrendben is a rögzített helyen lévő foglalás a rögzített igényé', () => {
    expect(pairs(plan(input([booking('FL-E', exportedSlot), booking('FL-R', recordedSlot)])))).toEqual(['a=FL-R', 'b=FL-E'])
  })
})
