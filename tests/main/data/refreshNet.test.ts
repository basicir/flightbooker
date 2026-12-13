import { describe, expect, it } from 'vitest'
import { createDefaultSettings } from '../../../src/core/config/defaults'
import type { Settings } from '../../../src/core/config/schema'
import type { DataBundle } from '../../../src/core/model/dataBundle'
import { syllabusId, type Syllabus } from '../../../src/core/progress/syllabus'
import type { SkillSource } from '../../../src/main/data/blendedWeather'
import type { SkillState } from '../../../src/main/data/modelSkill'
import { refreshLive, type HistoryCache, type LectureCatalogCache, type RefreshDeps, type RefreshSession } from '../../../src/main/data/refresh'
import { createAllowedFetch } from '../../../src/main/net/allowedFetch'
import { FlightLoggerClient } from '../../../src/main/net/flightLogger/client'
import type { ForecastRequest, ForecastResponse } from '../../../src/main/net/openMeteo'
import { batchSlots, respond, respondBatch, SYNTHETIC, syntheticForecast, syntheticNow } from '../../fixtures/syntheticFlightLogger'
import { digest } from '../../golden/canonical'

/**
 * A frissítés hálója (refaktor-terv 6.0): a `refreshLive` forgatókönyvei a szintetikus szerverrel, szöveges
 * pillanatképpel. A pillanatkép a kéréseket (rendezve), a részek indítási sorrendjét, a hibákat, a csomag részeit
 * (darabszám és lenyomat, a beszúrási sorrenddel együtt) és a mentett gyorsítótárakat rögzíti. „Refaktor:” commitban
 * nem változhat; frissíteni csak „Viselkedés:” commitban szabad (`npx vitest run tests/main/data/refreshNet.test.ts -u`),
 * minden eltérést megindokolva.
 *
 * Az időjárás-modellek emlékezete (`blendedWeather`) modulszintű: a modellhibás forgatókönyvek ezért saját
 * koordinátát kapnak, hogy az eredményük ne függjön a futási sorrendtől.
 *
 * A 6.6 próbája után bővítve: a gyorsítótárak frissességi határai (3 órás, 3 és 10 napos gyorsítótár), az előrejelzés
 * felső korlátja, az egyéves ablakból kicsúszó repülés és a már nem hozzárendelt növendék haladása is forgatókönyvet kapott.
 */

const base = createDefaultSettings()
const SETTINGS: Settings = {
  ...base,
  airport: { icaoCode: 'XXXX', latitude: 1, longitude: 2, timezone: 'Europe/Budapest', runways: [{ designator: '04', trueHeadingDeg: 41 }], openingHours: base.instructor.workWindows },
  students: [{ userId: 'u-novendek-1', allowedResources: [] }],
}
const WEEK = '2026-11-16'
const MINUTE = 60_000
const HOUR = 3_600_000
const DAY = 86_400_000
const placeAt = (latitude: number): Settings => ({ ...SETTINGS, airport: { ...SETTINGS.airport!, latitude } })
const later = (ms: number): string => new Date(syntheticNow().getTime() + ms).toISOString()

type Vars = Record<string, unknown>

interface Run {
  readonly now?: string
  readonly week?: string
  readonly scope?: 'full' | 'directory'
  readonly settings?: Settings
  /** Ezekre a kérésekre a szerver GraphQL-hibával válaszol (szövegnél ezzel az üzenettel). */
  readonly fail?: (op: string, variables: Vars) => boolean | string
  /** A bejelentkezett felhasználó (Viewer) módosítása. */
  readonly viewer?: (user: Record<string, unknown>) => unknown
  /** A szerver adatának módosítása a szűrés előtt (például kettős szerepű felhasználó vagy közben módosult elem). */
  readonly transform?: (op: string, variables: Vars, data: Record<string, unknown>) => Record<string, unknown>
  readonly forecast?: (request: ForecastRequest) => Promise<ForecastResponse>
  readonly skill?: SkillSource
  readonly syllabi?: RefreshDeps['syllabi']
}

interface MemoryStore<T> {
  value: T | undefined
  saves: number
  load(): Promise<T | undefined>
  save(value: T): Promise<void>
}

function memoryStore<T>(fail: { readonly load?: boolean; readonly save?: boolean } = {}): MemoryStore<T> {
  const store: MemoryStore<T> = {
    value: undefined,
    saves: 0,
    load: async () => {
      if (fail.load) throw new Error('szintetikus olvasási hiba')
      return store.value
    },
    save: async (value) => {
      if (fail.save) throw new Error('szintetikus írási hiba')
      store.saves++
      store.value = value
    },
  }
  return store
}

interface Caches {
  readonly catalog: MemoryStore<LectureCatalogCache>
  readonly history: MemoryStore<HistoryCache>
  readonly users: RefreshSession
}

const caches = (fail: { readonly load?: boolean; readonly save?: boolean } = {}): Caches => ({ catalog: memoryStore(fail), history: memoryStore(fail), users: {} })

const defaultForecast = async (request: ForecastRequest): Promise<ForecastResponse> => syntheticForecast(request.model) as unknown as ForecastResponse

type Node = Record<string, unknown>
const LISTS: Readonly<Record<string, string>> = { Bookings: 'bookings', Flights: 'flights', Trainings: 'trainings', TrainingLectures: 'trainings', UsersByRole: 'users' }

/**
 * A szintetikus szerver válasza a valódi szűrőkkel: időablak (`from`/`to`; a foglalásoknál `overlap` esetén elég az
 * átfedés, egyébként a teljes elemnek az ablakba kell esnie) és változás szerinti lekérdezés (`changedAfter`: csak az
 * azóta módosult elem, `audit.updatedAt` szerint; audit nélkül nem módosult).
 */
function serve(op: string, v: Vars, transform?: Run['transform']): Record<string, unknown> {
  const batch = respondBatch(op, v, (single, vars) => serve(single, vars, transform))
  if (batch) return batch as Record<string, unknown>
  const raw = respond(op, v) as Record<string, unknown>
  const data = transform ? transform(op, v, raw) : raw
  if (op === 'StudentProgramTrainings') {
    // A program alatti feladatok a gyökér-lekérdezéssel azonos változásszűrővel.
    const user = data['user'] as { userPrograms: { nodes: Array<Node & { trainings: { nodes: Node[] } }> } }
    const since = typeof v['changedAfter'] === 'string' ? Date.parse(v['changedAfter']) : -Infinity
    const keep = (n: Node): boolean => since === -Infinity || Date.parse(String((n['audit'] as Node | null)?.['updatedAt'] ?? '')) > since
    const nodes = user.userPrograms.nodes.map((p) => ({ ...p, trainings: { ...p.trainings, nodes: p.trainings.nodes.filter(keep) } }))
    return { user: { ...user, userPrograms: { ...user.userPrograms, nodes } } }
  }
  const field = LISTS[op]
  const list = field ? (data[field] as { nodes: Node[] } | undefined) : undefined
  if (!field || !list) return data
  const from = typeof v['from'] === 'string' ? Date.parse(v['from']) : -Infinity
  const to = typeof v['to'] === 'string' ? Date.parse(v['to']) : Infinity
  const changedAfter = typeof v['changedAfter'] === 'string' ? Date.parse(v['changedAfter']) : undefined
  const span = (n: Node): readonly [number, number] | undefined => {
    if (op === 'Bookings') return [Date.parse(String(n['startsAt'])), Date.parse(String(n['endsAt']))]
    if (op === 'Flights') return [Date.parse(String(n['offBlock'])), Date.parse(String(n['onBlock']))]
    const flight = (n['flights'] as Node[] | undefined)?.[0]
    return flight ? [Date.parse(String(flight['offBlock'])), Date.parse(String(flight['onBlock']))] : undefined
  }
  const inWindow = (n: Node): boolean => {
    const s = span(n)
    if (!s) return true
    return op === 'Bookings' && v['overlap'] ? s[0] < to && s[1] > from : s[0] >= from && s[1] <= to
  }
  const changed = (n: Node): boolean => changedAfter === undefined || Date.parse(String((n['audit'] as Node | null)?.['updatedAt'] ?? '')) > changedAfter
  return { ...data, [field]: { ...list, nodes: list.nodes.filter((n) => inWindow(n) && changed(n)) } }
}

/** Kulcssorrendtől független szöveg a kérés változóihoz (a kérés sorrendje a párhuzamosság miatt nem számít). */
const sortedJson = (value: unknown): string =>
  JSON.stringify(value, (_k, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Vars).sort(([a], [b]) => a.localeCompare(b))) : v))

/** Lenyomat a beszúrási sorrenddel együtt: a kulcsok sorrendje is a viselkedés része (a motor bejárja őket). */
const hash = (value: unknown): string => digest(JSON.stringify(value) ?? 'undefined')
const count = (value: unknown): number => (Array.isArray(value) ? value.length : value && typeof value === 'object' ? Object.keys(value).length : 0)
const section = (name: string, value: unknown, detail = ''): string => `  ${name}: ${count(value)} #${hash(value)}${detail}`

function describeBundle(b: DataBundle): string[] {
  const s = b.snapshot
  return [
    `csomag: ${b.source}, letöltve ${b.fetchedAt}`,
    `  pillanatkép: hét ${s.weekStart}, időzóna ${s.timezone}, oktató ${s.instructorId}, készült ${s.generatedAt}`,
    section('gépek', s.fleet, ` (${s.fleet.map((a) => a.id).join(', ')})`),
    section('termek', s.classroomIds),
    section('foglalások', s.bookings, ` (${s.bookings.map((x) => x.id).join(', ')})`),
    section('ráérések', s.availabilities, ` (${Object.keys(s.availabilities).join(', ')})`),
    section('utolsó repülés', s.lastFlightAt),
    section('oktatói repülések', s.instructorFlights),
    section('növendéki repülések', s.studentFlights),
    section('időjárás', s.weather),
    section('időjárás forrása', s.weatherSource),
    section('napfény', s.daylight),
    section('személyek', b.directory.people, ` (${Object.keys(b.directory.people).join(', ')})`),
    section('termek nevei', b.directory.classrooms),
    section('feladatok', b.directory.lectures),
    section('osztályok', b.directory.classes),
    section('haladás', b.progress, ` (${Object.keys(b.progress).join(', ')})`),
    section('feladatsorok', b.syllabi),
    section('feladatsor-hibák', b.syllabusErrors),
    section('elkönyvelések', b.trainingRecords),
    `  teljes csomag #${hash(b)}`,
    ...(b.errors.length > 0 ? ['hibák:', ...b.errors.map((e) => `  - ${e}`)] : ['hibák: nincs']),
  ]
}

function describeCaches(c: Caches): string[] {
  const h = c.history.value
  const users = c.users.value
  return [
    'gyorsítótár:',
    `  katalógus: ${c.catalog.saves} mentés, ${c.catalog.value ? `${c.catalog.value.lectures.length} feladat, ${c.catalog.value.fetchedAt} #${hash(c.catalog.value)}` : 'üres'}`,
    `  előzmények: ${c.history.saves} mentés, ${
      h
        ? [
            `haladás ${h.trainings ? `${h.trainings.items.length} (${h.trainings.userIds.join(', ')}; teljes ${h.trainings.fullAt})` : '–'}`,
            `repülések ${h.flights ? `${h.flights.items.length} (teljes ${h.flights.fullAt})` : '–'}`,
            `korábbi foglalások ${h.pastBookings ? `${h.pastBookings.items.length} (${h.pastBookings.from} – ${h.pastBookings.to ?? '?'}; ${(h.pastBookings.userIds ?? []).join(', ')})` : '–'}`,
            `#${hash(h)}`,
          ].join(', ')
        : 'üres'
    }`,
    `  névjegyzék: ${users ? `${users.byRole.STUDENT.length} növendék, ${users.byRole.FLIGHT_INSTRUCTOR.length} oktató, ${new Date(users.fetchedAt).toISOString()} #${hash(users)}` : 'üres'}`,
  ]
}

async function run(r: Run, c?: Caches): Promise<string[]> {
  const requests: string[] = []
  const fetch = createAllowedFetch(async (_url, init) => {
    const body = JSON.parse(init.body as string) as { operationName: string; variables?: Vars }
    const variables = body.variables ?? {}
    requests.push(`${body.operationName} ${sortedJson(variables)}`)
    // A közös kérés (HJ-086) ugyanattól a személytől bukik el, mint az egyenkénti: a szerver az egész választ elutasítja.
    const single = { AvailabilityBatch: 'UserAvailabilities', ProgressChanges: 'StudentProgramTrainings' }[body.operationName]
    const failure =
      r.fail?.(body.operationName, variables) ||
      (single && batchSlots(variables).map(([, id]) => r.fail?.(single, { ...variables, id })).find(Boolean)) ||
      (body.operationName === 'ProgressChanges' && r.fail?.('Trainings', variables))
    if (failure) return new Response(JSON.stringify({ errors: [{ message: failure === true ? 'szintetikus hiba' : failure }] }))
    let data = serve(body.operationName, variables, r.transform)
    if (body.operationName === 'Viewer' && r.viewer) data = { user: r.viewer((data as { user: Record<string, unknown> }).user) }
    return new Response(JSON.stringify({ data }))
  })
  const progress: Array<{ stage: string; done: number; total: number }> = []
  const deps: RefreshDeps = {
    client: new FlightLoggerClient({ apiKey: SYNTHETIC.apiKey, fetch }),
    fetchForecast: r.forecast ?? defaultForecast,
    now: r.now ? new Date(r.now) : syntheticNow(),
    scope: r.scope ?? 'full',
    onProgress: (p) => progress.push({ ...p }),
    ...(r.skill ? { skill: r.skill } : {}),
    ...(r.syllabi ? { syllabi: r.syllabi } : {}),
    ...(c ? { catalogCache: c.catalog, historyCache: c.history, session: c.users } : {}),
  }
  const lines: string[] = []
  try {
    lines.push(...describeBundle(await refreshLive(deps, r.settings ?? SETTINGS, r.week ?? WEEK)))
  } catch (error) {
    lines.push(`végzetes hiba: ${error instanceof Error ? error.message : String(error)}`)
  }
  // A részek indítási sorrendje (az előrehaladás szövege ebből áll) és az utolsó állapot.
  const started: string[] = []
  let total = 0
  for (const p of progress) {
    if (p.total > total) started.push(p.stage.split(', ').at(-1) ?? '')
    total = p.total
  }
  const last = progress.at(-1)
  lines.push(`előrehaladás: ${progress[0]?.stage ?? '–'} → ${started.join(' → ')}; utolsó: „${last?.stage ?? ''}” ${last?.done ?? 0}/${last?.total ?? 0}`)
  const tally = new Map<string, number>()
  for (const q of [...requests].sort()) tally.set(q, (tally.get(q) ?? 0) + 1)
  lines.push(`kérések (${requests.length}):`, ...[...tally].map(([q, n]) => `  ${q}${n > 1 ? ` ×${n}` : ''}`))
  if (c) lines.push(...describeCaches(c))
  return lines
}

/** Egy vagy több egymás utáni frissítés ugyanazokkal a gyorsítótárakkal. */
async function scenario(runs: readonly Run[], c?: Caches): Promise<string> {
  const out: string[] = []
  for (const [i, r] of runs.entries()) {
    if (runs.length > 1) out.push(`=== ${i + 1}. frissítés (${r.now ?? syntheticNow().toISOString()}) ===`)
    out.push(...(await run(r, c)))
  }
  return `\n${out.join('\n')}\n`
}

const SYLLABUS: Syllabus = {
  id: syllabusId('Szintetikus PPL', 'v1'),
  program: 'Szintetikus PPL',
  revision: 'v1',
  source: 'szintetikus.json',
  tasks: [
    { order: 1, phase: 'Alapok', code: '1', name: 'Első óra', category: 'Flight lesson', flightMinutes: 60, soloMinutes: 0, simulator: false, night: false },
    { order: 2, phase: 'Alapok', code: '2', name: 'Második óra', category: 'Flight lesson', flightMinutes: 45, soloMinutes: 0, simulator: false, night: false },
  ],
}

const failingSkill = (): SkillSource => {
  const store = memoryStore<SkillState>({ save: true })
  return { fetchMetars: async () => [], store }
}

/** A második frissítésig a FlightLoggerben módosult elemek: egy foglalás, egy elkönyvelés és egy növendék neve. */
const changedSince = (stamp: string): NonNullable<Run['transform']> => (op, _v, data) => {
  const field = LISTS[op]
  if (!field) return data
  const list = data[field] as { nodes: Node[] }
  const audit = (n: Node): Node => ({ ...((n['audit'] as Node | null) ?? {}), updatedAt: stamp })
  const bump = (n: Node): Node => {
    if (op === 'Bookings' && n['id'] === 'b2') return { ...n, status: 'CANCELLED', audit: audit(n) }
    if ((op === 'Trainings' || op === 'TrainingLectures') && n['id'] === 't1') {
      const lecture = { ...(n['lecture'] as Node), name: 'Első óra (javítva)', briefingMinutes: 40 }
      return { ...n, name: 'Első óra (javítva)', briefingSeconds: 2400, lecture, audit: audit(n) }
    }
    if (op === 'Flights' && n['id'] === 'f1') return { ...n, onBlock: later(-119.5 * HOUR), audit: audit(n) }
    if (op === 'UsersByRole' && n['id'] === 'u-novendek-2') return { ...n, lastName: 'Módosított', audit: audit(n) }
    return n
  }
  return { ...data, [field]: { ...list, nodes: list.nodes.map(bump) } }
}

/** Egy foglalás, amely a mostani időpontot átfedi: a korábbi és a heti lekérdezés is visszaadja. */
const straddlingNow: NonNullable<Run['transform']> = (op, _v, data) => {
  if (op !== 'Bookings') return data
  const list = data['bookings'] as { nodes: Node[] }
  const first = list.nodes.find((n) => n['id'] === 'b1')
  if (!first) return data
  const at = (h: number): string => later(h * HOUR)
  const now = { ...first, id: 'b-most', comment: null, startsAt: at(-1), endsAt: at(1), flightStartsAt: at(-0.5), flightEndsAt: at(0.5) }
  return { ...data, bookings: { ...list, nodes: [...list.nodes, now] } }
}

const TWO_STUDENTS: Settings = { ...SETTINGS, students: [...SETTINGS.students, { userId: 'u-novendek-2', allowedResources: [] }] }

/**
 * A második növendék elkönyvelése: a valódi szerver a `userIds` szerint szűr, ezért csak akkor jön, ha őt is kérik (a
 * szintetikus válaszban csak az első növendéké van).
 */
const secondStudentTraining: NonNullable<Run['transform']> = (op, v, data) => {
  if (op !== 'Trainings' || !(v['userIds'] as string[] | undefined)?.includes('u-novendek-2')) return data
  const list = data['trainings'] as { nodes: Node[] }
  const first = list.nodes[0]!
  const lecture = { ...(first['lecture'] as Node), id: 'l2', name: 'Második óra' }
  const second = {
    ...first,
    id: 't2',
    name: 'Második óra',
    student: { id: 'u-novendek-2' },
    lecture,
    userProgram: null,
    booking: { __typename: 'SingleStudentBooking', id: 'b2' },
    flights: [{ id: 'f2', offBlock: later(-3 * DAY - HOUR), onBlock: later(-3 * DAY) }],
  }
  return { ...data, trainings: { ...list, nodes: [...list.nodes, second] } }
}

/** Egy más oktatóval repült feladat: csak a növendék programja alatt látszik, a `trainings` nem adja (HJ-084). */
const otherInstructorTraining = (updatedAt?: string): NonNullable<Run['transform']> => (op, v, data) => {
  if (op !== 'StudentProgramTrainings' || v['id'] !== 'u-novendek-1') return data
  const user = data['user'] as { userPrograms: { nodes: Array<Node & { trainings: { nodes: Node[] } }> } }
  const program = user.userPrograms.nodes[0]!
  const first = program.trainings.nodes[0]!
  const other = {
    ...first,
    id: 't-mas',
    name: 'Harmadik óra',
    lecture: { ...(first['lecture'] as Node), id: 'l3', name: 'Harmadik óra' },
    flights: [{ id: 'f-mas', offBlock: later(-2 * DAY - HOUR), onBlock: later(-2 * DAY) }],
    audit: updatedAt ? { createdAt: updatedAt, updatedAt } : null,
  }
  return { user: { ...user, userPrograms: { ...user.userPrograms, nodes: [{ ...program, trainings: { ...program.trainings, nodes: [...program.trainings.nodes, other] } }] } } }
}

/** A HJ-084 előtti előzmény-gyorsítótár: csak a kulcs tulajdonosa által oktatott feladatok, jelölés nélkül. */
const withoutOtherInstructors = (c: Caches): Caches => {
  const load = c.history.load.bind(c.history)
  c.history.load = async () => {
    const value = await load()
    if (!value?.trainings) return value
    const { allInstructors: _, ...trainings } = value.trainings
    return { ...value, trainings }
  }
  return c
}

/** Egy saját repülés pontosan egy éve: az első frissítésnél még az egyéves ablakban van, három nappal később már nem. */
const yearOldFlight: NonNullable<Run['transform']> = (op, _v, data) => {
  if (op !== 'Flights') return data
  const list = data['flights'] as { nodes: Node[] }
  const old = { ...list.nodes[0]!, id: 'f-egy-eve', offBlock: later(-365 * DAY), onBlock: later(-365 * DAY + HOUR) }
  return { ...data, flights: { ...list, nodes: [...list.nodes, old] } }
}

const isPastBookings = (op: string, v: Vars): boolean => op === 'Bookings' && Date.parse(String(v['from'])) < Date.parse('2026-11-01T00:00:00Z')
const usersOf = (role: string) => (op: string, v: Vars): boolean => op === 'UsersByRole' && (v['roles'] as string[] | undefined)?.[0] === role
const failingModel = (model: string) => async (request: ForecastRequest): Promise<ForecastResponse> => {
  if (request.model === model) throw new Error(`szintetikus ${model}-hiba`)
  return defaultForecast(request)
}

const SCENARIOS: ReadonlyArray<readonly [string, () => Promise<string>]> = [
  ['teljes frissítés gyorsítótár nélkül (jövőbeli hét)', () => scenario([{}])],
  ['névjegyzék-mód (első beállítás)', () => scenario([{ scope: 'directory' }])],
  ['folyamatban lévő hét', () => scenario([{ now: '2026-11-18T12:34:00Z' }])],
  ['elmúlt hét', () => scenario([{ now: '2026-12-01T12:00:00Z' }])],
  ['gyorsítótárral: második frissítés egy perc múlva', () => scenario([{}, { now: later(MINUTE) }], caches())],
  ['gyorsítótárral: elavult gyorsítótár (31 nappal korábbi)', () => scenario([{ now: later(-31 * DAY) }, {}], caches())],
  ['gyorsítótárral: 3 órás gyorsítótár (a névjegyzék még friss, 12 óráig)', () => scenario([{ now: later(-3 * HOUR) }, {}], caches())],
  ['gyorsítótárral: 3 napos gyorsítótár (az előzmények még frissek, 7 napig; a névjegyzék már nem)', () => scenario([{ now: later(-3 * DAY) }, {}], caches())],
  ['gyorsítótárral: 10 napos gyorsítótár (a feladatlista még friss, 30 napig; az előzmények már nem)', () => scenario([{ now: later(-10 * DAY) }, {}], caches())],
  [
    'gyorsítótárral: az egy éve volt repülés három nap múlva kicsúszik az ablakból',
    () => scenario([{ transform: yearOldFlight }, { now: later(3 * DAY), transform: yearOldFlight }], caches()),
  ],
  [
    'gyorsítótárral: a kicsúszott repülés a hibás letöltést pótló adatból is kimarad (HJ-074)',
    () => scenario([{ transform: yearOldFlight }, { now: later(3 * DAY), transform: yearOldFlight, fail: (op) => op === 'Flights' }], caches()),
  ],
  [
    'gyorsítótárral: a haladás két növendéké, a második frissítésnél csak egy van hozzárendelve',
    () => scenario([{ settings: TWO_STUDENTS, transform: secondStudentTraining }, { now: later(MINUTE), transform: secondStudentTraining }], caches()),
  ],
  [
    'gyorsítótárral: új növendék és hibás haladás – a gyorsítótár nem fedi, végzetes (HJ-075)',
    () => scenario([{}, { now: later(MINUTE), settings: TWO_STUDENTS, transform: secondStudentTraining, fail: (op) => op === 'Trainings' }], caches()),
  ],
  [
    'gyorsítótárral: új növendék a második frissítésnél',
    () => scenario([{}, { now: later(MINUTE), settings: { ...SETTINGS, students: [...SETTINGS.students, { userId: 'u-novendek-2', allowedResources: [] }] } }], caches()),
  ],
  [
    'gyorsítótárral: a második frissítésig módosult foglalás, elkönyvelés és név',
    () => scenario([{ week: '2026-11-09' }, { week: '2026-11-09', now: later(10 * MINUTE), transform: changedSince(later(5 * MINUTE)) }], caches()),
  ],
  ['a mostani hét: korábbi, folyamatban lévő és jövőbeli foglalások is', () => scenario([{ week: '2026-11-09', transform: straddlingNow }])],
  ['gyorsítótár a jövőből (az óra visszaállítása után)', () => scenario([{}, { now: later(-HOUR) }], caches())],
  ['gyorsítótár: az olvasása hibás', () => scenario([{}], caches({ load: true }))],
  ['gyorsítótár: az írása hibás', () => scenario([{}, { now: later(MINUTE) }], caches({ save: true }))],
  ['hibás rész: termek', () => scenario([{ fail: (op) => op === 'Classrooms' }])],
  ['hibás rész: növendékek', () => scenario([{ fail: usersOf('STUDENT') }], caches())],
  ['hibás rész: oktatók', () => scenario([{ fail: usersOf('FLIGHT_INSTRUCTOR') }], caches())],
  ['hibás rész: osztályok', () => scenario([{ fail: (op) => op === 'Classes' }])],
  ['hibás rész: egy növendék ráérése', () => scenario([{ fail: (op, v) => op === 'UserAvailabilities' && v['id'] === 'u-novendek-1' }])],
  ['hibás rész: két ráérés (mindkettő névvel, HJ-076)', () => scenario([{ fail: (op, v) => op === 'UserAvailabilities' && `szintetikus hiba (${String(v['id'])})` }])],
  ['hibás rész: feladatlista', () => scenario([{ fail: (op) => op === 'TrainingLectures' }], caches())],
  ['hibás rész: haladás', () => scenario([{ fail: (op) => op === 'Trainings' }], caches())],
  ['haladás: más oktatóval repült feladat is (HJ-084)', () => scenario([{ transform: otherInstructorTraining() }])],
  [
    'gyorsítótárral: a második frissítésig más oktató könyvelt el feladatot (HJ-084)',
    () => scenario([{}, { now: later(10 * MINUTE), transform: otherInstructorTraining(later(5 * MINUTE)) }], caches()),
  ],
  [
    'gyorsítótárral: a régi, csak saját feladatos haladás helyett teljes letöltés (HJ-084)',
    () => scenario([{}, { now: later(MINUTE), transform: otherInstructorTraining() }], withoutOtherInstructors(caches())),
  ],
  ['hibás rész: a növendék programjai (HJ-084)', () => scenario([{ fail: (op) => op === 'StudentProgramTrainings' }], caches())],
  ['hibás rész: saját repülések', () => scenario([{ fail: (op) => op === 'Flights' }], caches())],
  ['hibás rész a második frissítésnél: haladás és repülések (a korábbi gyorsítótár marad)', () => scenario([{}, { now: later(MINUTE), fail: (op) => op === 'Trainings' || op === 'Flights' }], caches())],
  ['végzetes: a bejelentkezett felhasználó lekérdezése', () => scenario([{ fail: (op) => op === 'Viewer' }])],
  ['végzetes: a kulcshoz nem tartozik felhasználó', () => scenario([{ viewer: () => null }])],
  [
    'hibás haladás, a pótló gyorsítótárban egy már nem hozzárendelt növendékkel (HJ-075)',
    () =>
      scenario(
        [
          { settings: TWO_STUDENTS, transform: secondStudentTraining },
          { now: later(10 * MINUTE), fail: (op) => op === 'Trainings' || op === 'StudentProgramTrainings' },
        ],
        caches(),
      ),
  ],
  ['végzetes: gépek', () => scenario([{ fail: (op) => op === 'Fleet' }], caches())],
  ['végzetes: a heti foglalások', () => scenario([{ fail: (op, v) => op === 'Bookings' && !isPastBookings(op, v) }], caches())],
  ['végzetes: a korábbi foglalások', () => scenario([{ fail: isPastBookings }], caches())],
  ['időjárás: egy modell hibás', () => scenario([{ settings: placeAt(11), forecast: failingModel('icon_d2') }])],
  ['időjárás: egy modell hibás, a korábbi futás pótolja', () => scenario([{ settings: placeAt(12) }, { settings: placeAt(12), now: later(30 * MINUTE), forecast: failingModel('icon_d2') }])],
  [
    'időjárás: egyik modell sem ad előrejelzést',
    () =>
      scenario([
        {
          settings: placeAt(13),
          forecast: async () => {
            throw new Error('szintetikus hálózati hiba')
          },
        },
      ]),
  ],
  ['időjárás: a modellpontosság mentése hibás', () => scenario([{ settings: placeAt(14), skill: failingSkill() }])],
  [
    'időjárás: távoli hét – az előrejelzés legfeljebb 16 napra',
    async () => {
      const asked = new Set<string>()
      const forecast = async (request: ForecastRequest): Promise<ForecastResponse> => {
        asked.add(`${request.model ?? '–'} ${request.forecastDays ?? '–'} nap`)
        return defaultForecast(request)
      }
      const out = await scenario([{ week: '2026-12-14', settings: placeAt(15), forecast }])
      return `${out}előrejelzés-kérések: ${[...asked].sort().join(', ')}\n`
    },
  ],
  ['nincs megadva repülőtér', () => scenario([{ settings: { ...SETTINGS, airport: null } }])],
  ['eltérő foglalási időzóna a FlightLoggerben', () => scenario([{ viewer: (u) => ({ ...u, bookingTimeZone: 'America/New_York' }) }])],
  ['ismeretlen foglalási időzóna a FlightLoggerben', () => scenario([{ viewer: (u) => ({ ...u, bookingTimeZone: 'Mars/Olympus_Mons' }) }])],
  [
    'kettős szerep: az oktató növendékként is szerepel',
    () =>
      scenario([
        {
          transform: (op, v, data) => {
            if (op !== 'UsersByRole' || (v['roles'] as string[])[0] !== 'STUDENT') return data
            const users = data['users'] as { nodes: Node[] }
            return { ...data, users: { ...users, nodes: [...users.nodes, { ...SYNTHETIC.instructors[0], currentLocation: null, audit: null }] } }
          },
        },
      ]),
  ],
  ['nincs hozzárendelt növendék', () => scenario([{ settings: { ...SETTINGS, students: [] } }], caches())],
  [
    'feladatsorral: választott revízió és betöltési hiba',
    () =>
      scenario([
        {
          settings: { ...SETTINGS, students: [{ userId: 'u-novendek-1', allowedResources: [], syllabusId: SYLLABUS.id }] },
          syllabi: { syllabi: [SYLLABUS], errors: ['hibas.json: szintetikus formátumhiba'] },
        },
      ]),
  ],
]

describe('a frissítés hálója (refaktor-terv 6.0)', () => {
  for (const [name, make] of SCENARIOS) {
    it(name, async () => {
      expect(await make()).toMatchSnapshot()
    })
  }
})
