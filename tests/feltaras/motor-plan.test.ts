import { describe, expect, it } from 'vitest'
import type { Settings } from '../../src/core/config/schema'
import { DecisionSchema } from '../../src/core/draft/weekPlan'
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
/** Egy limitszabály módosítása (például a napi feladatszám-limit). */
const withRule = (settings: Settings, id: string, change: Partial<Settings['limits']['rules'][number]>): Settings => ({
  ...settings,
  limits: { ...settings.limits, rules: settings.limits.rules.map((r) => (r.id === id ? ({ ...r, ...change } as typeof r) : r)) },
})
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
  // A vállalás csak a ráérésen kívüliséget fogadta el, limitet nem (a felület így adja, HJ-012).
  const accept: Decision = { kind: 'assign', requestId: 'f1', slot, acceptWarnings: true, acceptedLimits: [] }
  const requests = [flight('f1', 'n1'), flight('f2', 'n1'), flight('f3', 'n1')]
  const scenario = (settings: Settings, decisions: readonly Decision[] = [accept]) => {
    const r = plan({ snapshot, settings, requests, decisions })
    const warn = r.dilemmas.find((d) => d.id === 'warn:f3')
    return { settings, r, warn, acceptOption: warn?.options.find((o) => o.id === 'warn:f3:accept') }
  }
  const strict = scenario(baseSettings())
  // 3-as napi feladatlimittel a hétfői harmadik feladat nem lép túl limitet: a visszajátszás hibája (HJ-008)
  // a limitektől függetlenül vizsgálható.
  const roomy = scenario(withRule(baseSettings(), 'novendek-feladat-nap', { limit: 3 }))
  const dayOfOption = (o: typeof strict.acceptOption): string => (o?.decision.kind === 'assign' ? dateOf(o.decision.slot.start) : '')

  it('előfeltétel: f3-nak csak figyelmeztetéses helye van, és a vállalás az ajánlás', () => {
    for (const { warn, acceptOption } of [strict, roomy]) {
      expect(warn?.recommendedOptionId).toBe('warn:f3:accept')
      expect(acceptOption).toBeDefined()
    }
    // A 3-as limitnél a vállalás hétfőre esik, a motor által hétfőre tett f2 után (a motorpróba nélküli hely).
    expect(dayOfOption(roomy.acceptOption)).toBe(monday)
  })

  it('HJ-008: a figyelmeztetéses dilemma ajánlott „vállalom” válasza visszajátszva nem dől meg', () => {
    const r2 = plan({ snapshot, settings: roomy.settings, requests, decisions: [accept, roomy.acceptOption!.decision] })
    // Hibásan: „egy korábbi döntés miatt ütközik a tervezett foglalással (oktató). A döntés megdőlt.”,
    // és ugyanez a dilemma újra megjelenik – az oktató nem tudja elfogadni.
    expect(r2.decisionIssues).toEqual([])
    expect(main(r2.proposals).some((p) => p.requestId === 'f3')).toBe(true)
    expect(r2.dilemmas.some((d) => d.id === 'warn:f3')).toBe(false)
  })

  it('HJ-012: a vállalt foglalás a limitekben is számít: a dilemma nem ajánl hallgatólagosan aznapi 3. feladatot', () => {
    // Hétfőn a vállalt f1 és a motor f2-je mellett az f3 a növendék 3. feladata lenne (limit: 2). Az ajánlott
    // vállalás vagy más napra esik, vagy kimondja a feladatszám-túllépést.
    const { r, acceptOption } = strict
    expect(main(r.proposals).filter((p) => dateOf(p.slot.start) === monday)).toHaveLength(2)
    const day = dayOfOption(acceptOption)
    expect(day).not.toBe('')
    if (day === monday) expect(acceptOption!.cons.some((c) => c.includes('feladatok'))).toBe(true)
    // Visszajátszva sem kerül hétfőre harmadik feladat.
    const r2 = plan({ snapshot, settings: strict.settings, requests, decisions: [accept, acceptOption!.decision] })
    expect(main(r2.proposals).filter((p) => dateOf(p.slot.start) === monday)).toHaveLength(2)
  })

  it('HJ-012: a vállalt limit-túllépés a vállaláskori tervvel együtt értendő, és a döntés a mentésen is átviszi', () => {
    // A 3. feladat hétfőre vállalása (a napi feladatszám-limit túllépésével): a döntés viszi a vállalt szabályt.
    const monday3 = { kind: 'assign' as const, requestId: 'f3', slot: { start: at(monday, '15:00'), flightStart: at(monday, '15:30'), flightEnd: at(monday, '16:30'), end: at(monday, '16:45'), resourceId: 'p1' }, acceptWarnings: true }
    const onMonday = (r: ReturnType<typeof plan>): string[] => main(r.proposals).filter((p) => dateOf(p.slot.start) === monday).map((p) => p.requestId).sort()
    const decision: Decision = { ...monday3, acceptedLimits: ['novendek-feladat-nap'] }
    const covered = plan({ snapshot, settings: strict.settings, requests, decisions: [accept, decision] })
    // A vállaláskori terv (f1, f2, f3 hétfőn) megmarad, a túllépést a vállalt f3 viszi.
    expect(onMonday(covered)).toEqual(['f1', 'f2', 'f3'])
    expect(covered.proposals.find((p) => p.requestId === 'f3')?.warnings.some((w) => w.ruleId === 'novendek-feladat-nap' && w.kind === 'limitExceeded')).toBe(true)
    // Limit vállalása nélkül a motor magától nem tesz hétfőre harmadik feladatot.
    const strictOnly = plan({ snapshot, settings: strict.settings, requests, decisions: [accept, { ...monday3, acceptedLimits: [] }] })
    expect(onMonday(strictOnly)).toEqual(['f1', 'f3'])
    expect(DecisionSchema.parse(decision)).toEqual(decision)
  })

  it('HJ-012: a vállalt limitek nélküli (régebbi) döntés a limitekben a korábbi módon nem számít', () => {
    const { acceptedLimits: _none, ...legacy } = accept as Extract<Decision, { kind: 'assign' }>
    const old = scenario(strict.settings, [legacy])
    expect(dayOfOption(old.acceptOption)).toBe(monday)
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
  it('HJ-034: a fix ütközésnél a tervezetben az ajánlott (megtartandó) igény áll, nem a másik', () => {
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
  // a terven, f10 megkapta a motorpróbát, 20 perccel korábban kezdődött volna, és belecsúszott az oktató
  // 11–13 órás megbeszélésébe: a döntés megdőlt, a dilemma újra ugyanazzal az ajánlással jött (HJ-008).
  const world = randomWorld(29)
  const input: PlanInput = { ...world, decisions: [] }
  const added = autoResolveDecisions(input)
  const after = plan({ ...input, decisions: added })

  it('HJ-009: a gomb nem ismétli ugyanazt a megdőlő döntést a körkorlátig', () => {
    const f10 = added.filter((d) => d.requestId === 'f10')
    // Hibásan: 25 egyforma döntés (a körkorlát), mind megdől.
    expect(f10.length).toBeLessThanOrEqual(1)
  })

  it('HJ-009: a gomb után nem marad automatikusan eldönthető dilemma és megdőlt döntés', () => {
    expect(after.decisionIssues).toEqual([])
    expect(after.dilemmas.filter((d) => AUTO_RESOLVABLE.has(d.type))).toEqual([])
  })

  it('HJ-009: ha az ajánlott döntés más okból dől meg (HJ-055), a gomb egyszer próbálja, és leáll', () => {
    // randomWorld(74): f3 versenyének ajánlott helye visszajátszva a HJ-055 javításáig a gépóra-keret miatt megdőlt. A gomb
    // ugyanazt a döntést nem fűzi újra; a megdőlt döntés egyszer, üzenettel marad (a felület törölheti). Őrteszt.
    const input74: PlanInput = { ...randomWorld(74), decisions: [] }
    const auto = autoResolveDecisions(input74)
    const keys = auto.map((d) => JSON.stringify(d))
    expect(new Set(keys).size).toBe(keys.length)
    expect(auto.filter((d) => d.requestId === 'f3').length).toBeLessThanOrEqual(1)
    expect(plan({ ...input74, decisions: auto }).decisionIssues.length).toBeLessThanOrEqual(1)
  })
})

describe('HJ-008: ha a döntés saját motorpróbája a végleges tervben is megmarad', () => {
  // Hétfőn a p1-en nincs más repülés, ezért a 13:00-s repülés motorpróbája (12:10–12:30) megmarad. Az ideiglenes
  // ellenőrzés után a végleges tervben ütközne: a döntést a terv szigorúan nézi újra, és megdől, ahogy a javítás előtt.
  const monday = DAYS[0]!
  const onP1 = { start: at(monday, '12:30'), flightStart: at(monday, '13:00'), flightEnd: at(monday, '14:00'), end: at(monday, '14:15'), resourceId: 'p1' }
  const requests = [flight('f1', 'n1'), flight('f2', 'n2')]
  const sameSlot = (r: ReturnType<typeof plan>, id: string): boolean => main(r.proposals).some((p) => p.requestId === id && p.slot.flightStart === onP1.flightStart)

  it('tiszta helyre szóló döntés: az oktató FlightLogger-foglalása a motorpróbába esik', () => {
    const busy = existing('bk1', { resourceId: 'p2', instructorId: INSTRUCTOR, participantIds: ['n3'], start: at(monday, '11:00'), end: at(monday, '12:20'), flightStart: at(monday, '11:15'), flightEnd: at(monday, '12:05') })
    const r = plan({ snapshot: baseSnapshot({ bookings: [busy] }), settings: baseSettings(), requests: [flight('f1', 'n1')], decisions: [{ kind: 'assign', requestId: 'f1', slot: onP1, acceptWarnings: false }] })
    expect(r.decisionIssues).toHaveLength(1)
    expect(r.decisionIssues[0]!.message).toContain('A döntés megdőlt, az igény újra sorra kerül')
    expect(sameSlot(r, 'f1')).toBe(false)
  })

  it('vállalt döntés: egy korábbi döntés a motorpróbába esik', () => {
    // f1 a p2-n 11:00-kor repül (12:15-ig foglal), f2 a p1-en 13:00-kor: a mag-ideje (12:30-tól) szabad, a motorpróbája nem.
    const onP2 = { start: at(monday, '10:10'), flightStart: at(monday, '11:00'), flightEnd: at(monday, '12:00'), end: at(monday, '12:15'), resourceId: 'p2' }
    const decisions: Decision[] = [
      { kind: 'assign', requestId: 'f1', slot: onP2, acceptWarnings: false },
      { kind: 'assign', requestId: 'f2', slot: onP1, acceptWarnings: true, acceptedLimits: [] },
    ]
    const r = plan({ snapshot: baseSnapshot(), settings: baseSettings(), requests, decisions })
    expect(r.decisionIssues.map((i) => i.decisionIndex)).toEqual([1])
    expect(r.decisionIssues[0]!.message).toContain('egy korábbi döntés miatt ütközik a tervezett foglalással (oktató)')
    expect(sameSlot(r, 'f2')).toBe(false)
    expect(main(r.proposals).find((p) => p.requestId === 'f1')?.slot.flightStart).toBe(onP2.flightStart)
  })
})

describe('a verseny ajánlott helye visszajátszva (TRV-06, 9.3)', () => {
  /**
   * A terv, amelyben egy (a motor saját tervében tiszta) helyre szóló döntés az egyetlen döntés. A helyek a két világ egykori
   * verseny-dilemmájának ajánlásai; a verseny ugyanannak a növendéknek két igénye között volt, és a HJ-061 óta nem keletkezik,
   * ezért a döntés rögzített (a visszajátszott terv bemenete ugyanaz, mint a javítás előtt).
   */
  const replayAssign = (seed: number, decision: Extract<Decision, { kind: 'assign' }>) => ({
    assigned: decision,
    replayed: plan({ ...randomWorld(seed), decisions: [decision] }),
  })

  it('HJ-008: a tiltott időszak utáni hely sem dől meg a saját motorpróba miatt', () => {
    // randomWorld(61): hétfőn 12:00–13:30 tiltott időszak. f12 versenyének ajánlott helye 13:30-kor kezdődik
    // (14:00-s repülés), motorpróba nélkül, mert a gépen reggel a motor f9-e repül. Visszajátszva f9 még nincs a
    // terven, f12 megkapta a motorpróbát, 13:10-kor kezdődött volna, és a tiltott időszak miatt megdőlt.
    const { assigned, replayed } = replayAssign(61, {
      kind: 'assign',
      requestId: 'f12',
      slot: { start: '2026-11-16T12:30:00.000Z', end: '2026-11-16T14:15:00.000Z', flightStart: '2026-11-16T13:00:00.000Z', flightEnd: '2026-11-16T14:00:00.000Z', resourceId: 'p1' },
      acceptWarnings: false,
    })
    expect(replayed.decisionIssues).toEqual([])
    expect(main(replayed.proposals).find((p) => p.requestId === 'f12')?.slot.flightStart).toBe(assigned!.slot.flightStart)
  })

  it('HJ-055: a gép keretébe csak a motor korábbi repülései után férő hely visszajátszva nem dől meg', () => {
    // randomWorld(74): f3 versenyének ajánlott helye péntek reggel (p2). A motor által szerdára tett f1 után a gép
    // kerete szerda délután elfogy, a várható karbantartás csütörtökre kerül, és pénteken a keret újraindul: a hely
    // tiszta. Visszajátszva (1. lépés) f1 még nincs a terven, így maga f3 lépné át a határt.
    const { replayed } = replayAssign(74, {
      kind: 'assign',
      requestId: 'f3',
      slot: { start: '2026-11-20T07:10:00.000Z', end: '2026-11-20T09:15:00.000Z', flightStart: '2026-11-20T08:00:00.000Z', flightEnd: '2026-11-20T09:00:00.000Z', resourceId: 'p2' },
      acceptWarnings: false,
    })
    // Hibásan: „a választott hely már nem szabad (a gépben 1 óra maradna a karbantartásig …). A döntés megdőlt.”
    expect(replayed.decisionIssues).toEqual([])
  })

  it('HJ-055: ha a végleges terv mellett sem fér a gép keretébe, a döntés megdől, ahogy a javítás előtt', () => {
    // p1-ben 2,5 óra van a karbantartásig (2 óra puffer), és csak p1 használható: az egyórás repülés után 1,5 óra maradna.
    // A keret-ellenőrzés visszajátszáskor ideiglenes, de a végleges terv mellett is sért: a döntést a terv szigorúan nézi újra.
    // Motorpróba nincs, hogy csak a keret döntsön (a HJ-008 újranézése ne fedje el).
    const tuesday = DAYS[1]!
    const base = baseSettings()
    const settings: Settings = {
      ...base,
      resources: { ...base.resources, p1: { kind: 'aircraft', engineRunUpMinutes: 0 } },
      aircraftHours: { ...base.aircraftHours, p1: { date: '2026-11-15', hoursUntilMaintenance: 2.5, enteredAt: '2026-11-15T07:00:00.000Z' } },
      students: base.students.map((st) => ({ ...st, allowedResources: [{ aircraftId: 'p1' }] })),
    }
    const slot = { start: at(tuesday, '09:30'), flightStart: at(tuesday, '10:00'), flightEnd: at(tuesday, '11:00'), end: at(tuesday, '11:15'), resourceId: 'p1' }
    const r = plan({ snapshot: baseSnapshot(), settings, requests: [flight('f1', 'n1')], decisions: [{ kind: 'assign', requestId: 'f1', slot, acceptWarnings: false }] })
    expect(r.decisionIssues).toHaveLength(1)
    expect(r.decisionIssues[0]!.message).toContain('a biztonsági puffer 2 óra')
    expect(r.decisionIssues[0]!.message).toContain('A döntés megdőlt, az igény újra sorra kerül')
    expect(main(r.proposals).some((p) => p.requestId === 'f1' && p.slot.flightStart === slot.flightStart)).toBe(false)
  })
})
