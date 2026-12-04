import { describe, expect, it } from 'vitest'
import { decisionKey, sameDecisions, withoutDecisions } from '../../../src/core/draft/decisionList'
import { createWeekPlan, type WeekPlan } from '../../../src/core/draft/weekPlan'
import type { Decision } from '../../../src/core/model/planning'
import { at, DAYS, PLANNED_AT } from '../../fixtures/syntheticWeek'

/** A döntéslista érték szerinti kezelése (TRV-12, 9.3; HJ-030, HJ-031). Csak szintetikus adat. */
describe('döntéslista tartalom szerint', () => {
  const slot = { start: at(DAYS[1]!, '09:00'), end: at(DAYS[1]!, '10:45'), flightStart: at(DAYS[1]!, '09:30'), flightEnd: at(DAYS[1]!, '10:30'), resourceId: 'p1' }
  const a: Decision = { kind: 'assign', requestId: 'f1', slot, acceptWarnings: false }
  const b: Decision = { kind: 'defer', requestId: 'f2' }
  const c: Decision = { kind: 'assign', requestId: 'f3', slot, acceptWarnings: true, acceptedLimits: [] }
  const withDecisions = (decisions: Decision[]): WeekPlan => ({ ...createWeekPlan(DAYS[0]!, PLANNED_AT), decisions })

  it('a kulcs a mezők sorrendjétől független', () => {
    const { resourceId, ...rest } = slot
    const reordered = { acceptWarnings: false, slot: { resourceId, ...rest }, requestId: 'f1', kind: 'assign' } as Decision
    expect(decisionKey(reordered)).toBe(decisionKey(a))
    expect(decisionKey(c)).not.toBe(decisionKey(a))
  })

  it('HJ-030: dupla kattintásnál a második visszavonás nem törli a mögötte álló döntést', () => {
    const plan = withDecisions([a, b, c])
    // Mindkét kattintás a b-re szólt; az első után a lista már [a, c].
    const once = withoutDecisions(plan, [b])
    const twice = withoutDecisions(once, [b])
    expect(twice.decisions).toEqual([a, c])
    expect(twice).toBe(once)
  })

  it('ismétlődő döntésből annyit töröl, ahányat kértek', () => {
    const plan = withDecisions([a, b, { ...a }, c])
    expect(withoutDecisions(plan, [a]).decisions).toEqual([b, a, c])
    expect(withoutDecisions(plan, [a, a, c]).decisions).toEqual([b])
  })

  it('HJ-031: a döntéslista változása felismerhető (a számolás alatti kézi döntés)', () => {
    expect(sameDecisions([a, b], [{ ...a }, { ...b }])).toBe(true)
    expect(sameDecisions([a, b], [a, b, c])).toBe(false)
    expect(sameDecisions([a, b], [b, a])).toBe(false)
  })
})
