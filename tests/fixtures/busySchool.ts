import { respond, SYNTHETIC } from './syntheticFlightLogger'

/**
 * Iskolaméretű szintetikus FlightLogger a kérésszám méréséhez (HJ-086): a felderítés (2026-11-12) nagyságrendjei
 * szerint 454 növendék, 49 oktató, 30 gép, naponta 60 foglalás, 9 hozzárendelt növendék. Lapoz, szűr időablakra és
 * változásra, és a foglalásoknál 121 feletti lapméretnél összetettségi hibát ad (5000 pont, `queryComplexity.ts`). Minden név kitalált.
 */

const DAY = 86_400_000
type Vars = Record<string, unknown>
interface Booking {
  readonly id: string
  readonly start: number
  readonly end: number
  readonly updatedAt: number
  readonly student: string
  readonly instructor: string
}

export const BUSY_STUDENTS = Array.from({ length: 9 }, (_, i) => `n${i}`)

export interface BusySchool {
  /** A kérések műveletneve sorban. */
  readonly log: string[]
  /** Foglalások; a teszt módosíthatja (új, átírt, törölt). */
  readonly bookings: Map<string, Booking>
  /** Növendékenként az elkönyvelt feladatok ideje és módosulása. */
  readonly trainings: Map<string, Array<{ readonly id: string; readonly updatedAt: number }>>
  respond(op: string, v: Vars): { readonly data?: unknown; readonly errors?: ReadonlyArray<{ readonly message: string }> }
}

export function busySchool(nowMs: number): BusySchool {
  const log: string[] = []
  const bookings = new Map<string, Booking>()
  const first = Math.floor(nowMs / DAY) * DAY - 60 * DAY
  for (let d = 0; d < 90; d++) {
    for (let i = 0; i < 60; i++) {
      const start = first + d * DAY + (6 + (i % 10)) * 3_600_000
      const id = `b-${d}-${i}`
      // Naponta három foglalás a hozzárendelt növendékeké, a többi másé.
      const student = i < 3 ? BUSY_STUDENTS[(d + i) % 9]! : `x${(d * 7 + i) % 445}`
      bookings.set(id, { id, start, end: start + 2 * 3_600_000, updatedAt: Math.min(start, nowMs) - 5 * DAY, student, instructor: i === 0 ? SYNTHETIC.viewerId : `o${i % 48}` })
    }
  }
  const trainings = new Map(BUSY_STUDENTS.map((s) => [s, Array.from({ length: 28 }, (_, i) => ({ id: `t-${s}-${i}`, updatedAt: nowMs - (30 - i) * DAY }))]))

  const page = (nodes: readonly unknown[], v: Vars, firstVar: unknown = v['first']) => {
    const size = Number(firstVar ?? 100)
    const from = typeof v['after'] === 'string' ? Number(v['after']) : 0
    const end = from + size
    return { pageInfo: { hasNextPage: end < nodes.length, endCursor: end < nodes.length ? String(end) : null }, nodes: nodes.slice(from, end) }
  }
  const since = (v: Vars): number => (typeof v['changedAfter'] === 'string' ? Date.parse(v['changedAfter']) : -Infinity)
  const lecture = (respond('Trainings', {}) as { trainings: { nodes: Array<{ lecture: object }> } }).trainings.nodes[0]!.lecture
  const trainingNode = (student: string, t: { id: string; updatedAt: number }) => ({
    id: t.id,
    name: t.id,
    status: 'PASSED',
    student: { id: student },
    lecture: { ...lecture, id: `l-${t.id}`, name: t.id },
    flights: [{ id: `r-${t.id}`, offBlock: new Date(t.updatedAt - 3_600_000).toISOString(), onBlock: new Date(t.updatedAt).toISOString() }],
    userProgram: null,
    audit: { createdAt: new Date(t.updatedAt).toISOString(), updatedAt: new Date(t.updatedAt).toISOString() },
  })
  const changedTrainings = (student: string, v: Vars) => (trainings.get(student) ?? []).filter((t) => t.updatedAt > since(v)).map((t) => trainingNode(student, t))
  const availability = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] }
  const users = (role: string) => Array.from({ length: role === 'STUDENT' ? 454 : 49 }, (_, i) => ({ id: role === 'STUDENT' ? (i < 9 ? `n${i}` : `x${i - 9}`) : `o${i}`, callSign: `H${i}`, firstName: 'Kitalált', lastName: `${role} ${i}`, currentLocation: null, audit: null }))
  const slots = (v: Vars): Array<readonly [string, string]> => Object.keys(v).flatMap((k) => (/^id\d+$/.test(k) && v[`has${k.slice(2)}`] === true ? [[`u${k.slice(2)}`, String(v[k])] as const] : []))

  const answer = (op: string, v: Vars): unknown => {
    switch (op) {
      case 'Viewer':
        return respond(op, v)
      case 'Fleet':
      case 'Aircraft': {
        const base = (respond('Aircraft', v) as { aircraft: { nodes: Array<object> } }).aircraft.nodes[0]!
        return { aircraft: page(Array.from({ length: 30 }, (_, i) => ({ ...base, id: `a${i}`, callSign: `HA-${i}` })), v) }
      }
      case 'Classrooms':
      case 'Classes':
        return respond(op, v)
      case 'UsersByRole':
        return { users: page(v['changedAfter'] ? [] : users((v['roles'] as string[])[0]!), v) }
      case 'Bookings': {
        const from = Date.parse(String(v['from']))
        const to = Date.parse(String(v['to']))
        const list = [...bookings.values()].filter((b) => b.end > from && b.start < to && b.updatedAt > since(v)).sort((a, b) => a.start - b.start || a.id.localeCompare(b.id))
        return {
          bookings: page(
            list.map((b) => ({
              __typename: 'SingleStudentBooking',
              id: b.id,
              startsAt: new Date(b.start).toISOString(),
              endsAt: new Date(b.end).toISOString(),
              status: 'OPEN',
              color: null,
              flightStartsAt: new Date(b.start).toISOString(),
              flightEndsAt: new Date(b.end).toISOString(),
              aircraft: { id: 'a1', callSign: 'HA-1' },
              instructor: { id: b.instructor },
              student: { id: b.student },
              observers: [],
              plannedLesson: null,
            })),
            v,
          ),
        }
      }
      case 'BookingIds':
        return { bookings: page((answer('Bookings', { ...v, first: 1e6, after: null }) as { bookings: { nodes: Array<{ id: string }> } }).bookings.nodes.map((b) => ({ id: b.id })), v) }
      case 'UserAvailabilities':
        return { user: { id: v['id'], availabilities: availability } }
      case 'AvailabilityBatch':
        return Object.fromEntries(slots(v).map(([alias, id]) => [alias, { id, availabilities: availability }]))
      case 'TrainingLectures':
      case 'Trainings':
        return { trainings: page([], v) }
      case 'StudentProgramTrainings': {
        const id = String(v['id'])
        return { user: { id, userPrograms: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ id: `p-${id}`, name: 'Program', programRevision: null, trainings: page(changedTrainings(id, v), v) }] } } }
      }
      case 'ProgressChanges':
        return {
          own: { nodes: [] },
          ...Object.fromEntries(slots(v).map(([alias, id]) => [alias, { id, userPrograms: { pageInfo: { hasNextPage: false }, nodes: [{ id: `p-${id}`, trainings: { nodes: changedTrainings(id, v).slice(0, 1).map((t) => ({ id: t.id })) } }] } }])),
        }
      case 'Flights':
        return { flights: page([], v) }
      default:
        throw new Error(`Ismeretlen művelet: ${op}`)
    }
  }

  return {
    log,
    bookings,
    trainings,
    respond(op, v) {
      log.push(op)
      if (op === 'Bookings' && Number(v['first']) > 121) return { errors: [{ message: 'Query has complexity of 5005, which exceeds max complexity of 5000' }] }
      return { data: answer(op, v) }
    },
  }
}
