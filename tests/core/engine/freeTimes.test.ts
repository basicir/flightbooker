import { describe, expect, it } from 'vitest'
import { createSlotExplorer, explainFreeTimes, type SlotCandidate } from '../../../src/core/engine'
import type { ObstacleCode } from '../../../src/core/engine/context'
import { plan } from '../../../src/core/engine/plan'
import { at, baseSettings, baseSnapshot, DAYS, existing, flight, INSTRUCTOR } from '../../fixtures/syntheticWeek'

/**
 * Miért nem jók az üresnek látszó idők (9.2, HJ-088): a figyelmeztetéses és a „nincs hely” dilemmán az oktató szabad
 * idejébe eső kezdések, okonként és naponként összevonva. Szintetikus adat.
 */
const MON = DAYS[0]!
const TUE = DAYS[1]!

const candidate = (date: string, hour: number, placeId: string, obstacles: readonly ObstacleCode[]): SlotCandidate => ({
  slot: { start: `${date}T00:00:00Z`, end: `${date}T01:00:00Z`, resourceId: placeId },
  date,
  minutes: hour * 60,
  placeId,
  status: obstacles.length === 0 ? 'free' : 'warning',
  hardCodes: [],
  obstacles,
  severity: 0,
  overrides: [],
  approvals: [],
  acceptedLimits: [],
  score: 50,
  warningLevel: 0,
})
const explain = (...candidates: SlotCandidate[]) => explainFreeTimes({ candidates, offGrid: [], stepMinutes: 30 })

describe('az üresnek látszó idők magyarázata (9.2, HJ-088)', () => {
  it('az egymás utáni kezdések egy szakaszban, a leggyakoribb ok elöl', () => {
    const busy = [9, 9.5, 10, 12].map((h) => candidate(MON, h, 'p1', ['aircraftBusy']))
    expect(explain(candidate(TUE, 9, 'p1', ['studentUnavailable']), ...busy)).toEqual([
      { code: 'aircraftBusy', spans: [{ date: MON, fromMinutes: 540, toMinutes: 600 }, { date: MON, fromMinutes: 720, toMinutes: 720 }] },
      { code: 'studentUnavailable', spans: [{ date: TUE, fromMinutes: 540, toMinutes: 540 }] },
    ])
  })

  it('nem üres idő: az oktató foglalt, nem elérhető, munkaidőn kívül van, tiltott időszak vagy elmúlt', () => {
    const codes = ['instructorBusy', 'instructorUnavailable', 'window', 'blocked', 'past'] as const
    expect(explain(...codes.map((code, i) => candidate(MON, 8 + i, 'p1', [code, 'aircraftBusy'])))).toEqual([])
  })

  it('több gépnél a legkevésbé akadályozott számít; ha valamelyikkel tiszta, nincs mit magyarázni', () => {
    expect(explain(candidate(MON, 9, 'p1', ['aircraftBusy', 'reserve']), candidate(MON, 9, 'p2', ['limit'])).map((r) => r.code)).toEqual(['limit'])
    expect(explain(candidate(MON, 9, 'p1', ['aircraftBusy']), candidate(MON, 9, 'p2', ['reserve'])).map((r) => r.code)).toEqual(['aircraftBusy', 'reserve'])
    expect(explain(candidate(MON, 9, 'p1', ['aircraftBusy']), candidate(MON, 9, 'p2', []))).toEqual([])
  })

  it('rácson kívüli kezdés csak akkor számít, ha a félórás rácson nincs szabad idő', () => {
    const offGrid = [candidate(MON, 12 + 5 / 60, 'p1', ['studentBusy'])]
    expect(explainFreeTimes({ candidates: [candidate(MON, 12, 'p1', ['instructorBusy'])], offGrid, stepMinutes: 30 })).toEqual([{ code: 'studentBusy', spans: [{ date: MON, fromMinutes: 725, toMinutes: 725 }] }])
    expect(explainFreeTimes({ candidates: [candidate(MON, 9, 'p1', ['limit'])], offGrid, stepMinutes: 30 }).map((r) => r.code)).toEqual(['limit'])
  })

  it('valódi terven: az oktató délután szabad, de a növendék egyetlen gépe foglalt, sötétedésig', () => {
    const s = baseSettings()
    const settings = {
      ...s,
      instructor: { ...s.instructor, workWindows: { mon: { start: '08:00', end: '18:00' }, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null } },
      students: [{ userId: 'n1', allowedResources: [{ aircraftId: 'p1' }] }],
    }
    const bookings = [
      existing('mb', { type: 'meeting', instructorId: INSTRUCTOR, participantIds: [INSTRUCTOR], start: at(MON, '08:00'), end: at(MON, '12:00') }),
      existing('x', { resourceId: 'p1', instructorId: 'masik', participantIds: ['zz'], start: at(MON, '08:00'), end: at(MON, '17:30'), flightStart: at(MON, '08:00'), flightEnd: at(MON, '17:30') }),
    ]
    const snapshot = baseSnapshot({ bookings })
    const requests = [flight('a', 'n1')]
    const r = plan({ snapshot, settings, requests, decisions: [] })
    expect(r.dilemmas.map((d) => d.type)).toEqual(['warningSlot'])
    const grid = createSlotExplorer({ snapshot, settings, requests, proposals: r.proposals }, 'a')!.grid()
    const reasons = explainFreeTimes(grid)
    // 12:00-kor szabadul az oktató, a briefing 30 perc; 18:00-ig a debriefingnek is be kell férnie.
    expect(reasons[0]).toEqual({ code: 'aircraftBusy', spans: [{ date: MON, fromMinutes: 12 * 60 + 30, toMinutes: 16 * 60 + 30 }] })
    expect(reasons.map((x) => x.code)).toEqual(['aircraftBusy', 'daylight'])
  })
})
