import { CRITERIA, CRITERION_HINTS, CRITERION_LABELS } from '@core/model/criteria'
import { Field, NumberInput, Select } from '../ui'
import type { Props } from './shared'

/** A Súlyok és a Tervezés fül. */

export function WeightsEditor({ settings, onChange }: Props) {
  return (
    <div className="stack">
      <p className="muted">A súly csak a rangsorra hat, a kizáró feltételekre soha. 0% = nem számít, 100% = a legerősebb, de nem kizáró hatás.</p>
      <table className="table compact">
        <tbody>
          {CRITERIA.map((c) => (
            <tr key={c}>
              <td>
                <div>{CRITERION_LABELS[c]}</div>
                <div className="muted small">{CRITERION_HINTS[c]}</div>
              </td>
              <td style={{ width: '40%' }}>
                <input type="range" min={0} max={100} step={5} value={settings.weights[c]} aria-label={CRITERION_LABELS[c]} onChange={(e) => onChange({ ...settings, weights: { ...settings.weights, [c]: Number(e.target.value) } })} />
              </td>
              <td className="num">{settings.weights[c]}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function PlanningEditor({ settings, onChange }: Props) {
  const d = settings.defaults
  const setD = (patch: Partial<typeof d>): void => onChange({ ...settings, defaults: { ...d, ...patch } })
  return (
    <div className="grid-3">
      <Field label="Dilemma-küszöb (súlyozott egység, repülésre)" hint="Repülésnél 10 egység kb. 2 pont. A szimulátor és az elmélet küszöbe a saját súlyösszegével arányos, így mindháromnál ugyanakkora pontkülönbség kell a döntéshez.">
        <NumberInput value={settings.planning.dilemmaThreshold} min={0} onChange={(v) => onChange({ ...settings, planning: { ...settings.planning, dilemmaThreshold: v ?? 10 } })} />
      </Field>
      <Field label="Feladatválasztás alapból" hint="Automatikus és kézi módban az igény a soron következő feladattal töltődik ki; a feladat az igénynél átírható.">
        <Select
          value={settings.planning.taskSelectionMode}
          onChange={(v) => onChange({ ...settings, planning: { ...settings.planning, taskSelectionMode: v } })}
          options={[
            { value: 'automatic', label: 'Automatikus' },
            { value: 'manual', label: 'Kézi' },
            { value: 'none', label: 'Feladat nélküli' },
          ]}
        />
      </Field>
      {/* A minimális osztályrészvétel (SZB-09) a 2. körben jön: a motor még nem hoz létre
          „kevés résztvevő” dilemmát, ezért a beállítás addig rejtett (F4). */}
      <Field label="Motorpróba és körüljárás (perc)">
        <NumberInput value={d.engineRunUpMinutes} min={0} onChange={(v) => setD({ engineRunUpMinutes: v ?? 20 })} />
      </Field>
      <Field label="Briefing alapból (perc)" hint="Minden igény ezzel számol, feladattól függetlenül; igényenként választható a feladat szerinti vagy kézi érték. A repülés ideje a feladatból jön.">
        <NumberInput value={d.briefingMinutes} min={0} onChange={(v) => setD({ briefingMinutes: v ?? 45 })} />
      </Field>
      <Field label="Debriefing alapból (perc)">
        <NumberInput value={d.debriefingMinutes} min={0} onChange={(v) => setD({ debriefingMinutes: v ?? 30 })} />
      </Field>
      <Field label="Fordulóidő (perc)">
        <NumberInput value={d.turnaroundMinutes} min={0} onChange={(v) => setD({ turnaroundMinutes: v ?? 15 })} />
      </Field>
      <Field label="Csere közös briefing csapatban (perc)" hint="A páron belül a két növendék között, és amikor a következő egység másik gépre ül. Azonos gépen a fordulóidő is kitelik.">
        <NumberInput value={d.teamSwapMinutes} min={0} onChange={(v) => setD({ teamSwapMinutes: v ?? 10 })} />
      </Field>
      <Field label="„Régen repült” küszöb (nap)">
        <NumberInput value={d.longNoFlyDays} min={1} onChange={(v) => setD({ longNoFlyDays: v ?? 14 })} />
      </Field>
      <Field label="Növendék foglalási prioritása alapból (1–5, 5 = legfontosabb)" hint="Súlyként hat: ha két azonos elsőbbségű igény ugyanarra a helyre pályázik, a magasabb prioritású növendék előnyt kap.">
        <NumberInput value={d.studentPriority} min={1} max={5} onChange={(v) => setD({ studentPriority: v ?? 3 })} />
      </Field>
      <Field label="Igény elsőbbsége alapból (1–5, 1 = legfontosabb)" hint="Szabályként hat: a motor a fontosabb igényeket helyezi el előbb, a kevésbé fontos nem veheti el a helyüket. Igényenként átírható.">
        <NumberInput value={d.requestPriority} min={1} max={5} onChange={(v) => setD({ requestPriority: v ?? 1 })} />
      </Field>
      <Field label="Plusz igény elsőbbsége (1–5)" hint="A szabad helyek kitöltésére felvett plusz igények ezzel kerülnek be, így nem szorítják ki a kézzel felvett igényeket.">
        <NumberInput value={d.fillRequestPriority} min={1} max={5} onChange={(v) => setD({ fillRequestPriority: v ?? 3 })} />
      </Field>
    </div>
  )
}
