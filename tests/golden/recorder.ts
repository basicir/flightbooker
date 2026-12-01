import { canonical, digest, Unhashable } from './canonical'

/**
 * A hívásnapló-aranyminta rögzítője (refaktor-terv 0.1). A `tests/golden/setup.ts` a motor nyilvános
 * belépési pontjait ezzel a burokkal cseréli le: minden hívásnál a bemenet és a kimenet kanonikus
 * lenyomata ide kerül, tesztfájlonként. Csak a legkülső hívás számít (ha a `trialPlan` hívja a
 * `plan`-t, csak a `trialPlan` hívása kerül be): így a refaktor szabadon átrendezheti a belső
 * hívásokat, a tesztek által látott viselkedés viszont rögzített.
 */

/** `modul.függvény` → bemenet-lenyomat → kimenet-lenyomat. */
export type CallLog = Record<string, Record<string, string>>

const calls = new Map<string, Map<string, string>>()
/** Ugyanarra a bemenetre egy futáson belül más kimenet: a függvény nem determinisztikus. */
const unstable: string[] = []
let depth = 0
let dumpDir: string | undefined
let dumpWrite: ((key: string, text: string) => void) | undefined

/** `GOLDEN_DUMP`: a kanonikus kimenetek is kiíródnak (eltérés kereséséhez, `npm run golden:diff`). */
export function setDump(dir: string, write: (key: string, text: string) => void): void {
  dumpDir = dir
  dumpWrite = write
}

export function takeLog(): { log: CallLog; unstable: string[] } {
  const log: CallLog = {}
  for (const [fn, byInput] of [...calls].sort(([a], [b]) => (a < b ? -1 : 1))) {
    log[fn] = Object.fromEntries([...byInput].sort(([a], [b]) => (a < b ? -1 : 1)))
  }
  return { log, unstable: [...unstable] }
}

function wrap(name: string, fn: (...args: unknown[]) => unknown): (...args: unknown[]) => unknown {
  return function wrapped(this: unknown, ...args: unknown[]): unknown {
    if (depth > 0) return fn.apply(this, args)
    let input: string | undefined
    try {
      input = digest(canonical(args))
    } catch (error) {
      if (!(error instanceof Unhashable)) throw error
    }
    // Nem szerializálható bemenetnél (például visszahívó függvény) ez a hívás nem rögzíthető; ilyenkor a
    // belőle induló belépési pont-hívások számítanak legkülsőnek (a `findOpenings` próbatervei).
    if (input === undefined) return fn.apply(this, args)
    let value: unknown
    let thrown: { error: unknown } | undefined
    depth++
    try {
      value = fn.apply(this, args)
    } catch (error) {
      thrown = { error }
    } finally {
      depth--
    }
    let text: string | undefined
    if (thrown) {
      // A dobott hiba is viselkedés: az üzenete kerül a lenyomatba.
      text = `!throw:${thrown.error instanceof Error ? thrown.error.message : String(thrown.error)}`
    } else {
      try {
        text = canonical(value)
      } catch (error) {
        // A kimenet nem szerializálható (például függvényt ad vissza): a hívás kimarad.
        if (!(error instanceof Unhashable)) throw error
      }
    }
    if (text !== undefined) {
      const out = digest(text)
      const byInput = calls.get(name) ?? new Map<string, string>()
      calls.set(name, byInput)
      const before = byInput.get(input)
      if (before !== undefined && before !== out) unstable.push(`${name} ${input}`)
      byInput.set(input, out)
      if (dumpDir && dumpWrite) dumpWrite(`${name}.${input}`, text)
    }
    if (thrown) throw thrown.error
    return value
  }
}

/**
 * A modul megadott (vagy minden) exportált függvényét burokba teszi. Osztályt és nem függvényt nem
 * bánt; a `skip` listában lévőket sem (például időtől függő alapértékű függvény).
 */
export function wrapModule<T extends Record<string, unknown>>(module: string, mod: T, pick?: { only?: readonly string[]; skip?: readonly string[] }): T {
  const out: Record<string, unknown> = { ...mod }
  for (const [key, value] of Object.entries(mod)) {
    if (typeof value !== 'function') continue
    if (/^class[\s{]/.test(Function.prototype.toString.call(value))) continue
    if (pick?.only && !pick.only.includes(key)) continue
    if (pick?.skip?.includes(key)) continue
    out[key] = wrap(`${module}.${key}`, value as (...args: unknown[]) => unknown)
  }
  return out as T
}
