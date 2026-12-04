/**
 * Feltárás – E terület: szabályok és bemeneti számítások (limitek, időjárás, haladás, beállítások,
 * időzóna, útvonal). A refaktor 1. fázisának bizonyító tesztjei: minden `it.fails` egy megerősített
 * hibát mutat, és a HELYES viselkedést várja el (javítás után `it`-re váltva zöld lesz). A hibák
 * leírása a `docs/hibajegyzek.md`-ben van (HJ-024 … helyőrző azonosítókkal). Csak szintetikus adat.
 */
import { describe, expect, it } from 'vitest'
import { plan } from '../../src/core/engine/plan'
import { limitMessage } from '../../src/core/limits/labels'
import type { LimitRule } from '../../src/core/model/limits'
import type { Snapshot, WeatherHour } from '../../src/core/model/snapshot'
import { blendForecasts } from '../../src/core/weather/blend'
import { convectiveRisk, hourValues } from '../../src/core/weather/rating'
import { at, baseSettings, baseSnapshot, DAYS, existing, flight, goodHour, INSTRUCTOR } from '../fixtures/syntheticWeek'

// ---------- HJ-024: a modellkeverés az időjárás-kódot átlagolja ----------

describe('HJ-024: zivatarkód a modellkeverésben (blend.ts, H19)', () => {
  const hour = (code: number): WeatherHour => ({ ...goodHour('2026-11-18T12:00:00Z'), capeJPerKg: 0, weatherCode: code })

  it('kontroll: két egyforma zivatarkód zivatar marad', () => {
    const [blended] = blendForecasts([{ model: 'a', hours: [hour(95)] }, { model: 'b', hours: [hour(95)] }], {}, Date.parse('2026-11-17T12:00:00Z'))
    expect(convectiveRisk(hourValues(blended!, [41, 221])).thunder).toBe(true)
  })

  it('HJ-024: ha mindkét modell zivatart jelez (95 és 99), a keverék zivatarveszélye nem veszhet el', () => {
    const [blended] = blendForecasts([{ model: 'a', hours: [hour(95)] }, { model: 'b', hours: [hour(99)] }], {}, Date.parse('2026-11-17T12:00:00Z'))
    // Hibás működésben a súlyozott medián a két kód átlagát adja: 97, ami nem zivatarkód.
    expect(blended!.weatherCode).not.toBe(97)
    expect(convectiveRisk(hourValues(blended!, [41, 221])).thunder).toBe(true)
  })

  it('HJ-024: egyenlő súlynál egyetlen modell zivatarkódja nem dönt, a többségé igen (koncepció: a kód súlyozott medián)', () => {
    const now = Date.parse('2026-11-17T12:00:00Z')
    const two = blendForecasts([{ model: 'a', hours: [hour(0)] }, { model: 'b', hours: [hour(95)] }], {}, now)[0]!
    expect(two.weatherCode).toBe(0)
    expect(convectiveRisk(hourValues(two, [41, 221])).thunder).toBe(false)
    const three = blendForecasts([{ model: 'a', hours: [hour(0)] }, { model: 'b', hours: [hour(95)] }, { model: 'c', hours: [hour(96)] }], {}, now)[0]!
    expect(convectiveRisk(hourValues(three, [41, 221])).thunder).toBe(true)
  })
})

// ---------- közös forgatókönyv: szerda délben újratervezés, csak szerdán dolgozik az oktató ----------

const WED = DAYS[2]!
const NOW = at(WED, '12:00')

function wednesdayOnly(): ReturnType<typeof baseSettings> {
  const s = baseSettings()
  const w = s.instructor.workWindows
  return { ...s, instructor: { ...s.instructor, workWindows: { ...w, mon: null, tue: null, thu: null, fri: null, sat: null, sun: null, wed: { start: '08:00', end: '16:00' } } } }
}

const limitIdsOf = (result: ReturnType<typeof plan>, requestId: string): { readonly placedWithout: boolean; readonly mentions: string[] } => {
  const proposal = result.proposals.find((p) => p.requestId === requestId)
  const proposalLimits = (proposal?.warnings ?? []).filter((w) => w.kind === 'limitExceeded').map((w) => w.ruleId ?? '')
  const dilemmaTexts = result.dilemmas.flatMap((d) => d.options.flatMap((o) => o.cons)).filter((c) => /Limit túllépés/.test(c))
  return { placedWithout: proposal !== undefined && proposalLimits.length === 0, mentions: [...proposalLimits, ...dilemmaTexts] }
}

// ---------- HJ-025: a növendék más oktatóval repült múltbeli ideje elvész ----------

describe('HJ-025: a növendék múltbeli repült ideje a limitekhez (context.ts, LIM-03, LIM-06)', () => {
  // Ma reggel a növendék egy MÁSIK oktatóval 3,5 órát repült (FlightLogger-foglalás, a kulcs gazdája
  // ezt a repülést a trainings felől nem látja). Délutánra 1 óra repülés kellene: 4,5 óra > 4 óra.
  const morning = existing('fl-reggel', {
    start: at(WED, '07:30'),
    end: at(WED, '11:30'),
    flightStart: at(WED, '07:45'),
    flightEnd: at(WED, '11:15'),
    resourceId: 'p1',
    instructorId: 'oktato-2',
    participantIds: ['n1'],
    status: 'COMPLETED',
  })
  const snapshot = (studentFlights: Snapshot['studentFlights']): Snapshot =>
    baseSnapshot({ generatedAt: NOW, bookings: [morning], ...(studentFlights ? { studentFlights } : {}) })
  const request = flight('f1', 'n1', { durations: { briefing: 15, main: 60, debriefing: 15 } })

  it('kontroll: növendéki repülések (trainings) nélkül a foglalásból számol, és a túllépést jelzi', () => {
    const result = plan({ snapshot: snapshot(undefined), settings: wednesdayOnly(), requests: [request], decisions: [] })
    const r = limitIdsOf(result, 'f1')
    expect(r.placedWithout).toBe(false)
    expect(r.mentions.join(' ')).toMatch(/növendék: repült/)
  })

  it('HJ-025: ha a kulcs gazdájának (más) repülései megvannak, a más oktatóval repült reggeli 3,5 óra sem veszhet el', () => {
    // A növendéknek a kulcs gazdájával korábban volt egy repülése: a trainings-lista nem üres.
    const studentFlights = { n1: [{ start: '2026-11-10T09:00:00.000Z', end: '2026-11-10T10:00:00.000Z', simulator: false }] }
    const result = plan({ snapshot: snapshot(studentFlights), settings: wednesdayOnly(), requests: [request], decisions: [] })
    const r = limitIdsOf(result, 'f1')
    // Helyes: a 4 órás napi limit túllépése jóváhagyás nélkül nem kerülhet a tervbe.
    expect(r.placedWithout).toBe(false)
    expect(r.mentions.join(' ')).toMatch(/növendék: repült/)
  })

  it('HJ-025: a kulcs gazdájával repült és elkönyvelt reggeli repülés egyszer számít (a foglalásé kimarad)', () => {
    // Reggel 2 óra az oktatóval: a foglalás és az elkönyvelt repülés is megvan. Délutánra 1,5 óra: 3,5 óra < 4 óra.
    const own = existing('fl-sajat', { start: at(WED, '07:30'), end: at(WED, '10:00'), flightStart: at(WED, '07:45'), flightEnd: at(WED, '09:45'), resourceId: 'p1', instructorId: INSTRUCTOR, participantIds: ['n1'], status: 'COMPLETED' })
    const studentFlights = { n1: [{ start: at(WED, '07:45'), end: at(WED, '09:45'), simulator: false }] }
    const longer = flight('f1', 'n1', { durations: { briefing: 15, main: 90, debriefing: 15 } })
    const result = plan({ snapshot: baseSnapshot({ generatedAt: NOW, bookings: [own], studentFlights }), settings: wednesdayOnly(), requests: [longer], decisions: [] })
    expect(limitIdsOf(result, 'f1')).toEqual({ placedWithout: true, mentions: [] })
  })
})

// ---------- HJ-040: az oktató múltbeli feladatai kétszer számítanak ----------

describe('HJ-040: az oktatói feladatszám a mai, már lerepült feladatokkal (context.ts, LIM-01, LIM-06)', () => {
  const taskRule: LimitRule = {
    id: 'oktato-feladat-nap',
    subject: 'instructor',
    metric: 'taskCount',
    window: { kind: 'calendarDay' },
    limit: 3,
    severity: 'warning',
    warnAtPercent: 80,
    includeSimulator: false,
    source: 'szintetikus próba',
    enabled: true,
  }
  // Ma reggel az oktató két repülést tartott: FlightLogger-foglalás és a hozzá tartozó repülés (block time).
  const pastFlight = (id: string, student: string, from: string, to: string) =>
    existing(id, { start: at(WED, from), end: at(WED, to), flightStart: at(WED, from), flightEnd: at(WED, to), resourceId: 'p2', instructorId: INSTRUCTOR, participantIds: [student], status: 'COMPLETED' })
  const snapshot = baseSnapshot({
    generatedAt: NOW,
    bookings: [pastFlight('fl-1', 'n2', '08:00', '09:00'), pastFlight('fl-2', 'n3', '09:30', '10:30')],
    instructorFlights: [
      { start: at(WED, '08:00'), end: at(WED, '09:00'), simulator: false },
      { start: at(WED, '09:30'), end: at(WED, '10:30'), simulator: false },
    ],
  })

  it('HJ-040: 2 lerepült + 1 tervezett feladat a 3-as napi limiten belül van, nem túllépés', () => {
    const settings = wednesdayOnly()
    const result = plan({ snapshot, settings: { ...settings, limits: { ...settings.limits, rules: [...settings.limits.rules, taskRule] } }, requests: [flight('f1', 'n1')], decisions: [] })
    const r = limitIdsOf(result, 'f1')
    // Hibás működésben a reggeli két feladat a foglalásból ÉS a repülésből is számít: 5 db / 3 db.
    expect(r.mentions.join(' ')).not.toMatch(/feladatok \(órák\) száma/)
    expect(r.placedWithout).toBe(true)
  })
})

// ---------- HJ-041: a túllépés szövege a kerekítés miatt „100 óra / 100 óra” ----------

describe('HJ-041: a limitüzenet kerekítése (labels.ts, H23)', () => {
  const rule28: Pick<LimitRule, 'subject' | 'metric' | 'window'> = { subject: 'instructor', metric: 'flightTime', window: { kind: 'rollingDays', days: 28 } }
  const rest: Pick<LimitRule, 'subject' | 'metric' | 'window'> = { subject: 'instructor', metric: 'restTime', window: { kind: 'betweenDuties' } }

  it('HJ-041: a túllépésnél a kiírt érték nem lehet azonos a limittel', () => {
    // 100 óra 2 perc a 100 órás limit mellett (a múltbeli block time perces pontosságú).
    expect(limitMessage(rule28, 'oktato-repult-28nap', 100 + 2 / 60, 100, 'exceeded')).not.toContain('100 óra / 100 óra')
    // 11 óra 58 perc pihenő a 12 órás minimum mellett.
    expect(limitMessage(rest, 'oktato-piheno', 12 - 2 / 60, 12, 'exceeded')).not.toMatch(/: 12 óra pihenő, legalább 12 óra/)
  })
})

describe('HJ-041: a percre pontos kiírás', () => {
  const rule28: Pick<LimitRule, 'subject' | 'metric' | 'window'> = { subject: 'instructor', metric: 'flightTime', window: { kind: 'rollingDays', days: 28 } }
  const rest: Pick<LimitRule, 'subject' | 'metric' | 'window'> = { subject: 'instructor', metric: 'restTime', window: { kind: 'betweenDuties' } }

  it('kis túllépésnél óra és perc, a túllépés irányába kerekítve', () => {
    expect(limitMessage(rule28, 'x', 100 + 2 / 60, 100, 'exceeded')).toContain(': 100 óra 2 perc / 100 óra')
    expect(limitMessage(rule28, 'x', 100 + 0.5 / 60, 100, 'exceeded')).toContain(': 100 óra 1 perc / 100 óra')
    expect(limitMessage(rest, 'x', 12 - 2 / 60, 12, 'exceeded')).toContain(': 11 óra 58 perc pihenő, legalább 12 óra kell')
  })

  it('ha a tizedóra is mutatja a különbséget, marad a megszokott alak', () => {
    expect(limitMessage(rule28, 'x', 101.5, 100, 'exceeded')).toContain(': 101,5 óra / 100 óra')
    expect(limitMessage(rule28, 'x', 100, 100, 'approach')).toContain(': 100 óra / 100 óra')
  })
})
