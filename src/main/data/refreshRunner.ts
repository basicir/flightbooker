import type { Settings } from '../../core/config/schema'
import type { DataBundle } from '../../core/model/dataBundle'
import type { RefreshProgress } from '../../shared/api'
import { ignored } from '../ignoredErrors'
import { FlightLoggerAbortedError, type FlightLoggerClient, type FlightLoggerClientOptions } from '../net/flightLogger/client'
import type { SyllabusLoad } from '../syllabusStore'
import { refreshLive, type HistoryCacheStore, type LectureCatalogCacheStore, type RefreshDeps, type UserDirectoryCache } from './refresh'

/**
 * A frissítés futtatója (refaktor-terv 6.4): az IPC-kezelő logikája Electron nélkül, így tesztelhető. Egyszerre egy
 * frissítés fut: az újabb (például gyors hétváltásnál) leállítja a régit (H24). Az előrehaladást a felületnek a hívó
 * küldi tovább; a gyorsítótárak helye és titkosítása (B1) is a hívóé.
 */

/** Egy frissítés gyorsítótárai (a hívó ugyanazzal a titkosítással hozza létre őket). */
export interface RefreshCaches {
  /** A feladatkatalógus: a következő frissítésnél csak a változások jönnek le. */
  readonly catalogCache: LectureCatalogCacheStore
  /** A haladás és a saját repülések: a következő frissítésnél csak a változások jönnek le. */
  readonly historyCache: HistoryCacheStore
  /**
   * A hét adata a következő indításhoz: azonnal betölthető, amíg a friss letöltődik. Titkosítva, és a névjegyzékből
   * csak a `keepIds` (a hozzárendelt növendékek) neve kerül lemezre (B1).
   */
  saveWeek(bundle: DataBundle, keepIds: readonly string[]): Promise<void>
}

export interface RefreshRunnerDeps {
  /** A kulcs a rendszer titoktárolójából (ALP-06); csak a kliens kapja meg. */
  loadApiKey(): Promise<string | undefined>
  /** A FlightLogger-kliens (a programban `new FlightLoggerClient(options)`, tesztben a szintetikus szerverrel). */
  createClient(options: FlightLoggerClientOptions): FlightLoggerClient
  loadSyllabi(): Promise<SyllabusLoad>
  readonly fetchForecast: RefreshDeps['fetchForecast']
  /** A modellpontosság mérése; egyetlen példány, mert a tároló zárja csak így választja szét a párhuzamos frissítéseket. */
  skill(): NonNullable<RefreshDeps['skill']>
  caches(): RefreshCaches
  /**
   * A névjegyzék a főfolyamat memóriájában, az alkalmazás futásáig (fájlba nem kerül, mert név van benne). A következő
   * frissítés csak a változásokat kéri le; a gyorsítótár törlése üríti.
   */
  readonly userCache: UserDirectoryCache
  now(): Date
}

export interface RefreshRequest {
  readonly weekStart: string
  readonly settings: Settings
  readonly scope: NonNullable<RefreshDeps['scope']>
  /** Az előrehaladás a felületnek: a rész neve, a kérések száma és a korlát miatti várakozás. */
  readonly send: (progress: RefreshProgress) => void
}

export interface RefreshRunner {
  refresh(request: RefreshRequest): Promise<DataBundle>
  /** A futó frissítés leállítása (ha van). */
  cancel(): void
}

export function createRefreshRunner(deps: RefreshRunnerDeps): RefreshRunner {
  /** A folyamatban lévő frissítés: az újabb leállítja a régit (H24). */
  let currentRefresh: AbortController | undefined

  return {
    cancel() {
      currentRefresh?.abort()
    },

    async refresh({ weekStart, settings, scope, send: deliver }) {
      const now = deps.now()
      const apiKey = await deps.loadApiKey()
      if (!apiKey) throw new Error('Nincs megadva API-kulcs. Add meg a Beállítások oldalon.')
      // Előrehaladás a felületnek: a rész neve, a kérések száma és a korlát miatti várakozás.
      let progress = { stage: '', done: 0, total: 0 }
      let requests = 0
      let waited = 0
      const send = (): void => {
        deliver({ ...progress, requests, waitedSeconds: Math.round(waited / 1000) })
      }
      // Az előző, még futó frissítés leáll: a gyors hétváltás nem indít párhuzamos teljes letöltéseket.
      currentRefresh?.abort()
      const controller = new AbortController()
      currentRefresh = controller
      const client = deps.createClient({
        apiKey,
        signal: controller.signal,
        onRequest: () => {
          requests++
          send()
        },
        // A tényleges kiesés: a párhuzamos kérések közös várakozása csak egyszer számít.
        onPause: (ms) => {
          waited += ms
          send()
        },
      })
      const syllabi = await deps.loadSyllabi()
      const onProgress = (p: { stage: string; done: number; total: number }): void => {
        progress = p
        send()
      }
      const { catalogCache, historyCache, saveWeek } = deps.caches()
      try {
        const bundle = await refreshLive(
          { client, fetchForecast: deps.fetchForecast, skill: deps.skill(), now, syllabi, scope, onProgress, catalogCache, userCache: deps.userCache, historyCache },
          settings,
          weekStart,
        )
        if (controller.signal.aborted) throw new FlightLoggerAbortedError()
        if (scope === 'full') {
          await saveWeek(
            bundle,
            settings.students.map((s) => s.userId),
          ).catch(ignored('cache'))
        }
        return bundle
      } finally {
        if (currentRefresh === controller) currentRefresh = undefined
      }
    },
  }
}
