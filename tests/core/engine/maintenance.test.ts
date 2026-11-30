import { describe, expect, it } from 'vitest'
import { createDefaultSettings } from '../../../src/core/config/defaults'
import type { Settings } from '../../../src/core/config/schema'
import { maintenanceLimits, projectMaintenance, type UsageInterval } from '../../../src/core/engine/maintenance'
import { plan, type PlanInput } from '../../../src/core/engine/plan'
import { watchWeek } from '../../../src/core/engine/weekWatch'
import type { ExistingBooking, Proposal, Slot } from '../../../src/core/model/planning'
import { toMs } from '../../../src/core/time/zoned'
import { at, baseSettings, baseSnapshot, DAYS, existing, flight, INSTRUCTOR } from '../../fixtures/syntheticWeek'

/**
 * Túlrepülés, biztonsági puffer és várható karbantartás (SZB-06, ERF-04). A példa a
 * felhasználó leírása: a gépben 8 óra van, a következő 200 órás karbantartás előtt 10 óra
 * túlrepülhető, a puffer 2 óra, a karbantartás 24 óra. A foglalások szerint szerda 12:00-ig
 * 15, 14:00-ig 17, 16:00-ig 19 órát repül, így a karbantartás szerda 12:00-tól esedékes.
 */

const [MON, TUE, WED, THU, FRI] = DAYS as [string, string, string, string, string]
const HOUR = 3_600_000

function withMaintenance(s: Settings): Settings {
  return { ...s, maintenance: { ...s.maintenance, 200: { overflyHours: 10, durationHours: 24 } } }
}

const entry = { date: '2026-11-15', hoursUntilMaintenance: 8, maintenanceType: 200 as const, enteredAt: '2026-11-15T07:00:00.000Z' }

const flightIv = (ref: string, start: string, end: string): UsageInterval => ({ start: toMs(start), end: toMs(end), kind: 'flight', ref })

/** Hétfő 6, kedd 6, szerda 09–12 3 óra (15 óra 12:00-ig), majd 12–14 és 14–16. */
const WEEK: UsageInterval[] = [
  flightIv('mon', at(MON, '08:00'), at(MON, '14:00')),
  flightIv('tue', at(TUE, '08:00'), at(TUE, '14:00')),
  flightIv('wed1', at(WED, '09:00'), at(WED, '12:00')),
  flightIv('wed2', at(WED, '12:00'), at(WED, '14:00')),
  flightIv('wed3', at(WED, '14:00'), at(WED, '16:00')),
]

describe('keret: túlrepülés és puffer (SZB-06)', () => {
  it('a 200 órás karbantartás előtti túlrepüléssel 18 óra a keret, ebből 16 tervezhető', () => {
    const limits = maintenanceLimits(withMaintenance(createDefaultSettings()), entry, 2)
    expect(limits).toMatchObject({ type: 200, overflyHours: 10, limitHours: 18, usableHours: 16, durationHours: 24 })
  })

  it('ismeretlen karbantartás-fajtánál nincs túlrepülés, és a leghosszabb karbantartással számol', () => {
    const s = createDefaultSettings()
    const settings = { ...s, maintenance: { ...s.maintenance, 100: { overflyHours: 5, durationHours: 48 } } }
    const { maintenanceType: _t, ...untyped } = entry
    expect(maintenanceLimits(settings, untyped, 2)).toMatchObject({ type: undefined, overflyHours: 0, limitHours: 8, usableHours: 6, durationHours: 48 })
  })
})

describe('várható karbantartás (SZB-06)', () => {
  const limits = maintenanceLimits(withMaintenance(createDefaultSettings()), entry, 2)
  const now = toMs(at(DAYS[0]!, '00:00')) - 14 * HOUR

  it('a példa szerint szerda 12:00-tól csütörtök 12:00-ig tart, a délutáni repülések rá esnek', () => {
    const p = projectMaintenance(WEEK, limits, now)
    expect(p.window).toEqual({ start: toMs(at(WED, '12:00')), end: toMs(at(THU, '12:00')) })
    expect([...p.blocked].sort()).toEqual(['wed2', 'wed3'])
    expect(p.usedHours).toBe(15)
  })

  it('a karbantartás utáni repülést nem korlátozza (a számláló újraindul)', () => {
    const p = projectMaintenance([...WEEK, flightIv('thu', at(THU, '12:00'), at(THU, '15:00'))], limits, now)
    expect(p.blocked.has('thu')).toBe(false)
  })

  it('a még beleférő repülés nem mozdítja a karbantartást', () => {
    const p = projectMaintenance([...WEEK, flightIv('extra', at(MON, '14:30'), at(MON, '15:30'))], limits, now)
    expect(p.window?.start).toBe(toMs(at(WED, '12:00')))
    expect(p.blocked.has('extra')).toBe(false)
    expect(p.usedHours).toBe(16)
  })

  it('a keretet túllépő korábbi repülés előrébb hozza a karbantartást', () => {
    const p = projectMaintenance([...WEEK, flightIv('extra', at(MON, '14:30'), at(MON, '16:30'))], limits, now)
    expect(p.window?.start).toBe(toMs(at(WED, '09:00')))
    expect([...p.blocked].sort()).toEqual(['wed1', 'wed2', 'wed3'])
  })

  it('a FlightLoggerben rögzített karbantartás a keret elfogyása előtt lezárja a számlálást', () => {
    const scheduled: UsageInterval = { start: toMs(at(TUE, '14:00')), end: toMs(at(WED, '08:00')), kind: 'maintenance', ref: 'mx' }
    const p = projectMaintenance([...WEEK, scheduled], limits, now)
    expect(p.window).toBeUndefined()
    expect(p.blocked.size).toBe(0)
    expect(p.scheduledRef).toBe('mx')
  })

  it('ha a keret már egy múltbeli repülésnél elfogyott, a karbantartás mostantól számít', () => {
    const later = toMs(at(WED, '13:00'))
    const p = projectMaintenance(WEEK, limits, later)
    expect(p.window).toEqual({ start: later, end: later + 24 * HOUR })
  })

  it('ha a keret kitart, nincs várható karbantartás', () => {
    const p = projectMaintenance(WEEK.slice(0, 3), limits, now)
    expect(p.window).toBeUndefined()
    expect(p.usedHours).toBe(15)
  })
})

describe('a motor a várható karbantartásra nem foglal, saját foglalást sem szorít rá (SZB-06, SZB-20)', () => {
  const s = withMaintenance(baseSettings())
  const settings: Settings = {
    ...s,
    aircraftHours: {
      ...s.aircraftHours,
      p1: entry,
      // A másik Piper nem használható: nincs benne óra.
      p2: { ...s.aircraftHours['p2']!, hoursUntilMaintenance: 0 },
    },
  }
  // Az oktató saját foglalásai: ezeket a karbantartás előrébb hozása sem szoríthatja ki (SZB-20).
  const book = (id: string, day: string, from: string, to: string) =>
    existing(id, { resourceId: 'p1', instructorId: INSTRUCTOR, start: at(day, from), end: at(day, to), flightStart: at(day, from), flightEnd: at(day, to) })
  const snapshot = baseSnapshot({
    bookings: [book('b-mon', MON, '08:00', '14:00'), book('b-tue', TUE, '08:00', '14:00'), book('b-wed1', WED, '09:00', '12:00'), book('b-wed2', WED, '12:00', '14:00'), book('b-wed3', WED, '14:00', '16:00')],
  })
  const result = plan({ snapshot, settings, decisions: [], requests: [flight('f1', 'n1'), flight('f2', 'n2'), flight('f3', 'n3')] })
  const flightStart = (p: Proposal): number => toMs(p.slot.flightStart!)
  const flightHours = (p: Proposal): number => (toMs(p.slot.flightEnd!) - flightStart(p)) / HOUR

  it('mindhárom repülés elhelyeződik, a karbantartás idejére egy sem', () => {
    expect(result.proposals.map((p) => p.requestId).sort()).toEqual(['f1', 'f2', 'f3'])
    for (const p of result.proposals) {
      expect(p.slot.resourceId).toBe('p1')
      const start = flightStart(p)
      expect(start >= toMs(at(WED, '12:00')) && start < toMs(at(THU, '12:00')), `${p.requestId}: ${p.slot.flightStart}`).toBe(false)
    }
  })

  it('a karbantartás előtt csak annyit foglal, amennyi a saját meglévő foglalásokat nem szorítja ki', () => {
    const before = result.proposals.filter((p) => flightStart(p) < toMs(at(WED, '12:00')))
    expect(before.reduce((sum, p) => sum + flightHours(p), 0)).toBeLessThanOrEqual(1)
  })

  it('általános figyelmeztetésben jelzi a várható karbantartást és az érintett foglalásokat', () => {
    const w = result.warnings.find((x) => x.kind === 'maintenanceDue' && x.message.startsWith('HA-XPA'))
    expect(w?.message).toContain('11.18. 12:00')
    expect(w?.message).toContain('11.19. 12:00')
    expect(w?.message).toContain('200 órás')
    expect(w?.message).toContain('2 saját foglalásod')
  })

  it('a karbantartásra eső fix időpontnál az erőltetés indoklása megmondja, miért nem lehet', () => {
    const fixed = plan({ snapshot, settings, decisions: [], requests: [flight('fx', 'n1', { timing: { kind: 'fixed', start: at(THU, '09:00') } })] })
    const dilemma = fixed.dilemmas.find((d) => d.type === 'noSlot')!
    expect(dilemma.blockers?.some((b) => b.code === 'reserve')).toBe(true)
    const force = dilemma.options.find((o) => o.id.endsWith(':force'))!
    expect(force.cons.join(' ')).toContain('a gép várható karbantartására esne (11.18. 12:00 – 11.19. 12:00)')
    expect(force.cons.join(' ')).toContain('keret: 8 óra (megadva: 11.15.) + 10 óra túlrepülés (200 órás karbantartás előtt), puffer: 2 óra')
  })
})

/**
 * A felhasználó esete (2026. november 30.): a táblázat szerint a gépben 21 óra van a 25 órás
 * karbantartásig (2 óra túlrepülés, 2 óra puffer, a karbantartás 24 óra). Szerdáig más oktatók
 * 7 órát repülnek rajta, a saját rögzített repülés szerdán 3,5 óra, utána péntekig mások még
 * 9,5 órát, pénteken pedig egy másik oktató 2 órás repülése jön. A saját repüléssel ez már nem
 * fér a keretbe, így a karbantartás péntekre kerülne.
 *
 * A hiba: az indoklás „előtte foglalt és tervezett” összege a karbantartás várható kezdetéig
 * mindent összeadott (7 + 9,5 = 16,5 óra), a saját repülés utániakat is. És a pénteki, más
 * oktatóhoz tartozó foglalás miatt a saját repülés akadályt kapott; ez az önző szabály szerint
 * (SZB-20) nem akadály.
 */
describe('önző gépóra-keret: más foglalása nem akadály (SZB-20)', () => {
  const s = baseSettings()
  const settings: Settings = {
    ...s,
    maintenance: { ...s.maintenance, 25: { overflyHours: 2, durationHours: 24 } },
    aircraftHours: {
      ...s.aircraftHours,
      p1: { date: '2026-11-15', hoursUntilMaintenance: 21, maintenanceType: 25, enteredAt: '2026-11-15T07:00:00.000Z' },
      // A másik Piper nem használható: nincs benne óra.
      p2: { ...s.aircraftHours['p2']!, hoursUntilMaintenance: 0 },
    },
  }
  /** Más oktató foglalása a p1-en (a repülés a foglalás teljes ideje). */
  const other = (id: string, day: string, from: string, to: string, instructorId = 'masik-oktato'): ExistingBooking =>
    existing(id, { resourceId: 'p1', instructorId, participantIds: ['zz'], start: at(day, from), end: at(day, to), flightStart: at(day, from), flightEnd: at(day, to) })
  const othersBefore = [other('m-mon', MON, '08:00', '12:00'), other('m-tue', TUE, '08:00', '11:00')] // 7 óra
  const othersAfter = [other('m-wed', WED, '13:00', '16:00'), other('m-thu1', THU, '08:00', '14:00'), other('m-thu2', THU, '14:30', '15:00')] // 9,5 óra
  /** A saját rögzített repülés szerdán: foglalás 08:00–12:20, repülés 08:20–11:50 (3,5 óra). */
  const ownBooking = existing('sajat', {
    resourceId: 'p1',
    instructorId: INSTRUCTOR,
    participantIds: ['n1'],
    lectureId: 'XC7',
    start: at(WED, '08:00'),
    end: at(WED, '12:20'),
    flightStart: at(WED, '08:20'),
    flightEnd: at(WED, '11:50'),
  })
  const ownSlot: Slot = { start: ownBooking.start, end: ownBooking.end, flightStart: ownBooking.flightStart!, flightEnd: ownBooking.flightEnd!, resourceId: 'p1' }
  const request = flight('xc7', 'n1', { lectureId: 'XC7', durations: { briefing: 20, main: 210, debriefing: 30 } })

  const watch = (crossing: ExistingBooking) => {
    const input: PlanInput = {
      snapshot: baseSnapshot({ bookings: [...othersBefore, ownBooking, ...othersAfter, crossing] }),
      settings,
      requests: [request],
      decisions: [],
      recorded: [{ requestId: 'xc7', slot: ownSlot, at: '2026-11-14T12:00:00.000Z' }],
    }
    const base = plan(input)
    return { base, watch: watchWeek(input, base) }
  }
  const reasonsOf = (w: ReturnType<typeof watchWeek>): string[] =>
    w.items.flatMap((i) => (i.kind === 'move' || i.kind === 'atRisk') && i.requestId === 'xc7' ? [...i.reasons] : [])

  it('a péntekre csúszó karbantartásba eső más foglalás miatt a saját repülés nem kockázatos', () => {
    const { base, watch: w } = watch(other('m-fri', FRI, '09:00', '11:00'))
    expect(base.recordedInFlightLogger.map((b) => b.requestId)).toEqual(['xc7'])
    expect(w.watched.booked).toBe(1)
    expect(reasonsOf(w).filter((r) => r.includes('karbantart'))).toEqual([])
    expect(w.items.filter((i) => i.kind === 'move' || i.kind === 'atRisk')).toEqual([])
  })

  it('az általános figyelmeztetés a más foglalását nem számolja érintettnek', () => {
    const { base } = watch(other('m-fri', FRI, '09:00', '11:00'))
    const due = base.warnings.find((x) => x.kind === 'maintenanceDue' && x.message.startsWith('HA-XPA'))
    expect(due?.message).toContain('11.20. 09:00')
    expect(due?.message).not.toContain('foglalás esik')
  })

  it('a saját foglalás továbbra is számít; az indoklás a repülés előtti és utáni órákat külön mutatja', () => {
    const { watch: w } = watch(other('s-fri', FRI, '09:00', '11:00', INSTRUCTOR))
    const reason = reasonsOf(w).find((r) => r.includes('karbantartása előrébb kerülne'))
    expect(reason).toContain('(11.20. 09:00 – 11.21. 09:00)')
    expect(reason).toContain('1 saját foglalásod vagy tervezett repülésed esne rá')
    expect(reason).toContain('keret: 21 óra (megadva: 11.15.) + 2 óra túlrepülés (25 órás karbantartás előtt), puffer: 2 óra')
    // Korábban itt „előtte foglalt és tervezett: 16,5 óra” állt: a szerda utáni 9,5 óra is.
    expect(reason).toContain('előtte foglalt és tervezett: 7 óra, ez a repülés: 3,5 óra, utána a karbantartásig: 9,5 óra')
  })

  it('a tervezésnél is elfogadja a helyet, ha csak más foglalása esne a karbantartásra', () => {
    const fixed = flight('fx', 'n2', { durations: { briefing: 20, main: 210, debriefing: 30 }, timing: { kind: 'fixed', start: at(WED, '08:00') } })
    const result = plan({ snapshot: baseSnapshot({ bookings: [...othersBefore, ...othersAfter, other('m-fri', FRI, '09:00', '11:00')] }), settings, decisions: [], requests: [fixed] })
    expect(result.dilemmas).toEqual([])
    expect(result.proposals.map((p) => [p.requestId, p.slot.resourceId, p.slot.start])).toEqual([['fx', 'p1', at(WED, '08:00')]])
  })
})
