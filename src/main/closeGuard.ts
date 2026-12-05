/**
 * Bezárás előtti mentés (HJ-029): a felület a tervezet függő mentéseit bezárás előtt kiírja. Az ablak bezárását (és a
 * kilépést) addig visszatartjuk, amíg a felület jelez, de legfeljebb `timeoutMs`-ig: egy elakadt felület nem
 * akadályozhatja meg a bezárást. A frissítő és a DEV újraindítás `app.exit`-tel lép ki, arra ez nem vonatkozik.
 */
import { ignored } from './ignoredErrors'

export interface ClosableWindow {
  on(event: 'close', listener: (event: { preventDefault(): void }) => void): void
  close(): void
  isDestroyed(): boolean
}

export interface CloseGuardDeps {
  /** A felület kiürítésének kérése; teljesül, amikor a felület jelez. */
  readonly requestFlush: () => Promise<void>
  /** Kilépés közben vagyunk-e (macOS ⌘Q): ilyenkor a kiürítés után a kilépés folytatódik. */
  readonly isQuitting: () => boolean
  readonly quit: () => void
  readonly timeoutMs?: number
}

export function guardWindowClose(win: ClosableWindow, deps: CloseGuardDeps): void {
  let released = false
  let waiting = false
  win.on('close', (event) => {
    if (released) return
    event.preventDefault()
    if (waiting) return
    waiting = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, deps.timeoutMs ?? 3000)
    })
    void Promise.race([deps.requestFlush().catch(ignored('notBlocking')), deadline]).then(() => {
      clearTimeout(timer)
      released = true
      if (win.isDestroyed()) return
      if (deps.isQuitting()) deps.quit()
      else win.close()
    })
  })
}
