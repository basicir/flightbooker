/**
 * Hibafeltárás, B terület: a jelölt helyek kiértékelése (`src/core/engine/context.ts`,
 * `scoring.ts`, `maintenance.ts`). A refaktor 1. fázisának bizonyító tesztjei: minden
 * `it.fails` egy megerősített hibát bizonyít, és a HELYES viselkedést várja el (javítás után
 * `it`-re vált). A hibák leírása a `docs/hibajegyzek.md`-ben van (HJ-004, HJ-005 … helyőrzővel).
 * Csak szintetikus adat (`tests/fixtures/syntheticWeek.ts`).
 */
import { describe, expect, it } from 'vitest'
import type { Settings } from '../../src/core/config/schema'
import { PlanningContext, type Times } from '../../src/core/engine/context'
import { maintenanceLimits, projectMaintenance, type UsageInterval } from '../../src/core/engine/maintenance'
import { plan } from '../../src/core/engine/plan'
import type { BookingRequest, Slot } from '../../src/core/model/planning'
import { addDays, localParts, localToMs, toIso, toMs } from '../../src/core/time/zoned'
import { at, baseSettings, baseSnapshot, DAYS, existing, flight, INSTRUCTOR, TZ } from '../fixtures/syntheticWeek'

const [MON, TUE, WED, THU] = DAYS as [string, string, string, string]
const HOUR = 3_600_000
const ENTERED = '2026-11-15T07:00:00.000Z'
const ms = (date: string, hhmm: string): number => toMs(at(date, hhmm))

/** p1 kirepülhető ideje `hours` óra (a puffer az alapértelmezett 2 óra); a növendékek csak p1-et használhatják. */
function settingsWithHours(hours: number, extra: Partial<Settings['aircraftHours'][string]> = {}): Settings {
  const s = baseSettings()
  return {
    ...s,
    aircraftHours: { ...s.aircraftHours, p1: { date: '2026-11-15', hoursUntilMaintenance: hours, enteredAt: ENTERED, ...extra } },
    students: s.students.map((st) => ({ ...st, allowedResources: [{ aircraftId: 'p1' }] })),
  }
}

const placeAt = (ctx: PlanningContext, request: BookingRequest, date: string, hhmm: string, resourceId = 'p1'): Times => {
  const times = ctx.timesAt(request, ms(date, hhmm), resourceId, undefined)
  ctx.occupancy.place({ request, times, standby: false })
  return times
}

// ---------------------------------------------------------------------------------------------
// HJ-004: a hosszú operációs foglalás (a gép kiesése, 7.2) repült időként fogyasztja a keretet
// ---------------------------------------------------------------------------------------------
describe('gépóra-keret és a gép kiesése operációs foglalással (SZB-06, 7.2)', () => {
  // A FlightLogger minden gépfoglalásnál (AircraftBooking) kötelezően ad repülési időt, így a
  // több napos operációs foglalásnál is: a repülési idő a foglalás teljes ideje.
  const outage = existing('op-1', { type: 'operation', resourceId: 'p1', start: at(TUE, '08:00'), end: at(WED, '20:00'), flightStart: at(TUE, '08:00'), flightEnd: at(WED, '20:00') })

  it('kontroll: kiesés nélkül 1 tervezhető óránál a második egyórás repülés kizáró (reserve)', () => {
    const f1 = flight('f1', 'n1')
    const f2 = flight('f2', 'n2')
    const ctx = new PlanningContext(baseSnapshot(), settingsWithHours(3), [f1, f2])
    placeAt(ctx, f1, THU, '09:00')
    const e = ctx.evaluate(f2, ctx.timesAt(f2, ms(THU, '11:30'), 'p1', undefined), 'forced')!
    expect(e.hardCodes).toContain('reserve')
  })

  it('HJ-004: a kiesés után a gép kerete nem indul újra, a második repülés továbbra is kizáró', () => {
    const f1 = flight('f1', 'n1')
    const f2 = flight('f2', 'n2')
    const ctx = new PlanningContext(baseSnapshot({ bookings: [outage] }), settingsWithHours(3), [f1, f2])
    placeAt(ctx, f1, THU, '09:00')
    const e = ctx.evaluate(f2, ctx.timesAt(f2, ms(THU, '11:30'), 'p1', undefined), 'forced')!
    expect(e.hardCodes).toContain('reserve')
  })

  it('HJ-004: repülés nélkül nincs várható karbantartás, a kiesés nem „fogyasztja el” a keretet', () => {
    const ctx = new PlanningContext(baseSnapshot({ bookings: [outage] }), settingsWithHours(30), [])
    expect(ctx.budget.maintenanceOutlook('p1')?.projection.window).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------------------------
// HJ-005: a vállalt figyelmeztetéses (lefoglalt) repülés nem számít a gép keretébe
// ---------------------------------------------------------------------------------------------
describe('lefoglalt (vállalt figyelmeztetéses) repülés és a gép kerete (SZB-06, SZB-20, LIM-02)', () => {
  // p1: 4 óra kirepülhető, 2 óra puffer → 2 óra tervezhető. Három egyórás repülés.
  const settings = settingsWithHours(4)
  const requests = [flight('f1', 'n1'), flight('f2', 'n2'), flight('f3', 'n3')]
  const slot: Slot = { start: at(MON, '09:10'), end: at(MON, '11:15'), flightStart: at(MON, '10:00'), flightEnd: at(MON, '11:00'), resourceId: 'p1' }
  const onP1 = (decisions: Parameters<typeof plan>[0]['decisions']) => {
    const result = plan({ snapshot: baseSnapshot(), settings, requests, decisions })
    const list = result.proposals.filter((p) => !p.standby && p.slot.resourceId === 'p1')
    const usage: UsageInterval[] = list.map((p) => ({ start: toMs(p.slot.flightStart!), end: toMs(p.slot.flightEnd!), kind: 'flight', ref: p.requestId }))
    const projection = projectMaintenance(usage, maintenanceLimits(settings, settings.aircraftHours['p1']!, 2), toMs(baseSnapshot().generatedAt))
    return { list, projection, text: list.map((p) => `${p.requestId} ${p.slot.flightStart} (${p.decidedBy})`).join(', ') }
  }

  it('kontroll: döntés nélkül a motor csak két órát tervez a gépre', () => {
    const r = onP1([])
    expect(r.list).toHaveLength(2)
    expect(r.projection.crossingRef, r.text).toBeUndefined()
  })

  it('HJ-005: a figyelmeztetéssel vállalt repülés mellett sem tesz annyit a gépre, hogy a karbantartás egy tervezett repülésre essen', () => {
    // Az f1-et az oktató hétfő 10:00-ra tette, a figyelmeztetés vállalásával.
    const r = onP1([{ kind: 'assign', requestId: 'f1', slot, acceptWarnings: true }])
    // Egyik tervezett repülés sem lépheti át a keretet (és nem eshet a várható karbantartásra).
    expect(r.projection.crossingRef, r.text).toBeUndefined()
    expect(r.list.flatMap((p) => p.warnings.filter((w) => w.kind === 'hardConstraintOverridden').map((w) => `${p.requestId}: ${w.message}`))).toEqual([])
  })

  it('kontroll: figyelmeztetés vállalása nélküli döntésnél a keret rendben van', () => {
    const r = onP1([{ kind: 'assign', requestId: 'f1', slot, acceptWarnings: false }])
    expect(r.projection.crossingRef, r.text).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------------------------
// HJ-035: a terv stabilitása a foglalás kezdetét (a motorpróbával együtt) hasonlítja
// ---------------------------------------------------------------------------------------------
describe('terv stabilitása újratervezéskor (súlyozási dokumentum, 7.3)', () => {
  // Az előző tervben az f1 kedd 10:00-kor repült p1-en, a nap első repüléseként (20 perc motorpróba).
  const previous: Slot = { start: at(TUE, '09:10'), end: at(TUE, '11:15'), flightStart: at(TUE, '10:00'), flightEnd: at(TUE, '11:00'), resourceId: 'p1' }
  // Azóta egy másik oktató reggel 7-re foglalta a gépet: az f1 már nem a nap első repülése.
  const other = existing('fl-other', { resourceId: 'p1', instructorId: 'oktato-masik', start: at(TUE, '06:30'), end: at(TUE, '07:45'), flightStart: at(TUE, '06:45'), flightEnd: at(TUE, '07:30') })
  const f1 = flight('f1', 'n1')
  const ctx = (): PlanningContext => new PlanningContext(baseSnapshot({ bookings: [other], previousPlan: { f1: previous } }), settingsWithHours(40), [f1])

  it('HJ-035: ugyanaz a repülési idő és gép „változatlan” (1), a 20 perccel korábbi repülés nem az', () => {
    const c = ctx()
    const same = c.evaluate(f1, c.timesAt(f1, ms(TUE, '10:00'), 'p1', undefined), 'forced')!
    const earlier = c.evaluate(f1, c.timesAt(f1, ms(TUE, '09:40'), 'p1', undefined), 'forced')!
    expect({ same: same.subScores.planStability, earlier: earlier.subScores.planStability }).toEqual({ same: 1, earlier: 0.6 })
  })
})

// ---------------------------------------------------------------------------------------------
// HJ-036: a FlightLoggerben rögzített karbantartás utáni repülés tartalék-részpontja
// ---------------------------------------------------------------------------------------------
describe('gépóra-tartalék a rögzített karbantartás után (SZB-06, 7.6)', () => {
  it('HJ-036: a rögzített (50 órás) karbantartás után a számláló újraindul, a tartalék-részpont 1', () => {
    const f1 = flight('f1', 'n1')
    const bookings = [
      // Hétfőn 2 órát repül a gép: ennyi fér a 4 − 2 órás tervezhető keretbe.
      existing('fl-mon', { resourceId: 'p1', instructorId: 'oktato-masik', start: at(MON, '08:00'), end: at(MON, '10:45'), flightStart: at(MON, '08:30'), flightEnd: at(MON, '10:30') }),
      existing('fl-mx', { type: 'maintenance', maintenanceLevel: 50, resourceId: 'p1', start: at(WED, '08:00'), end: at(WED, '16:00') }),
    ]
    const c = new PlanningContext(baseSnapshot({ bookings }), settingsWithHours(4), [f1])
    const e = c.evaluate(f1, c.timesAt(f1, ms(THU, '10:00'), 'p1', undefined), 'forced')!
    expect(e.hardCodes).toEqual([])
    expect(e.subScores.aircraftReserve).toBe(1)
  })

  it('kontroll: a várható (vetített) karbantartás utáni repülés tartalék-részpontja 1', () => {
    const f1 = flight('f1', 'n1')
    // 3 óra tervezhető, kedden 4 óra: a keret kedden elfogy, a karbantartás 24 óra.
    const bookings = [existing('fl-tue', { resourceId: 'p1', instructorId: 'oktato-masik', start: at(TUE, '08:00'), end: at(TUE, '12:30'), flightStart: at(TUE, '08:15'), flightEnd: at(TUE, '12:15') })]
    const c = new PlanningContext(baseSnapshot({ bookings }), settingsWithHours(5), [f1])
    const e = c.evaluate(f1, c.timesAt(f1, ms(THU, '10:00'), 'p1', undefined), 'forced')!
    expect(e.subScores.aircraftReserve).toBe(1)
  })
})

// ---------------------------------------------------------------------------------------------
// HJ-051: éjszakai feladat repülőtér (szürkület) nélkül
// ---------------------------------------------------------------------------------------------
describe('éjszakai feladat ismeretlen szürkülettel (SZB-12, H03)', () => {
  it.fails('HJ-051: repülőtér nélkül az éjszakai feladat sem tervezhető délelőttre (mint a nappali sötétben)', () => {
    const night = flight('f1', 'n1', { daylightOnly: false })
    const settings = { ...settingsWithHours(40), airport: null }
    const c = new PlanningContext(baseSnapshot(), settings, [night])
    const e = c.evaluate(night, c.timesAt(night, ms(TUE, '10:00'), 'p1', undefined), 'forced')!
    expect(e.hardCodes).toContain('night')
  })
})

// ---------------------------------------------------------------------------------------------
// Rendben talált határesetek (zöld tesztek, a feltárás dokumentálására)
// ---------------------------------------------------------------------------------------------
describe('rendben: intervallumhatárok, motorpróba, DST', () => {
  it('az egymást érintő foglalások nem ütköznek (a vég = a következő kezdete), a fordulóidő a gépnél számít', () => {
    const f1 = flight('f1', 'n1')
    const f2 = flight('f2', 'n2')
    const c = new PlanningContext(baseSnapshot(), settingsWithHours(40), [f1, f2])
    const t1 = placeAt(c, f1, TUE, '09:00')
    // f2 foglalása pontosan az f1 végén kezdődik; a repülése a fordulóidő (15 perc) után.
    const anchor = t1.endMs + f2.durations.briefing * 60_000
    const e = c.evaluate(f2, c.timesAt(f2, anchor, 'p1', undefined), 'forced')!
    expect(e.hardCodes).toEqual([])
    expect(e.times.startMs).toBe(t1.endMs)
    // A gépen a fordulóidőn belül induló repülés ütközik.
    const tooEarly = c.evaluate(f2, c.timesAt(f2, t1.flightEndMs + 10 * 60_000, 'p1', undefined), 'forced')!
    expect(tooEarly.hardCodes).toContain('aircraftBusy')
  })

  it('a motorpróba a gép napi első repülésére kerül, és egy korábbi elhelyezés után átkerül', () => {
    const f1 = flight('f1', 'n1')
    const f2 = flight('f2', 'n2')
    const c = new PlanningContext(baseSnapshot(), settingsWithHours(40), [f1, f2])
    placeAt(c, f1, TUE, '13:00')
    expect(c.occupancy.timesOf('f1')!.startMs).toBe(ms(TUE, '12:10'))
    placeAt(c, f2, TUE, '09:00')
    expect(c.occupancy.timesOf('f2')!.startMs).toBe(ms(TUE, '08:10'))
    expect(c.occupancy.timesOf('f1')!.startMs).toBe(ms(TUE, '12:30'))
  })

  it('a keret pontosan a tervezhető határig fér; a negatív keret minden repülést kizár', () => {
    const f1 = flight('f1', 'n1')
    const exact = new PlanningContext(baseSnapshot(), settingsWithHours(3), [f1])
    expect(exact.evaluate(f1, exact.timesAt(f1, ms(TUE, '10:00'), 'p1', undefined), 'forced')!.hardCodes).toEqual([])
    const negative = new PlanningContext(baseSnapshot(), settingsWithHours(-1), [f1])
    expect(negative.evaluate(f1, negative.timesAt(f1, ms(TUE, '10:00'), 'p1', undefined), 'forced')!.hardCodes).toContain('reserve')
  })

  it('a jelöltek gyorsítótára elhelyezés, lefoglalás és kivétel után is ugyanazt adja, mint a friss kiértékelés', () => {
    const [f1, f2, f3] = [flight('f1', 'n1'), flight('f2', 'n2'), flight('f3', 'n1')]
    const c = new PlanningContext(baseSnapshot(), settingsWithHours(3), [f1, f2, f3])
    const compare = (): void => {
      for (const resourceId of ['p1', 'p2']) {
        for (const anchor of c.calendar.anchorsFor(f1).filter((a) => localParts(a, TZ).date <= WED)) {
          const times = c.timesAt(f1, anchor, resourceId, undefined)
          const cached = c.candidates.evaluate(f1, times)
          const fresh = c.evaluate(f1, times, 'normal')
          expect(cached?.weighted.score, `${resourceId} ${toIso(anchor)}`).toBe(fresh?.weighted.score)
          expect(cached?.warnings.length).toBe(fresh?.warnings.length)
        }
      }
    }
    compare()
    placeAt(c, f2, TUE, '09:00')
    compare()
    c.occupancy.reserve({ request: f3, times: c.timesAt(f3, ms(MON, '13:00'), 'p2', undefined), standby: false })
    compare()
    c.occupancy.unplace('f2')
    compare()
  })

  for (const [label, weekStart] of [['március 29.', '2026-03-23'], ['október 25.', '2026-10-19']] as const) {
    it(`DST-hét (${label}): a vasárnapi jelöltek helyi ideje, az ablak és a napi óraszám helyes`, () => {
      const sunday = addDays(weekStart, 6)
      const base = baseSettings()
      const day = { start: '08:00', end: '16:00' }
      const settings: Settings = { ...base, instructor: { ...base.instructor, workWindows: { ...base.instructor.workWindows, sun: day } } }
      const snapshot = baseSnapshot({
        weekStart,
        generatedAt: toIso(localToMs(addDays(weekStart, -1), 10 * 60, TZ)),
        weather: [],
        daylight: Object.fromEntries(Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)).map((d) => [d, { sunrise: toIso(localToMs(d, 6 * 60, TZ)), sunset: toIso(localToMs(d, 17 * 60, TZ)) }])),
        bookings: [existing('leave', { instructorId: INSTRUCTOR, start: toIso(localToMs(sunday, 0, TZ)), end: toIso(localToMs(addDays(sunday, 1), 0, TZ)) })],
      })
      const f1 = flight('f1', 'n1')
      const c = new PlanningContext(snapshot, settings, [f1])
      const sundayAnchors = c.calendar.anchorsFor(f1).filter((a) => localParts(a, TZ).date === sunday)
      expect(localParts(sundayAnchors[0]!, TZ).minutes).toBe(8 * 60 + 30)
      expect(localParts(sundayAnchors.at(-1)!, TZ).minutes).toBe(14 * 60 + 30)
      // Az egész napos foglalás a 23, illetve 25 órás napon pontosan a nap hossza.
      expect(c.occupancy.instructorHoursOn(sunday)).toBe(label.startsWith('március') ? 23 : 25)
      const e = c.evaluate(f1, c.timesAt(f1, localToMs(sunday, 10 * 60, TZ), 'p1', undefined), 'forced')!
      expect(e.hardCodes).not.toContain('window')
      expect((e.times.endMs - e.times.startMs) / HOUR).toBeCloseTo((30 + 20 + 60 + 15) / 60)
    })
  }
})
