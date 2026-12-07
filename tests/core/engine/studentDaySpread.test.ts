import { describe, expect, it } from 'vitest'
import type { Settings } from '../../../src/core/config/schema'
import { plan } from '../../../src/core/engine/plan'
import type { BookingRequest, PlanResult } from '../../../src/core/model/planning'
import { localParts, toMs } from '../../../src/core/time/zoned'
import { at, baseSettings, baseSnapshot, DAYS, existing, flight, TZ, weekWeather } from '../../fixtures/syntheticWeek'

/**
 * Növendék napi elosztása (koncepció 7.3; terv: docs/csapat-elosztas-terv.md): egy növendéknek lehetőleg ne legyen két
 * órája (repülés vagy szimulátor) egy napon. Puha szempont: csak rangsorol, órát nem hagy ki.
 */

const sim = (id: string, studentId: string): BookingRequest => flight(id, studentId, { kind: 'simulator', daylightOnly: false })
const withSpread = (weight: number, base: Settings = baseSettings()): Settings => ({ ...base, weights: { ...base.weights, studentDaySpread: weight } })
// Szerdán és csütörtökön rossz az idő: a szimulátornak ezek a legjobb napok (rossz idő illesztése), a szerda kicsit
// jobb (közelebbi, megbízhatóbb előrejelzés).
const snapshot = baseSnapshot({ weather: weekWeather((d) => d === DAYS[2] || d === DAYS[3]) })
// Csak szerdán rossz az idő: az alapsúly a jó idejű napot is előbbre veszi a dupla napnál (a rossz idő illesztésénél erősebb).
const wedOnly = baseSnapshot({ weather: weekWeather((d) => d === DAYS[2]) })
const dateOf = (r: PlanResult, id: string): string | undefined => {
  const p = r.proposals.find((x) => x.requestId === id && !x.standby)
  return p ? localParts(toMs(p.slot.start), TZ).date : undefined
}

describe('növendék napi elosztása', () => {
  it('az alapsúly 70%', () => {
    expect(baseSettings().weights.studentDaySpread).toBe(70)
  })

  it('súly nélkül a növendék két órája ugyanarra a legjobb napra kerül, súllyal külön napokra', () => {
    const requests = [sim('s1', 'n1'), sim('s2', 'n1')]
    const off = plan({ snapshot, settings: withSpread(0), requests, decisions: [] })
    expect(dateOf(off, 's1')).toBe(DAYS[2])
    expect(dateOf(off, 's2')).toBe(DAYS[2])
    const on = plan({ snapshot, settings: withSpread(70), requests, decisions: [] })
    expect([dateOf(on, 's1'), dateOf(on, 's2')].sort()).toEqual([DAYS[2], DAYS[3]])
  })

  it('alapsúllyal a második óra inkább jó idejű napra kerül, mint rossz idejű dupla napra', () => {
    const r = plan({ snapshot: wedOnly, settings: baseSettings(), requests: [sim('s1', 'n1'), sim('s2', 'n1')], decisions: [] })
    expect(dateOf(r, 's1')).not.toBe(dateOf(r, 's2'))
  })

  it('a FlightLoggerben már lefoglalt aznapi órát is számítja', () => {
    // n1-nek szerdán már van szimulátora egy másik oktatóval.
    const booked = existing('fl-1', { type: 'singleStudent', resourceId: 's1', instructorId: 'masik', participantIds: ['n1'], start: at(DAYS[2]!, '14:00'), end: at(DAYS[2]!, '15:45'), flightStart: at(DAYS[2]!, '14:30'), flightEnd: at(DAYS[2]!, '15:30') })
    const withBooking = { ...snapshot, bookings: [booked] }
    const requests = [sim('s1', 'n1')]
    expect(dateOf(plan({ snapshot: withBooking, settings: withSpread(0), requests, decisions: [] }), 's1')).toBe(DAYS[2])
    expect(dateOf(plan({ snapshot: withBooking, settings: withSpread(70), requests, decisions: [] }), 's1')).toBe(DAYS[3])
  })

  it('ha csak egy nap van, a súly mellett is mindkét óra elfér (nem kizáró)', () => {
    const base = baseSettings()
    const workday = { start: '08:00', end: '16:00' }
    const oneDay: Settings = { ...base, instructor: { ...base.instructor, workWindows: { mon: null, tue: null, wed: workday, thu: null, fri: null, sat: null, sun: null } } }
    const r = plan({ snapshot, settings: withSpread(100, oneDay), requests: [sim('s1', 'n1'), sim('s2', 'n1')], decisions: [] })
    expect(dateOf(r, 's1')).toBe(DAYS[2])
    expect(dateOf(r, 's2')).toBe(DAYS[2])
    expect(r.dilemmas).toEqual([])
  })

  it('más növendék aznapi órája nem számít', () => {
    const requests = [sim('s1', 'n1'), sim('s2', 'n2')]
    const r = plan({ snapshot, settings: withSpread(100), requests, decisions: [] })
    expect(dateOf(r, 's1')).toBe(DAYS[2])
    expect(dateOf(r, 's2')).toBe(DAYS[2])
  })
})
