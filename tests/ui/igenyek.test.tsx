// @vitest-environment jsdom
import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { click, describeScreen, describeSidebar, mainButton, startWeek, useUiHarness } from './harness'

/**
 * Felületi háló (refaktor-terv 5.0): Heti igények – mindenki felkerül, plusz igény, levétel és visszavonás.
 * Igényt létrehozó forgatókönyv: egy fájl, egy teszt, mert az igény-azonosítók számlálója modulszintű.
 */
describe('felület: heti igények', () => {
  useUiHarness()

  it('mindenki felkerül, plusz igény, levétel és visszavonás', async () => {
    await startWeek()
    expect(describeSidebar()).toMatchSnapshot('oldalsáv')
    expect(describeScreen()).toMatchSnapshot('Heti igények')
    await click(screen.getAllByRole('button', { name: '+ Igény' })[0]!)
    expect(describeScreen()).toMatchSnapshot('plusz igény')
    await click(screen.getAllByRole('button', { name: 'Levétel' })[5]!)
    expect(describeScreen()).toMatchSnapshot('levétel után')
    await click(mainButton('Visszavonás'))
    expect(describeScreen()).toMatchSnapshot('visszavonás után')
  }, 90_000)
})
