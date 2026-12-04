/**
 * Importcsomag utáni frissítés (FLI-08, HJ-033): amíg van nyitott importtétel, az ablakba visszatérve frissít, de
 * legfeljebb `minIntervalMs`-enként (a FlightLogger kéréskorlátja miatt). A korláton belüli visszatérés nem vész el: a
 * korlát lejártakor pótlólag frissít. Ha a visszatéréskor egy frissítés épp fut (például a mentés előtti
 * visszanézésé), annak végén még egyszer, mert az a mentés előtti állapotot hozhatta.
 */

/** `off`: nincs mit frissíteni (nincs nyitott importtétel vagy adat); `busy`: egy frissítés épp fut. */
export type ImportRefreshState = 'off' | 'busy' | 'ready'

export interface ImportRefresher {
  /** Az ablak előtérbe került. */
  tick(): void
  /** Egy (bármely) frissítés véget ért. */
  refreshEnded(): void
  /** A függő időzítő leállítása. */
  dispose(): void
}

export interface ImportRefresherOptions {
  readonly state: () => ImportRefreshState
  readonly refresh: () => void
  readonly minIntervalMs: number
  readonly now?: () => number
}

export function createImportRefresher(options: ImportRefresherOptions): ImportRefresher {
  const now = options.now ?? Date.now
  let last = Number.NEGATIVE_INFINITY
  /** Elnyelt visszatérés: a futó frissítés végén vagy a korlát lejártakor pótolni kell. */
  let pending = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const clearTimer = (): void => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }

  const tick = (): void => {
    const state = options.state()
    if (state === 'off') {
      pending = false
      clearTimer()
      return
    }
    if (state === 'busy') {
      pending = true
      return
    }
    const wait = last + options.minIntervalMs - now()
    if (wait > 0) {
      pending = true
      if (timer === undefined) {
        timer = setTimeout(() => {
          timer = undefined
          if (pending) tick()
        }, wait)
      }
      return
    }
    pending = false
    clearTimer()
    last = now()
    options.refresh()
  }

  return {
    tick,
    refreshEnded() {
      if (pending) tick()
    },
    dispose: clearTimer,
  }
}
