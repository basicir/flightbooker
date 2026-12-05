// @vitest-environment jsdom
import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { click, describeScreen, describeSidebar, goTo, mainButton, startWeek, useUiHarness } from './harness'

const TABS = ['Növendékek', 'Gépek', 'Termek', 'Munkaidő', 'Limitek', 'Időjárás', 'Repülőtér', 'Tervezés', 'Súlyok', 'Adatforrás', 'FlightLogger-import', 'Frissítés']

/**
 * Felületi háló (refaktor-terv 5.0): Beállítások – minden fül, egy növendék preferált gépe (mentés és újratervezés), a
 * kézi FlightLogger-felvitel és a rögzítési lista kézi módban.
 * Igényt létrehozó forgatókönyv: egy fájl, egy teszt, mert az igény-azonosítók számlálója modulszintű.
 */
describe('felület: beállítások', () => {
  useUiHarness()

  it('minden fül, módosítás mentése, kézi felvitel', async () => {
    await startWeek()
    await goTo('Beállítások')
    for (const tab of TABS) {
      await click(screen.getByRole('tab', { name: tab }))
      expect(describeScreen()).toMatchSnapshot(`Beállítások: ${tab}`)
    }
    await click(screen.getByRole('tab', { name: 'Növendékek' }))
    await click(screen.getAllByRole('button', { name: 'HA-DPB: engedélyezett' })[0]!)
    expect(describeScreen()).toMatchSnapshot('Növendékek: mentetlen módosítás')
    await click(mainButton('Mentés'))
    expect(describeSidebar()).toMatchSnapshot('oldalsáv a mentés után')
    expect(describeScreen()).toMatchSnapshot('Növendékek: mentve')
    await goTo('Tervezet')
    expect(describeScreen()).toMatchSnapshot('Tervezet a módosítás után')
    await goTo('Beállítások')
    await click(screen.getByRole('tab', { name: 'FlightLogger-import' }))
    await click(screen.getByRole('radio', { name: /^Kézi – a mezők másolásával/ }))
    await click(mainButton('Mentés'))
    await goTo('Rögzítési lista')
    expect(describeScreen()).toMatchSnapshot('Rögzítési lista kézi módban')
  }, 120_000)
})
