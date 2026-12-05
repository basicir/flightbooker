import type { PlanInput } from '@core/engine/plan'
import type { PlanResult } from '@core/model/planning'
import type { PlanDifferences } from './compare'
import type { InvariantFindings } from './invariantFindings'
import type { ShadowRequest, ShadowResponse } from './shadowWorker'

/**
 * Árnyékfutás a Foglalástervező DEV-ben (refaktor-terv 3.0). Csak a DEV-buildbe kerül: a fő kiadásban a
 * `@dev-tools/shadow` alias a shadowEngineDisabled.ts-re mutat (electron.vite.config.ts).
 *
 * Minden tervezés után külön szálon a befagyasztott (refaktor előtti) motorral is tervez, és összeveti a
 * két eredményt, az új motor invariánsait is ellenőrzi (3.4), és elkéri a lépésnaplóját (3.6). Sem a tervező szálat, sem a felületet nem
 * akasztja; ha közben újabb terv jön, csak a legutóbbit veti össze. Az állapotot a DEV-jelvény mutatja
 * (`ShadowBadge`).
 */
export type ShadowState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'running' }
  | { readonly kind: 'match'; readonly invariants: InvariantFindings; readonly trace: readonly string[] }
  | { readonly kind: 'mismatch'; readonly differences: PlanDifferences; readonly invariants: InvariantFindings; readonly trace: readonly string[] }
  /** A befagyasztott motor hibát dobott, vagy a szál nem indult el. */
  | { readonly kind: 'failed' }

let state: ShadowState = { kind: 'idle' }
const listeners = new Set<() => void>()

function setState(next: ShadowState): void {
  state = next
  for (const listener of listeners) listener()
}

/** A jelvény feliratkozása (`useSyncExternalStore`). */
export const shadowStore = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
  get: (): ShadowState => state,
}

type Job = Omit<ShadowRequest, 'id'>

let worker: Worker | null = null
let lastId = 0
/** A szálon futó összevetés azonosítója. */
let inFlight: number | null = null
/** A futás közben érkezett legújabb terv; a köztes tervek kimaradnak. */
let queued: Job | null = null

function startWorker(): Worker {
  const w = new Worker(new URL('./shadowWorker.ts', import.meta.url), { type: 'module' })
  w.onmessage = (event: MessageEvent<ShadowResponse>) => {
    const r = event.data
    if (r.id !== inFlight) return
    inFlight = null
    if (queued) {
      const job = queued
      queued = null
      send(job)
      return
    }
    if (r.kind === 'hiba') setState({ kind: 'failed' })
    else
      setState(
        r.differences.count === 0
          ? { kind: 'match', invariants: r.invariants, trace: r.trace }
          : { kind: 'mismatch', differences: r.differences, invariants: r.invariants, trace: r.trace },
      )
  }
  w.onerror = () => {
    w.terminate()
    worker = null
    inFlight = null
    queued = null
    setState({ kind: 'failed' })
  }
  return w
}

function send(job: Job): void {
  worker ??= startWorker()
  inFlight = ++lastId
  worker.postMessage({ ...job, id: inFlight } satisfies ShadowRequest)
}

/** A tervező hívja minden kész terv után (csak a DEV-ben van hatása). */
export function shadowCheck(input: PlanInput, result: PlanResult): void {
  if (typeof Worker === 'undefined') return
  setState({ kind: 'running' })
  if (inFlight !== null) queued = { input, result }
  else send({ input, result })
}
