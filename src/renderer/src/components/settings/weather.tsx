import { DEFAULT_MINIMA_SOURCE, DEFAULT_SCHOOL_MINIMA } from '@core/config/defaults'
import { TM_WEATHER_PRESETS } from '@core/config/trainingManual'
import type { WeatherLimits } from '@core/model/weather'
import { Button, Field, NumberInput } from '../ui'
import { canonical, cleanLimits, type Props } from './shared'

/** Az Időjárás fül: az iskolai minimum és a Training Manual táblázata. */

const MINIMA_FIELDS: ReadonlyArray<[keyof WeatherLimits, string]> = [
  ['maxWindKt', 'Max. szél (csomó)'],
  ['maxGustKt', 'Max. széllökés (csomó)'],
  ['maxCrosswindKt', 'Max. oldalszél (csomó)'],
  ['minVisibilityM', 'Min. látástávolság (m)'],
  ['minCloudBaseFt', 'Min. felhőalap (láb, plafon)'],
  ['maxLowCloudCoverPct', 'Max. alacsony felhőzet (%)'],
  ['maxPrecipitationMmPerH', 'Max. csapadék (mm/óra)'],
  ['maxPrecipitationProbabilityPct', 'Max. csapadék-valószínűség (%)'],
]

export function WeatherMinimaEditor({ settings, onChange }: Props) {
  const minima = settings.weather.schoolMinima
  return (
    <div className="stack">
      <p className="muted">
        Az iskolai minimum a rossz idő globális küszöbe: 0–2 napon belül kizáró, utána pontlevonás. Alapértéke a Training Manual (Rev 8, II.6.2) legenyhébb, valódi géppel végzett sora; a szigorúbb gyakorlatokhoz a növendéknél választható a TM megfelelő sora.
      </p>
      <div className="grid-3">
        {MINIMA_FIELDS.map(([key, label]) => (
          <Field key={key} label={label}>
            <NumberInput value={minima[key]} onChange={(v) => onChange({ ...settings, weather: { ...settings.weather, schoolMinima: cleanLimits({ ...minima, [key]: v }) } })} />
          </Field>
        ))}
      </div>
      <p className="muted small">
        Forrás: {settings.weather.minimaSource}
        {!sameLimits(minima, DEFAULT_SCHOOL_MINIMA) && ' (kézzel módosítva)'}
      </p>
      {!sameLimits(minima, DEFAULT_SCHOOL_MINIMA) && (
        <div className="row">
          <Button small onClick={() => onChange({ ...settings, weather: { schoolMinima: { ...DEFAULT_SCHOOL_MINIMA }, minimaSource: DEFAULT_MINIMA_SOURCE } })}>
            Training Manual szerinti értékek visszaállítása
          </Button>
        </div>
      )}
      <details>
        <summary>A Training Manual időjárási táblázata (Rev 8, II.6.2) – a növendékeknél választható</summary>
        <div className="table-scroll">
          <table className="table compact">
            <thead>
              <tr>
                <th>Gyakorlat</th>
                <th className="num">Látástávolság</th>
                <th className="num">Felhőalap</th>
                <th className="num">Oldalszél</th>
                <th className="num">Szél (H-wind)</th>
                <th>Egyéb</th>
              </tr>
            </thead>
            <tbody>
              {TM_WEATHER_PRESETS.map((p) => (
                <tr key={p.id}>
                  <td>{p.label}</td>
                  <td className="num">{p.limits.minVisibilityM !== undefined ? `${p.limits.minVisibilityM / 1000} km` : '–'}</td>
                  <td className="num">{p.limits.minCloudBaseFt !== undefined ? `${p.limits.minCloudBaseFt} ft` : '–'}</td>
                  <td className="num">{p.limits.maxCrosswindKt} kt</td>
                  <td className="num">{p.limits.maxWindKt} kt</td>
                  <td className="muted small">{p.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small">A szimulátoros sorokat (FNPT II, MCC) a táblázat nem tartalmazza: ott a valós időjárás nem számít.</p>
      </details>
    </div>
  )
}

function sameLimits(a: WeatherLimits, b: WeatherLimits): boolean {
  return canonical(a) === canonical(b)
}
