import { mergeCatalog, type LectureInfo } from '../../../core/progress/lectures'
import { DAY_MS, toIso } from '../../../core/time/zoned'
import { FlightLoggerPageLimitError, type FlightLoggerClient } from '../../net/flightLogger/client'
import { ignored } from '../../ignoredErrors'
import { TrainingLecturesQuery } from '../../net/flightLogger/queries'
import type { Training } from '../../net/flightLogger/types'
import { lecturesFromTrainings } from '../mapping'
import { splitRange, uniqueById } from './parts'

/** A feladatkatalógus gyorsítótára és letöltése (refaktor-terv 6.2). */

/** A feladatkatalógus gyorsítótára: mikor töltöttük le, és a feladatok. */
export interface LectureCatalogCache {
  readonly fetchedAt: string
  readonly lectures: readonly LectureInfo[]
}

export interface LectureCatalogCacheStore {
  load(): Promise<LectureCatalogCache | undefined>
  save(cache: LectureCatalogCache): Promise<void>
}

/**
 * Ennyi nap után a katalógust újra teljesen letöltjük. A változáslekérdezés minden új vagy
 * módosított elkönyvelt feladattal a feladat friss adatait is hozza, ezért ritkán kell.
 */
export const CATALOG_FULL_REFRESH_DAYS = 30
/** A változáslekérdezés átfedése, hogy az óraeltérés miatt se maradjon ki semmi. */
export const CATALOG_OVERLAP_MS = 60 * 60 * 1000
/** A legnagyobb lap, amely az összetettségi korlátba belefér (24 mező × 200 + 5 = 4805 pont). */
export const CATALOG_PAGE_SIZE = 200

/**
 * Feladatkatalógus az iskola elkönyvelt feladataiból (SZB-02). Friss gyorsítótárnál csak az
 * azóta létrehozott vagy módosított feladatokat kéri (`changedAfter`), egyébként az elmúlt két
 * évet négy részben, párhuzamosan. A katalógusból így nem vész el feladat: a gyorsítótár
 * legfeljebb bővebb, és havonta teljesen megújul.
 */

export async function loadCatalog(deps: { readonly client: FlightLoggerClient; readonly catalogCache?: LectureCatalogCacheStore }, nowMs: number, listsMs = 0): Promise<readonly LectureInfo[]> {
  const { client } = deps
  const cached = deps.catalogCache ? await deps.catalogCache.load().catch(ignored('cache')) : undefined
  const cachedAt = cached ? Date.parse(cached.fetchedAt) : Number.NaN
  const fresh = cached !== undefined && Number.isFinite(cachedAt) && cachedAt <= nowMs && nowMs - cachedAt < CATALOG_FULL_REFRESH_DAYS * DAY_MS
  // A nemrég frissített katalógushoz nem megy kérés (HJ-086): az új feladatot a növendékek haladása és a foglalások is hozzák.
  if (fresh && nowMs - cachedAt < listsMs) return cached.lectures
  let lectures: LectureInfo[]
  if (fresh) {
    const changed = await client.fetchAll(TrainingLecturesQuery, { changedAfter: toIso(cachedAt - CATALOG_OVERLAP_MS), all: true }, (d) => d.trainings, { pageSize: CATALOG_PAGE_SIZE })
    lectures = Object.values(mergeCatalog(lecturesFromTrainings(changed), cached.lectures))
  } else {
    // Ha egy rész túl nagy (eléri a lapszám-korlátot), kettébontjuk: az iskola forgalmának
    // növekedése sem állítja meg a letöltést. Legfeljebb 5 szint (egy rész legalább kb. 6 nap).
    const fetchRange = async (from: number, to: number, depth: number): Promise<Array<Pick<Training, 'id' | 'lecture' | 'userProgram'>>> => {
      try {
        return await client.fetchAll(TrainingLecturesQuery, { from: toIso(from), to: toIso(to), all: true }, (d) => d.trainings, { pageSize: CATALOG_PAGE_SIZE })
      } catch (error) {
        if (!(error instanceof FlightLoggerPageLimitError) || depth >= 5) throw error
        const halves = splitRange(from, to, 2)
        return (await Promise.all(halves.map(([f, t]) => fetchRange(f, t, depth + 1)))).flat()
      }
    }
    const ranges = splitRange(nowMs - 730 * DAY_MS, nowMs, 4)
    const lists = await Promise.all(ranges.map(([from, to]) => fetchRange(from, to, 0)))
    lectures = Object.values(mergeCatalog(lecturesFromTrainings(uniqueById(lists))))
  }
  // A gyorsítótár hibája nem rontja el a betöltést.
  await deps.catalogCache?.save({ fetchedAt: toIso(fresh ? Math.max(cachedAt, nowMs) : nowMs), lectures }).catch(ignored('cache'))
  return lectures
}
