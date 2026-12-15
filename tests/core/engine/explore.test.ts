import { describe, expect, it } from 'vitest'
import { candidateDecisions, compareCandidates, createSlotExplorer, type SlotCandidate } from '../../../src/core/engine'
import { plan } from '../../../src/core/engine/plan'
import type { BookingRequest } from '../../../src/core/model/planning'
import { localParts, toMs } from '../../../src/core/time/zoned'
import { at, baseSettings, baseSnapshot, DAYS, existing, flight, TZ } from '../../fixtures/syntheticWeek'

const candidate = (over: Partial<SlotCandidate>): SlotCandidate => ({
  slot: { start: '2030-03-05T08:00:00Z', end: '2030-03-05T10:15:00Z', resourceId: 'ac-1' },
  date: '2030-03-05',
  minutes: 9 * 60,
  placeId: 'ac-1',
  status: 'warning',
  hardCodes: [],
  obstacles: [],
  severity: 0,
  overrides: [],
  approvals: [],
  acceptedLimits: [],
  score: 50,
  warningLevel: 0,
  ...over,
})

describe('a térkép „Legjobb helyek” sorrendje (HJ-060)', () => {
  it('figyelmeztetéses helyek közül az enyhébb figyelmeztetés jön előbb, a pont csak utána – mint a motornál (H22)', () => {
    const twoWarnings = candidate({ approvals: ['Kettős foglalás: oktató', 'Kettős foglalás: gép'], warningLevel: 4, score: 44 })
    const oneWarning = candidate({ date: '2030-03-07', approvals: ['Kettős foglalás: gép'], warningLevel: 2, score: 31 })
    expect([twoWarnings, oneWarning].sort(compareCandidates)[0]).toBe(oneWarning)
  })

  it('azonos figyelmeztetésnél a magasabb pont jön előbb', () => {
    const low = candidate({ warningLevel: 2, score: 31 })
    const high = candidate({ date: '2030-03-07', warningLevel: 2, score: 44 })
    expect([low, high].sort(compareCandidates)[0]).toBe(high)
  })
})

describe('közös briefing csapat áthelyezése a térképen (KBR-08)', () => {
  // Két növendék egy csapatban, egy-egy 120 perces szimulátorral, közös briefinggel.
  const DUR = { briefing: 60, main: 120, debriefing: 20 }
  const member = (id: string, studentId: string): BookingRequest => ({ id, kind: 'simulator', studentIds: [studentId], taskSelectionMode: 'none', durations: DUR, daylightOnly: false, origin: 'manual', briefingTeamId: 'T1' })
  const requests = [member('a', 'n1'), member('b', 'n2')]
  const snapshot = baseSnapshot()
  const settings = baseSettings()
  const result = plan({ snapshot, settings, requests, decisions: [] })
  const explorer = (id: string) => createSlotExplorer({ snapshot, settings, requests, proposals: result.proposals }, id)!
  const proposal = (id: string) => result.proposals.find((p) => p.requestId === id)!

  it('a csapat mostani helye szabad: a társ és a közös briefing nem számít ütközésnek', () => {
    const p = proposal('a')
    const local = localParts(toMs(p.slot.flightStart!), TZ)
    const c = explorer('a').at(local.date, local.minutes, p.slot.resourceId!)
    expect(c.status).toBe('free')
  })

  it('egy nappal később az egész csapat szabad helye: a társ is vele tolódik', () => {
    const p = proposal('a')
    const local = localParts(toMs(p.slot.flightStart!), TZ)
    const next = DAYS[DAYS.indexOf(local.date) + 1]!
    const c = explorer('a').at(next, local.minutes, p.slot.resourceId!)
    expect(c.status).toBe('free')
    // A vizsgált tag helye: a közös kezdés is vele tolódik (nem a saját briefingje szerinti).
    expect(toMs(c.slot.start) - toMs(p.slot.start)).toBe(toMs(c.slot.flightStart!) - toMs(p.slot.flightStart!))
  })

  it('ahol a társ gépe foglalt, a hely nem szabad', () => {
    const p = proposal('a')
    const q = proposal('b')
    const local = localParts(toMs(p.slot.flightStart!), TZ)
    const next = DAYS[DAYS.indexOf(local.date) + 1]!
    // A társ (azonos gépen) a tolás után ide kerülne: ott egy FlightLogger-foglalás áll.
    const mateStart = toMs(q.slot.flightStart!) + 86_400_000
    const busy = { ...snapshot, bookings: [...snapshot.bookings, existing('x', { resourceId: p.slot.resourceId!, start: new Date(mateStart).toISOString(), end: new Date(mateStart + 60 * 60_000).toISOString() })] }
    const c = createSlotExplorer({ snapshot: busy, settings, requests, proposals: result.proposals }, 'a')!.at(next, local.minutes, p.slot.resourceId!)
    expect(c.status).not.toBe('free')
  })
})

describe('csapat-dilemma: időpont kézzel a térképen (HJ-083, KBR-07)', () => {
  // Négyfős csapat (két pár), amely a rövid munkaidőbe együtt nem fér be: csapat-dilemma.
  const DUR = { briefing: 45, main: 60, debriefing: 30 }
  const member = (id: string, studentId: string): BookingRequest => flight(id, studentId, { lectureId: 'L7', taskSelectionMode: 'manual', durations: DUR, briefingTeamId: 'T' })
  const requests = ['n1', 'n2', 'n3', 'n4'].map((n, i) => member(`t${i + 1}`, n))
  const snapshot = baseSnapshot()
  const s = baseSettings()
  const short = { start: '08:00', end: '12:00' }
  const settings = { ...s, instructor: { ...s.instructor, workWindows: { mon: short, tue: short, wed: short, thu: short, fri: short, sat: null, sun: null } } }
  const result = plan({ snapshot, settings, requests, decisions: [] })
  const dilemma = result.dilemmas.find((d) => d.type === 'team')!
  const explorer = () => createSlotExplorer({ snapshot, settings, requests, proposals: result.proposals }, dilemma.requestIds[0]!, { team: dilemma.requestIds })!
  const WED = DAYS[2]!

  it('előfeltétel: a csapat dilemmába került, a tagjainak nincs helye', () => {
    expect(dilemma.requestIds).toEqual(['t1', 't2', 't3', 't4'])
    expect(result.proposals).toEqual([])
  })

  it('a térkép a csapat közös kezdését mutatja, az egész csapattal', () => {
    const c = explorer().at(WED, 8 * 60, explorer().places[0]!)
    expect([c.date, c.minutes]).toEqual([WED, 8 * 60])
    expect(c.slot.start).toBe(at(WED, '08:00'))
    expect(c.team?.map((m) => m.requestId)).toEqual(['t1', 't2', 't3', 't4'])
    // A csapat nem fér a 08–12 munkaidőbe: csak felülbírálással.
    expect(c.status).toBe('blocked')
    expect(c.hardCodes).toContain('window')
  })

  it('a választott helyre a motor együtt teszi a csapatot', () => {
    const c = explorer().at(WED, 8 * 60, explorer().places[0]!)
    const decisions = candidateDecisions(c, 't1')
    expect(decisions.map((d) => [d.kind, d.requestId, d.kind === 'assign' ? d.team : undefined])).toEqual([
      ['assign', 't1', 'T'],
      ['assign', 't2', 'T'],
      ['assign', 't3', 'T'],
      ['assign', 't4', 'T'],
    ])
    const after = plan({ snapshot, settings, requests, decisions })
    expect(after.dilemmas.filter((d) => d.type === 'team')).toEqual([])
    expect(after.teams[0]).toMatchObject({ state: 'placed', start: at(WED, '08:00') })
    expect(after.proposals.map((p) => p.requestId).sort()).toEqual(['t1', 't2', 't3', 't4'])
  })
})
