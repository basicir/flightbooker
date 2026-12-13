import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createDefaultSettings } from '../../../src/core/config/defaults'
import type { Settings } from '../../../src/core/config/schema'
import { createHistoryCacheStore } from '../../../src/main/dataCache'
import { refreshLive } from '../../../src/main/data/refresh'
import { createAllowedFetch } from '../../../src/main/net/allowedFetch'
import { FlightLoggerClient } from '../../../src/main/net/flightLogger/client'
import type { ForecastResponse } from '../../../src/main/net/openMeteo'
import { BUSY_STUDENTS, busySchool } from '../../fixtures/busySchool'
import { syntheticForecast } from '../../fixtures/syntheticFlightLogger'

/** A korábbi foglalások gyorsítótára a valódi (lemezes) tárolóval (H09, HJ-026, HJ-085). Szintetikus adat. */

const base = createDefaultSettings()
const SETTINGS: Settings = {
  ...base,
  airport: { icaoCode: 'XXXX', latitude: 1, longitude: 2, timezone: 'Europe/Budapest', runways: [{ designator: '04', trueHeadingDeg: 41 }], openingHours: base.instructor.workWindows },
  students: BUSY_STUDENTS.map((userId) => ({ userId, allowedResources: [] })),
}
const NOW = Date.parse('2026-11-11T08:00:00Z')
const NEXT_WEEK = '2026-11-16'
const HOUR = 3_600_000
const plain = { encrypt: (text: string) => Buffer.from(text, 'utf8'), decrypt: (data: Buffer) => data.toString('utf8') }

describe('a korábbi foglalások gyorsítótára (HJ-085)', () => {
  let dir = ''
  beforeEach(async () => void (dir = await mkdtemp(join(tmpdir(), 'fb-korabbi-'))))
  afterEach(async () => rm(dir, { recursive: true, force: true }))

  const setup = () => {
    const school = busySchool(NOW)
    const historyCache = createHistoryCacheStore(join(dir, 'e.bin'), plain)
    const refresh = async (nowMs: number) => {
      school.log.length = 0
      const fetch = createAllowedFetch(async (_url, init) => {
        const body = JSON.parse(init.body as string) as { operationName: string; variables: Record<string, unknown> }
        return new Response(JSON.stringify(school.respond(body.operationName, body.variables)))
      })
      const bundle = await refreshLive(
        { client: new FlightLoggerClient({ apiKey: 'teszt', fetch }), fetchForecast: async (r) => syntheticForecast(r.model) as unknown as ForecastResponse, now: new Date(nowMs), historyCache },
        SETTINGS,
        NEXT_WEEK,
      )
      return { ids: bundle.snapshot.bookings.map((b) => b.id).sort(), requests: school.log.filter((op) => op === 'Bookings').length }
    }
    return { school, refresh }
  }

  it('a második frissítés az elmúlt 28 napból csak a változásokat kéri, és ugyanazt az adatot adja', async () => {
    const { refresh } = setup()
    const first = await refresh(NOW)
    const second = await refresh(NOW + HOUR)
    expect(second.ids).toEqual(first.ids)
    expect(second.requests).toBeLessThan(first.requests / 2)
  })

  it('a hét előtti, még jövőbeli napok véglegesen törölt foglalása eltűnik, a múltbeli módosítás átjön', async () => {
    const { school, refresh } = setup()
    const { ids } = await refresh(NOW)
    const own = [...school.bookings.values()].filter((b) => ids.includes(b.id) && BUSY_STUDENTS.includes(b.student))
    const gap = own.find((b) => b.start > NOW + 24 * HOUR && b.end < Date.parse('2026-11-14T00:00:00Z'))!
    const past = own.find((b) => b.end < NOW - 48 * HOUR)!
    school.bookings.delete(gap.id)
    school.bookings.set(past.id, { ...past, end: past.end + HOUR, updatedAt: NOW + HOUR / 2 })
    const second = await refresh(NOW + HOUR)
    expect(second.ids).toEqual(ids.filter((id) => id !== gap.id))
  })
})
