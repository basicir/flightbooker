import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type * as PlanModule from '../../src/core/engine/plan'
import { observeInvariants } from '../../src/core/engine/pipeline/invariants'
import { richWorld } from '../fixtures/randomWorld'

/**
 * Futásidő-keret (refaktor-terv 0.5): az átalakított motor legfeljebb 20%-kal lehet lassabb a
 * kiindulásnál. Gépfüggő mérés, ezért csak kérésre fut: `npm run perf:check` (a kiinduló érték
 * frissítése: `PERF_UPDATE=1 npm run perf:check`). A burok nélküli `plan`-t méri (a hívásnapló
 * lenyomatkészítése nem számít bele), a tesztek invariáns-figyelője (3.4) nélkül, ahogy a programban fut.
 */

const BASELINE = resolve('tests/golden/perf-baseline.json')
const SEEDS = Array.from({ length: 24 }, (_, i) => i + 1)
const ROUNDS = 5

describe.runIf(process.env.PERF_CHECK === '1')('futásidő-keret', () => {
  it('a gazdag heteken a motor legfeljebb 20%-kal lassabb a kiindulásnál', async () => {
    const { plan } = await vi.importActual<typeof PlanModule>('../../src/core/engine/plan')
    const observer = observeInvariants(undefined)
    onTestFinished(() => {
      observeInvariants(observer)
    })
    const inputs = SEEDS.map((s) => ({ ...richWorld(s), decisions: [] }))
    for (const i of inputs) plan(i) // bemelegítés
    const times: number[] = []
    for (let round = 0; round < ROUNDS; round++) {
      const started = performance.now()
      for (const i of inputs) plan(i)
      times.push(performance.now() - started)
    }
    const median = [...times].sort((a, b) => a - b)[Math.floor(ROUNDS / 2)]!
    if (process.env.PERF_UPDATE === '1' || !existsSync(BASELINE)) {
      writeFileSync(BASELINE, `${JSON.stringify({ medianMs: Math.round(median), seeds: SEEDS.length, rounds: ROUNDS, note: 'A fejlesztő gépén mérve (npm run perf:check).' }, null, 2)}\n`)
      console.log(`Futásidő kiinduló értéke rögzítve: ${Math.round(median)} ms`)
      return
    }
    const baseline = (JSON.parse(readFileSync(BASELINE, 'utf8')) as { medianMs: number }).medianMs
    console.log(`Futásidő: ${Math.round(median)} ms (kiinduló: ${baseline} ms, ${Math.round((median / baseline - 1) * 100)}%)`)
    expect(median).toBeLessThanOrEqual(baseline * 1.2)
  }, 120_000)
})
