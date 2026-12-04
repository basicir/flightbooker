import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { guardWindowClose, type ClosableWindow } from '../../src/main/closeGuard'

/** Bezárás előtti mentés (HJ-029): az ablak a felület jelzéséig, legfeljebb a határidőig vár. */
describe('bezárás előtti kiürítés (HJ-029)', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const fakeWindow = () => {
    let listener: ((event: { preventDefault(): void }) => void) | undefined
    const win = {
      closed: 0,
      on: (_e: 'close', l: (event: { preventDefault(): void }) => void) => (listener = l),
      close: () => {
        win.closed++
      },
      isDestroyed: () => false,
      /** A felhasználó bezárja az ablakot: igaz, ha a bezárás megtörténhet. */
      tryClose: (): boolean => {
        let prevented = false
        listener!({ preventDefault: () => (prevented = true) })
        return !prevented
      },
    }
    return win satisfies ClosableWindow
  }

  it('a bezárás a felület jelzéséig vár, utána az ablak bezárul', async () => {
    const win = fakeWindow()
    let ready: () => void = () => undefined
    const requestFlush = vi.fn(() => new Promise<void>((resolve) => (ready = resolve)))
    guardWindowClose(win, { requestFlush, isQuitting: () => false, quit: vi.fn() })
    expect(win.tryClose()).toBe(false)
    // Ismételt bezárási kísérlet közben nem kér újabb kiürítést.
    expect(win.tryClose()).toBe(false)
    expect(requestFlush).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(win.closed).toBe(0)
    ready()
    await vi.advanceTimersByTimeAsync(0)
    expect(win.closed).toBe(1)
    // A kiürítés után a bezárás átmegy.
    expect(win.tryClose()).toBe(true)
  })

  it('kilépéskor (macOS ⌘Q) a kiürítés után a kilépés folytatódik', async () => {
    const win = fakeWindow()
    const quit = vi.fn()
    guardWindowClose(win, { requestFlush: () => Promise.resolve(), isQuitting: () => true, quit })
    expect(win.tryClose()).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(quit).toHaveBeenCalledTimes(1)
    expect(win.closed).toBe(0)
  })

  it('elakadt felületnél a határidő után bezárul', async () => {
    const win = fakeWindow()
    guardWindowClose(win, { requestFlush: () => new Promise<void>(() => undefined), isQuitting: () => false, quit: vi.fn(), timeoutMs: 3000 })
    expect(win.tryClose()).toBe(false)
    await vi.advanceTimersByTimeAsync(2999)
    expect(win.closed).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(win.closed).toBe(1)
  })

  it('a kiürítés hibája sem tartja vissza a bezárást', async () => {
    const win = fakeWindow()
    guardWindowClose(win, { requestFlush: () => Promise.reject(new Error('x')), isQuitting: () => false, quit: vi.fn() })
    expect(win.tryClose()).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(win.closed).toBe(1)
  })
})
