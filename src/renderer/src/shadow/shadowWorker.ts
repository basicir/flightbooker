import type { PlanInput } from '@core/engine/plan'
import { planLegacy } from '@core/engineLegacy'
import type { PlanResult } from '@core/model/planning'
import { planDifferences, type PlanDifferences } from './compare'

/**
 * Az árnyékfutás szála (refaktor-terv 3.0, csak a DEV-ben): a kapott bemenetre a befagyasztott motorral
 * is tervez, és összeveti az eredményt az új motoréval. Csak az eltérések útvonalát küldi vissza
 * (mezőnév és azonosító); semmit nem naplóz. Hálózatot nem ér.
 *
 * Az üzenet fajtája egyben a csomagolási őr jelölője (`tools/release/buildGuard.ts`): a fő kiadásban
 * ez a szál – és vele a befagyasztott motor – nem lehet benne.
 */

export interface ShadowRequest {
  readonly id: number
  readonly input: PlanInput
  /** Az új motor eredménye ugyanerre a bemenetre. */
  readonly result: PlanResult
}

export type ShadowResponse =
  | { readonly id: number; readonly kind: 'arnyekmotor-osszevetes'; readonly differences: PlanDifferences }
  | { readonly id: number; readonly kind: 'hiba' }

/** A szál globális objektuma (a DOM-típusok mellett a WebWorker-típusok nincsenek betöltve). */
const scope = self as unknown as { onmessage: ((event: MessageEvent<ShadowRequest>) => void) | null; postMessage(message: ShadowResponse): void }

scope.onmessage = (event) => {
  const { id, input, result } = event.data
  try {
    scope.postMessage({ id, kind: 'arnyekmotor-osszevetes', differences: planDifferences(result, planLegacy(input)) })
  } catch {
    // A hibaüzenet nem megy tovább: igényt vagy növendéket is megnevezhet.
    scope.postMessage({ id, kind: 'hiba' })
  }
}
