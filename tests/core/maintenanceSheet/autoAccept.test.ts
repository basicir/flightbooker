import { describe, expect, it } from 'vitest'
import { autoAcceptPlan, withoutAircraft } from '../../../src/core/maintenanceSheet/autoAccept'
import type { SheetReading, SheetRow } from '../../../src/core/maintenanceSheet/read'

/** A beillesztett karbantartási fotó magától menthető része (ERF-04). Szintetikus adat. */

const TODAY = '2026-11-30'
const row = (aircraftId: string | null, hours: number | null, status: SheetRow['status'], extra: Partial<SheetRow> = {}): SheetRow => ({
  registration: aircraftId ?? '?',
  aircraftId,
  callSign: aircraftId,
  current: null,
  next: null,
  remaining: hours,
  hours,
  maintenanceType: null,
  status,
  notes: [],
  ...extra,
})
const reading = (date: string | null, rows: SheetRow[]): SheetReading => ({ date, rows, missingAircraftIds: [], warnings: [] })

describe('a karbantartási fotó magától mentése', () => {
  it('az egyező sorok magától menthetők, az ellenőrizendők átnézésre maradnak; az ismeretlen és olvashatatlan kimarad', () => {
    const plan = autoAcceptPlan(
      reading(TODAY, [row('p1', 12.5, 'ok', { maintenanceType: 50 }), row('p2', 30, 'check'), row(null, 7, 'ok'), row('p3', null, 'unreadable'), row('p4', null, 'empty')]),
      {},
      TODAY,
    )
    expect(plan.accept).toEqual([{ aircraftId: 'p1', hours: 12.5, maintenanceType: 50 }])
    expect(plan.review).toEqual(['p2'])
    expect(plan.date).toBe(TODAY)
    expect(plan.reason).toBeUndefined()
  })

  it('a pár napos táblázat a saját dátumával menthető; a meglévő újabb értéket nem írja felül', () => {
    const plan = autoAcceptPlan(reading('2026-11-28', [row('p1', 10, 'ok'), row('p2', 20, 'ok')]), { p2: { date: '2026-11-29', hoursUntilMaintenance: 19, enteredAt: '2026-11-29T08:00:00.000Z' } }, TODAY)
    expect(plan.accept.map((r) => r.aircraftId)).toEqual(['p1'])
    expect(plan.date).toBe('2026-11-28')
  })

  it('olvashatatlan vagy régi dátumnál semmi nem mentődik magától', () => {
    const unreadable = autoAcceptPlan(reading(null, [row('p1', 10, 'ok')]), {}, TODAY)
    expect(unreadable.accept).toEqual([])
    expect(unreadable.review).toEqual(['p1'])
    expect(unreadable.reason).toContain('nem olvasható')
    const old = autoAcceptPlan(reading('2026-09-01', [row('p1', 10, 'ok')]), {}, TODAY)
    expect(old.accept).toEqual([])
    expect(old.reason).toContain('nem a közelmúlté')
    expect(autoAcceptPlan(reading('2026-12-05', [row('p1', 10, 'ok')]), {}, TODAY).accept).toEqual([])
  })
})

describe('kézi szerkesztés a visszaszámlálás alatt (HJ-046)', () => {
  const plan = autoAcceptPlan(reading('2026-11-28', [row('p1', 10, 'ok'), row('p2', 20, 'ok'), row('c1', 5, 'check')]), {}, TODAY)

  it('a szerkesztett biztos sor átnézendő lesz, a többi biztos sor mentése marad', () => {
    const next = withoutAircraft(plan, 'p1')
    expect(next.accept.map((r) => r.aircraftId)).toEqual(['p2'])
    expect(next.review).toEqual(['c1', 'p1'])
    expect(next.date).toBe(plan.date)
  })

  it('az ellenőrizendő sor szerkesztése nem változtat a terven', () => {
    expect(withoutAircraft(plan, 'c1')).toBe(plan)
  })
})
