// @vitest-environment jsdom
import { act, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { click, goTo, mainButton, settle, startWeek, useUiHarness } from './harness'

/**
 * Rögzítési lista: az adat kora (ADT-08, HJ-073). 15 percnél régebbi adatnál a fő gomb „Frissítés, utána import”; a
 * feliratnak magától, a képernyő más változása nélkül, legfeljebb kb. egy perc késéssel kell átváltania (a képernyő
 * percenkénti órája). A teszt 16,5 percet léptet a hamis órán, ezért pillanatképet nem készít (a percre kerekített
 * kijelzések változnak). Igényt létrehozó forgatókönyv: egy fájl, egy teszt.
 */
async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
  await settle()
}

const FRESH_LABEL = /^Mind a FlightLoggerbe \(\d+\)$/

describe('felület: rögzítési lista – az adat kora (HJ-073)', () => {
  useUiHarness({ maxClockMs: 20 * 60_000 })

  it('15 perc után a fő gomb legfeljebb kb. egy percen belül magától „Frissítés, utána import” lesz', async () => {
    await startWeek()
    await goTo('Tervezet')
    await click(mainButton('Terv elfogadása'))
    await goTo('Rögzítési lista')
    await click(screen.getByRole('button', { name: /Adatok frissítése/ }))
    expect(mainButton(FRESH_LABEL)).toBeTruthy()
    // 14,5 perccel a frissítés után még friss az adat.
    await advance(14 * 60_000 + 30_000)
    expect(mainButton(FRESH_LABEL)).toBeTruthy()
    // 16,5 percnél már a frissítést kéri (egy ötperces óra itt még a régi feliratot mutatná).
    await advance(2 * 60_000)
    expect(mainButton('Frissítés, utána import')).toBeTruthy()
  }, 120_000)
})
