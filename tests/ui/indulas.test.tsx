// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { click, describeScreen, describeSidebar, mainButton, renderApp, settle, useUiHarness, waitForData } from './harness'

/** Felületi háló (refaktor-terv 5.0): indulás, Indítópult, hétváltás. */
describe('felület: indulás és hétváltás', () => {
  useUiHarness()

  it('indulás: az Indítópult a betöltött szintetikus adattal', async () => {
    renderApp()
    await waitForData()
    await settle()
    expect(describeSidebar()).toMatchSnapshot('oldalsáv')
    expect(describeScreen()).toMatchSnapshot('Indítópult')
  }, 60_000)

  it('hétváltás: a következő hét, majd vissza', async () => {
    renderApp()
    await waitForData()
    await settle()
    await click(mainButton('Következő hét'))
    expect(describeSidebar()).toMatchSnapshot('oldalsáv a következő héten')
    expect(describeScreen()).toMatchSnapshot('Indítópult a következő héten')
    await click(mainButton('Előző hét'))
    expect(describeScreen()).toMatchSnapshot('Indítópult vissza az aktuális héten')
  }, 60_000)
})
