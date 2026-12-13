import { describe, expect, it } from 'vitest'
import { FlightLoggerClient } from '../../src/main/net/flightLogger/client'
import type { ProbeTraining } from '../../src/main/net/flightLogger/queries/progressProbe'
import { parseLekeresArgs } from '../../tools/lekeres/input'
import { probeProgress, progressReport } from '../../tools/lekeres/progress'

/** A „haladas” próbaparancs (ADT-04, K36): melyik úton látszik a más oktatóval repült feladat. Szintetikus adat. */

const ME = 'en'
const STUDENT = 'n1'
const NOW = Date.parse('2026-12-13T12:00:00Z')

const training = (id: string, instructor: string | null, extra: Partial<ProbeTraining> = {}): ProbeTraining => ({
  id,
  status: 'PASSED',
  student: { id: STUDENT },
  instructor: instructor === null ? null : { id: instructor },
  lecture: { id: `f-${id}` },
  ...extra,
})
const page = (nodes: readonly unknown[], endCursor: string | null = null) => ({ pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes })
const edges = (nodes: ReadonlyArray<{ id: string; userProgram?: { id: string } }>) => ({ pageInfo: { hasNextPage: false, endCursor: null }, edges: nodes.map((node) => ({ cursor: `c-${node.id}`, node })) })

type Vars = Record<string, unknown>
type Handler = (v: Vars) => unknown

/** Üres iskola: minden út üres választ ad; a teszt a lényeges lekérdezéseket írja felül. */
const EMPTY: Record<string, Handler> = {
  Trainings: () => ({ trainings: page([]) }),
  StudentProgramTrainings: () => ({ user: { id: STUDENT, userPrograms: page([]) } }),
  ProbeOwnTrainings: () => ({ trainings: edges([]) }),
  ProbeTrainingProgram: () => ({ trainings: { nodes: [] } }),
  ProbeUserPrograms: () => ({ user: { id: STUDENT, userPrograms: edges([]) } }),
  ProbeUserProgramTrainings: () => ({ user: { id: STUDENT, userPrograms: { nodes: [] } } }),
  ProbeUserFlights: () => ({ user: { id: STUDENT, flights: page([]) } }),
  ProbeAircraftFlights: () => ({ aircraft: page([]) }),
  ProbeBookingRegistrations: () => ({ bookings: page([]) }),
}

async function run(handlers: Record<string, Handler>) {
  const calls: Array<{ name: string; variables: Vars }> = []
  const client = new FlightLoggerClient({
    apiKey: 'teszt',
    fetch: (_url, init) => {
      const { operationName, variables } = JSON.parse(String(init.body)) as { operationName: string; variables: Vars }
      calls.push({ name: operationName, variables })
      const result = { ...EMPTY, ...handlers }[operationName]!(variables)
      return Promise.resolve(new Response(JSON.stringify(result instanceof Error ? { errors: [{ message: result.message }] } : { data: result })))
    },
  })
  const result = await probeProgress(client, { studentId: STUDENT, viewerId: ME, nowMs: NOW })
  return { calls, result, text: progressReport(result).join('\n') }
}

describe('a haladas parancs kapcsolói', () => {
  it('egy növendéket vár; a hét és az oktató itt nem értelmes', () => {
    expect(parseLekeresArgs(['haladas', '--nev', 'Teszt Elek', '--dev'])).toEqual({ command: 'haladas', who: { kind: 'name', value: 'Teszt Elek' }, dev: true, manualKey: false })
    expect(() => parseLekeresArgs(['haladas', '--id', '1', '--het', '2026-12-07'])).toThrow(/--het/)
    expect(() => parseLekeresArgs(['haladas', '--oktato'])).toThrow(/növendék/)
  })
})

describe('a teljesített feladatok próbája', () => {
  const own = [
    { ...training('a1', ME), userProgram: { id: 'p1' } },
    { ...training('a2', ME), userProgram: { id: 'p1' } },
    { ...training('b1', ME), userProgram: { id: 'p2' } },
  ]

  it('1. út: programonként egyszer, a megfelelő feladatból lép be, és végiglapoz', async () => {
    const { calls, result, text } = await run({
      ProbeOwnTrainings: () => ({ trainings: edges(own) }),
      ProbeTrainingProgram: (v) => {
        const p2 = v['seedAfter'] === 'c-a2'
        const trainings = p2 ? page([own[2]]) : v['after'] === null ? page([own[0], own[1]], 'lap2') : page([training('x1', 'mas'), training('x2', null, { status: 'CREDITED' })])
        return { trainings: { nodes: [{ id: p2 ? 'b1' : 'a1', userProgram: { id: p2 ? 'p2' : 'p1', trainings } }] } }
      },
    })
    const seeds = calls.filter((c) => c.name === 'ProbeTrainingProgram' && c.variables['all'] === true).map((c) => [c.variables['seedAfter'], c.variables['after']])
    expect(seeds).toEqual([[null, null], [null, 'lap2'], ['c-a2', null]])
    const route = result.routes.find((r) => r.id === '1')!
    expect(route).toMatchObject({ total: 5, own: 3, other: 1, noInstructor: 1, beyondCurrent: 2 })
    expect(text).toContain('IGEN')
    expect(text).toContain('1. út')
  })

  it('egy hibás út nem állítja meg a többit, és a hiba látszik', async () => {
    const { result, text } = await run({
      ProbeOwnTrainings: () => ({ trainings: edges(own) }),
      ProbeUserPrograms: () => new Error('nincs jogosultság'),
      ProbeUserFlights: () => ({ user: { id: STUDENT, flights: page([{ id: 'r1', activityRegistration: { __typename: 'Training', ...training('x9', 'mas') } }, { id: 'r2', activityRegistration: null }]) } }),
    })
    expect(result.routes.find((r) => r.id === '2')!.error).toContain('nincs jogosultság')
    expect(result.routes.find((r) => r.id === '3/a')).toMatchObject({ total: 1, other: 1, beyondCurrent: 1 })
    expect(text).toContain('nincs jogosultság')
  })

  it('4. út: csak a növendék foglalásai számítanak, és látszik, hány teljesített repülése volt mással', async () => {
    const booking = (id: string, instructor: string, student: string, registration: ProbeTraining | null, status = 'COMPLETED') => ({ __typename: 'SingleStudentBooking', id, status, instructor: { id: instructor }, student: { id: student }, registration })
    const { result, text } = await run({
      ProbeBookingRegistrations: () => ({
        bookings: page([
          booking('1', 'mas', STUDENT, null),
          booking('2', 'mas', STUDENT, training('x1', 'mas')),
          booking('3', 'mas', 'n2', training('y1', 'mas', { student: { id: 'n2' } })),
          booking('4', 'mas', STUDENT, null, 'OPEN'),
          booking('5', ME, STUDENT, training('a1', ME)),
          { __typename: 'MultiStudentBooking', id: '6', status: 'COMPLETED', instructor: { id: 'mas' }, students: [{ id: STUDENT }, { id: 'n2' }], registrations: [training('x2', 'mas'), training('y2', 'mas', { student: { id: 'n2' } })] },
        ]),
      }),
    })
    expect(result.completedWithOthers).toBe(3)
    expect(result.routes.find((r) => r.id === '4')).toMatchObject({ total: 3, own: 1, other: 2 })
    expect(text).toContain('más oktatóval: 3')
  })

  it('ha sehol nincs más oktatóval repült feladat, kimondja; ha ilyen foglalás sincs, a növendék nem alkalmas a próbára', async () => {
    const { text } = await run({})
    expect(text).toContain('NEM látszik')
    expect(text).toContain('másik növendékkel')
  })

  it('az app saját letöltése: látszik, hogy a más oktató feladatánál a szükséges mezők is megjönnek-e', async () => {
    const full = { ...training('a1', ME), name: 'a1', flights: [{ id: 'r1', offBlock: '2026-12-01T08:00:00Z', onBlock: '2026-12-01T09:00:00Z' }], audit: { createdAt: '2026-12-01T10:00:00Z', updatedAt: null } }
    const bare = { ...training('x1', 'mas'), name: 'x1', flights: [null], audit: null }
    const ok = await run({ StudentProgramTrainings: () => ({ user: { id: STUDENT, userPrograms: page([{ id: 'p1', name: 'P', programRevision: { id: 'r', name: 'R' }, trainings: page([full, bare]) }]) } }) })
    expect(ok.text).toContain('Az app ezt kapja: 2 feladat (feladatnévvel: 2, repülési idővel: 1, rögzítés idejével: 1, programrevízióval: 2)')
    const bad = await run({ StudentProgramTrainings: () => new Error('nincs jogosultság') })
    expect(bad.text).toContain('Az app letöltése HIBÁS')
  })

  it('a kimenet csak darabszám: azonosító nem kerül bele', async () => {
    const { text } = await run({ ProbeOwnTrainings: () => ({ trainings: edges([{ ...training('titkos-771', ME), userProgram: { id: 'prog-882' } }]) }) })
    expect(text).not.toMatch(/titkos-771|prog-882|f-titkos/)
  })
})
