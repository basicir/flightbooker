// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { click, goTo, startWeek, useUiHarness } from './harness'

/**
 * Felületi háló: Dilemmák – a „Csak figyelmeztetéssel” és a „Nincs hely” kártya megmondja, miért nem jók az oktató szabad
 * időpontjai (9.2, HJ-088). A verseny-dilemmán nincs ilyen blokk: ezt a `dilemmaDontes` pillanatképe őrzi.
 * Igényt létrehozó forgatókönyv: egy fájl, egy teszt, mert az igény-azonosítók számlálója modulszintű.
 */
const SHOWS = /^(Csak figyelmeztetéssel|Nincs hely)/

describe('felület: miért nem jók az üresnek látszó időpontok', () => {
  useUiHarness()

  it('a figyelmeztetéses és a „nincs hely” dilemmán látszik', async () => {
    await startWeek()
    // Annyi igény, amennyi már nem fér el a héten.
    for (let round = 0; round < 2; round++) {
      const count = addButtons().length
      for (let i = 0; i < count; i++) await click(addButtons()[i]!)
    }
    await goTo('Dilemmák')
    const queue = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('main.content .queue-item')]
    const seen: Array<{ type: string; text: string | null }> = []
    for (let i = 0; i < queue().length; i++) {
      await click(queue()[i]!)
      const box = document.querySelector('main.content .free-times')
      expect(box !== null, queue()[i]!.textContent ?? '').toBe(SHOWS.test(queue()[i]!.textContent ?? ''))
      seen.push({ type: queue()[i]!.querySelector('.badge')?.textContent ?? '', text: box?.textContent ?? null })
    }
    expect(seen.some((s) => s.text !== null)).toBe(true)
    expect(seen).toMatchSnapshot('a dilemmák és a magyarázatuk')
  }, 90_000)
})

const addButtons = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('main.content button')].filter((b) => b.textContent?.trim() === '+ Igény')
