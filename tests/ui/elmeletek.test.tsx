// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { describeScreen, goTo, startWeek, useUiHarness } from './harness'

/**
 * Felületi háló (refaktor-terv 5.0): Elméletek és Figyelmeztetések a kitöltött héten.
 * Igényt létrehozó forgatókönyv: egy fájl, egy teszt, mert az igény-azonosítók számlálója modulszintű.
 */
describe('felület: elméletek és figyelmeztetések', () => {
  useUiHarness()

  it('a kitöltött hét elméletei és figyelmeztetései', async () => {
    await startWeek()
    await goTo('Elméletek')
    expect(describeScreen()).toMatchSnapshot('Elméletek')
    await goTo('Figyelmeztetések')
    expect(describeScreen()).toMatchSnapshot('Figyelmeztetések')
  }, 90_000)
})
