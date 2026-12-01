import { createHash } from 'node:crypto'

/**
 * Kanonikus szerializálás az aranymintához (refaktor-terv 0.1): ugyanaz az érték mindig ugyanazt
 * a szöveget adja, függetlenül az objektumkulcsok sorrendjétől. A tömbök, a `Map` és a `Set`
 * sorrendje megmarad (a motor kimenetében a sorrend is viselkedés). Függvény, szimbólum, osztály-
 * példány (például `PlanningContext`) és körkörös hivatkozás nem szerializálható: ilyenkor
 * `Unhashable` hibát dob, és a hívás nem kerül az aranymintába.
 */

export class Unhashable extends Error {}

export function canonical(value: unknown): string {
  return write(value, new WeakSet())
}

function write(value: unknown, seen: WeakSet<object>): string {
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return JSON.stringify(value)
    case 'number':
      // -0 és 0 azonos (mint a JSON-ban); a NaN és a végtelen külön jelölést kap (a JSON null-t adna).
      return Number.isFinite(value) ? JSON.stringify(value) : `"§${String(value)}"`
    case 'undefined':
      return 'null'
    case 'bigint':
    case 'function':
    case 'symbol':
      throw new Unhashable(typeof value)
  }
  if (value === null) return 'null'
  const obj = value as object
  if (seen.has(obj)) throw new Unhashable('körkörös hivatkozás')
  seen.add(obj)
  try {
    if (Array.isArray(obj)) return `[${obj.map((x) => write(x, seen)).join(',')}]`
    if (obj instanceof Map) return `{"§map":[${[...obj].map(([k, v]) => `[${write(k, seen)},${write(v, seen)}]`).join(',')}]}`
    if (obj instanceof Set) return `{"§set":[${[...obj].map((x) => write(x, seen)).join(',')}]}`
    if (obj instanceof Date) return `{"§date":${JSON.stringify(Number.isNaN(obj.getTime()) ? 'invalid' : obj.toISOString())}}`
    const proto = Object.getPrototypeOf(obj)
    if (proto !== Object.prototype && proto !== null) throw new Unhashable(proto?.constructor?.name ?? 'példány')
    const entries = Object.entries(obj)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${write(v, seen)}`).join(',')}}`
  } finally {
    seen.delete(obj)
  }
}

/** Rövid lenyomat (64 bit): a manifestben ez áll a bemenet és a kimenet helyén. */
export function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}
