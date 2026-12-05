/**
 * A szándékosan elnyelt hibák segédje (refaktor-terv 6.4). A helyek a régi `.catch(() => …)` helyett ezt kapták; a
 * frissítési háló a mikrotaszk-ütemezést is látja (6.2 tanulsága), ezért az ütemezés egyezését is ellenőrizzük.
 */
import { describe, expect, it } from 'vitest'
import { ignored, ignoredAs, ignoreError } from '../../src/main/ignoredErrors'

/** Hány mikrotaszk-ütem után teljesül az ígéret. */
async function ticksUntilSettled(p: Promise<unknown>): Promise<number> {
  let settled = false
  void p.then(
    () => (settled = true),
    () => (settled = true),
  )
  let n = 0
  while (!settled) {
    await Promise.resolve()
    n++
  }
  return n
}

describe('ignoredErrors (6.4)', () => {
  it('az ignored a hiba helyett undefined-ot ad, az ignoredAs a megadott alapértéket', async () => {
    await expect(Promise.reject(new Error('x')).catch(ignored('cache'))).resolves.toBeUndefined()
    await expect(Promise.reject(new Error('x')).catch(ignoredAs('fallback', () => [] as string[]))).resolves.toEqual([])
    await expect(Promise.resolve(7).catch(ignoredAs('fallback', () => 0))).resolves.toBe(7)
    expect(() => ignoreError('cleanup', new Error('x'))).not.toThrow()
  })

  it('az ütemezés ugyanaz, mint a régi névtelen kezelőé (sikernél és hibánál is)', async () => {
    const fail = () => Promise.reject(new Error('x'))
    expect(await ticksUntilSettled(fail().catch(ignored('cache')))).toBe(await ticksUntilSettled(fail().catch(() => undefined)))
    expect(await ticksUntilSettled(fail().catch(ignoredAs('fallback', () => null)))).toBe(await ticksUntilSettled(fail().catch(() => null)))
    expect(await ticksUntilSettled(Promise.resolve(1).catch(ignored('cache')))).toBe(await ticksUntilSettled(Promise.resolve(1).catch(() => undefined)))
  })
})
