/**
 * Hibafeltárás – a refaktor-terv 6.1 lépése: a főfolyamat csendes hibái (elnyelt kivételek, mindent eltakaró
 * alapértékek) a frissítésben és a helyi tárolókban.
 *
 * Minden `it.fails` egy megerősített hibát mutat, és a helyes viselkedést várja el – javítás után `it`-re váltva zöld
 * lesz. Az előfeltételeket külön, rendes `it` ellenőrzi, hogy az `it.fails` ne egy elromlott előkészítés miatt legyen
 * zöld. A leletek a `docs/hibajegyzek.md`-ben vannak (HJ-074 …). Csak szintetikus adat, hálózat nélkül.
 */
import { chmod, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDefaultSettings } from '../../src/core/config/defaults'
import type { Settings } from '../../src/core/config/schema'
import type { DataBundle } from '../../src/core/model/dataBundle'
import { updateModelSkill, type SkillState } from '../../src/main/data/modelSkill'
import { refreshLive, type HistoryCache } from '../../src/main/data/refresh'
import { createAllowedFetch } from '../../src/main/net/allowedFetch'
import { FlightLoggerClient } from '../../src/main/net/flightLogger/client'
import type { ForecastResponse } from '../../src/main/net/openMeteo'
import { createSkillStore, SKILL_FILE_NAME } from '../../src/main/skillStore'
import { respond, SYNTHETIC, syntheticForecast, syntheticNow } from '../fixtures/syntheticFlightLogger'

const base = createDefaultSettings()
const SETTINGS: Settings = {
  ...base,
  airport: { icaoCode: 'XXXX', latitude: 1, longitude: 2, timezone: 'Europe/Budapest', runways: [{ designator: '04', trueHeadingDeg: 41 }], openingHours: base.instructor.workWindows },
  students: [{ userId: 'u-novendek-1', allowedResources: [] }],
}
const WEEK = '2026-11-16'
const STUDENT = 'u-novendek-1'
const INSTRUCTOR = SYNTHETIC.viewerId

type Vars = Record<string, unknown>

/** Az előzmény-gyorsítótár memóriában (a `createHistoryCacheStore` helyett). */
function historyStore(): { value: HistoryCache | undefined; load(): Promise<HistoryCache | undefined>; save(v: HistoryCache): Promise<void> } {
  const store = {
    value: undefined as HistoryCache | undefined,
    load: async () => store.value,
    save: async (v: HistoryCache) => {
      store.value = v
    },
  }
  return store
}

/**
 * Egy teljes frissítés a szintetikus szerverrel. A `fail` kéréseire a szerver GraphQL-hibával válaszol, amelynek
 * szövege – mint a valódi FlightLogger hibáié – nem nevezi meg, kinek az adata hiányzik. Végzetes hibánál `null`.
 */
async function refresh(o: { readonly history?: ReturnType<typeof historyStore>; readonly fail?: (op: string, v: Vars) => boolean; readonly now?: Date } = {}): Promise<DataBundle | null> {
  const fetch = createAllowedFetch(async (_url, init) => {
    const body = JSON.parse(init.body as string) as { operationName: string; variables?: Vars }
    if (o.fail?.(body.operationName, body.variables ?? {})) return new Response(JSON.stringify({ errors: [{ message: 'belső szerverhiba' }] }))
    return new Response(JSON.stringify({ data: respond(body.operationName, body.variables ?? {}) }))
  })
  return refreshLive(
    {
      client: new FlightLoggerClient({ apiKey: SYNTHETIC.apiKey, fetch }),
      fetchForecast: async (r) => syntheticForecast(r.model) as unknown as ForecastResponse,
      now: o.now ?? syntheticNow(),
      scope: 'full',
      ...(o.history ? { historyCache: o.history } : {}),
    },
    SETTINGS,
    WEEK,
  ).catch(() => null)
}

const minuteLater = (): Date => new Date(syntheticNow().getTime() + 60_000)

describe('6.1: a frissítés részhibái (HJ-074 – HJ-076)', () => {
  it('előfeltétel: hiba nélkül a csomagban és az előzmény-gyorsítótárban is van repülés és elkönyvelés', async () => {
    const history = historyStore()
    const ok = await refresh({ history })
    expect(ok).not.toBeNull()
    expect(ok!.snapshot.instructorFlights.length).toBeGreaterThan(0)
    expect(ok!.trainingRecords[STUDENT]?.length ?? 0).toBeGreaterThan(0)
    expect(ok!.progress[STUDENT]?.lastLectureId).toBeDefined()
    expect(Object.hasOwn(ok!.snapshot.lastFlightAt, STUDENT)).toBe(true)
    expect(history.value?.flights?.items.length ?? 0).toBeGreaterThan(0)
    expect(history.value?.trainings?.items.length ?? 0).toBeGreaterThan(0)
    // A második, hibátlan frissítés (változáslekérdezéssel) ugyanezt adja.
    const again = await refresh({ history, now: minuteLater() })
    expect(again!.snapshot.instructorFlights).toEqual(ok!.snapshot.instructorFlights)
    expect(again!.trainingRecords[STUDENT]).toEqual(ok!.trainingRecords[STUDENT])
  })

  it('HJ-074: a saját repülések hibájánál a csomag nem nulla múltbeli repült idővel tervez', async () => {
    const history = historyStore()
    await refresh({ history })
    const bundle = await refresh({ history, now: minuteLater(), fail: (op) => op === 'Flights' })
    // Javítás után: vagy a frissítés hiúsul meg (a korábbi adat marad), vagy a gyorsítótár repülései pótolnak.
    if (bundle !== null) expect(bundle.snapshot.instructorFlights.length).toBeGreaterThan(0)
  })

  it('HJ-075: a haladás hibájánál a csomag nem állítja, hogy a növendéknek nincs elkönyvelt feladata', async () => {
    const history = historyStore()
    const ok = await refresh({ history })
    const bundle = await refresh({ history, now: minuteLater(), fail: (op) => op === 'Trainings' })
    // Javítás után: vagy a frissítés hiúsul meg, vagy a gyorsítótár elkönyvelései pótolnak (ugyanaz a soron következő feladat).
    if (bundle !== null) {
      expect(bundle.trainingRecords[STUDENT]?.length ?? 0).toBeGreaterThan(0)
      expect(bundle.progress[STUDENT]?.lastLectureId).toBe(ok!.progress[STUDENT]?.lastLectureId)
    }
  })

  it('előfeltétel: hiba nélkül az oktató és a növendék ráérése is a csomagban van', async () => {
    const ok = await refresh()
    expect(Object.keys(ok!.snapshot.availabilities).sort()).toEqual([STUDENT, INSTRUCTOR].sort())
    expect(ok!.directory.people[INSTRUCTOR]?.name).toBe('Szintetikus Szilárd')
    expect(ok!.directory.people[STUDENT]?.name).toBe('Kitalált Kornélia')
  })

  it('HJ-076: a ráérések hibája személyenként, névvel jelzett (a motor a hiányzót szabadnak veszi)', async () => {
    const bundle = await refresh({ fail: (op) => op === 'UserAvailabilities' || op === 'AvailabilityBatch' })
    const text = bundle?.errors.join('\n') ?? ''
    // Javítás után: vagy a frissítés hiúsul meg, vagy minden érintett név szerint szerepel (most csak az első hiba, név nélkül).
    if (bundle !== null) {
      expect(text).toContain('Szintetikus Szilárd')
      expect(text).toContain('Kitalált Kornélia')
    }
  })
})

/** Rootként (és Windowson) a fájl jogosultsága nem tiltja az olvasást: ott a bizonyítás nem futtatható. */
const canDenyRead = process.platform !== 'win32' && process.getuid?.() !== 0

describe('6.1: a modellpontosság mérésének tárolója (HJ-077)', () => {
  const measured: SkillState = { archive: [], stats: [{ model: 'icon_seamless', bucket: 0, group: 'wind', date: '2026-11-01', n: 10, sse: 5 }] }
  const update = (store: ReturnType<typeof createSkillStore>) =>
    updateModelSkill({ fetchMetars: async () => [], store, now: syntheticNow() }, undefined, [], ['icon_seamless']).catch(() => undefined)

  it('előfeltétel: olvasható fájlnál a frissítés megtartja a felgyűlt mérést', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fb-meres-'))
    try {
      const store = createSkillStore(join(dir, SKILL_FILE_NAME))
      await store.save(measured)
      await update(store)
      expect((await store.load())?.stats).toEqual(measured.stats)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  ;(canDenyRead ? it : it.skip)('HJ-077: a mérés fájljának olvasási hibája után a mentés nem írja felül a felgyűlt mérést', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fb-meres-'))
    const path = join(dir, SKILL_FILE_NAME)
    try {
      const store = createSkillStore(path)
      await store.save(measured)
      await chmod(path, 0o000)
      await update(store)
      await chmod(path, 0o600)
      expect((await store.load())?.stats).toEqual(measured.stats)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
