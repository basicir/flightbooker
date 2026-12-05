import { capacityFromName } from '@core/config/operations'
import type { DataBundle } from '@core/model/dataBundle'
import { NumberInput } from '../ui'
import type { Props } from './shared'

/** A Termek fül: férőhely és preferencia termenként. */

export function ClassroomsEditor({ settings, onChange, bundle }: Props & { bundle: DataBundle | null }) {
  const ids = bundle?.snapshot.classroomIds ?? Object.keys(settings.classrooms)
  if (ids.length === 0) return <p className="muted">A termek listája az adatok betöltése után jelenik meg.</p>
  return (
    <table className="table">
      <thead>
        <tr>
          <th>Terem</th>
          <th>Férőhely</th>
          <th>Preferencia (1 = legjobb)</th>
        </tr>
      </thead>
      <tbody>
        {ids.map((id) => {
          const c = settings.classrooms[id]
          return (
            <tr key={id}>
              <td>{bundle?.directory.classrooms[id] ?? id}</td>
              <td>
                <NumberInput
                  width={90}
                  ariaLabel="Férőhely"
                  min={1}
                  value={c?.capacity}
                  placeholder={String(capacityFromName(bundle?.directory.classrooms[id] ?? ''))}
                  onChange={(v) => {
                    const classrooms = { ...settings.classrooms }
                    if (v === undefined) delete classrooms[id]
                    else classrooms[id] = { capacity: v, preferenceRank: c?.preferenceRank ?? 1 }
                    onChange({ ...settings, classrooms })
                  }}
                />
              </td>
              <td>
                <NumberInput width={90} ariaLabel="Preferencia" min={1} max={10} value={c?.preferenceRank} onChange={(v) => c && onChange({ ...settings, classrooms: { ...settings.classrooms, [id]: { ...c, preferenceRank: v ?? 1 } } })} />
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}
