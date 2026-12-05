import { BlockedPeriodsEditor } from '../blockedPeriods'
import { Field } from '../ui'
import { WeeklyWindowsEditor } from './airport'
import type { Props } from './shared'

/** Az oktató heti munkaidő-ablaka és tiltott időszakai. */

export function WorkTimeEditor({ settings, onChange }: Props) {
  const instructor = settings.instructor
  return (
    <div className="stack">
      <Field label="Heti munkaidő-ablak" hint="A motor csak a nyitvatartás és a munkaidő metszetébe tesz foglalást.">
        <WeeklyWindowsEditor value={instructor.workWindows} closedLabel="nem dolgozik" onChange={(v) => onChange({ ...settings, instructor: { ...instructor, workWindows: v } })} />
      </Field>
      {/* Nem <label>: a sok gomb közül a címkére kattintás az elsőt (törlést) indítaná. */}
      <div className="field" role="group" aria-labelledby="tiltott-idoszakok">
        <span className="field-label" id="tiltott-idoszakok">
          Tiltott időszakok
        </span>
        <span className="field-hint">Amikor nem érsz rá: egyetem, orvos, szabadság.</span>
        <BlockedPeriodsEditor settings={settings} onChange={onChange} />
      </div>
    </div>
  )
}
