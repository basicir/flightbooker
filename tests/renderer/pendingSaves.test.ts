import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWeekPlan, type WeekPlan } from '../../src/core/draft/weekPlan'
import { createPendingSaves } from '../../src/renderer/src/pendingSaves'
import { DAYS, PLANNED_AT } from '../fixtures/syntheticWeek'

/**
 * A tervezet késleltetett mentése hetenként (HJ-029, 4. fejezet: helyben tárolt tervezet). Csak szintetikus adat.
 */
describe('a tervezet függő mentései (HJ-029)', () => {
  const weekA: WeekPlan = createWeekPlan(DAYS[0]!, PLANNED_AT)
  const weekB: WeekPlan = createWeekPlan('2026-11-23', PLANNED_AT)
  const at = (plan: WeekPlan, updatedAt: string): WeekPlan => ({ ...plan, updatedAt })
  let saved: WeekPlan[]
  const save = (plan: WeekPlan): Promise<void> => {
    saved.push(plan)
    return Promise.resolve()
  }

  beforeEach(() => {
    saved = []
    vi.useFakeTimers()
  })
  afterEach(() => vi.useRealTimers())

  it('egymás utáni módosításokból egy mentés lesz, a legutolsó állapottal', () => {
    const saves = createPendingSaves({ save, delayMs: 300 })
    saves.schedule(at(weekA, '1'))
    saves.schedule(at(weekA, '2'))
    vi.advanceTimersByTime(299)
    expect(saved).toEqual([])
    vi.advanceTimersByTime(1)
    expect(saved.map((p) => p.updatedAt)).toEqual(['2'])
  })

  it('HJ-029: egy másik hét módosítása nem veti el az előző hét függő mentését', () => {
    const saves = createPendingSaves({ save, delayMs: 300 })
    saves.schedule(at(weekA, 'A'))
    vi.advanceTimersByTime(100)
    saves.schedule(at(weekB, 'B'))
    vi.advanceTimersByTime(300)
    expect(saved.map((p) => `${p.weekStart} ${p.updatedAt}`).sort()).toEqual([`${weekA.weekStart} A`, `${weekB.weekStart} B`])
  })

  it('HJ-029: bezárás előtt a függő mentés azonnal kiíródik, és a kiürítés megvárja', async () => {
    let finish: () => void = () => undefined
    const slow = (plan: WeekPlan): Promise<void> => {
      saved.push(plan)
      return new Promise((resolve) => (finish = resolve))
    }
    const saves = createPendingSaves({ save: slow, delayMs: 300 })
    saves.schedule(at(weekA, 'A'))
    let flushed = false
    const flushing = saves.flush().then(() => (flushed = true))
    expect(saved.map((p) => p.updatedAt)).toEqual(['A'])
    await Promise.resolve()
    expect(flushed).toBe(false)
    finish()
    await flushing
    expect(flushed).toBe(true)
    // A kiírt mentés nem fut le még egyszer az időzítőből.
    vi.advanceTimersByTime(1000)
    expect(saved).toHaveLength(1)
  })

  it('az azonnali mentés felváltja a hét függő mentését; a visszaállítás elveti a függőket', () => {
    const saves = createPendingSaves({ save, delayMs: 300 })
    saves.schedule(at(weekA, 'régi'))
    void saves.saveNow(at(weekA, 'új'))
    saves.schedule(at(weekB, 'B'))
    saves.cancelAll()
    vi.advanceTimersByTime(1000)
    expect(saved.map((p) => p.updatedAt)).toEqual(['új'])
  })

  it('a mentés hibáját és sikerét jelzi', async () => {
    const onError = vi.fn()
    const onSaved = vi.fn()
    const saves = createPendingSaves({ save: () => Promise.reject(new Error('lemez tele')), delayMs: 300, onError, onSaved })
    saves.schedule(weekA)
    await saves.flush()
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onSaved).not.toHaveBeenCalled()
  })
})
