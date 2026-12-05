import { describe, expect, it } from 'vitest'
import { compareCandidates, type SlotCandidate } from '../../../src/core/engine'

const candidate = (over: Partial<SlotCandidate>): SlotCandidate => ({
  slot: { start: '2030-03-05T08:00:00Z', end: '2030-03-05T10:15:00Z', resourceId: 'ac-1' },
  date: '2030-03-05',
  minutes: 9 * 60,
  placeId: 'ac-1',
  status: 'warning',
  hardCodes: [],
  severity: 0,
  overrides: [],
  approvals: [],
  acceptedLimits: [],
  score: 50,
  warningLevel: 0,
  ...over,
})

describe('a térkép „Legjobb helyek” sorrendje (HJ-060)', () => {
  it('figyelmeztetéses helyek közül az enyhébb figyelmeztetés jön előbb, a pont csak utána – mint a motornál (H22)', () => {
    const twoWarnings = candidate({ approvals: ['Kettős foglalás: oktató', 'Kettős foglalás: gép'], warningLevel: 4, score: 44 })
    const oneWarning = candidate({ date: '2030-03-07', approvals: ['Kettős foglalás: gép'], warningLevel: 2, score: 31 })
    expect([twoWarnings, oneWarning].sort(compareCandidates)[0]).toBe(oneWarning)
  })

  it('azonos figyelmeztetésnél a magasabb pont jön előbb', () => {
    const low = candidate({ warningLevel: 2, score: 31 })
    const high = candidate({ date: '2030-03-07', warningLevel: 2, score: 44 })
    expect([low, high].sort(compareCandidates)[0]).toBe(high)
  })
})
