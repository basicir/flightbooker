import { DAY_MS } from '../../../core/time/zoned'

/**
 * A frissítés részeinek közös eszközei (refaktor-terv 6.2): a párhuzamos részek futtatása és követése, az időablak
 * felosztása és az azonosító szerinti egyedítés.
 */

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** Egy rész eredménye; hibánál az `error` a rész nevével kezdődik, a `reason` a hiba szövege a rész neve nélkül. */
export type Outcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string; readonly reason: string }

/**
 * A párhuzamosan futó részek követése: az előrehaladás a még futó részeket és a készek számát
 * mutatja. Egy rész hibája nem állítja meg a többit (13.3); hogy a hiba végzetes-e (gépek,
 * foglalások), azt a feldolgozás dönti el.
 */
export function partRunner(report: (stage: string, done: number, total: number) => void) {
  const running: string[] = []
  let done = 0
  let total = 0
  const emit = (): void => report(running.join(', '), done, total)
  return async <T>(label: string, errorLabel: string, fn: () => Promise<T>): Promise<Outcome<T>> => {
    total++
    running.push(label)
    emit()
    try {
      return { ok: true, value: await fn() }
    } catch (error) {
      return { ok: false, error: `${errorLabel}: ${messageOf(error)}`, reason: messageOf(error) }
    } finally {
      running.splice(running.indexOf(label), 1)
      done++
      emit()
    }
  }
}

/**
 * Időablak felosztása egyforma részekre a párhuzamos lapozáshoz. A FlightLogger `from`/`to`
 * szűrője a teljes egészében az ablakba eső elemeket adja („utána kezdődik”, „előtte ér
 * véget”), ezért a részek vége `overlapMs`-mel átnyúlik a következőbe: a határon átívelő elem
 * sem marad ki. A külső határ az eredeti; az ismétlődést az azonosító szerinti szűrés kezeli.
 */
export function splitRange(fromMs: number, toMs: number, parts: number, overlapMs = DAY_MS): Array<readonly [number, number]> {
  const n = Math.max(1, Math.floor(parts))
  const step = (toMs - fromMs) / n
  return Array.from({ length: n }, (_, i) => [Math.round(fromMs + i * step), i === n - 1 ? toMs : Math.min(toMs, Math.round(fromMs + (i + 1) * step) + overlapMs)] as const)
}

/** Azonosító szerint egyedi elemek (az ablakok határán átfedő elemek miatt). */
export function uniqueById<T extends { readonly id: string }>(lists: ReadonlyArray<readonly T[]>): T[] {
  const seen = new Set<string>()
  const result: T[] = []
  for (const list of lists) {
    for (const item of list) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      result.push(item)
    }
  }
  return result
}

/** A lista legfeljebb `size` elemű darabokban. */
export function chunks<T>(list: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size))
}
