import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createImportRefresher, type ImportRefreshState } from '../../src/renderer/src/importRefresh'

/** Importcsomag utáni frissítés (FLI-08, HJ-033): az elnyelt visszatérés nem vész el. */
describe('import utáni frissítés (HJ-033)', () => {
  let state: ImportRefreshState
  let refreshes: number
  const setup = () => {
    refreshes = 0
    return createImportRefresher({ state: () => state, refresh: () => refreshes++, minIntervalMs: 30_000, now: () => Date.now() })
  }
  beforeEach(() => {
    vi.useFakeTimers()
    state = 'ready'
  })
  afterEach(() => vi.useRealTimers())

  it('visszatéréskor frissít; a korláton belüli második visszatérés nem azonnal', () => {
    const r = setup()
    r.tick()
    expect(refreshes).toBe(1)
    vi.advanceTimersByTime(10_000)
    r.tick()
    expect(refreshes).toBe(1)
  })

  it('HJ-033: a korláton belül elnyelt visszatérés a korlát lejártakor pótlódik', () => {
    const r = setup()
    // Mentés előtti visszanézés…
    r.tick()
    vi.advanceTimersByTime(10_000)
    // …majd a mentés után 30 mp-en belül visszatér.
    r.tick()
    vi.advanceTimersByTime(19_999)
    expect(refreshes).toBe(1)
    vi.advanceTimersByTime(1)
    expect(refreshes).toBe(2)
    // Ismételt visszatérések a korláton belül egy pótlást adnak.
    r.tick()
    r.tick()
    vi.advanceTimersByTime(30_000)
    expect(refreshes).toBe(3)
  })

  it('HJ-033: futó frissítés alatti visszatérés után a frissítés végén még egyszer frissít', () => {
    const r = setup()
    r.tick()
    expect(refreshes).toBe(1)
    state = 'busy'
    vi.advanceTimersByTime(40_000)
    r.tick()
    expect(refreshes).toBe(1)
    state = 'ready'
    r.refreshEnded()
    expect(refreshes).toBe(2)
  })

  it('visszatérés nélkül a frissítés vége nem indít újat; nyitott importtétel nélkül nincs pótlás', () => {
    const r = setup()
    r.tick()
    vi.advanceTimersByTime(40_000)
    r.refreshEnded()
    expect(refreshes).toBe(1)
    vi.advanceTimersByTime(5_000)
    r.tick()
    expect(refreshes).toBe(2)
    vi.advanceTimersByTime(5_000)
    r.tick()
    // A tételek közben lezárultak: a pótlás elmarad.
    state = 'off'
    vi.advanceTimersByTime(30_000)
    expect(refreshes).toBe(2)
    r.tick()
    expect(refreshes).toBe(2)
  })

  it('a leállítás után a függő pótlás nem fut le', () => {
    const r = setup()
    r.tick()
    r.tick()
    r.dispose()
    vi.advanceTimersByTime(60_000)
    expect(refreshes).toBe(1)
  })
})
