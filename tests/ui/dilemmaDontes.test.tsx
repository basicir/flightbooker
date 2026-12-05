// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { click, describeScreen, describeSidebar, goTo, mainButton, startWeek, useUiHarness } from './harness'

/**
 * Felületi háló (refaktor-terv 5.0): Dilemmák – a nem ajánlott lehetőség, a tervezet, majd a döntés visszavonása.
 * Igényt létrehozó forgatókönyv: egy fájl, egy teszt, mert az igény-azonosítók számlálója modulszintű.
 */
describe('felület: dilemma döntése', () => {
  useUiHarness()

  it('a nem ajánlott lehetőség, majd a döntés visszavonása', async () => {
    await startWeek()
    await goTo('Dilemmák')
    expect(describeScreen()).toMatchSnapshot('Dilemmák')
    const options = document.querySelectorAll('main.content button.option')
    await click(options[1]!)
    expect(describeSidebar()).toMatchSnapshot('oldalsáv a döntés után')
    expect(describeScreen()).toMatchSnapshot('Dilemmák a döntés után')
    await goTo('Tervezet')
    expect(describeScreen()).toMatchSnapshot('Tervezet a döntés után')
    await goTo('Dilemmák')
    await click(mainButton('visszavonás'))
    expect(describeSidebar()).toMatchSnapshot('oldalsáv a visszavonás után')
    expect(describeScreen()).toMatchSnapshot('Dilemmák a visszavonás után')
  }, 90_000)
})
