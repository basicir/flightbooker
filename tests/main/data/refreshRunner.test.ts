/**
 * A frissítés futtatója (refaktor-terv 6.4): az IPC-kezelő logikája Electron nélkül – a kulcs hiánya, az előrehaladás,
 * a gyorsítótárak és a hét mentése, a megszakítás (H24). Csak szintetikus adat, hálózat nélkül.
 */
import { describe, expect, it } from 'vitest'
import { createDefaultSettings } from '../../../src/core/config/defaults'
import type { Settings } from '../../../src/core/config/schema'
import type { DataBundle } from '../../../src/core/model/dataBundle'
import type { HistoryCache, LectureCatalogCache, RefreshSession } from '../../../src/main/data/refresh'
import { createRefreshRunner, type RefreshRunnerDeps } from '../../../src/main/data/refreshRunner'
import { createAllowedFetch } from '../../../src/main/net/allowedFetch'
import { FlightLoggerAbortedError, FlightLoggerClient, type FlightLoggerClientOptions } from '../../../src/main/net/flightLogger/client'
import type { ForecastResponse } from '../../../src/main/net/openMeteo'
import type { RefreshProgress } from '../../../src/shared/api'
import { respond, SYNTHETIC, syntheticForecast, syntheticNow } from '../../fixtures/syntheticFlightLogger'

const base = createDefaultSettings()
const SETTINGS: Settings = {
  ...base,
  airport: { icaoCode: 'XXXX', latitude: 1, longitude: 2, timezone: 'Europe/Budapest', runways: [{ designator: '04', trueHeadingDeg: 41 }], openingHours: base.instructor.workWindows },
  students: [{ userId: 'u-novendek-1', allowedResources: [] }],
}
const WEEK = '2026-11-16'

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((r) => (resolve = r))
  return { promise, resolve }
}

/** A futtató a szintetikus szerverrel; a hívásokat és a kiküldött előrehaladást rögzíti. */
function setup(o: { apiKey?: string; failSave?: boolean; holdSyllabi?: Promise<void> } = {}) {
  const log = {
    clients: [] as FlightLoggerClientOptions[],
    fetches: 0,
    syllabusLoads: 0,
    skillCalls: 0,
    saved: [] as { bundle: DataBundle; keepIds: readonly string[] }[],
    history: undefined as HistoryCache | undefined,
    catalog: undefined as LectureCatalogCache | undefined,
  }
  const fetch = createAllowedFetch(async (_url, init) => {
    log.fetches++
    const body = JSON.parse(init.body as string) as { operationName: string; variables?: Record<string, unknown> }
    return new Response(JSON.stringify({ data: respond(body.operationName, body.variables ?? {}) }))
  })
  const userCache: RefreshSession = {}
  const deps: RefreshRunnerDeps = {
    loadApiKey: async () => ('apiKey' in o ? o.apiKey : SYNTHETIC.apiKey),
    createClient: (options) => {
      log.clients.push(options)
      return new FlightLoggerClient({ ...options, fetch })
    },
    loadSyllabi: async () => {
      log.syllabusLoads++
      if (o.holdSyllabi && log.syllabusLoads === 1) await o.holdSyllabi
      return { syllabi: [], errors: [] }
    },
    fetchForecast: async (r) => syntheticForecast(r.model) as unknown as ForecastResponse,
    skill: () => {
      log.skillCalls++
      return { fetchMetars: async () => [], store: { load: async () => undefined, save: async () => undefined } }
    },
    caches: () => ({
      catalogCache: { load: async () => log.catalog, save: async (c) => void (log.catalog = c) },
      historyCache: { load: async () => log.history, save: async (h) => void (log.history = h) },
      saveWeek: async (bundle, keepIds) => {
        if (o.failSave) throw new Error('a lemez megtelt')
        log.saved.push({ bundle, keepIds })
      },
    }),
    session: userCache,
    now: syntheticNow,
  }
  const sent: RefreshProgress[] = []
  const request = (scope: 'full' | 'directory' = 'full') => ({ weekStart: WEEK, settings: SETTINGS, scope, send: (p: RefreshProgress) => void sent.push(p) })
  return { runner: createRefreshRunner(deps), log, sent, userCache, request }
}

describe('a frissítés futtatója (6.4)', () => {
  it('API-kulcs nélkül hibát ad, mielőtt bármi elindulna', async () => {
    const { runner, log, sent, request } = setup({ apiKey: undefined })
    await expect(runner.refresh(request())).rejects.toThrow('Nincs megadva API-kulcs')
    expect(log.clients).toHaveLength(0)
    expect(log.syllabusLoads).toBe(0)
    expect(sent).toHaveLength(0)
  })

  it('teljes frissítés: a csomag, az előrehaladás, a gyorsítótárak és a hét mentése a hozzárendelt növendékekkel', async () => {
    const { runner, log, sent, userCache, request } = setup()
    const bundle = await runner.refresh(request())
    expect(bundle.source).toBe('live')
    expect(bundle.fetchedAt).toBe(syntheticNow().toISOString())
    expect(log.clients).toHaveLength(1)
    expect(log.clients[0]!.apiKey).toBe(SYNTHETIC.apiKey)
    expect(log.skillCalls).toBe(1)
    // Előrehaladás: a kérések száma a ténylegesen elküldött kérésekig nő, a részek neve is megjelenik.
    expect(sent.length).toBeGreaterThan(0)
    expect(sent.at(-1)!.requests).toBe(log.fetches)
    expect(sent.some((p) => p.stage !== '' && p.total > 0)).toBe(true)
    expect(sent.every((p) => p.waitedSeconds === 0)).toBe(true)
    // A gyorsítótárak megteltek, a hét mentése a hozzárendelt növendékek nevével.
    expect(log.history).toBeDefined()
    expect(log.catalog).toBeDefined()
    expect(userCache.value).toBeDefined()
    expect(log.saved).toHaveLength(1)
    expect(log.saved[0]!.bundle).toBe(bundle)
    expect(log.saved[0]!.keepIds).toEqual(['u-novendek-1'])
  })

  it('csak névjegyzék: a hét nem kerül mentésre', async () => {
    const { runner, log, request } = setup()
    const bundle = await runner.refresh(request('directory'))
    expect(bundle.snapshot.bookings).toEqual([])
    expect(log.saved).toHaveLength(0)
  })

  it('a hét mentésének hibája nem akadályozza a frissítést', async () => {
    const { runner, request } = setup({ failSave: true })
    await expect(runner.refresh(request())).resolves.toMatchObject({ source: 'live' })
  })

  it('az újabb frissítés leállítja a még futót (H24); a régi megszakadt hibával zárul', async () => {
    const hold = deferred()
    const { runner, log, request } = setup({ holdSyllabi: hold.promise })
    const first = runner.refresh(request())
    const firstSettled = first.then(
      () => 'kész',
      (e: unknown) => e,
    )
    await Promise.resolve()
    await Promise.resolve()
    const second = await runner.refresh(request())
    expect(log.clients[0]!.signal!.aborted).toBe(true)
    expect(log.clients[1]!.signal!.aborted).toBe(false)
    expect(second.source).toBe('live')
    hold.resolve()
    expect(await firstSettled).toBeInstanceOf(FlightLoggerAbortedError)
    // Csak a befejezett (második) frissítés hete került mentésre.
    expect(log.saved.map((s) => s.bundle)).toEqual([second])
  })

  it('a letöltés végén érkező megszakításnál sem kerül a csomag a felületre és a hét mentésébe', async () => {
    const { runner, log, request } = setup()
    const req = request()
    const send = (p: RefreshProgress): void => {
      req.send(p)
      // Az utolsó rész is kész: kérés már nem megy ki, a csomag összerakása még hátravan.
      if (p.total > 0 && p.done === p.total) runner.cancel()
    }
    await expect(runner.refresh({ ...req, send })).rejects.toBeInstanceOf(FlightLoggerAbortedError)
    expect(log.saved).toHaveLength(0)
  })

  it('a megszakítás a futó frissítést állítja le; befejezett frissítés után nincs mit leállítani', async () => {
    const hold = deferred()
    const { runner, log, request } = setup({ holdSyllabi: hold.promise })
    const first = runner.refresh(request())
    const firstSettled = first.then(
      () => 'kész',
      (e: unknown) => e,
    )
    await Promise.resolve()
    await Promise.resolve()
    runner.cancel()
    hold.resolve()
    expect(await firstSettled).toBeInstanceOf(FlightLoggerAbortedError)
    expect(log.saved).toHaveLength(0)

    await runner.refresh(request())
    runner.cancel()
    expect(log.clients[1]!.signal!.aborted).toBe(false)
  })
})
