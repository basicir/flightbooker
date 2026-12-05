import { describe, expect, it } from 'vitest'
import { MAX_DIFFERENCE_PATHS, planDifferences } from '../../src/renderer/src/shadow/compare'

/** Árnyékfutás (refaktor-terv 3.0): az eltérés útvonala azonosítókkal, érték nélkül. */
describe('planDifferences', () => {
  const proposal = (requestId: string, start: string, label = 'Teszt Elek') => ({ requestId, label, slot: { start, end: 'x' } })

  it('egyező eredménynél nincs eltérés; a hiányzó és az undefined mező ugyanaz', () => {
    const a = { proposals: [proposal('r1', '08:00')], deferred: ['r2'], note: undefined }
    const b = { proposals: [proposal('r1', '08:00')], deferred: ['r2'] }
    expect(planDifferences(a, b)).toEqual({ count: 0, paths: [] })
  })

  it('azonosítós tömbben az igényazonosító szerint párosít, és csak az útvonalat adja', () => {
    const a = { proposals: [proposal('r1', '08:00', 'Kovács Béla'), proposal('r2', '10:00')] }
    const b = { proposals: [proposal('r1', '09:00', 'Nagy Anna'), proposal('r2', '10:00')] }
    const d = planDifferences(a, b)
    expect(d.paths).toEqual(['proposals[r1].label', 'proposals[r1].slot.start'])
    expect(d.paths.join(' ')).not.toMatch(/Kovács|Nagy|08:00|09:00/)
  })

  it('hiányzó és többlet elem, eltérő sorrend', () => {
    const a = { proposals: [proposal('r1', '08:00'), proposal('r2', '10:00'), proposal('r3', '12:00')] }
    const b = { proposals: [proposal('r3', '12:00'), proposal('r1', '08:00'), proposal('r4', '14:00')] }
    expect(planDifferences(a, b).paths).toEqual(['proposals[r2]', 'proposals[r4]', 'proposals (sorrend)'])
  })

  it('azonosító nélküli (vagy ismétlődő azonosítójú) tömbben index szerint', () => {
    expect(planDifferences({ deferred: ['r1', 'r2'] }, { deferred: ['r1'] }).paths).toEqual(['deferred[1]'])
    const w = (requestId: string, kind: string) => ({ requestId, kind })
    expect(planDifferences({ warnings: [w('r1', 'a'), w('r1', 'b')] }, { warnings: [w('r1', 'a'), w('r1', 'c')] }).paths).toEqual(['warnings[1].kind'])
  })

  it('a csapatot és a dilemmát a saját azonosítója szerint párosítja', () => {
    expect(planDifferences({ teams: [{ teamId: 't1', state: 'placed' }] }, { teams: [{ teamId: 't1', state: 'unplaced' }] }).paths).toEqual(['teams[t1].state'])
    expect(planDifferences({ dilemmas: [{ id: 'd1', type: 'competition' }] }, { dilemmas: [] }).paths).toEqual(['dilemmas[d1]'])
  })

  it('a számláló minden eltérést számol, a részletek közé csak az elsők kerülnek', () => {
    const many = (shift: number) => ({ deferred: Array.from({ length: 50 }, (_, i) => `r${i + shift}`) })
    const d = planDifferences(many(0), many(1))
    expect(d.count).toBe(50)
    expect(d.paths).toHaveLength(MAX_DIFFERENCE_PATHS)
  })
})
