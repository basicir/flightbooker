import { describeTraceEntry, observeTrace, type TraceEntry } from '@core/engine/pipeline/trace'

/**
 * A motor lépésnaplója (refaktor-terv 3.6, csak a DEV árnyékszálában): a futás (`run`) utolsó kész tervének
 * bejegyzései soronként – szakasz, esemény, azonosítók, idő; név vagy komment nem. Utána az előző figyelő áll vissza.
 */
export function traceLines(run: () => void): readonly string[] {
  let last: readonly TraceEntry[] = []
  const previous = observeTrace((trace) => {
    last = trace
  })
  try {
    run()
  } finally {
    observeTrace(previous)
  }
  return last.map(describeTraceEntry)
}
