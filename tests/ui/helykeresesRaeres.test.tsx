// @vitest-environment jsdom
import { screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DataBundle } from '../../src/core/model/dataBundle'
import { api } from '../../src/renderer/src/bridge'
import { click, goTo, settle, startWeek, useUiHarness } from './harness'

/**
 * „Van még hely?” ablak: a le nem jött ráérés (HJ-078). Ha a frissítésben a növendékek ráérése nem jött le (a pillanatkép
 * `availabilityFailed` listája), az ablak ne írja, hogy nincs megadva: a teendő az újbóli frissítés, mint a
 * figyelmeztetésekben (HJ-076). Igényt létrehozó forgatókönyv: egy fájl, egy teszt.
 */
function withFailedAvailabilities(bundle: DataBundle): DataBundle {
  const failed = Object.keys(bundle.progress)
  const availabilities = Object.fromEntries(Object.entries(bundle.snapshot.availabilities).filter(([id]) => !failed.includes(id)))
  return { ...bundle, snapshot: { ...bundle.snapshot, availabilities, availabilityFailed: failed } }
}

// A jsdom a <dialog> modális megnyitását nem ismeri: a teszthez elég, ha a nyitott állapotot jelzi.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute('open', '')
}
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute('open')
}

describe('felület: „Van még hely?” – a le nem jött ráérés (HJ-078)', () => {
  useUiHarness()
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('a le nem jött ráérést nem „nincs megadott”-nak írja, hanem újbóli frissítést kér', async () => {
    const refresh = api.refreshData.bind(api)
    vi.spyOn(api, 'refreshData').mockImplementation(async (...args: Parameters<typeof api.refreshData>) => withFailedAvailabilities(await refresh(...args)))
    await startWeek()
    await goTo('Tervezet')
    await click(screen.getByRole('button', { name: /Van még hely\?/ }))
    await settle()
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).queryAllByText(/nincs megadott ráérés/i)).toHaveLength(0)
    expect(within(dialog).getAllByText(/ráérése nem jött le/).length).toBeGreaterThan(0)
  }, 90_000)
})
