import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, within, type RenderResult } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, vi } from 'vitest'
import { lookupAirport } from '../../src/core/airports/lookup'
import { createDemoSettings } from '../../src/core/demo/demoData'
import { createBrowserDemoApi } from '../../src/renderer/src/browserDemo/browserDemoApi'
import { App } from '../../src/renderer/src/App'
import { api } from '../../src/renderer/src/bridge'
import { HelpProvider } from '../../src/renderer/src/help/HelpPanel'
import { AppProvider } from '../../src/renderer/src/state'
import { UpdateGate } from '../../src/renderer/src/update/UpdateGate'

/**
 * Felületi háló (refaktor-terv 5.0): a teljes felület a böngészős előnézet szintetikus adatával
 * (`browserDemoApi`). Az óra és az időzítők hamisak, a teszt lépteti őket (`settle`): így a késleltetett
 * újratervezés, mentés és útvonal-időjárás mindig ugyanabban a sorrendben fut, a gép terhelésétől függetlenül.
 * A valódi aszinkron betöltést (a feladatsor-fájlok és a repülőtér-adatbázis modulja) a fájl elején előre elvégzi.
 */
export const FIXED_NOW = '2026-11-16T07:30:00.000Z'
/** A rögzített idő hete (hétfő). */
const FIXED_WEEK = '2026-11-16'
/** Egy lépés a hamis órán. */
const STEP_MS = 100
/** Ennyi ideig nem változó DOM számít nyugalomnak: hosszabb a felület leghosszabb késleltetésénél (500 ms). */
const QUIET_MS = 1_000
/** Egy teszt legfeljebb ennyit léptethet az órán, hogy a percre kerekített kijelzések ne változzanak. */
const MAX_TEST_CLOCK_MS = 55_000

// A jsdom-ból hiányzó böngésző-API-k: a felület a méretet és a görgetést csak megjelenítéshez használja.
class NoopResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver ??= NoopResizeObserver as unknown as typeof ResizeObserver
Element.prototype.scrollIntoView ??= function scrollIntoView(): void {}
window.scrollTo = (): void => {}
// A megerősítő ablak (például döntés visszavonása) mindig „igen”.
window.confirm = (): boolean => true

/**
 * A tesztfájl közös előkészítése. `maxClockMs`: ennyit léptethet egy teszt a hamis órán; az alapnál többet csak az a teszt,
 * amely az idő múlását vizsgálja, és utána nem készít percre kerekített kijelzést tartalmazó pillanatképet.
 */
export function useUiHarness(options: { readonly maxClockMs?: number } = {}): void {
  const maxClockMs = options.maxClockMs ?? MAX_TEST_CLOCK_MS
  beforeAll(async () => {
    await createBrowserDemoApi().refreshData(FIXED_WEEK, createDemoSettings(FIXED_WEEK, FIXED_NOW))
    await lookupAirport('LHBP')
  })
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'], now: new Date(FIXED_NOW) })
    await api.resetAll()
  })
  afterEach(() => {
    cleanup()
    const elapsed = Date.now() - Date.parse(FIXED_NOW)
    vi.useRealTimers()
    if (elapsed > maxClockMs) throw new Error(`A teszt ${elapsed} ms-ot léptetett a hamis órán (legfeljebb ${maxClockMs}).`)
  })
}

/** Egy lépés a hamis órán; a közben ütemezett React-munka is lefut. */
async function step(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(STEP_MS)
  })
}

/** A felület úgy, ahogy a `main.tsx` indítja. */
export function renderApp(): RenderResult {
  return render(
    <StrictMode>
      <UpdateGate>
        <AppProvider>
          <HelpProvider>
            <App />
          </HelpProvider>
        </AppProvider>
      </UpdateGate>
    </StrictMode>,
  )
}

/** Megvárja, hogy az adatok betöltődjenek (az oldalsáv „Adatok: …” felirata). */
export async function waitForData(): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (screen.queryByText(/^Adatok: /)) return
    await step()
  }
  throw new Error('Az adatok nem töltődtek be.')
}

/** Megvárja, hogy a felület megnyugodjon: a DOM `QUIET_MS` ideig nem változik a hamis órán. */
export async function settle(): Promise<void> {
  let previous = document.body.innerHTML
  let quiet = 0
  for (let elapsed = 0; elapsed < 30_000; elapsed += STEP_MS) {
    await step()
    const current = document.body.innerHTML
    if (current !== previous) {
      previous = current
      quiet = 0
    } else if ((quiet += STEP_MS) >= QUIET_MS) return
  }
  throw new Error('A felület nem nyugodott meg.')
}

/** Navigáció az oldalsávon, majd megnyugvás. */
export async function goTo(label: string): Promise<void> {
  const nav = screen.getByRole('navigation', { name: 'Fő navigáció' })
  const button = [...nav.querySelectorAll('button')].find((b) => b.querySelector('span:not(.nav-step):not(.nav-count)')?.textContent === label)
  if (!button) throw new Error(`Nincs ilyen menüpont: ${label}`)
  fireEvent.click(button)
  await settle()
}

const KEPT_ATTRIBUTES = ['role', 'type', 'title', 'placeholder', 'disabled', 'checked', 'selected', 'href', 'colspan', 'rowspan', 'open', 'inert', 'draggable']

/**
 * Az ennél hosszabb leírású táblázat (az időjárás óránkénti adatai) a pillanatképben csak a sorszámával és a
 * lenyomatával szerepel: a változás így is kiderül, a pillanatkép kezelhető méretű marad.
 */
const LARGE_TABLE_LINES = 100

/** FNV-1a lenyomat (32 bit, hexa): a nagy táblázat változását jelzi a pillanatképben. */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/** A React `useId` azonosítói a fa alakjától függnek (összetevő kiemelésekor változnak): egységes jelre cseréljük. */
const normalizeIds = (text: string): string => text.replace(/«r[0-9a-z]+»|:r[0-9a-z]+:|_r_[0-9a-z]+_/g, '«id»')

/**
 * A DOM tömör, soronkénti leírása a pillanatképhez: elem, osztályok, a jelentéssel bíró attribútumok
 * (`aria-*` és `data-*` is), az űrlapmezők értéke és a szöveg. Az SVG belsejét (rajzolt görbék) kihagyja.
 */
export function describeDom(root: Element, collapse = true): string {
  const lines: string[] = []
  const visit = (node: Node, depth: number): void => {
    const pad = '  '.repeat(depth)
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent?.replace(/\s+/g, ' ').trim()
      if (text) lines.push(`${pad}"${text}"`)
      return
    }
    if (!(node instanceof Element)) return
    const tag = node.tagName.toLowerCase()
    if (tag === 'style' || tag === 'script') return
    const parts = [tag]
    const cls = node.getAttribute('class')
    if (cls) parts.push(...cls.split(/\s+/).filter(Boolean).map((c) => `.${c}`))
    for (const a of [...node.attributes].sort((x, y) => x.name.localeCompare(y.name))) {
      if (a.name === 'class' || a.name === 'style' || a.name === 'id' || a.name === 'for') continue
      if (KEPT_ATTRIBUTES.includes(a.name) || a.name.startsWith('aria-') || a.name.startsWith('data-')) {
        parts.push(a.value === '' ? `[${a.name}]` : `[${a.name}=${a.value.replace(/\s+/g, ' ')}]`)
      }
    }
    if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement) {
      parts.push(`{value=${node.value}}`)
      if (node instanceof HTMLInputElement && (node.type === 'checkbox' || node.type === 'radio')) parts.push(`{checked=${node.checked}}`)
    }
    if (collapse && tag === 'table') {
      const inner = describeDom(node, false)
      const count = inner.split('\n').length
      if (count > LARGE_TABLE_LINES) {
        parts.push(`{${count} sor, #${fnv1a(inner)}}`)
        lines.push(pad + parts.join(''))
        return
      }
    }
    lines.push(pad + parts.join(''))
    if (tag === 'svg') return
    for (const child of node.childNodes) visit(child, depth + 1)
  }
  visit(root, 0)
  return normalizeIds(lines.join('\n'))
}

/** A fő tartalom (az épp nyitott képernyő) leírása. */
export function describeScreen(): string {
  const main = document.querySelector('main.content')
  if (!main) throw new Error('Nincs fő tartalom.')
  return describeDom(main)
}

/** Az oldalsáv leírása (menü, számlálók, frissesség). */
export function describeSidebar(): string {
  return describeDom(screen.getByRole('navigation', { name: 'Fő navigáció' }))
}

/** Gomb a fő tartalomban a felirata (vagy `aria-label`-je) szerint. */
export function mainButton(name: string | RegExp): HTMLElement {
  const main = document.querySelector('main.content') as HTMLElement
  return within(main).getByRole('button', { name })
}

/** Kattintás, majd megnyugvás. */
export async function click(element: Element): Promise<void> {
  fireEvent.click(element)
  await settle()
}

/** Elindul a felület, betöltődik az adat, és a heti igényekre mindenki felkerül egy igénnyel („Mindenki”). */
export async function startWeek(): Promise<void> {
  renderApp()
  await waitForData()
  await settle()
  await goTo('Heti igények')
  await click(mainButton('Mindenki'))
}
