import { describe, expect, it } from 'vitest'
import type { PlanResult } from '@core/model/planning'
import { warningTotal } from '../../src/renderer/src/warningCount'

/** HJ-068: a figyelmeztetések száma mindenhol ugyanaz, és az oldal minden tételét számolja. */
describe('warningTotal (HJ-068)', () => {
  const w = { kind: 'missingData', message: 'x' } as PlanResult['warnings'][number]
  const result = {
    warnings: [w, w],
    proposals: [{ warnings: [w] }, { warnings: [] }, { warnings: [w, w] }] as unknown as PlanResult['proposals'],
    decisionIssues: [{ decisionIndex: 0, message: 'm' }] as unknown as PlanResult['decisionIssues'],
  }

  it('általános + foglaláshoz kötött + megdőlt döntés + adatfrissítési hiba', () => {
    expect(warningTotal(result, { errors: ['e1', 'e2'] })).toBe(2 + 3 + 1 + 2)
  })

  it('terv nélkül csak az adatfrissítési hibák', () => {
    expect(warningTotal(null, { errors: ['e1'] })).toBe(1)
    expect(warningTotal(null, null)).toBe(0)
  })
})
