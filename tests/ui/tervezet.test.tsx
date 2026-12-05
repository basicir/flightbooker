// @vitest-environment jsdom
import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { click, describeScreen, goTo, mainButton, settle, startWeek, useUiHarness } from './harness'

/**
 * Felületi háló (refaktor-terv 5.0): Tervezet – „Miért ide?”, mozgatás nyíllal, terv elfogadása, utána a rögzítési lista.
 * Igényt létrehozó forgatókönyv: egy fájl, egy teszt, mert az igény-azonosítók számlálója modulszintű.
 */
describe('felület: tervezet', () => {
  useUiHarness()

  it('„Miért ide?”, mozgatás nyíllal, terv elfogadása', async () => {
    await startWeek()
    await goTo('Tervezet')
    expect(describeScreen()).toMatchSnapshot('Tervezet')
    const block = screen.getAllByRole('button', { name: /^Demó Bence – .*Nyilakkal mozgatható\.$/ })[0]!
    fireEvent.keyDown(block, { key: 'Enter' })
    await settle()
    expect(describeScreen()).toMatchSnapshot('Tervezet: Miért ide?')
    fireEvent.keyDown(block, { key: 'ArrowRight' })
    await settle()
    expect(describeScreen()).toMatchSnapshot('Tervezet: jobbra mozgatva')
    await click(mainButton('Terv elfogadása'))
    expect(describeScreen()).toMatchSnapshot('Tervezet: elfogadva')
    await goTo('Rögzítési lista')
    expect(describeScreen()).toMatchSnapshot('Rögzítési lista az elfogadás után')
  }, 90_000)
})
