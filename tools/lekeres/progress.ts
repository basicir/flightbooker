import { DAY_MS, toIso } from '../../src/core/time/zoned'
import { fetchProgress } from '../../src/main/data/refresh/progress'
import type { FlightLoggerClient } from '../../src/main/net/flightLogger/client'
import {
  ProbeAircraftFlightsQuery,
  ProbeBookingRegistrationsQuery,
  ProbeOwnTrainingsQuery,
  ProbeTrainingProgramQuery,
  ProbeUserFlightsQuery,
  ProbeUserProgramsQuery,
  ProbeUserProgramTrainingsQuery,
} from '../../src/main/net/flightLogger/queries'
import type { ProbeBooking, ProbeFlight, ProbeProgram, ProbeTraining } from '../../src/main/net/flightLogger/queries/progressProbe'

/**
 * A „haladas” próbaparancs (ADT-04, K36): egy növendék elkönyvelt feladatai melyik úton érhetők el teljesen. A
 * `trainings` csak a kulcs tulajdonosa által oktatott feladatokat adja; itt négy másik utat próbálunk végig. Az eredmény
 * csak darabszám: név, azonosító, feladatnév nem kerül a kimenetbe.
 */

/** A foglalások és a növendék repüléseinek ablaka. */
const WINDOW_DAYS = 120
/** A gépek repüléseinél rövidebb minta elég. */
const AIRCRAFT_DAYS = 30

export interface RouteResult {
  readonly id: string
  readonly label: string
  /** Különböző feladatok a növendéktől. */
  readonly total: number
  readonly own: number
  readonly other: number
  /** Oktató nélkül (például beszámított feladat). */
  readonly noInstructor: number
  /** Ennyi hiányzik a mostani listából: ezt adná hozzá az út. */
  readonly beyondCurrent: number
  readonly withoutLecture: number
  readonly notes: readonly string[]
  readonly error?: string
}

export interface ProbeResult {
  readonly routes: readonly RouteResult[]
  /** Más oktató teljesített repülési foglalásai a növendékkel az ablakban; `undefined`: nem sikerült lekérni. */
  readonly completedWithOthers: number | undefined
  readonly app: AppView
}

/** Amit az alkalmazás a frissítéskor kap (`fetchProgress`): a más oktató feladatánál is olvashatók-e a szükséges mezők. */
export interface AppView {
  readonly total: number
  readonly withLecture: number
  readonly withFlightTime: number
  readonly withRecordedAt: number
  readonly withRevision: number
  readonly error?: string
}

export interface ProbeInput {
  readonly studentId: string
  readonly viewerId: string
  readonly nowMs: number
  readonly onStep?: (label: string) => void
}

interface RouteData {
  readonly trainings: readonly ProbeTraining[]
  readonly notes?: readonly string[]
  readonly errors?: readonly string[]
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const present = <T>(list: ReadonlyArray<T | null | undefined> | null | undefined): T[] => (list ?? []).filter((x): x is T => x !== null && x !== undefined)

const trainingsOfFlights = (flights: readonly ProbeFlight[]): ProbeTraining[] =>
  flights.flatMap((f) => (f.activityRegistration?.__typename === 'Training' && f.activityRegistration.id !== undefined ? [f.activityRegistration as ProbeTraining] : []))

/** Az `all` kapcsolóval és nélküle is: a beágyazott listánál a kettő mást adhat, és külön-külön is hibázhat. */
async function bothWays(load: (all: true | undefined) => Promise<readonly ProbeTraining[]>): Promise<RouteData> {
  const trainings: ProbeTraining[] = []
  const notes: string[] = []
  const errors: string[] = []
  for (const all of [true, undefined] as const) {
    const label = all ? 'all: true' : 'all nélkül'
    try {
      const list = await load(all)
      trainings.push(...list)
      notes.push(`${label}: ${new Set(list.map((t) => t.id)).size}`)
    } catch (error) {
      errors.push(`${label}: ${errorText(error)}`)
    }
  }
  return { trainings, notes, errors }
}

export async function probeProgress(client: FlightLoggerClient, input: ProbeInput): Promise<ProbeResult> {
  const { studentId, viewerId, nowMs } = input
  const to = toIso(nowMs)
  const from = toIso(nowMs - WINDOW_DAYS * DAY_MS)

  input.onStep?.('mostani lista')
  const ownEdges = present(await client.fetchAll(ProbeOwnTrainingsQuery, { userIds: [studentId] }, (d) => ({ pageInfo: d.trainings.pageInfo, nodes: d.trainings.edges })))
  const current = ownEdges.flatMap((e) => (e.node ? [e.node] : []))
  const currentIds = new Set(current.map((t) => t.id))

  const summarize = (id: string, label: string, data: RouteData): RouteResult => {
    const byId = new Map(data.trainings.filter((t) => !t.student || t.student.id === studentId).map((t) => [t.id, t]))
    const list = [...byId.values()]
    return {
      id,
      label,
      total: list.length,
      own: list.filter((t) => t.instructor?.id === viewerId).length,
      other: list.filter((t) => t.instructor && t.instructor.id !== viewerId).length,
      noInstructor: list.filter((t) => !t.instructor).length,
      beyondCurrent: list.filter((t) => !currentIds.has(t.id)).length,
      withoutLecture: list.filter((t) => !t.lecture).length,
      notes: data.notes ?? [],
      ...(data.errors && data.errors.length > 0 ? { error: data.errors.join('; ') } : {}),
    }
  }

  const routes: RouteResult[] = [summarize('0', 'a mostani lista (trainings)', { trainings: current })]
  const route = async (id: string, label: string, load: () => Promise<RouteData>): Promise<void> => {
    input.onStep?.(`${id}. út: ${label}`)
    let data: RouteData
    try {
      data = await load()
    } catch (error) {
      data = { trainings: [], errors: [errorText(error)] }
    }
    routes.push(summarize(id, label, data))
  }

  await route('1', 'látható feladat → program → feladatok', async () => {
    // Programonként az első látható feladat; a lekérdezés az előtte lévő él kurzorától kér egyet.
    const seeds = new Map<string, string | null>()
    ownEdges.forEach((e, i) => {
      const program = e.node?.userProgram?.id
      if (program !== undefined && !seeds.has(program)) seeds.set(program, i === 0 ? null : ownEdges[i - 1]!.cursor)
    })
    const data = await bothWays((all) =>
      loadPrograms(seeds, (seedAfter, select) =>
        client.fetchAll(ProbeTrainingProgramQuery, { userIds: [studentId], seedAfter, ...(all ? { all } : {}) }, (d) => select(d.trainings.nodes?.[0]?.userProgram)),
      ),
    )
    return { ...data, notes: [`látható program: ${seeds.size}`, ...(data.notes ?? [])] }
  })

  await route('2', 'növendék → programok → feladatok', () =>
    bothWays(async (all) => {
      const allArg = all ? { all } : {}
      const programs = present(
        await client.fetchAll(ProbeUserProgramsQuery, { id: studentId, ...allArg }, (d) => {
          const list = d.user?.userPrograms
          return list ? { pageInfo: list.pageInfo, nodes: list.edges } : undefined
        }),
      )
      const seeds = new Map(programs.flatMap((e, i) => (e.node ? [[e.node.id, i === 0 ? null : programs[i - 1]!.cursor] as const] : [])))
      return loadPrograms(seeds, (seedAfter, select) =>
        client.fetchAll(ProbeUserProgramTrainingsQuery, { id: studentId, seedAfter, ...allArg }, (d) => select(d.user?.userPrograms?.nodes?.[0])),
      )
    }),
  )

  await route('3/a', `növendék → repülések → feladat (${WINDOW_DAYS} nap)`, async () => {
    const flights = await client.fetchAll(ProbeUserFlightsQuery, { id: studentId, from, to }, (d) => d.user?.flights)
    return { trainings: trainingsOfFlights(flights), notes: [`látható repülés: ${flights.length}`] }
  })

  await route('3/b', `gépek → repülések → feladat (${AIRCRAFT_DAYS} nap, minta)`, async () => {
    const aircraft = await client.fetchAll(ProbeAircraftFlightsQuery, { from: toIso(nowMs - AIRCRAFT_DAYS * DAY_MS), to }, (d) => d.aircraft, { pageSize: 5 })
    const flights = aircraft.flatMap((a) => present(a.flights?.nodes))
    const trainings = trainingsOfFlights(flights)
    const others = trainings.filter((t) => t.instructor && t.instructor.id !== viewerId).length
    return { trainings, notes: [`látható repülés: ${flights.length}`, `más oktató feladata bármelyik növendéktől: ${others}`] }
  })

  let completedWithOthers: number | undefined
  await route('4', `foglalások → elkönyvelt feladat (${WINDOW_DAYS} nap)`, async () => {
    const bookings = await client.fetchAll(ProbeBookingRegistrationsQuery, { from, to }, (d) => d.bookings, { pageSize: 50 })
    const ofStudent = bookings.filter((b) => b.student?.id === studentId || present(b.students).some((s) => s.id === studentId))
    const withOthers = ofStudent.filter((b) => isFlown(b) && b.instructor && b.instructor.id !== viewerId)
    completedWithOthers = withOthers.length
    const registered = withOthers.filter((b) => registrationsOf(b).length > 0).length
    return {
      trainings: ofStudent.flatMap(registrationsOf),
      notes: [`más oktató teljesített foglalása a növendékkel: ${withOthers.length}, ebből elkönyvelt feladattal: ${registered}`],
    }
  })

  input.onStep?.('az app letöltése')
  let app: AppView
  try {
    const list = await fetchProgress(client, [studentId])
    app = {
      total: list.length,
      withLecture: list.filter((t) => t.lecture).length,
      withFlightTime: list.filter((t) => t.flights.some((f) => f?.offBlock && f.onBlock)).length,
      withRecordedAt: list.filter((t) => t.audit?.createdAt).length,
      withRevision: list.filter((t) => t.userProgram?.programRevision).length,
    }
  } catch (error) {
    app = { total: 0, withLecture: 0, withFlightTime: 0, withRecordedAt: 0, withRevision: 0, error: errorText(error) }
  }

  return { routes, completedWithOthers, app }
}

const isFlown = (b: ProbeBooking): boolean => b.status === 'COMPLETED' || b.status === 'PARTIALLY_COMPLETED'
const registrationsOf = (b: ProbeBooking): ProbeTraining[] => present([b.registration, ...(b.registrations ?? [])])

/** Programonként a feladatok; ha a FlightLogger nem a várt programot adja vissza, hibát jelez (hiányos lenne a szám). */
async function loadPrograms(
  seeds: ReadonlyMap<string, string | null>,
  load: (seedAfter: string | null, select: (p: ProbeProgram | null | undefined) => ProbeProgram['trainings'] | undefined) => Promise<ProbeTraining[]>,
): Promise<ProbeTraining[]> {
  const result: ProbeTraining[] = []
  for (const [programId, seedAfter] of seeds) {
    result.push(
      ...(await load(seedAfter, (p) => {
        if (p && p.id !== programId) throw new Error('a lista sorrendje két kérés között megváltozott; futtasd újra')
        return p?.trainings
      })),
    )
  }
  return result
}

export function progressReport(result: ProbeResult): string[] {
  const lines: string[] = ['Elkönyvelt feladatok a növendéktől (csak darabszám):', '']
  for (const r of result.routes) {
    lines.push(`${r.id === '0' ? 'Most' : `${r.id}. út`}: ${r.label}`)
    lines.push(`  összesen: ${r.total} (tiéd: ${r.own}, más oktatóé: ${r.other}, oktató nélkül: ${r.noInstructor})${r.id === '0' ? '' : `; a mostani listából hiányzik: ${r.beyondCurrent}`}`)
    if (r.withoutLecture > 0) lines.push(`  feladat (Lecture) nélkül: ${r.withoutLecture}`)
    for (const note of r.notes) lines.push(`  ${note}`)
    if (r.error) lines.push(`  HIBA: ${r.error}`)
  }
  lines.push('')
  lines.push(`Teljesített foglalás más oktatóval: ${result.completedWithOthers ?? 'nem sikerült lekérni'} (az elmúlt ${WINDOW_DAYS} napban)`)
  const useful = result.routes.filter((r) => r.beyondCurrent > 0)
  if (useful.length > 0) {
    lines.push(`EREDMÉNY: IGEN, a mostani listánál több feladat látszik: ${useful.map((r) => `${r.id}. út (+${r.beyondCurrent})`).join(', ')}.`)
  } else {
    lines.push('EREDMÉNY: a mostani listánál több feladat egyik úton sem (NEM látszik).')
    if (!result.completedWithOthers) lines.push('Ennél a növendéknél nem találtam más oktatóval teljesített foglalást, ezért ez még nem bizonyíték: próbáld meg egy másik növendékkel is, aki biztosan repült mással.')
  }
  const { app } = result
  lines.push('')
  lines.push(app.error ? `Az app letöltése HIBÁS: ${app.error}` : `Az app ezt kapja: ${app.total} feladat (feladatnévvel: ${app.withLecture}, repülési idővel: ${app.withFlightTime}, rögzítés idejével: ${app.withRecordedAt}, programrevízióval: ${app.withRevision})`)
  return lines
}
