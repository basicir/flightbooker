import type { Settings } from '@core/config/schema'
import type { WeatherLimits } from '@core/model/weather'

/** A beállítások szerkesztői (SZB-11): az első beállítás és a Beállítások oldal közösen használja. */

export type Props = { readonly settings: Settings; readonly onChange: (s: Settings) => void }

export function cleanLimits(l: Record<string, number | undefined>): WeatherLimits {
  return Object.fromEntries(Object.entries(l).filter(([, v]) => v !== undefined)) as WeatherLimits
}

/** Kulcssorrendtől független összehasonlításhoz (a beállítási fájl más sorrendben is tárolhat). */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>)
            .filter(([, x]) => x !== undefined)
            .sort(([x], [y]) => x.localeCompare(y)),
        )
      : v,
  )
}
