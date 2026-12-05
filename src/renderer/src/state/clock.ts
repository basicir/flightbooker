import { localParts } from '@core/time/zoned'
import { useEffect, useState } from 'react'

/** Az időzóna, amíg a beállításokban nincs repülőtér. */
export const DEFAULT_TZ = 'Europe/Budapest'

/** Percenként frissülő „most” a relatív időkhöz (renderelés közben nem hívunk órát). */
export function useNow(intervalMs = 60_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(id)
  }, [intervalMs])
  return now
}

export function todayIn(tz: string): string {
  return localParts(Date.now(), tz).date
}
