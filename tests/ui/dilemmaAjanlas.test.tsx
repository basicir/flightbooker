// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { click, describeScreen, goTo, mainButton, startWeek, useUiHarness } from './harness'

/**
 * Felületi háló (refaktor-terv 5.0): Dilemmák – versenyek eldöntése az ajánlás szerint, utána a rögzítési lista.
 * Igényt létrehozó forgatókönyv: egy fájl, egy teszt, mert az igény-azonosítók számlálója modulszintű.
 */
describe('felület: dilemmák az ajánlás szerint', () => {
  useUiHarness()

  it('versenyek eldöntése az ajánlás szerint', async () => {
    await startWeek()
    await goTo('Dilemmák')
    await click(mainButton('Versenyek eldöntése az ajánlás szerint'))
    expect(describeScreen()).toMatchSnapshot('Dilemmák az ajánlások után')
    await goTo('Rögzítési lista')
    expect(describeScreen()).toMatchSnapshot('Rögzítési lista az ajánlások után')
    await click(mainButton(/^Mind a FlightLoggerbe/))
    expect(describeScreen()).toMatchSnapshot('Rögzítési lista az export után')
  }, 90_000)
})
