/**
 * Két tervezési eredmény összevetése az árnyékfutáshoz (refaktor-terv 3.0). Az eltérést csak az
 * útvonalával jelzi – mezőnevek és azonosítók (igény, csapat, dilemma) –, az értékét soha: a
 * részletekben név, e-mail vagy foglalási komment nem lehet.
 */
export interface PlanDifferences {
  /** Az eltérések száma. */
  readonly count: number
  /** Az első eltérések útvonala, például `proposals[req-…].slot.start`. */
  readonly paths: readonly string[]
}

/** Legfeljebb ennyi útvonal kerül a részletek közé. */
export const MAX_DIFFERENCE_PATHS = 30

type Plain = Readonly<Record<string, unknown>>

const isPlain = (value: unknown): value is Plain => typeof value === 'object' && value !== null && !Array.isArray(value)

/** A tömbelem azonosítója: igény, csapat vagy saját azonosító. */
function keyOf(value: unknown): string | undefined {
  if (!isPlain(value)) return undefined
  const key = value['requestId'] ?? value['teamId'] ?? value['id']
  return typeof key === 'string' ? key : undefined
}

/** Azonosító szerint, ha minden elemnek egyedi azonosítója van; különben nincs. */
function byKey(list: readonly unknown[]): Map<string, unknown> | undefined {
  const map = new Map<string, unknown>()
  for (const item of list) {
    const key = keyOf(item)
    if (key === undefined || map.has(key)) return undefined
    map.set(key, item)
  }
  return map
}

class Collector {
  count = 0
  readonly paths: string[] = []
  add(path: string): void {
    this.count++
    if (this.paths.length < MAX_DIFFERENCE_PATHS) this.paths.push(path || '(az egész eredmény)')
  }
}

function walk(a: unknown, b: unknown, path: string, out: Collector): void {
  // A hiányzó és az `undefined` értékű mező ugyanaz (a szálak közti másolás egyiket sem változtatja).
  if (Object.is(a, b)) return
  if (Array.isArray(a) && Array.isArray(b)) {
    const ka = byKey(a)
    const kb = byKey(b)
    if (ka && kb) {
      for (const [key, value] of ka) walk(value, kb.get(key), `${path}[${key}]`, out)
      for (const key of kb.keys()) if (!ka.has(key)) out.add(`${path}[${key}]`)
      const common = [...ka.keys()].filter((key) => kb.has(key))
      const commonB = [...kb.keys()].filter((key) => ka.has(key))
      if (common.some((key, i) => key !== commonB[i])) out.add(`${path} (sorrend)`)
      return
    }
    for (let i = 0; i < Math.max(a.length, b.length); i++) walk(a[i], b[i], `${path}[${i}]`, out)
    return
  }
  if (isPlain(a) && isPlain(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()
    for (const key of keys) walk(a[key], b[key], path ? `${path}.${key}` : key, out)
    return
  }
  out.add(path)
}

/** Az új (`current`) és a befagyasztott (`legacy`) motor eredményének eltérései. */
export function planDifferences(current: unknown, legacy: unknown): PlanDifferences {
  const out = new Collector()
  walk(current, legacy, '', out)
  return { count: out.count, paths: out.paths }
}
