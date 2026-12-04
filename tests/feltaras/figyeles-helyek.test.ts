import { describe, expect, it } from 'vitest'
import { findOpenings, watchWithCapacity } from '../../src/core/engine/openings'
import { plan, type PlanInput } from '../../src/core/engine/plan'
import { dismissalOf, watchWeek, WATCH_NOTICE_MINUTES } from '../../src/core/engine/weekWatch'
import type { BookingRequest, ExistingBooking, Slot } from '../../src/core/model/planning'
import type { Snapshot } from '../../src/core/model/snapshot'
import { toMs } from '../../src/core/time/zoned'
import { at, baseSettings, baseSnapshot, DAYS, existing, flight, INSTRUCTOR, PLANNED_AT, theory, weekWeather } from '../fixtures/syntheticWeek'

/**
 * Hibafeltárás, D terület: a hét közbeni figyelés (`watchWeek`) és a szabad helyek keresése
 * (`findOpenings`, `watchWithCapacity`). A refaktor 1. fázisának bizonyító tesztjei: minden
 * `it.fails` egy megerősített hibát mutat, és a helyes viselkedést várja el (javítás után `it`).
 * A hibák leírása a `docs/hibajegyzek.md`-ben van (HJ-020 …). Szintetikus adat.
 */

const iso = (ms: number): string => new Date(ms).toISOString()
const capacity = { catalog: {}, progress: {} }
const available = (students: readonly string[]): Snapshot['availabilities'] =>
  Object.fromEntries(students.map((id) => [id, [{ start: at(DAYS[0]!, '00:00'), end: at(DAYS[6]!, '23:00'), unavailable: false }]]))

// Közös briefing csapat a FlightLoggerben (mint a teamWatch.test.ts-ben): két pár hétfőn, közös kezdéssel.
const MON = DAYS[0]!
const DURATIONS = { briefing: 45, main: 60, debriefing: 30 }
const member = (id: string, studentId: string): BookingRequest => flight(id, studentId, { lectureId: 'L7', taskSelectionMode: 'manual', durations: DURATIONS, briefingTeamId: 'T' })
const pair = (id: string, students: [string, string], flightStart: string, flightEnd: string): ExistingBooking =>
  existing(id, {
    type: 'multiStudent',
    start: at(MON, '08:00'),
    end: at(MON, '14:10'),
    flightStart: at(MON, flightStart),
    flightEnd: at(MON, flightEnd),
    resourceId: 'p1',
    instructorId: INSTRUCTOR,
    participantIds: [...students],
    lessons: students.map((studentId) => ({ studentId, lectureId: 'L7', flightMinutes: 60 })),
  })

describe('HJ-020: a csapatból kivált tagok „Marad így” elutasítása', () => {
  // Hétfőn rossz idő, a hét többi napján rövid a munkaidő: a csapat egyben sehol nem fér be,
  // a négy tag kiválva, egyenként kap áthelyezési javaslatot.
  const s = baseSettings()
  const short = { start: '08:00', end: '11:00' }
  const settings = { ...s, instructor: { ...s.instructor, workWindows: { mon: { start: '08:00', end: '16:00' }, tue: short, wed: short, thu: short, fri: short, sat: null, sun: null } } }
  const input: PlanInput = {
    snapshot: baseSnapshot({ bookings: [pair('fl-x', ['n1', 'n2'], '09:05', '11:15'), pair('fl-y', ['n3', 'n4'], '11:30', '13:40')], weather: weekWeather((d) => d === MON) }),
    settings,
    requests: ['n1', 'n2', 'n3', 'n4'].map((n, i) => member(`t${i + 1}`, n)),
    decisions: [],
  }
  const base = plan(input)
  const items = watchWeek(input, base).items
  const afterDismissing = (requestId: string): string[] => {
    const item = items.find((i) => i.requestId === requestId)!
    return watchWeek(input, base, { dismissals: [{ requestId, ...dismissalOf(item)! }] }).items.map((i) => i.requestId)
  }

  it('kiinduló helyzet: négy kivált tag, mindegyik elutasítható', () => {
    expect(items.map((i) => [i.kind, i.requestId, i.kind === 'move' ? i.leavesTeam : undefined])).toEqual([
      ['move', 't1', 'T'],
      ['move', 't2', 'T'],
      ['move', 't3', 'T'],
      ['move', 't4', 'T'],
    ])
  })

  it.fails('HJ-020: a nem első tag elutasítása nem marad meg, az első tagé pedig a csapattársak javaslatait is eltünteti', () => {
    // A t2 „Marad így” után a t2 javaslata nem jöhet vissza (most visszajön: mind a négy marad).
    expect(afterDismissing('t2')).toEqual(['t1', 't3', 't4'])
    // A t1 elutasítása csak a t1-é (most mind a négy eltűnik).
    expect(afterDismissing('t1')).toEqual(['t2', 't3', 't4'])
  })
})

describe('HJ-021: a 2 órán belüli legjobb hely miatt elmarad a visszahozás', () => {
  // Hétfő 12:00: a halasztás nélkül a motor a f2-t 13:10-kor kezdené (2 órán belül), de a hét
  // többi napja is szabad és jó idejű.
  const now = at(DAYS[0]!, '12:00')
  const input: PlanInput = {
    snapshot: baseSnapshot({ generatedAt: now, availabilities: available(['n1', 'n2', 'n3', 'n4', 'n5']) }),
    settings: baseSettings(),
    requests: [flight('f2', 'n2')],
    decisions: [{ kind: 'defer', requestId: 'f2' }],
    options: { now },
  }
  const base = plan(input)

  it('kiinduló helyzet: a motor 2 órán belülre tenné', () => {
    const undeferred = plan({ ...input, decisions: [] })
    expect(toMs(undeferred.proposals[0]!.slot.start)).toBeLessThan(toMs(now) + WATCH_NOTICE_MINUTES * 60_000)
  })

  it.fails('HJ-021: a figyelés visszahozást javasol legalább 2 óra múlva kezdődő helyre, és a „Van még hely?” is felkínálja', () => {
    const restore = watchWeek(input, base).items.find((i) => i.kind === 'restore' && i.requestId === 'f2')
    expect(restore).toBeDefined()
    if (restore?.kind === 'restore') expect(toMs(restore.to.start)).toBeGreaterThanOrEqual(toMs(now) + WATCH_NOTICE_MINUTES * 60_000)
    const n2 = findOpenings({ input, result: base, catalog: {}, progressFor: () => undefined }).find((s) => s.studentId === 'n2')
    expect(n2?.options.map((o) => o.key)).toEqual(['restore:f2'])
  })
})

describe('HJ-022: a FlightLogger-foglalás a valódi repülési ideje helyett eltolva értékelődik', () => {
  // Kedden 9:30–10:30 repülés a FlightLoggerben; 10 órakor az iskolai minimum alatti szél.
  const fs = toMs(at(DAYS[1]!, '09:30'))
  const setup = (briefingInFlightLogger: number) => {
    const runUp = 20
    const fl = existing('fl-1', {
      start: iso(fs - (briefingInFlightLogger + runUp) * 60_000),
      end: iso(fs + 75 * 60_000),
      flightStart: iso(fs),
      flightEnd: iso(fs + 60 * 60_000),
      resourceId: 'p1',
      instructorId: INSTRUCTOR,
      participantIds: ['n1'],
      lectureId: 'L1',
    })
    const slot: Slot = { start: fl.start, end: fl.end, flightStart: fl.flightStart!, flightEnd: fl.flightEnd!, resourceId: 'p1' }
    const input: PlanInput = {
      snapshot: baseSnapshot({ bookings: [fl], weather: weekWeather((d, h) => d === DAYS[1] && h === 10) }),
      settings: baseSettings(),
      // Az igény briefingje 30 perc (például a beállításokból igazodott; az oktató nem módosította, TRV-22).
      requests: [flight('f1', 'n1', { lectureId: 'L1' })],
      decisions: [],
      recorded: [{ requestId: 'f1', slot, bookingId: 'fl-1', at: '2026-11-14T12:00:00.000Z' }],
    }
    return { input, base: plan(input) }
  }

  it('kiinduló helyzet: azonos briefingnél a rossz időt jelzi', () => {
    const { input, base } = setup(30)
    expect(watchWeek(input, base).items.map((i) => [i.kind, i.kind === 'move' && i.urgent])).toEqual([['move', true]])
  })

  it.fails('HJ-022: a FlightLoggerben 60 perces briefinggel felvett foglalás rossz idejét is jelzi (a repülés a FlightLogger szerint 9:30–10:30)', () => {
    const { input, base } = setup(60)
    expect(base.recordedInFlightLogger[0]!.slot.flightStart).toBe(iso(fs))
    const items = watchWeek(input, base).items
    expect(items.map((i) => [i.kind, i.kind === 'move' && i.urgent])).toEqual([['move', true]])
  })
})

describe('HJ-023: a halasztott elmélet a résztvevőit kizárja a „van még hely” jelzésből', () => {
  const input: PlanInput = {
    snapshot: baseSnapshot({ availabilities: available(['n1', 'n2', 'n3']) }),
    settings: baseSettings(),
    requests: [theory('t1', ['n1', 'n2'])],
    decisions: [{ kind: 'defer', requestId: 't1' }],
    options: { now: PLANNED_AT },
  }
  const base = plan(input)

  it('kiinduló helyzet: a helykeresés (KIT-02) mindhármuknak talál repülést', () => {
    const ids = findOpenings({ input, result: base, catalog: {}, progressFor: () => undefined, days: 2 }).map((s) => s.studentId)
    expect(ids).toEqual(expect.arrayContaining(['n1', 'n2', 'n3']))
  })

  it.fails('HJ-023: a hét közbeni figyelés jelzése is mindhármukat tartalmazza (halasztott repülésük nincs)', () => {
    const w = watchWithCapacity(input, base, { capacity })
    expect(w.capacity?.students.map((s) => s.studentId).sort()).toEqual(['n1', 'n2', 'n3'])
  })
})

describe('HJ-037: „van még hely” bizonytalan időre, miközben a visszahozást ugyanott elutasítja', () => {
  // Egész héten 16 kt oldalszél: a minimumon belül, de bizonytalan (nem repülhető idejű).
  const weather = weekWeather().map((h) => ({ ...h, windSpeedKt: 16, windDirectionDeg: 131, windGustKt: 18 }))
  const input: PlanInput = {
    snapshot: baseSnapshot({ weather, availabilities: available(['n1', 'n2', 'n3']) }),
    settings: baseSettings(),
    requests: [flight('f2', 'n2')],
    decisions: [{ kind: 'defer', requestId: 'f2' }],
    options: { now: PLANNED_AT },
  }
  const base = plan(input)

  it('kiinduló helyzet: a halasztott repülést bizonytalan idő miatt nem hozza vissza', () => {
    expect(watchWeek(input, base).items).toEqual([])
  })

  it('HJ-037: repülésre csak repülhető idejű helyet kínál (KIT-01), így a jelzés sem szól', () => {
    const w = watchWithCapacity(input, base, { capacity })
    expect(w.capacity).toBeUndefined()
    const list = findOpenings({ input, result: base, catalog: {}, progressFor: () => undefined, days: 2 })
    for (const s of list) for (const o of s.options) if (o.request.kind === 'flight') expect(o.weather).toBe('flyable')
  })
})

describe('HJ-039: kieső gépnél a csapat ugyanabban az időben, másik gépen', () => {
  // A pár (n1, n2) hétfőn 08:00-tól a p1-en repül; a p1 hétfőn egész nap karbantartáson van. A p2
  // aznap szabad, az idő jó: a legkisebb változtatás ugyanaz a kezdés a p2-n (a növendékeknek az
  // időpont nem változik).
  const outage = existing('mx-p1', { type: 'maintenance', resourceId: 'p1', start: at(MON, '00:00'), end: at(MON, '23:59') })
  const input: PlanInput = {
    snapshot: baseSnapshot({ bookings: [pair('fl-x', ['n1', 'n2'], '09:05', '11:15'), outage], weather: weekWeather() }),
    settings: baseSettings(),
    requests: ['n1', 'n2'].map((n, i) => member(`t${i + 1}`, n)),
    decisions: [],
  }
  const items = watchWeek(input, plan(input)).items

  it('előfeltétel: a csapat egy áthelyezési javaslatot kap a kiesés miatt', () => {
    expect(items.map((i) => [i.kind, i.requestId])).toEqual([['move', 't1']])
  })

  it('HJ-039: a javaslat a mostani kezdést tartja, a p2-n', () => {
    const item = items[0]!
    if (item.kind !== 'move') throw new Error('nem áthelyezés')
    expect(item.team?.members.map((m) => [m.to.start, m.to.resourceId])).toEqual([
      [at(MON, '08:00'), 'p2'],
      [at(MON, '08:00'), 'p2'],
    ])
  })
})
