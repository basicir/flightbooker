import { describe, expect, it } from 'vitest'
import { AUTO_RESOLVABLE, autoResolveDecisions } from '../../src/core/engine/autoResolve'
import { createSlotExplorer } from '../../src/core/engine/explore'
import { plan, type PlanInput } from '../../src/core/engine/plan'
import type { Decision, Proposal } from '../../src/core/model/planning'
import { localParts, toMs } from '../../src/core/time/zoned'
import { randomWorld } from '../fixtures/randomWorld'
import { at, baseSettings, baseSnapshot, DAYS, existing, flight, goodHour, INSTRUCTOR, PLANNED_AT, theory, TZ, weekWeather } from '../fixtures/syntheticWeek'

/**
 * Hibafeltárás, A terület: a foglalási motor fő függvénye (`src/core/engine/plan.ts`) és közvetlen
 * segédei (`autoResolve.ts`, `trial.ts`, `explore.ts`). A refaktor 1. fázisának bizonyító tesztjei:
 * az `it.fails` tesztek a helyes viselkedést várják, és addig buknak, amíg a hiba él. A hibák leírása
 * a `docs/hibajegyzek.md`-ben van (HJ-010, HJ-008 … helyőrző azonosítókkal). Csak szintetikus adat.
 */

const main = (ps: readonly Proposal[]): Proposal[] => ps.filter((p) => !p.standby)
const dateOf = (iso: string): string => localParts(toMs(iso), TZ).date

/** Szerdától bizonytalan idő: mérsékelt oldalszél (a nyers érték 0,3 és 0,7 közé esik). */
const marginalFromWednesday = () => {
  const marginal = (time: string) => ({ ...goodHour(time), windSpeedKt: 14, windDirectionDeg: 131, windGustKt: 16 })
  return weekWeather().map((h) => (localParts(toMs(h.time), TZ).date >= DAYS[2]! ? marginal(h.time) : h))
}

describe('standby és halasztás (SZB-15, TRV-12, H17)', () => {
  const snapshot = baseSnapshot({ weather: marginalFromWednesday() })
  const requests = [flight('f1', 'n1', { timing: { kind: 'fixed', start: at(DAYS[3]!, '09:00') } }), theory('th', ['n1', 'n2'])]
  const first = plan({ snapshot, settings: baseSettings(), requests, decisions: [] })
  const yes = first.dilemmas.find((d) => d.type === 'standby')?.options.find((o) => o.decision.kind === 'standby')?.decision

  it('előfeltétel: van standby-ajánlás', () => {
    expect(yes).toBeDefined()
  })

  it.fails('HJ-010: a standby után halasztott elmélet nem marad standbyként a tervben', () => {
    const r = plan({ snapshot, settings: baseSettings(), requests, decisions: [yes!, { kind: 'defer', requestId: 'th' }] })
    expect(r.deferred).toContain('th')
    // Egy igény pontosan egy helyen: a halasztott elméletnek nem lehet (standby) foglalása a héten.
    expect(r.proposals.filter((p) => p.requestId === 'th')).toEqual([])
  })

  it.fails('HJ-010: a felületi úton is (helyet nem kapott elmélet standbyja, majd „Halasztás”) a halasztott elmélet nem marad a tervben', () => {
    // n2 csak csütörtök 8–12 között szabad, amikor az oktató f1-et repüli: az elméletnek nincs saját
    // helye, a motor mégis ajánl mellé standbyt („az elmélet saját helye is megmarad”).
    const busy = DAYS.slice(0, 5).flatMap((d, i) =>
      i === 3
        ? [existing(`b${i}a`, { start: at(d, '06:00'), end: at(d, '08:00'), participantIds: ['n2'], instructorId: 'masik' }), existing(`b${i}b`, { start: at(d, '12:00'), end: at(d, '20:00'), participantIds: ['n2'], instructorId: 'masik' })]
        : [existing(`b${i}`, { start: at(d, '06:00'), end: at(d, '20:00'), participantIds: ['n2'], instructorId: 'masik' })],
    )
    const snap = { ...snapshot, bookings: busy }
    const r0 = plan({ snapshot: snap, settings: baseSettings(), requests, decisions: [] })
    expect(main(r0.proposals).some((p) => p.requestId === 'th')).toBe(false)
    const offer = r0.dilemmas.find((d) => d.type === 'standby')?.options.find((o) => o.decision.kind === 'standby')?.decision
    expect(offer).toBeDefined()
    // Az oktató elfogadja a standbyt, majd a foglalatlan elméletet a „Halasztás” gombbal halasztja
    // (DraftView: a meglévő döntések után fűzött `defer`).
    const r = plan({ snapshot: snap, settings: baseSettings(), requests, decisions: [offer!, { kind: 'defer', requestId: 'th' }] })
    expect(r.deferred).toContain('th')
    expect(r.proposals.filter((p) => p.requestId === 'th')).toEqual([])
  })

  it.fails('HJ-013: a standby megmarad, miután a párosított repülés a FlightLoggerbe került', () => {
    const r1 = plan({ snapshot, settings: baseSettings(), requests, decisions: [yes!] })
    const f1 = main(r1.proposals).find((p) => p.requestId === 'f1')!
    expect(r1.proposals.some((p) => p.requestId === 'th' && p.standby)).toBe(true)
    // Az oktató rögzíti f1-et, a frissítés le is hozza a foglalást (ugyanott, ugyanazzal a géppel).
    const s = f1.slot
    const booking = existing('bk1', { resourceId: s.resourceId!, instructorId: INSTRUCTOR, participantIds: ['n1'], start: s.start, end: s.end, flightStart: s.flightStart!, flightEnd: s.flightEnd! })
    const r2 = plan({ snapshot: { ...snapshot, bookings: [booking] }, settings: baseSettings(), requests, decisions: [yes!], recorded: [{ requestId: 'f1', slot: s }] })
    expect(r2.recordedInFlightLogger.map((x) => x.requestId)).toEqual(['f1'])
    // Hibásan: „a standby mellé párosított repülés már nincs a terven. A döntés megdőlt.”
    expect(r2.decisionIssues).toEqual([])
    expect(r2.proposals.some((p) => p.requestId === 'th' && p.standby)).toBe(true)
  })

  it('ellenpróba: fordított sorrendben (halasztás, majd standby) a standby nem kerül be', () => {
    const r = plan({ snapshot, settings: baseSettings(), requests, decisions: [{ kind: 'defer', requestId: 'th' }, yes!] })
    expect(r.proposals.filter((p) => p.requestId === 'th')).toEqual([])
  })
})

describe('vállalt figyelmeztetés: visszajátszás és limitek (LIM-02, 7.2, 9.1, TRV-06)', () => {
  // n1 csak hétfő 8–12 között ér rá. Az oktató f1-et hétfő 13:00-ra teszi (p2), a ráérésen kívüli
  // figyelmeztetés vállalásával. A növendéki napi feladatszám-limit 2 (novendek-feladat-nap).
  const monday = DAYS[0]!
  const snapshot = baseSnapshot({ availabilities: { n1: [{ start: at(monday, '08:00'), end: at(monday, '12:00'), unavailable: false }] } })
  const slot = { start: at(monday, '12:30'), flightStart: at(monday, '13:00'), flightEnd: at(monday, '14:00'), end: at(monday, '14:15'), resourceId: 'p2' }
  const accept: Decision = { kind: 'assign', requestId: 'f1', slot, acceptWarnings: true }
  const requests = [flight('f1', 'n1'), flight('f2', 'n1'), flight('f3', 'n1')]
  const r = plan({ snapshot, settings: baseSettings(), requests, decisions: [accept] })
  const warn = r.dilemmas.find((d) => d.id === 'warn:f3')
  const acceptOption = warn?.options.find((o) => o.id === 'warn:f3:accept')

  it('előfeltétel: f3-nak csak figyelmeztetéses helye van, és a vállalás az ajánlás', () => {
    expect(warn?.recommendedOptionId).toBe('warn:f3:accept')
    expect(acceptOption).toBeDefined()
  })

  it.fails('HJ-008: a figyelmeztetéses dilemma ajánlott „vállalom” válasza visszajátszva nem dől meg', () => {
    const r2 = plan({ snapshot, settings: baseSettings(), requests, decisions: [accept, acceptOption!.decision] })
    // Hibásan: „egy korábbi döntés miatt ütközik a tervezett foglalással (oktató). A döntés megdőlt.”,
    // és ugyanez a dilemma újra megjelenik – az oktató nem tudja elfogadni.
    expect(r2.decisionIssues).toEqual([])
    expect(main(r2.proposals).some((p) => p.requestId === 'f3')).toBe(true)
    expect(r2.dilemmas.some((d) => d.id === 'warn:f3')).toBe(false)
  })

  it.fails('HJ-012: a figyelmeztetéses dilemma a vállalt foglalással együtt adódó limit-túllépést is felsorolja', () => {
    // f3 a javasolt hétfői helyen f1 és f2 mellett a növendék 3. feladata lenne aznap (limit: 2),
    // a dilemma mégis csak a ráérésen kívüliséget mondja: a vállalt f1 a limitekben nem számít.
    const sameDay = main(r.proposals).filter((p) => dateOf(p.slot.start) === monday).length
    expect(sameDay).toBe(2)
    expect(dateOf(acceptOption!.decision.kind === 'assign' ? acceptOption!.decision.slot.start : '')).toBe(monday)
    expect(acceptOption!.cons.some((c) => c.includes('feladatok'))).toBe(true)
  })
})

describe('fix időpontok ütközése (9.1, ELS-02)', () => {
  // Két fix időpontú repülés kedden 09:00-kor. f-a gépe (az egyetlen engedélyezett, c1) aznap
  // karbantartáson van, így f-a sehogy sem kerülhet a helyére; f-b a p1-en tisztán repülhetne.
  const tuesday = DAYS[1]!
  const settings = {
    ...baseSettings(),
    students: [{ userId: 'n1', allowedResources: [{ aircraftType: 'CESSNA 152' }] }, { userId: 'n2', allowedResources: [{ aircraftType: 'PIPER P28A' }] }],
  }
  const maintenance = existing('mx', { type: 'maintenance', resourceId: 'c1', start: at(tuesday, '00:00'), end: at(tuesday, '23:59') })
  const requests = [flight('f-a', 'n1', { timing: { kind: 'fixed', start: at(tuesday, '09:00') } }), flight('f-b', 'n2', { timing: { kind: 'fixed', start: at(tuesday, '09:00') } })]
  const r = plan({ snapshot: baseSnapshot({ bookings: [maintenance] }), settings, requests, decisions: [] })

  it('előfeltétel: f-a-nak nincs helye', () => {
    expect(main(r.proposals).some((p) => p.requestId === 'f-a')).toBe(false)
  })

  it.fails('HJ-011: a helyet nem kapó fix igény nem szorítja ki a vele ütköző, elhelyezhető fix igényt', () => {
    expect(main(r.proposals).some((p) => p.requestId === 'f-b')).toBe(true)
  })

  it.fails('HJ-011: a fix ütközés dilemmája nem ajánlja annak megtartását, amelyik nem fér be', () => {
    const d = r.dilemmas.find((x) => x.type === 'fixedConflict')
    if (d) expect(d.recommendedOptionId.endsWith(':b')).toBe(true)
  })
})

describe('fix ütközés: ajánlás és ideiglenes elhelyezés (9.1, 9.3)', () => {
  it.fails('HJ-034: a fix ütközésnél a tervezetben az ajánlott (megtartandó) igény áll, nem a másik', () => {
    // Két fix repülés szerdán 09:00-kor; n2 régóta nem repült, ezért b helye a jobb, az ajánlás b-t tartja.
    const wednesday = DAYS[2]!
    const snapshot = baseSnapshot({ lastFlightAt: { ...baseSnapshot().lastFlightAt, n2: '2026-09-01T10:00:00.000Z' } })
    const requests = [flight('a', 'n1', { timing: { kind: 'fixed', start: at(wednesday, '09:00') } }), flight('b', 'n2', { timing: { kind: 'fixed', start: at(wednesday, '09:00') } })]
    const r = plan({ snapshot, settings: baseSettings(), requests, decisions: [] })
    const d = r.dilemmas.find((x) => x.type === 'fixedConflict')!
    expect(d.recommendedOptionId).toBe('fix:a:b:b')
    // Hibásan: a tervezetben „a” áll a helyén, „b” foglalatlan – az ajánlással ellentétben.
    expect(main(r.proposals).map((p) => p.requestId)).toEqual(['b'])
  })
})

describe('időpont-térkép és a tervbe tett áthelyezés (9.2, 9.7, TRV-16)', () => {
  // f1 FlightLogger-foglalása (bk1, kedd 10:30, p1) áthelyezendőnek jelölt: a motor szerint a régi
  // helye már nem foglal (supersededBookings).
  const tuesday = DAYS[1]!
  const bk1 = existing('bk1', { resourceId: 'p1', instructorId: INSTRUCTOR, participantIds: ['n1'], start: at(tuesday, '10:00'), end: at(tuesday, '11:45'), flightStart: at(tuesday, '10:30'), flightEnd: at(tuesday, '11:30') })
  const snapshot = baseSnapshot({ bookings: [bk1] })
  const requests = [flight('f1', 'n1'), flight('f2', 'n2')]
  const input: PlanInput = { snapshot, settings: baseSettings(), requests, decisions: [], changes: [{ kind: 'move', requestId: 'f1', bookingId: 'bk1' }] }
  const r = plan(input)
  // A felület (DilemmaWizard) a nyers pillanatképpel hívja a térképet.
  const explorer = createSlotExplorer({ snapshot, settings: baseSettings(), requests, proposals: r.proposals, now: PLANNED_AT, booked: r.recordedInFlightLogger }, 'f2')!
  const cell = explorer.at(tuesday, 10 * 60 + 30, 'p1')

  it('előfeltétel: a motor szerint a régi hely szabad (a választott hely tisztán megáll)', () => {
    expect(r.supersededBookings).toEqual(['bk1'])
    const r2 = plan({ ...input, decisions: [{ kind: 'assign', requestId: 'f2', slot: cell.slot, acceptWarnings: false }] })
    expect(r2.decisionIssues).toEqual([])
    expect(main(r2.proposals).find((p) => p.requestId === 'f2')?.slot.flightStart).toBe(cell.slot.flightStart)
  })

  it.fails('HJ-014: a térkép a motorral egyezően szabadnak mutatja az áthelyezendő foglalás régi helyét', () => {
    // Hibásan: „warning”, Kettős foglalás: oktató; gép – a már nem foglaló régi FlightLogger-foglalás miatt.
    expect(cell.approvals).toEqual([])
    expect(cell.status).toBe('free')
  })
})

describe('„a többit döntse el a rendszer” (9.3, H13)', () => {
  // randomWorld(29): f10 versenyét a motor f10-nek ajánlja péntek 13:30-ra (p2). A gépen aznap korábban
  // a motor által tett f4 repül, ezért a helyen nincs motorpróba. Visszajátszva (1. lépés) f4 még nincs
  // a terven, f10 megkapja a motorpróbát, 20 perccel korábban kezdődne, és belecsúszik az oktató
  // 11–13 órás megbeszélésébe: a döntés megdől, a dilemma újra ugyanazzal az ajánlással jön.
  const world = randomWorld(29)
  const input: PlanInput = { ...world, decisions: [] }
  const added = autoResolveDecisions(input)
  const after = plan({ ...input, decisions: added })

  it.fails('HJ-009: a gomb nem ismétli ugyanazt a megdőlő döntést a körkorlátig', () => {
    const f10 = added.filter((d) => d.requestId === 'f10')
    // Hibásan: 25 egyforma döntés (a körkorlát), mind megdől.
    expect(f10.length).toBeLessThanOrEqual(1)
  })

  it.fails('HJ-009: a gomb után nem marad automatikusan eldönthető dilemma és megdőlt döntés', () => {
    expect(after.decisionIssues).toEqual([])
    expect(after.dilemmas.filter((d) => AUTO_RESOLVABLE.has(d.type))).toEqual([])
  })
})
