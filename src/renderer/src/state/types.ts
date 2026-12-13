import type { Settings } from '@core/config/schema'
import type { WeekPlan } from '@core/draft/weekPlan'
import type { PlanInput } from '@core/engine/plan'
import type { WeekWatch } from '@core/engine/weekWatch'
import type { DataBundle } from '@core/model/dataBundle'
import type { BookingRequest, Decision, DecisionIssue, PlanResult } from '@core/model/planning'
import type { AirportWeather } from '@core/model/route'
import type { RefreshMode, RefreshProgress } from '../../../shared/api'
import type { OpeningsList, TrialView } from '../openingsSession'

/** Az alkalmazás állapotának típusai (refaktor-terv 5.1): a kontextus értéke és a részei. */

export type ScreenId = 'dashboard' | 'requests' | 'theories' | 'dilemmas' | 'draft' | 'recording' | 'warnings' | 'settings'

export type Phase = { kind: 'loading' } | { kind: 'setup'; draft: Settings } | { kind: 'ready' } | { kind: 'error'; errors: readonly string[] }

export interface AppContextValue {
  readonly phase: Phase
  readonly settings: Settings | null
  readonly bundle: DataBundle | null
  readonly dataLoading: boolean
  /**
   * A frissítés a háttérben fut: a hét korábbi (gyorsítótárbeli) adatával addig is lehet
   * dolgozni, ezért a felület nem blokkol.
   */
  readonly dataBackground: boolean
  /** A folyamatban lévő betöltés aktuális része (a felület kiírja). */
  readonly dataProgress: RefreshProgress | null
  readonly dataError: string | null
  /**
   * Az útvonal-repülőterek előrejelzése (K27, SZB-19): a betöltött repülőterek és a hibák
   * ICAO-kód szerint, valamint a még töltődők.
   */
  readonly routeWeather: RouteWeatherState
  readonly weekStart: string
  readonly weekPlan: WeekPlan | null
  readonly result: PlanResult | null
  /**
   * Hét közbeni figyelés a nyitott hétre (TRV-15): a FlightLoggerben lévő és a halasztott
   * igények javasolt változtatásai. `null`, amíg számol, vagy nincs terv.
   */
  readonly watch: WeekWatch | null
  /**
   * A háttérben figyelt másik hét (az aktuális vagy a következő naptári hét, ha nem az van nyitva)
   * friss adattal számolt javaslatai; `null`, ha nincs ilyen hét vagy még nem készült el.
   */
  readonly sideWatch: SideWatch | null
  /** A háttérben figyelt hét megnyitása a rögzítési listán (a letöltött adatával). */
  readonly openSideWatch: () => Promise<void>
  /**
   * Halasztott igények, amelyeknek a halasztása nem vonható vissza: a következő héten már
   * döntöttek a másolatukról vagy rögzítették (kettőződnének, H07).
   */
  readonly restoreLocked: readonly string[]
  /** A terv számolása folyamatban (háttérszálon); addig az előző terv látszik. */
  readonly planning: boolean
  readonly planError: string | null
  /** A tervezet mentése nem sikerült (H14). */
  readonly saveError: string | null
  /** A gépek és termek listájának változása a legutóbb látotthoz képest (ADT-06). */
  readonly inventoryChange: { readonly missing: readonly string[]; readonly added: readonly string[] } | null
  readonly acknowledgeInventory: () => Promise<void>
  /**
   * „Versenyek eldöntése az ajánlás szerint” (H13, HJ-062): a versenyek az ajánlás szerint. Futás
   * közben nem indul újra, és az eredmény csak változatlan hétre és döntéslistára kerül (HJ-031). Visszaad: hány döntés
   * került a tervezetbe (0, ha a számolás alatt hetet váltott vagy döntött).
   */
  readonly autoResolve: () => Promise<number>
  /** Fut-e a „Versenyek eldöntése az ajánlás szerint” számolása (a gomb addig tiltva, HJ-031). */
  readonly autoResolving: boolean
  /**
   * A megjelenített terv (`result`) döntéslistája: a `decisionIssues` indexei erre mutatnak, nem a tervezet mostani
   * listájára, amely a számolás óta változhatott (HJ-030).
   */
  readonly resultDecisions: readonly Decision[] | null
  /** A döntések egy változatával mely döntések dőlnének meg (visszavonás előtti jelzés, 9.3). */
  readonly previewIssues: (decisions: readonly Decision[]) => Promise<readonly DecisionIssue[]>
  /** Képernyőváltás előtti kérdés (például mentetlen beállításoknál, H16); `null` törli. */
  readonly setLeaveGuard: (guard: (() => boolean) | null) => void
  /** A tervezés pillanata (ötpercenként frissülő tényleges idő, H20). */
  readonly planNow: string
  /**
   * A motor bemenete (a feladatkiosztás utáni igények, feladatsorrend): a dilemma-térkép is ezzel
   * számol, hogy ugyanazt lássa, mint a terv.
   */
  readonly planInput: PlanInput | null
  /**
   * „Van még hely?” (KIT-01–03): a kiszámolt terv mellett beférő plusz igények és visszahozások.
   * `null`, ha a terv még nem készült el a mostani bemenettel (a hívó a következő tervnél újrakér).
   */
  readonly findOpenings: (options?: { readonly days?: number }) => Promise<OpeningsList | null>
  /** A legutóbbi keresés egy lehetőségének próbaszámolása a háttérszálon (KIT-04). */
  readonly trialOpening: (token: number, studentId: string, key: string) => Promise<TrialView>
  readonly screen: ScreenId
  readonly timezone: string
  /** Képernyőváltás; a Beállításoknál a megnyitandó fül is megadható (például „Növendékek”). */
  readonly navigate: (screen: ScreenId, options?: { readonly settingsTab?: string }) => void
  /** A Beállítások képernyő kért fülje (a legutóbbi `navigate` szerint). */
  readonly settingsTab: string | null
  readonly saveSettings: (settings: Settings) => Promise<void>
  readonly finishSetup: (settings: Settings) => Promise<void>
  /** Adatfrissítés a nyitott hétre; `manual` (alap): minden rész friss, `auto`: a nemrég letöltött listák maradnak (HJ-086). */
  readonly refresh: (mode?: RefreshMode) => Promise<void>
  readonly setWeek: (weekStart: string) => Promise<void>
  readonly updatePlan: (change: (plan: WeekPlan) => WeekPlan) => void
  readonly resetApp: (options?: { clearApiKey?: boolean }) => Promise<void>
  /**
   * Importcsomag ment ki a FlightLoggerbe (FLI-08): amíg van nyitott importtétel, az ablakba
   * visszatérve az adatok azonnal frissülnek (az órás korlát nélkül), hogy a felvitt foglalás ne
   * maradjon felviendő, és a „Mind a FlightLoggerbe” ne kínálja fel újra.
   */
  readonly markImportSent: () => void
}

/** Az utolsó kiszámolt terv, a hete és a bemenete (más hét terve nem látszik). */
export interface Planned {
  readonly week: string
  readonly result: PlanResult
  readonly input: PlanInput
}

export interface SideWatch {
  readonly weekStart: string
  readonly watch: WeekWatch
  /** A figyelt hét adatának letöltési ideje. */
  readonly fetchedAt: string
  readonly bundle: DataBundle
  /** A hét igényei (a nevek és feladatok kiírásához). */
  readonly requests: readonly BookingRequest[]
  /** Mikor készült (ms), a gyorsítótár elévüléséhez. */
  readonly checkedMs: number
}

export interface RouteWeatherState {
  readonly weather: Readonly<Record<string, AirportWeather>>
  readonly errors: Readonly<Record<string, string>>
  readonly loading: readonly string[]
}
