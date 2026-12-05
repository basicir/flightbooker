import { describe, expect, it } from 'vitest'
import { createPlanEnv } from '../../src/core/engine/pipeline/env'
import { checkStage } from '../../src/core/engine/pipeline/invariants'
import { createPlanState, defer } from '../../src/core/engine/pipeline/state'
import { endStage, observeTrace } from '../../src/core/engine/pipeline/trace'
import { invariantFindings, MAX_INVARIANT_ITEMS } from '../../src/renderer/src/shadow/invariantFindings'
import { traceLines } from '../../src/renderer/src/shadow/traceLines'
import { baseSettings, baseSnapshot, flight } from '../fixtures/syntheticWeek'

/**
 * Az árnyékszál invariáns-gyűjtése (refaktor-terv 3.4): a futás alatti sértések leírása, egyszer, legfeljebb
 * 30 tétellel, és utána az előző figyelő (a tesztekben a hibát dobó) áll vissza. A motort nem hívja (az az
 * aranymintába is beírna): a szakasz utáni ellenőrzést egy üres állapoton hívja meg.
 */

const envOf = (count: number) =>
  createPlanEnv({ snapshot: baseSnapshot(), settings: baseSettings(), requests: Array.from({ length: count }, (_, i) => flight(`r${i}`, 'n1')), decisions: [] }, new Set())

describe('az árnyékszál invariáns-gyűjtése (3.4)', () => {
  it('a sértéseket egyszer gyűjti, a szakasszal, a szabállyal és az azonosítóval', () => {
    const env = envOf(2)
    const state = createPlanState()
    const found = invariantFindings(() => {
      checkStage('final', env, state)
      checkStage('final', env, state)
    })
    expect(found).toEqual({ count: 2, items: ['final: noPlace r0', 'final: noPlace r1'] })
  })

  it('sértés nélkül üres, és a részletek legfeljebb 30 tételt mutatnak', () => {
    expect(invariantFindings(() => checkStage('tiers', envOf(3), createPlanState()))).toEqual({ count: 0, items: [] })
    const many = invariantFindings(() => checkStage('final', envOf(MAX_INVARIANT_ITEMS + 5), createPlanState()))
    expect(many.count).toBe(MAX_INVARIANT_ITEMS + 5)
    expect(many.items).toHaveLength(MAX_INVARIANT_ITEMS)
  })

  it('utána – hiba után is – az előző figyelő áll vissza', () => {
    const env = envOf(1)
    expect(() =>
      invariantFindings(() => {
        throw new Error('a futás elszállt')
      }),
    ).toThrow('a futás elszállt')
    // A tesztek figyelője (tests/setupInvariants.ts) hibát dob a sértésnél.
    expect(() => checkStage('final', env, createPlanState())).toThrow('A motor invariánsa sérült')
  })
})

describe('az árnyékszál lépésnaplója (3.6)', () => {
  /** Egy kész futás: minden igény halasztva (a döntés sorszámával), a szakaszok végével. */
  const finished = (ids: readonly string[]): (() => void) => {
    const env = createPlanEnv({ snapshot: baseSnapshot(), settings: baseSettings(), requests: ids.map((id) => flight(id, 'n1')), decisions: [] }, new Set())
    const state = createPlanState()
    return () => {
      ids.forEach((id, i) => defer(state, id, i))
      endStage('decisions', env, state)
      endStage('final', env, state)
    }
  }

  it('a futás utolsó kész tervének bejegyzései soronként, a szakasszal', () => {
    const first = finished(['a'])
    const second = finished(['b', 'c'])
    const lines = traceLines(() => {
      first()
      second()
    })
    expect(lines).toEqual(['decisions: deferred b döntés #0', 'decisions: deferred c döntés #1'])
  })

  it('kész terv nélkül üres, és utána – hiba után is – az előző figyelő áll vissza', () => {
    expect(traceLines(() => undefined)).toEqual([])
    expect(() =>
      traceLines(() => {
        throw new Error('a futás elszállt')
      }),
    ).toThrow('a futás elszállt')
    // A tesztekben nincs lépésnapló-figyelő.
    expect(observeTrace(undefined)).toBeUndefined()
  })
})
