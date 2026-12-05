import { describeViolation, observeInvariants } from '@core/engine/pipeline/invariants'

/**
 * A motor invariánsainak sértései egy futás alatt (refaktor-terv 3.4, csak a DEV árnyékszálában). A sértés leírása
 * csak a szakaszt, a szabályt, az igény azonosítóját és a helyeit adja meg, nevet vagy kommentet nem.
 */
export interface InvariantFindings {
  /** A különböző sértések száma. */
  readonly count: number
  /** Az első sértések, például `tiers: twoPlaces req-… (deferred, unplaced)`. */
  readonly items: readonly string[]
}

/** Legfeljebb ennyi sértés kerül a részletek közé. */
export const MAX_INVARIANT_ITEMS = 30

/** A futás (`run`) alatt a szakaszok utáni ellenőrzés gyűjt; utána az előző figyelő áll vissza. */
export function invariantFindings(run: () => void): InvariantFindings {
  const found = new Set<string>()
  const previous = observeInvariants((stage, violations) => {
    for (const v of violations) found.add(describeViolation(stage, v))
  })
  try {
    run()
  } finally {
    observeInvariants(previous)
  }
  return { count: found.size, items: [...found].slice(0, MAX_INVARIANT_ITEMS) }
}
