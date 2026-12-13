import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createDefaultSettings } from '../../../src/core/config/defaults'
import type { Settings } from '../../../src/core/config/schema'
import type { DataBundle } from '../../../src/core/model/dataBundle'
import type { LectureCatalogCache, RefreshSession } from '../../../src/main/data/refresh'
import { createRefreshRunner, type RefreshRunner } from '../../../src/main/data/refreshRunner'
import { createHistoryCacheStore } from '../../../src/main/dataCache'
import { createAllowedFetch } from '../../../src/main/net/allowedFetch'
import { FlightLoggerClient } from '../../../src/main/net/flightLogger/client'
import type { ForecastResponse } from '../../../src/main/net/openMeteo'
import type { RefreshMode } from '../../../src/shared/api'
import { BUSY_STUDENTS, busySchool } from '../../fixtures/busySchool'
import { syntheticForecast } from '../../fixtures/syntheticFlightLogger'

/**
 * A FlightLogger-kérések takarékossága (HJ-086) iskolaméretű szintetikus szerverrel: hány kérés megy ki, és hogy a
 * takarékos frissítés ugyanazt az adatot adja, mint a teljes. A HJ-086 előtt minden frissítés 52–59 kérés volt.
 */

const base = createDefaultSettings()
const SETTINGS: Settings = {
  ...base,
  airport: { icaoCode: 'XXXX', latitude: 1, longitude: 2, timezone: 'Europe/Budapest', runways: [{ designator: '04', trueHeadingDeg: 41 }], openingHours: base.instructor.workWindows },
  students: BUSY_STUDENTS.map((userId) => ({ userId, allowedResources: [] })),
}
const START = Date.parse('2026-11-11T08:00:00Z')
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const THIS_WEEK = '2026-11-09'
const NEXT_WEEK = '2026-11-16'
const plain = { encrypt: (text: string) => Buffer.from(text, 'utf8'), decrypt: (data: Buffer) => data.toString('utf8') }

/** A hét adata a letöltés idejétől és a lista sorrendjétől függetlenül. */
const content = (b: DataBundle) => ({
  bookings: b.snapshot.bookings.map((x) => JSON.stringify(x)).sort(),
  availabilities: b.snapshot.availabilities,
  fleet: b.snapshot.fleet,
  classrooms: b.snapshot.classroomIds,
  lastFlightAt: b.snapshot.lastFlightAt,
  instructorFlights: b.snapshot.instructorFlights,
  studentFlights: Object.fromEntries(Object.entries(b.snapshot.studentFlights ?? {}).map(([id, list]) => [id, list.map((f) => JSON.stringify(f)).sort()])),
  people: b.directory.people,
  classes: b.directory.classes,
  progress: b.progress,
  records: Object.fromEntries(Object.entries(b.trainingRecords).map(([id, list]) => [id, list.map((t) => JSON.stringify(t)).sort()])),
  errors: b.errors,
})

describe('takarékos frissítés (HJ-086)', () => {
  let dir = ''
  beforeEach(async () => void (dir = await mkdtemp(join(tmpdir(), 'fb-takarekos-'))))
  afterEach(async () => rm(dir, { recursive: true, force: true }))

  const setup = () => {
    const school = busySchool(START)
    let now = START
    let fail: (op: string) => boolean = () => false
    let stores = 0
    const create = (): RefreshRunner => {
      let catalog: LectureCatalogCache | undefined
      const session: RefreshSession = {}
      const historyCache = createHistoryCacheStore(join(dir, `elozmenyek-${stores++}.bin`), plain)
      const fetch = createAllowedFetch(async (_url, init) => {
        const body = JSON.parse(init.body as string) as { operationName: string; variables: Record<string, unknown> }
        const answer = school.respond(body.operationName, body.variables)
        return new Response(JSON.stringify(fail(body.operationName) ? { errors: [{ message: 'szintetikus hiba' }] } : answer))
      })
      return createRefreshRunner({
        loadApiKey: async () => 'szintetikus',
        createClient: (options) => new FlightLoggerClient({ ...options, fetch }),
        loadSyllabi: async () => ({ syllabi: [], errors: [] }),
        fetchForecast: async (r) => syntheticForecast(r.model) as unknown as ForecastResponse,
        skill: () => ({ fetchMetars: async () => [], store: { load: async () => undefined, save: async () => undefined } }),
        caches: () => ({ catalogCache: { load: async () => catalog, save: async (c) => void (catalog = c) }, historyCache, saveWeek: async () => undefined }),
        session,
        now: () => new Date(now),
      })
    }
    const runner = create()
    const run = async (on: RefreshRunner, week: string, mode: RefreshMode, settings = SETTINGS) => {
      school.log.length = 0
      const bundle = await on.refresh({ weekStart: week, settings, scope: 'full', mode, send: () => undefined })
      return { bundle, requests: school.log.length, ops: [...new Set(school.log)].sort() }
    }
    return {
      school,
      runner,
      refresh: (week: string, mode: RefreshMode, settings?: Settings) => run(runner, week, mode, settings),
      /** Ugyanaz a hét üres gyorsítótárral, mindent letöltve: a viszonyítási alap. */
      reference: async (week: string, settings?: Settings) => content((await run(create(), week, 'manual', settings)).bundle),
      pass: (ms: number) => void (now += ms),
      now: () => now,
      failing: (f: (op: string) => boolean) => void (fail = f),
    }
  }

  it('a szokásos nap: minden lépés töredék kéréssel, a teljes letöltéssel azonos adattal', async () => {
    const t = setup()
    const step = async (week: string, mode: RefreshMode, atMost: number): Promise<void> => {
      const { bundle, requests, ops } = await t.refresh(week, mode)
      expect(requests, `${mode} ${week}: ${ops.join(', ')}`).toBeLessThanOrEqual(atMost)
      expect(content(bundle)).toEqual(await t.reference(week))
    }
    await step(NEXT_WEEK, 'auto', 41)
    t.pass(MINUTE)
    await step(THIS_WEEK, 'auto', 8)
    t.pass(HOUR)
    await step(NEXT_WEEK, 'auto', 11)
    t.pass(MINUTE)
    await step(THIS_WEEK, 'auto', 4)
    t.pass(MINUTE)
    await step(NEXT_WEEK, 'bookings', 2)
    t.pass(MINUTE)
    await step(NEXT_WEEK, 'manual', 18)
  })

  it('visszaváltás egy 10 percen belül letöltött hétre: nincs kérés, és ugyanaz az adat; utána újra letölt', async () => {
    const t = setup()
    const first = await t.refresh(NEXT_WEEK, 'auto')
    await t.refresh(THIS_WEEK, 'auto')
    t.pass(9 * MINUTE)
    const back = await t.refresh(NEXT_WEEK, 'auto')
    expect(back.requests).toBe(0)
    expect(back.bundle).toBe(first.bundle)
    t.pass(2 * MINUTE)
    const { ops } = await t.refresh(NEXT_WEEK, 'auto')
    expect(ops).toContain('Bookings')
    expect(ops).toContain('AvailabilityBatch')
    // Teljes foglaláslista, nem az importcsomag utáni gyors (azonosítók és változások).
    expect(ops).not.toContain('BookingIds')
  })

  it('a Frissítés gomb 10 percen belül is mindent frissen kér', async () => {
    const t = setup()
    await t.refresh(NEXT_WEEK, 'auto')
    t.pass(MINUTE)
    const { ops } = await t.refresh(NEXT_WEEK, 'manual')
    expect(ops).toEqual(['AvailabilityBatch', 'Bookings', 'Classes', 'Classrooms', 'Fleet', 'Flights', 'ProgressChanges', 'TrainingLectures', 'UsersByRole', 'Viewer'])
  })

  it('más beállítással (új növendék) a friss hét is letöltődik, az új növendék teljes haladásával', async () => {
    const t = setup()
    const without: Settings = { ...SETTINGS, students: SETTINGS.students.slice(0, 8) }
    await t.refresh(NEXT_WEEK, 'auto', without)
    t.pass(MINUTE)
    const { bundle } = await t.refresh(NEXT_WEEK, 'auto')
    expect(bundle.trainingRecords['n8']).toHaveLength(28)
    expect(content(bundle)).toEqual(await t.reference(NEXT_WEEK))
  })

  it('importcsomag után: az új, az átírt és a véglegesen törölt foglalás is látszik, két kérésből', async () => {
    const t = setup()
    const { bundle: before } = await t.refresh(NEXT_WEEK, 'auto')
    t.pass(5 * MINUTE)
    const inWeek = [...t.school.bookings.values()].filter((b) => b.start >= Date.parse('2026-11-17T00:00:00Z') && b.start < Date.parse('2026-11-18T00:00:00Z'))
    const [deleted, moved] = inWeek as [(typeof inWeek)[number], (typeof inWeek)[number]]
    t.school.bookings.delete(deleted.id)
    t.school.bookings.set(moved.id, { ...moved, start: moved.start + HOUR, end: moved.end + HOUR, updatedAt: t.now() - MINUTE })
    t.school.bookings.set('uj', { ...moved, id: 'uj', updatedAt: t.now() - MINUTE })
    const { bundle, requests } = await t.refresh(NEXT_WEEK, 'bookings')
    expect(requests).toBe(2)
    const ids = bundle.snapshot.bookings.map((b) => b.id)
    expect(ids).toContain('uj')
    expect(ids).not.toContain(deleted.id)
    expect(bundle.snapshot.bookings.find((b) => b.id === moved.id)?.start).toBe(new Date(moved.start + HOUR).toISOString())
    expect(bundle.snapshot.bookings).toHaveLength(before.snapshot.bookings.length)
    expect(content(bundle)).toEqual(await t.reference(NEXT_WEEK))
  })

  it('importcsomag után, ha egy foglaláshoz nincs adat (a változások közt sincs), a hét foglalásai teljesen letöltődnek', async () => {
    const t = setup()
    await t.refresh(NEXT_WEEK, 'auto')
    t.pass(5 * MINUTE)
    const some = t.school.bookings.get('b-65-0')!
    t.school.bookings.set('regi', { ...some, id: 'regi', start: Date.parse('2026-11-18T09:00:00Z'), end: Date.parse('2026-11-18T10:00:00Z') })
    const { bundle, requests } = await t.refresh(NEXT_WEEK, 'bookings')
    expect(requests).toBeGreaterThan(2)
    expect(content(bundle)).toEqual(await t.reference(NEXT_WEEK))
  })

  it('importcsomag utáni frissítés sem használ egy óránál régebbi ráérést vagy foglalást', async () => {
    const t = setup()
    await t.refresh(NEXT_WEEK, 'auto')
    for (let i = 0; i < 6; i++) {
      t.pass(9 * MINUTE)
      expect((await t.refresh(NEXT_WEEK, 'bookings')).ops).toEqual(['BookingIds', 'Bookings'])
    }
    t.pass(7 * MINUTE)
    const { ops } = await t.refresh(NEXT_WEEK, 'bookings')
    expect(ops).toContain('AvailabilityBatch')
    expect(ops).not.toContain('BookingIds')
  })

  it('a haladás csak annál a növendéknél töltődik, akinél változott', async () => {
    const t = setup()
    await t.refresh(NEXT_WEEK, 'auto')
    t.pass(HOUR)
    t.school.trainings.get('n3')!.push({ id: 't-n3-uj', updatedAt: t.now() - MINUTE })
    const { bundle } = await t.refresh(NEXT_WEEK, 'auto')
    expect(t.school.log.filter((op) => op === 'StudentProgramTrainings')).toHaveLength(1)
    expect(bundle.trainingRecords['n3']).toHaveLength(29)
    expect(content(bundle)).toEqual(await t.reference(NEXT_WEEK))
  })

  it('ha a szerver a közös kéréseket elutasítja, egyenként tölt le, ugyanazzal az eredménnyel', async () => {
    const t = setup()
    await t.refresh(NEXT_WEEK, 'auto')
    t.pass(HOUR)
    t.failing((op) => op === 'AvailabilityBatch' || op === 'ProgressChanges')
    const { bundle } = await t.refresh(NEXT_WEEK, 'auto')
    expect(t.school.log.filter((op) => op === 'UserAvailabilities')).toHaveLength(10)
    expect(t.school.log.filter((op) => op === 'StudentProgramTrainings')).toHaveLength(9)
    t.failing(() => false)
    expect(content(bundle)).toEqual(await t.reference(NEXT_WEEK))
  })

  it('hibás rész után a hétváltás újra próbálkozik: a hiányos hét nem számít frissnek', async () => {
    const t = setup()
    t.failing((op) => op === 'Classes')
    expect((await t.refresh(NEXT_WEEK, 'auto')).bundle.errors).toHaveLength(1)
    t.failing(() => false)
    t.pass(MINUTE)
    const { bundle, ops } = await t.refresh(NEXT_WEEK, 'auto')
    expect(ops).toContain('Classes')
    expect(bundle.errors).toEqual([])
  })

  it('kulcscsere vagy gyorsítótár-törlés után semmi nem marad a memóriából', async () => {
    const t = setup()
    await t.refresh(NEXT_WEEK, 'auto')
    t.runner.clear()
    const { ops } = await t.refresh(NEXT_WEEK, 'auto')
    for (const op of ['Viewer', 'Fleet', 'Classrooms', 'Classes', 'UsersByRole', 'Bookings', 'AvailabilityBatch']) expect(ops).toContain(op)
  })
})
