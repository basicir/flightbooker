import { orderFleet } from '@core/config/operations'
import type { Settings } from '@core/config/schema'
import type { DataBundle } from '@core/model/dataBundle'
import { useState } from 'react'
import { api } from '../../bridge'
import { Button, Field, TextInput } from '../ui'
import type { Props } from './shared'
import { StudentRow } from './studentRow'

/**
 * Növendékek (NOV-01–08, NOV-12). A keresés találatai külön listában jelennek meg, a már
 * hozzárendelt növendékek alatta; egy találat a „Hozzáadás” gombbal kerül át.
 */
export function StudentsEditor({ settings, onChange, bundle, detailed }: Props & { bundle: DataBundle | null; detailed?: boolean }) {
  const [query, setQuery] = useState('')
  const people = bundle?.directory.people ?? {}
  const assigned = new Set(settings.students.map((s) => s.userId))
  const q = query.trim().toLowerCase()
  const results =
    q.length >= 2
      ? Object.entries(people)
          .filter(([id, p]) => p.role === 'student' && !assigned.has(id) && p.name.toLowerCase().includes(q))
          .sort(([, a], [, b]) => a.name.localeCompare(b.name, 'hu'))
          .slice(0, 30)
      : []
  const active = orderFleet(bundle?.snapshot.fleet ?? [], settings.aircraftOrder).filter((a) => !a.disabled)
  const kindOf = (a: (typeof active)[number]): string => settings.resources[a.id]?.kind ?? (a.aircraftClass === 'SIMULATOR' ? 'simulator' : 'aircraft')
  const fleet = active.filter((a) => kindOf(a) === 'aircraft')
  const simulators = active.filter((a) => kindOf(a) === 'simulator')
  const update = (userId: string, patch: Partial<Settings['students'][number]>): void =>
    onChange({ ...settings, students: settings.students.map((s) => (s.userId === userId ? stripUndefined({ ...s, ...patch }) : s)) })
  const add = (id: string): void => {
    onChange({ ...settings, students: [...settings.students, { userId: id, allowedResources: [] }] })
    setQuery('')
  }
  const name = (id: string): string => people[id]?.name ?? `#${id}`
  const students = [...settings.students].sort((a, b) => name(a.userId).localeCompare(name(b.userId), 'hu'))

  return (
    <div className="stack">
      <Field label="Növendék keresése" hint="Legalább két betű. A név csak memóriában van, a beállítási fájlba csak az azonosító kerül.">
        <TextInput value={query} onChange={setQuery} placeholder="név" ariaLabel="Növendék keresése" />
      </Field>
      {Object.keys(people).length === 0 && <p className="muted">A növendékek listája az adatok betöltése után jelenik meg.</p>}
      {q.length >= 2 && (
        <div className="search-results" role="listbox" aria-label="Keresési találatok">
          {results.length === 0 ? (
            <p className="muted small">Nincs (még hozzá nem rendelt) találat.</p>
          ) : (
            results.map(([id, p]) => (
              <div key={id} className="row between search-result">
                <span>{p.name}</span>
                <Button small onClick={() => add(id)}>
                  + Hozzáadás
                </Button>
              </div>
            ))
          )}
        </div>
      )}
      {detailed && <SyllabusFolderInfo bundle={bundle} />}
      <h4>Hozzárendelt növendékek ({students.length})</h4>
      {students.length === 0 && <p className="muted">Még nincs hozzárendelt növendék; keress rá névre fent.</p>}
      <div className="student-list">
        {students.map((st) => (
          <StudentRow
            key={st.userId}
            settings={settings}
            bundle={bundle}
            st={st}
            name={name(st.userId)}
            fleet={fleet}
            simulators={simulators}
            detailed={!!detailed}
            update={update}
            onRemove={() => onChange({ ...settings, students: settings.students.filter((s) => s.userId !== st.userId) })}
          />
        ))}
      </div>
    </div>
  )
}

/** A betöltött feladatsorok és a saját mappa (SZB-02). */
function SyllabusFolderInfo(props: { bundle: DataBundle | null }) {
  const [folder, setFolder] = useState<string | null>(null)
  const syllabi = props.bundle?.syllabi ?? []
  return (
    <div className="stack-tight">
      <span className="field-label">Feladatsorok (revíziók)</span>
      {syllabi.length === 0 ? (
        <span className="muted small">Nincs betöltött feladatsor. Az adatok betöltése után jelennek meg.</span>
      ) : (
        <span className="small">
          {syllabi.map((s) => `${s.program} – ${s.revision} (${s.tasks.length} feladat)`).join(' · ')}
        </span>
      )}
      {(props.bundle?.syllabusErrors ?? []).map((e) => (
        <span key={e} className="error-text small">
          {e}
        </span>
      ))}
      <div className="row">
        <Button small onClick={() => void api.openSyllabusFolder().then(setFolder)} title="Ide teheted a Tampermonkey-szkripttel exportált új feladatsorokat; az adatok frissítésekor betöltődnek.">
          Saját feladatsor-mappa megnyitása
        </Button>
        {folder && <span className="muted small">{folder}</span>}
      </div>
    </div>
  )
}

function stripUndefined<T extends object>(obj: T): T {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as T
}
