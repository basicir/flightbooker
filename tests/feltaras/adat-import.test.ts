/**
 * Hibafeltárás – F terület: az adat útja a FlightLoggerből a motorig és vissza (frissítés, leképezés,
 * hálózati engedélyezési lista, GraphQL-kliens, importcsomag).
 *
 * Ez a refaktor 1. fázisának bizonyító tesztje: minden `it.fails` egy megerősített (vagy erős gyanújú)
 * hibát mutat, és a helyes viselkedést várja el – javítás után `it`-re váltva zöld lesz. A leletek a
 * `docs/hibajegyzek.md`-ben vannak (HJ-003 …). Csak szintetikus adat, hálózat nélkül.
 */
import { describe, expect, it } from 'vitest'
import { createDefaultSettings } from '../../src/core/config/defaults'
import { linkBookings } from '../../src/core/engine/bookingLink'
import { bookingTimeZoneWarning, refreshLive, type HistoryCache } from '../../src/main/data/refresh'
import { assertRequestAllowed, createAllowedFetch } from '../../src/main/net/allowedFetch'
import { FlightLoggerClient } from '../../src/main/net/flightLogger/client'
import { ViewerQuery } from '../../src/main/net/flightLogger/queries'
import { respond, SYNTHETIC, syntheticNow } from '../fixtures/syntheticFlightLogger'
import { flight } from '../fixtures/syntheticWeek'
import { createWeekPlan } from '../../src/core/draft/weekPlan'
import { awaitingDecision, openImportEntries } from '../../src/core/flImport/importBookings'
import type { PlanResult, Proposal } from '../../src/core/model/planning'

const HOUR = 3_600_000
const NOW = syntheticNow().getTime() // 2026-11-10T12:00:00Z, kedd
const settings = {
  ...createDefaultSettings(),
  airport: {
    icaoCode: 'XXXX',
    latitude: 1,
    longitude: 2,
    timezone: 'Europe/Budapest',
    runways: [{ designator: '04', trueHeadingDeg: 41 }],
    openingHours: createDefaultSettings().instructor.workWindows,
  },
  students: [{ userId: 'u-novendek-1', allowedResources: [] }],
}
const forecast = async () => ({ latitude: 1, longitude: 2, hourly: { time: [] }, daily: { time: [] } })

type Body = { operationName: string; variables: Record<string, unknown> }
const ok = (data: unknown): Response => new Response(JSON.stringify({ data }))

/** Szintetikus egynövendékes foglalás (a FlightLogger válaszának alakjában). */
const mk = (id: string, startMs: number, instructorId: string, studentId: string, updatedMs = NOW - 48 * HOUR) => ({
  __typename: 'SingleStudentBooking',
  id,
  startsAt: new Date(startMs).toISOString(),
  endsAt: new Date(startMs + 2 * HOUR).toISOString(),
  flightStartsAt: new Date(startMs + 0.5 * HOUR).toISOString(),
  flightEndsAt: new Date(startMs + 1.5 * HOUR).toISOString(),
  status: 'OPEN',
  comment: null,
  color: null,
  audit: { updatedAt: new Date(updatedMs).toISOString() },
  aircraft: { id: 'a1', callSign: 'HA-SZA' },
  instructor: { id: instructorId },
  student: { id: studentId },
  plannedLesson: null,
})
type Fake = ReturnType<typeof mk>
/** Ál-FlightLogger: a foglalásokat időablak (átfedés) és változás szerint szűri, a többit a közös szintetikus válasz adja. */
const windowedAnswer = (bookings: readonly Fake[], body: Body): Response => {
  const v = body.variables ?? {}
  if (body.operationName !== 'Bookings') return ok(respond(body.operationName, v))
  const from = Date.parse(v['from'] as string)
  const to = Date.parse(v['to'] as string)
  const since = typeof v['changedAfter'] === 'string' ? Date.parse(v['changedAfter']) : undefined
  const nodes = bookings.filter((b) => Date.parse(b.endsAt) > from && Date.parse(b.startsAt) < to && (since === undefined || Date.parse(b.audit.updatedAt) > since))
  return ok({ bookings: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } })
}
const windowedServer = (bookings: readonly Fake[]) =>
  new FlightLoggerClient({
    apiKey: SYNTHETIC.apiKey,
    fetch: createAllowedFetch(async (_url, init) => windowedAnswer(bookings, JSON.parse(init.body as string) as Body)),
  })

describe('HJ-003: a foglalások letöltésének hibája után a motor „nincs meg a FlightLoggerben”-t lát', () => {
  const server = (failing: string[]) =>
    new FlightLoggerClient({
      apiKey: SYNTHETIC.apiKey,
      fetch: createAllowedFetch(async (_url, init) => {
        const body = JSON.parse(init.body as string) as Body
        if (failing.includes(body.operationName)) return new Response(JSON.stringify({ errors: [{ message: 'szintetikus hiba' }] }))
        return ok(respond(body.operationName, body.variables ?? {}))
      }),
    })
  // A szintetikus b1: u-novendek-1, a1, 2026-11-11 08:00–10:00Z, az oktatóé; az igény már rögzített és párosított.
  const request = flight('r1', 'u-novendek-1')
  const recorded = [
    {
      requestId: 'r1',
      slot: { start: '2026-11-11T08:00:00.000Z', end: '2026-11-11T10:00:00.000Z', flightStart: '2026-11-11T08:30:00.000Z', flightEnd: '2026-11-11T09:30:00.000Z', resourceId: 'a1' },
      at: '2026-11-09T10:00:00.000Z',
      bookingId: 'b1',
    },
  ]

  it('kontroll: sikeres letöltésnél a rögzített foglalás az azonosítója szerint megvan', async () => {
    const bundle = await refreshLive({ client: server([]), fetchForecast: forecast, now: syntheticNow() }, settings, '2026-11-09')
    const result = linkBookings({ snapshot: bundle.snapshot, requests: [request], recorded })
    expect(result.missing).toEqual([])
    expect(result.links.map((l) => l.bookingId)).toEqual(['b1'])
  })

  it('HJ-003: hibás foglaláslekérdezés után a frissítés sikertelen (a hiányos adat nem üres FlightLogger, a régi marad)', async () => {
    await expect(refreshLive({ client: server(['Bookings']), fetchForecast: forecast, now: syntheticNow() }, settings, '2026-11-09')).rejects.toThrow(/^Foglalások: /)
  })

  it('HJ-003: a hét eddig eltelt részének (korábbi foglalások) hibája is meghiúsítja a frissítést', async () => {
    // Kedd 12:00Z: a hétfői, már lezajlott foglalás a „korábbi foglalások” lekérdezésében van, nem a hetiben.
    const monday = mk('b-hetfo', Date.parse('2026-11-09T08:00:00.000Z'), SYNTHETIC.viewerId, 'u-novendek-1')
    const pastFails = new FlightLoggerClient({
      apiKey: SYNTHETIC.apiKey,
      fetch: createAllowedFetch(async (_url, init) => {
        const body = JSON.parse(init.body as string) as Body
        if (body.operationName === 'Bookings' && Date.parse(body.variables['from'] as string) < NOW) return new Response(JSON.stringify({ errors: [{ message: 'szintetikus hiba' }] }))
        return windowedAnswer([monday], body)
      }),
    })
    await expect(refreshLive({ client: pastFails, fetchForecast: forecast, now: syntheticNow() }, settings, '2026-11-09')).rejects.toThrow(/^Korábbi foglalások: /)
    // Kontroll: hiba nélkül a hétfői foglalás bekerül.
    const bundle = await refreshLive({ client: windowedServer([monday]), fetchForecast: forecast, now: syntheticNow() }, settings, '2026-11-09')
    expect(bundle.snapshot.bookings.map((b) => b.id)).toContain('b-hetfo')
  })
})

describe('HJ-026: a korábbi foglalások gyorsítótára nem tudja, kikre szűrt', () => {
  // A hét hétfője 06:00Z: az újonnan hozzárendelt növendék repülése egy másik oktatóval (pihenő- és szolgálati idő).
  const pastOfNewStudent = mk('b-past-2', NOW - 30 * HOUR, SYNTHETIC.otherInstructorId, 'u-novendek-2')
  const both = { ...settings, students: [...settings.students, { userId: 'u-novendek-2', allowedResources: [] }] }
  const store = () => {
    const s: { value?: HistoryCache; load: () => Promise<HistoryCache | undefined>; save: (c: HistoryCache) => Promise<void> } = {
      load: async () => s.value,
      save: async (c) => void (s.value = c),
    }
    return s
  }

  it('kontroll: gyorsítótár nélkül az új növendék korábbi foglalása bekerül', async () => {
    const bundle = await refreshLive({ client: windowedServer([pastOfNewStudent]), fetchForecast: forecast, now: new Date(NOW), historyCache: store() }, both, '2026-11-09')
    expect(bundle.snapshot.bookings.map((b) => b.id)).toContain('b-past-2')
  })

  it('HJ-026: új növendék hozzárendelése után a korábbi (változatlan) foglalása is bekerül a limitekhez', async () => {
    const historyCache = store()
    await refreshLive({ client: windowedServer([pastOfNewStudent]), fetchForecast: forecast, now: new Date(NOW), historyCache }, settings, '2026-11-09')
    const second = await refreshLive({ client: windowedServer([pastOfNewStudent]), fetchForecast: forecast, now: new Date(NOW + 60_000), historyCache }, both, '2026-11-09')
    expect(second.snapshot.bookings.map((b) => b.id)).toContain('b-past-2')
  })
})

describe('HJ-027: a lapozás ismétlődő elemét a heti foglaláslista nem szűri ki', () => {
  it('HJ-027: ugyanaz a foglalás két lapon (eltolódó lapozás) csak egyszer kerül a pillanatképbe', async () => {
    const weekMs = Date.parse('2026-11-16T07:00:00Z')
    const [x1, x2, x3] = [mk('x1', weekMs, SYNTHETIC.viewerId, 'u-novendek-1'), mk('x2', weekMs + 3 * HOUR, SYNTHETIC.viewerId, 'u-novendek-1'), mk('x3', weekMs + 6 * HOUR, SYNTHETIC.viewerId, 'u-novendek-1')]
    const client = new FlightLoggerClient({
      apiKey: SYNTHETIC.apiKey,
      fetch: createAllowedFetch(async (_url, init) => {
        const body = JSON.parse(init.body as string) as Body
        const v = body.variables ?? {}
        if (body.operationName !== 'Bookings') return ok(respond(body.operationName, v))
        // A visszatekintés ablakában (a hét előtt) nincs foglalás.
        if (Date.parse(v['to'] as string) <= weekMs) return ok({ bookings: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } })
        // Lapozás közben egy foglalás a lista elejére került: az eltolás miatt x2 a 2. lapon is ott van.
        return v['after'] === null || v['after'] === undefined
          ? ok({ bookings: { pageInfo: { hasNextPage: true, endCursor: 'c2' }, nodes: [x1, x2] } })
          : ok({ bookings: { pageInfo: { hasNextPage: false, endCursor: 'c4' }, nodes: [x2, x3] } })
      }),
    })
    const bundle = await refreshLive({ client, fetchForecast: forecast, now: new Date(NOW) }, settings, '2026-11-16')
    const ids = bundle.snapshot.bookings.map((b) => b.id)
    expect(ids).toEqual([...new Set(ids)])
  })
})

describe('HJ-042: 429 után a már futó kérések egyszerre próbálkoznak újra', () => {
  it('HJ-042: az első 429 után egyszerre legfeljebb egy kérés megy (ahogy a kliens leírása ígéri)', async () => {
    let calls = 0
    let inFlight = 0
    let limited = false
    let maxAfter429 = 0
    const fetch = createAllowedFetch(async () => {
      calls++
      const first = calls <= 3
      inFlight++
      if (limited) maxAfter429 = Math.max(maxAfter429, inFlight)
      await new Promise((r) => setTimeout(r, 5))
      inFlight--
      if (first) {
        limited = true
        return new Response('', { status: 429, headers: { 'Retry-After': '1' } })
      }
      return ok({ user: { id: 'u-x', bookingTimeZone: null, flightTimeZone: null, theoryTimeZone: null } })
    })
    const client = new FlightLoggerClient({ apiKey: SYNTHETIC.apiKey, fetch, sleep: async () => undefined })
    await Promise.all([1, 2, 3].map(() => client.query(ViewerQuery, {})))
    expect(maxAfter429).toBe(1)
  })
})

describe('HJ-028: a FlightLogger foglalási időzónáját a program nem veti össze a sajátjával', () => {
  it('HJ-028: ha a kulcs tulajdonosának foglalási időzónája más, mint a repülőtéré, a frissítés jelez', async () => {
    const client = new FlightLoggerClient({
      apiKey: SYNTHETIC.apiKey,
      fetch: createAllowedFetch(async (_url, init) => {
        const body = JSON.parse(init.body as string) as Body
        if (body.operationName === 'Viewer') return ok({ user: { id: SYNTHETIC.viewerId, bookingTimeZone: 'UTC', flightTimeZone: 'UTC', theoryTimeZone: null } })
        return ok(respond(body.operationName, body.variables ?? {}))
      }),
    })
    const bundle = await refreshLive({ client, fetchForecast: forecast, now: syntheticNow() }, settings, '2026-11-16')
    // Az importcsomag (és a szkript) Europe/Budapest szerinti időt ír a FlightLogger UTC-s ablakába.
    expect(bundle.errors.some((e) => /időzón/i.test(e))).toBe(true)
  })

  it('azonos, ugyanúgy eltolt vagy fel nem ismert időzónánál nincs jelzés', () => {
    const from = Date.parse('2026-03-23T00:00:00Z')
    const to = Date.parse('2026-03-30T00:00:00Z')
    expect(bookingTimeZoneWarning('Europe/Budapest', 'Europe/Budapest', from, to)).toBeUndefined()
    expect(bookingTimeZoneWarning(null, 'Europe/Budapest', from, to)).toBeUndefined()
    // Városnév (Rails-stílus), és egy másik, ugyanúgy eltolt zóna (a nyári időszámítás kezdetét is átfogó héten).
    expect(bookingTimeZoneWarning('Budapest', 'Europe/Budapest', from, to)).toBeUndefined()
    expect(bookingTimeZoneWarning('Europe/Vienna', 'Europe/Budapest', from, to)).toBeUndefined()
    expect(bookingTimeZoneWarning('Közép-európai idő', 'Europe/Budapest', from, to)).toBeUndefined()
    // Eltérő zóna: London egy órával korábban jár.
    expect(bookingTimeZoneWarning('Europe/London', 'Europe/Budapest', from, to)).toMatch(/Europe\/London.*Europe\/Budapest/)
  })
})

describe('HJ-052: az Open-Meteo felé az engedélyezési lista bármilyen lekérdezési paramétert átenged', () => {
  it('kontroll: a METAR-kérésnél a nem engedett paraméter megáll', () => {
    expect(() => assertRequestAllowed('https://aviationweather.gov/api/data/metar?ids=XXXX&note=x', { method: 'GET' })).toThrow()
  })

  it.fails('HJ-052: az Open-Meteo-kérés csak koordinátát, időablakot, modellt és változóneveket vihet', () => {
    expect(() => assertRequestAllowed('https://api.open-meteo.com/v1/forecast?latitude=1&longitude=2&note=Kitalalt%20Kornelia', { method: 'GET' })).toThrow()
  })
})

describe('HJ-070: a nyitott dilemma igényei nem kerülnek az importba (FLI-19)', () => {
  // A verseny ajánlott nyertese ideiglenesen (dilemmaId-vel) a helyén van, a vesztes a következő legjobb helyén; amíg a
  // dilemma nyitott, mindkettő helye változhat (a felhasználó döntése, 2026-12-05: az import kihagyja őket).
  const slot = (h: number) => ({
    start: `2026-11-17T${String(h).padStart(2, '0')}:00:00.000Z`,
    end: `2026-11-17T${String(h + 1).padStart(2, '0')}:45:00.000Z`,
    flightStart: `2026-11-17T${String(h).padStart(2, '0')}:30:00.000Z`,
    flightEnd: `2026-11-17T${String(h + 1).padStart(2, '0')}:30:00.000Z`,
    resourceId: 'p1',
  })
  const base = (requestId: string, h: number, extra: Partial<Proposal> = {}): Proposal => ({ requestId, slot: slot(h), score: 80, factors: [], warnings: [], standby: false, decidedBy: 'engine', assumptions: [], ...extra })
  const plan = { ...createWeekPlan('2026-11-16', '2026-11-15T10:00:00.000Z'), requests: [flight('f1', 'n1'), flight('f2', 'n2'), flight('f3', 'n3')] }
  const competition = { id: 'verseny:f1:f2:0', type: 'competition', requestIds: ['f1', 'f2'] } as unknown as PlanResult['dilemmas'][number]
  const ids = (entries: ReturnType<typeof openImportEntries>) => entries.map((e) => (e.kind === 'single' ? e.request.id : e.kind))

  it('a dilemmára váró (ideiglenes) javaslat nem kerül a „Mind a FlightLoggerbe” csomagba', () => {
    expect(openImportEntries({ proposals: [base('f1', 7, { dilemmaId: competition.id })], teams: [] }, plan)).toHaveLength(0)
  })

  it('a verseny vesztese sem, a dilemmán kívüli igény igen', () => {
    const proposals = [base('f1', 7, { dilemmaId: competition.id }), base('f2', 9), base('f3', 11)]
    expect(ids(openImportEntries({ proposals, teams: [], dilemmas: [competition] }, plan))).toEqual(['f3'])
    expect([...awaitingDecision({ proposals, teams: [], dilemmas: [competition] })].sort()).toEqual(['f1', 'f2'])
  })

  it('a közös briefing csapatból egy tag dilemmája az egész csapatot visszatartja (KBR-08: együtt mozog)', () => {
    const team = { teamId: 't1', requestIds: ['f2', 'f3'], state: 'placed', units: [{ requestIds: ['f2'], bookingType: 'singleStudent', flightStart: slot(9).flightStart, flightEnd: slot(9).flightEnd }, { requestIds: ['f3'], bookingType: 'singleStudent', flightStart: slot(11).flightStart, flightEnd: slot(11).flightEnd }] } as unknown as PlanResult['teams'][number]
    const proposals = [base('f1', 7, { dilemmaId: competition.id }), base('f2', 9), base('f3', 11)]
    expect(openImportEntries({ proposals, teams: [team], dilemmas: [competition] }, plan)).toHaveLength(0)
  })

  it('a standby elmélet (SZB-15, HJ-072) rendes tétel: a párosított repüléssel együtt kerül a csomagba', () => {
    const withTheory = { ...plan, requests: [...plan.requests, { ...flight('e1', 'n1'), kind: 'theory' as const }] }
    const proposals = [base('f3', 11), base('e1', 11, { standby: true, pairedRequestId: 'f3', comment: 'STANDBY – rossz idő esetén elmélet' })]
    expect(ids(openImportEntries({ proposals, teams: [], dilemmas: [] }, withTheory))).toEqual(['f3', 'e1'])
  })
})
