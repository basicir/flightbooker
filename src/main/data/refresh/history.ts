import { DAY_MS, toIso } from '../../../core/time/zoned'
import type { Booking, Flight, ProgressTraining } from '../../net/flightLogger/types'
import { CATALOG_OVERLAP_MS } from './catalog'
import { uniqueById } from './parts'

/**
 * Az előzmény-gyorsítótár (a haladás, a saját repülések és a korábbi foglalások) típusai és a változás szerinti
 * letöltés (refaktor-terv 6.2).
 */

/** Változás szerint frissített lista: mikor töltöttük le teljesen, és mikor utoljára. */
export interface HistoryEntry<T> {
  /** Az utolsó teljes letöltés ideje (ISO); ennyi idő után újra teljes letöltés jön. */
  readonly fullAt: string
  /** Az utolsó (teljes vagy változás szerinti) letöltés ideje (ISO). */
  readonly fetchedAt: string
  readonly items: readonly T[]
}

export interface HistoryCache {
  /**
   * A haladás: az `userIds` növendékek összes elkönyvelt feladata. Az `allInstructors` nélküli (régebbi) gyorsítótárban
   * csak a kulcs tulajdonosa által oktatottak vannak (HJ-084): akkor teljes letöltés kell, mert a változás szerinti a
   * hiányzókat nem hozná. Hibás letöltés pótlására az is jó.
   */
  readonly trainings?: HistoryEntry<ProgressTraining> & { readonly userIds: readonly string[]; readonly allInstructors?: boolean }
  /** Az oktató saját repülései az elmúlt egy évből (limitek). */
  readonly flights?: HistoryEntry<Flight>
  /**
   * A korábbi foglalások a gördülő szolgálati- és pihenőidő-limitekhez (H09) és a fizetett
   * időhöz: a `from`–`to` időablakból; csak az oktatót vagy a hozzárendelt növendékeket érintők.
   * A `to` a teljesen letöltött ablak vége: az utána következő szakasz (ami a korábbi letöltéskor
   * még jövő volt) mindig teljesen jön le, mert a változatlan foglalás a változás szerinti
   * lekérdezésben nem jelenne meg. Régebbi gyorsítótárban hiányzik (akkor teljes letöltés).
   * A `userIds` a szűrés felhasználói (HJ-026): új növendéknél (vagy más kulcsnál) a változatlan
   * foglalásai sem lennének benne, ezért akkor is teljes letöltés; régebbi gyorsítótárban hiányzik.
   */
  readonly pastBookings?: HistoryEntry<Booking> & { readonly from: string; readonly to?: string; readonly userIds?: readonly string[] }
}

/** A gördülő limitek (7, 14, 28 nap) miatt ennyi nappal a hét előttről kellenek a foglalások. */
export const PAST_BOOKING_DAYS = 28

export interface HistoryCacheStore {
  load(): Promise<HistoryCache | undefined>
  save(cache: HistoryCache): Promise<void>
}

/**
 * Ennyi nap után a haladást és a repüléseket újra teljesen letöltjük: a változáslekérdezés a
 * törölt elemeket nem jelzi, így a gyorsítótár legfeljebb ennyi ideig tarthat meg egy törölt
 * elkönyvelést vagy repülést.
 */
export const HISTORY_FULL_REFRESH_DAYS = 7

export function isFresh(entry: { readonly fullAt: string }, nowMs: number): boolean {
  const fullAt = Date.parse(entry.fullAt)
  return Number.isFinite(fullAt) && fullAt <= nowMs && nowMs - fullAt < HISTORY_FULL_REFRESH_DAYS * DAY_MS
}

/**
 * Változás szerinti letöltés: használható gyorsítótárnál csak az utolsó letöltés óta
 * létrehozott vagy módosított elemek jönnek (átfedéssel), és azonosító szerint felülírják a
 * régieket; egyébként teljes letöltés.
 */
export async function incremental<T extends { readonly id: string }>(
  cached: HistoryEntry<T> | undefined,
  nowMs: number,
  fetch: (changedAfter: string | undefined) => Promise<readonly T[]>,
): Promise<{ readonly entry: HistoryEntry<T>; readonly incremental: boolean }> {
  const now = toIso(nowMs)
  if (!cached) return { entry: { fullAt: now, fetchedAt: now, items: [...(await fetch(undefined))] }, incremental: false }
  const since = Math.min(Date.parse(cached.fetchedAt), nowMs) - CATALOG_OVERLAP_MS
  const changed = await fetch(toIso(since))
  return { entry: { fullAt: cached.fullAt, fetchedAt: now, items: uniqueById([changed, cached.items]) }, incremental: true }
}
