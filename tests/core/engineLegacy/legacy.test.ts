import { describe, expect, it, vi } from 'vitest'
import type * as Engine from '../../../src/core/engine/plan'
import { planLegacy } from '../../../src/core/engineLegacy'
import type { Decision } from '../../../src/core/model/planning'
import { planDifferences } from '../../../src/renderer/src/shadow/compare'
import { richWorld } from '../../fixtures/randomWorld'

/**
 * Árnyékmotor (refaktor-terv 3.0): a befagyasztott másolat ugyanazt adja, mint a motor. Ha a 3–4. fázis
 * alatt egy viselkedés-commit csak az egyiket javítja, ez a teszt elbukik: a javítás mindkettőbe kell.
 *
 * A motort az aranyminta burka nélkül hívjuk (`vi.importActual`): itt két motor eredményét vetjük össze,
 * ugyanezeket a heteket a hívásnapló a `worlds.test.ts`-ben már rögzíti.
 */
const { plan } = await vi.importActual<typeof Engine>('../../../src/core/engine/plan')

const SEEDS = [1, 2, 3, 5, 8, 13, 21, 34]

// Hetenként négy teljes tervezés: a párhuzamos teljes futásban az alap 5 mp kevés lehet.
describe('befagyasztott motor (3.0)', { timeout: 30_000 }, () => {
  it.each(SEEDS)('gazdag hét %i: döntés nélkül és az ajánlott döntésekkel ugyanaz az eredmény', (seed) => {
    const world = richWorld(seed)
    const first = plan({ ...world, decisions: [] })
    expect(planDifferences(first, planLegacy({ ...world, decisions: [] }))).toEqual({ count: 0, paths: [] })

    const decisions: Decision[] = first.dilemmas.flatMap((d) => {
      const option = d.options.find((o) => o.id === d.recommendedOptionId)
      return option ? [option.decision, ...(option.also ?? [])] : []
    })
    const decided = { ...world, decisions }
    const legacy = planLegacy(decided)
    expect(legacy).toStrictEqual(plan(decided))
  })
})
