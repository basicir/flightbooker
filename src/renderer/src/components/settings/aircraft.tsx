import { aircraftTypesOf, importAircraftOrder, moveAircraft, orderFleet, placeAircraft, resetAircraftOrder } from '@core/config/operations'
import type { Settings } from '@core/config/schema'
import type { DataBundle } from '@core/model/dataBundle'
import { MAINTENANCE_TYPES, type FleetEntry } from '@core/model/resources'
import { useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Badge, Button, Field, NumberInput, Select } from '../ui'
import type { Props } from './shared'

/** A Gépek fül: a gépek sorrendje, besorolása, gépenkénti értékei és a karbantartás. */

/**
 * A gépek sorrendje (ERF-01). A FlightLogger API nem adja ki a foglalási oldal kézi
 * sorrendjét, ezért a géplista onnan kimásolva ide illeszthető, vagy gépenként mozgatható.
 */
function AircraftOrderImport(props: Props & { fleet: readonly FleetEntry[] }) {
  const [text, setText] = useState('')
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const apply = (): void => {
    const result = importAircraftOrder(props.settings, props.fleet, text)
    if (result.found === 0) {
      setMessage({ ok: false, text: 'A szövegben nem találtam egyetlen lajstromot sem.' })
      return
    }
    props.onChange(result.settings)
    setText('')
    setMessage({ ok: true, text: `${result.found} gép sorrendje beállítva.${result.missing.length > 0 ? ` Nem szerepelt a szövegben (a végére kerültek): ${result.missing.join(', ')}.` : ''}` })
  }
  return (
    <details className="order-import">
      <summary>Sorrend a FlightLogger foglalási oldaláról{props.settings.aircraftOrder ? ' (saját sorrend beállítva)' : ''}</summary>
      <div className="stack-tight">
        <span className="field-hint">
          A FlightLogger API nem adja ki a gépek kézi sorrendjét. A Bookings oldalon jelöld ki egérrel a bal oldali géplistát (az első lajstromtól az utolsóig), másold ki, és illeszd be ide. Egyenként a táblázatban is mozgathatod a gépeket: a ⠿ fogantyúval húzva, vagy a ▲▼ gombokkal.
        </span>
        <textarea className="input" rows={4} aria-label="Kimásolt géplista" placeholder="HA-XXX CESSNA 152&#10;HA-YYY PIPER P28A&#10;…" value={text} onChange={(e) => setText(e.target.value)} />
        <div className="row">
          <Button small variant="primary" disabled={text.trim() === ''} onClick={apply}>
            Sorrend átvétele
          </Button>
          {props.settings.aircraftOrder && (
            <Button
              small
              onClick={() => {
                props.onChange(resetAircraftOrder(props.settings))
                setMessage(null)
              }}
            >
              Alapsorrend (típus, majd lajstrom)
            </Button>
          )}
        </div>
        {message && <span className={message.ok ? 'ok-text small' : 'error-text small'}>{message.text}</span>}
      </div>
    </details>
  )
}

export function ResourcesEditor({ settings, onChange, bundle, detailed }: Props & { bundle: DataBundle | null; detailed?: boolean }) {
  const fleet = orderFleet(bundle?.snapshot.fleet ?? [], settings.aircraftOrder)
  // Sorrend húzással (ERF-01): a fogantyúval megfogott gép a sorok közé ejthető. Mutató-
  // eseményekkel (mint a Tervezet idővonalán), így egérrel és érintéssel is működik.
  const [dragId, setDragId] = useState<string | null>(null)
  const [dropAt, setDropAt] = useState<{ readonly index: number; readonly after: boolean } | null>(null)
  const endDrag = (): void => {
    setDragId(null)
    setDropAt(null)
  }
  const dragOver = (e: ReactPointerEvent): void => {
    if (!dragId) return
    // A táblázatsort a böngésző nem adja vissza találatként, csak a celláját.
    const row = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('tr[data-aircraft-index]')
    if (!row) return
    const index = Number(row.dataset['aircraftIndex'])
    const box = row.getBoundingClientRect()
    const after = e.clientY > box.top + box.height / 2
    if (dropAt?.index !== index || dropAt.after !== after) setDropAt({ index, after })
  }
  const drop = (): void => {
    const from = fleet.findIndex((a) => a.id === dragId)
    if (dragId && from >= 0 && dropAt) {
      const slot = dropAt.index + (dropAt.after ? 1 : 0)
      onChange(placeAircraft(settings, fleet, dragId, slot > from ? slot - 1 : slot))
    }
    endDrag()
  }
  const types = aircraftTypesOf(fleet.filter((a) => (settings.resources[a.id]?.kind ?? (a.aircraftClass === 'SIMULATOR' ? 'simulator' : 'aircraft')) === 'aircraft'))
  const setTypeRunUp = (type: string, v: number | undefined): void => {
    const aircraftTypes = { ...settings.aircraftTypes }
    if (v === undefined) delete aircraftTypes[type]
    else aircraftTypes[type] = { engineRunUpMinutes: v }
    onChange({ ...settings, aircraftTypes })
  }
  return (
    <div className="stack">
      <p className="muted">A géptípust a FlightLogger adja (például PIPER P28A); a növendékeknél géptípusra vagy egyedi gépre lehet engedélyt és preferenciát adni.</p>
      {fleet.length > 0 && <AircraftOrderImport settings={settings} onChange={onChange} fleet={fleet} />}
      {fleet.length === 0 ? (
        <p className="muted">A gépek listája az adatok betöltése után jelenik meg.</p>
      ) : (
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th>Sorrend</th>
                <th>Gép</th>
                <th>Géptípus</th>
                <th>Besorolás</th>
                {detailed && (
                  <>
                    <th>Motorpróba (perc)</th>
                    <th>Fordulóidő (perc)</th>
                    <th>Biztonsági puffer (óra)</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {fleet.map((a, index) => {
                const r = settings.resources[a.id]
                const kind = r?.kind ?? (a.aircraftClass === 'SIMULATOR' ? 'simulator' : 'aircraft')
                const set = (patch: Partial<NonNullable<typeof r>>): void => onChange({ ...settings, resources: { ...settings.resources, [a.id]: { kind, ...r, ...patch } } })
                const typeRunUp = settings.aircraftTypes[a.model]?.engineRunUpMinutes ?? settings.defaults.engineRunUpMinutes
                const rowClass = [
                  a.disabled ? 'muted' : '',
                  dragId === a.id ? 'dragging' : '',
                  dragId && dragId !== a.id && dropAt?.index === index ? (dropAt.after ? 'drop-after' : 'drop-before') : '',
                ]
                  .filter(Boolean)
                  .join(' ')
                return (
                  <tr key={a.id} className={rowClass || undefined} data-aircraft-index={index}>
                    <td className="nowrap">
                      <span
                        className="drag-handle"
                        role="img"
                        aria-label={`${a.callSign} húzással mozgatható`}
                        title="Húzd a kívánt helyre (vagy használd a ▲▼ gombokat)"
                        onPointerDown={(e) => {
                          if (e.button !== 0) return
                          e.preventDefault()
                          e.currentTarget.setPointerCapture(e.pointerId)
                          setDragId(a.id)
                          setDropAt(null)
                        }}
                        onPointerMove={dragOver}
                        onPointerUp={drop}
                        onPointerCancel={endDrag}
                      >
                        ⠿
                      </span>
                      <Button small variant="ghost" disabled={index === 0} onClick={() => onChange(moveAircraft(settings, fleet, a.id, -1))} title={`${a.callSign} feljebb`}>
                        ▲
                      </Button>
                      <Button small variant="ghost" disabled={index === fleet.length - 1} onClick={() => onChange(moveAircraft(settings, fleet, a.id, 1))} title={`${a.callSign} lejjebb`}>
                        ▼
                      </Button>
                    </td>
                    <td>
                      {a.callSign} {!r && <Badge tone="info">új</Badge>}
                    </td>
                    <td>{a.model}</td>
                    <td>
                      <Select ariaLabel={`${a.callSign} besorolása`} value={kind} onChange={(v) => set({ kind: v })} options={[{ value: 'aircraft', label: 'Repülőgép' }, { value: 'simulator', label: 'Szimulátor' }]} />
                    </td>
                    {detailed && (
                      <>
                        <td>
                          <NumberInput width={80} ariaLabel="Motorpróba" value={r?.engineRunUpMinutes} placeholder={String(typeRunUp)} onChange={(v) => set(v === undefined ? omit(r, 'engineRunUpMinutes') : { engineRunUpMinutes: v })} />
                        </td>
                        <td>
                          <NumberInput width={80} ariaLabel="Fordulóidő" value={r?.turnaroundMinutes} placeholder={String(settings.defaults.turnaroundMinutes)} onChange={(v) => set(v === undefined ? omit(r, 'turnaroundMinutes') : { turnaroundMinutes: v })} />
                        </td>
                        <td>
                          <NumberInput width={80} ariaLabel={`${a.callSign} biztonsági puffere`} step={0.5} value={r?.minReserveHours} placeholder={String(settings.defaults.minReserveHours)} onChange={(v) => set(v === undefined ? omit(r, 'minReserveHours') : { minReserveHours: v })} />
                        </td>
                      </>
                    )}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {detailed && types.length > 0 && (
        <Field label="Motorpróba és körüljárás géptípusonként" hint="Üresen a globális alapérték érvényes; a gépnél megadott érték felülírja.">
          <table className="table compact">
            <tbody>
              {types.map((t) => (
                <tr key={t}>
                  <td>{t}</td>
                  <td>
                    <NumberInput width={80} ariaLabel={`${t} motorpróba`} value={settings.aircraftTypes[t]?.engineRunUpMinutes} placeholder={String(settings.defaults.engineRunUpMinutes)} onChange={(v) => setTypeRunUp(t, v)} />
                  </td>
                  <td className="muted">perc</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Field>
      )}
    </div>
  )
}

function omit<T extends object, K extends keyof T>(obj: T | undefined, key: K): Partial<T> {
  if (!obj) return {}
  const { [key]: _removed, ...rest } = obj
  return rest as Partial<T>
}

/**
 * Karbantartás (SZB-06): a kirepülhető idő karbantartás-fajtánként ennyivel repülhető túl; a
 * keret végétől a biztonsági pufferrel korábban már nem foglalunk, és a karbantartás hosszáig
 * a gép nem foglalható.
 */
export function MaintenanceEditor({ settings, onChange }: Props) {
  const setType = (type: (typeof MAINTENANCE_TYPES)[number], patch: Partial<Settings['maintenance'][25]>): void =>
    onChange({ ...settings, maintenance: { ...settings.maintenance, [type]: { ...settings.maintenance[type], ...patch } } })
  return (
    <div className="stack">
      <h4>Karbantartás</h4>
      <p className="muted">
        A tervezés a táblázat kirepülhető idejéhez hozzáadja a következő karbantartás előtti túlrepülést. Amikor a foglalások alapján a keret (a pufferrel együtt) elfogy, a gép karbantartásra megy: addig foglalunk rá, utána a karbantartás hosszáig nem.
      </p>
      <Field label="Biztonsági puffer (óra)" hint="Ennyivel a túlrepüléssel számolt keret vége előtt már nem foglalható a gép. Gépenként felülírható a fenti táblázatban; negatív is lehet.">
        <NumberInput value={settings.defaults.minReserveHours} step={0.5} onChange={(v) => onChange({ ...settings, defaults: { ...settings.defaults, minReserveHours: v ?? 2 } })} />
      </Field>
      <div className="table-scroll">
        <table className="table compact">
          <thead>
            <tr>
              <th>Következő karbantartás</th>
              <th>Túlrepülhető (óra)</th>
              <th>Karbantartás hossza (óra)</th>
            </tr>
          </thead>
          <tbody>
            {MAINTENANCE_TYPES.map((type) => (
              <tr key={type}>
                <td>{type} órás</td>
                <td>
                  <NumberInput width={90} min={0} step={0.5} ariaLabel={`${type} órás karbantartás előtti túlrepülés`} value={settings.maintenance[type].overflyHours} onChange={(v) => setType(type, { overflyHours: v ?? 0 })} />
                </td>
                <td>
                  <NumberInput width={90} min={0} step={1} ariaLabel={`${type} órás karbantartás hossza`} value={settings.maintenance[type].durationHours} onChange={(v) => setType(type, { durationHours: v ?? 24 })} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
