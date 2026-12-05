import { lookupAirport } from '@core/airports/lookup'
import { DEFAULT_OPENING_HOURS } from '@core/config/defaults'
import { removeRunway, updateRunway } from '@core/config/runways'
import type { Settings } from '@core/config/schema'
import { WEEKDAYS, WEEKDAY_LABELS, type Weekday } from '@core/model/time'
import { useState } from 'react'
import { Button, Field, NumberInput, TextInput } from '../ui'
import type { Props } from './shared'

/** Repülőtér (koordináta, pályák, nyitvatartás) és a heti időablak-táblázat, amelyet a munkaidő is használ. */

type Windows = NonNullable<Settings['airport']>['openingHours']

export function WeeklyWindowsEditor(props: { value: Windows; onChange: (v: Windows) => void; closedLabel?: string }) {
  return (
    <table className="table compact">
      <thead>
        <tr>
          <th>Nap</th>
          <th>Nyitva</th>
          <th>Kezdet</th>
          <th>Vége</th>
        </tr>
      </thead>
      <tbody>
        {WEEKDAYS.map((d: Weekday) => {
          const w = props.value[d]
          return (
            <tr key={d}>
              <td>{WEEKDAY_LABELS[d]}</td>
              <td>
                <input
                  type="checkbox"
                  aria-label={`${WEEKDAY_LABELS[d]} nyitva`}
                  checked={w !== null}
                  onChange={(e) => props.onChange({ ...props.value, [d]: e.target.checked ? { start: '08:00', end: '16:00' } : null })}
                />
              </td>
              <td>
                {w ? <input type="time" className="input" value={w.start} aria-label={`${WEEKDAY_LABELS[d]} kezdete`} onChange={(e) => props.onChange({ ...props.value, [d]: { ...w, start: e.target.value } })} /> : <span className="muted">{props.closedLabel ?? 'zárva'}</span>}
              </td>
              <td>{w && <input type="time" className="input" value={w.end} aria-label={`${WEEKDAY_LABELS[d]} vége`} onChange={(e) => props.onChange({ ...props.value, [d]: { ...w, end: e.target.value } })} />}</td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

export function AirportEditor({ settings, onChange }: Props) {
  const airport = settings.airport ?? {
    icaoCode: '',
    latitude: 0,
    longitude: 0,
    timezone: 'Europe/Budapest',
    runways: [{ designator: '', trueHeadingDeg: 0 }],
    openingHours: DEFAULT_OPENING_HOURS,
  }
  const set = (patch: Partial<typeof airport>): void => onChange({ ...settings, airport: { ...airport, ...patch } })
  const [lookupMessage, setLookupMessage] = useState<{ ok: boolean; text: string } | null>(null)

  /**
   * Kitöltés a beépített repülőtérlistából. A pályákat csak akkor írja felül, ha még nincs
   * megadva egy sem, vagy ha az oktató kifejezetten kéri (`replaceRunways`).
   */
  const fillFromList = async (code: string, base: typeof airport, replaceRunways: boolean): Promise<void> => {
    const found = await lookupAirport(code)
    if (!found) {
      setLookupMessage({ ok: false, text: `A(z) ${code} kód nincs a beépített listában; a koordinátát és a pályákat add meg kézzel.` })
      return
    }
    const hasRunways = base.runways.some((r) => r.designator !== '')
    const runways = found.runways.length > 0 && (replaceRunways || !hasRunways) ? [...found.runways] : base.runways
    onChange({ ...settings, airport: { ...base, icaoCode: found.icaoCode, latitude: found.latitude, longitude: found.longitude, runways } })
    const parts = [`Koordináta kitöltve: ${found.latitude.toFixed(4)}, ${found.longitude.toFixed(4)}.`]
    if (runways !== base.runways) parts.push(`Pályák: ${found.runways.map((r) => `${r.designator} (${r.trueHeadingDeg}°)`).join(', ')}.`)
    else if (found.runways.length > 0) parts.push('A meglévő pályákat nem írtam felül.')
    else parts.push('A listában nincs pályaadat, add meg kézzel.')
    if (found.headingsEstimated) parts.push('Néhány irány csak a pályajelből becsült (mágneses) – ellenőrizd.')
    setLookupMessage({ ok: true, text: parts.join(' ') })
  }

  return (
    <div className="stack">
      <div className="grid-4">
        <Field label="ICAO-kód" hint="Négy betű beírásakor a koordináta és a pályák a beépített OurAirports-listából töltődnek ki.">
          <TextInput
            value={airport.icaoCode}
            onChange={(v) => {
              const code = v.toUpperCase().trim()
              set({ icaoCode: code })
              setLookupMessage(null)
              if (/^[A-Z]{4}$/.test(code) && code !== airport.icaoCode) void fillFromList(code, { ...airport, icaoCode: code }, false)
            }}
            placeholder="LHXX"
          />
        </Field>
        <Field label="Szélesség (fok)">
          <NumberInput value={airport.latitude} step={0.0001} onChange={(v) => set({ latitude: v ?? 0 })} />
        </Field>
        <Field label="Hosszúság (fok)">
          <NumberInput value={airport.longitude} step={0.0001} onChange={(v) => set({ longitude: v ?? 0 })} />
        </Field>
        <Field label="Időzóna">
          <TextInput value={airport.timezone} onChange={(v) => set({ timezone: v })} />
        </Field>
      </div>
      {lookupMessage && <p className={lookupMessage.ok ? 'ok-text' : 'error-text'}>{lookupMessage.text}</p>}
      {/^[A-Z]{4}$/.test(airport.icaoCode) && (
        <div className="row">
          <Button small onClick={() => void fillFromList(airport.icaoCode, airport, true)} title="A koordinátát és a pályákat a beépített listából tölti ki, a meglévő pályák helyére">
            Kitöltés a listából (pályákkal együtt)
          </Button>
        </div>
      )}
      <Field label="Pályairányok" hint="Egy irányt elég megadni: az ellentétes irány (például 04 → 22) a valós irányával együtt magától kitöltődik. Valós (földrajzi) irány kell: a mágneses irányhoz add hozzá a mágneses elhajlást, mert az Open-Meteo szélirány is valós.">
        <table className="table compact">
          <thead>
            <tr>
              <th>Pályajel</th>
              <th>Valós irány (fok)</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {airport.runways.map((r, i) => (
              <tr key={i}>
                <td>
                  <TextInput width={80} ariaLabel="Pályajel" value={r.designator} onChange={(v) => set({ runways: updateRunway(airport.runways, i, { designator: v.toUpperCase().trim() }) })} />
                </td>
                <td>
                  <NumberInput width={90} ariaLabel="Valós irány" value={r.trueHeadingDeg} min={0} max={359.9} step={1} onChange={(v) => v !== undefined && v >= 0 && v < 360 && set({ runways: updateRunway(airport.runways, i, { trueHeadingDeg: v }) })} />
                </td>
                <td>
                  <Button small variant="ghost" onClick={() => set({ runways: removeRunway(airport.runways, i) })} title="A pályairányt és az ellentétes párját törli">
                    Törlés
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <Button small onClick={() => set({ runways: [...airport.runways, { designator: '', trueHeadingDeg: 0 }] })}>
          + Pálya
        </Button>
      </Field>
      <Field label="Nyitvatartás">
        <WeeklyWindowsEditor value={airport.openingHours} onChange={(v) => set({ openingHours: v })} />
      </Field>
    </div>
  )
}
