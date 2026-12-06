import { aircraftChoice, setAircraftChoice, type AircraftChoice } from '@core/config/operations'
import type { Settings } from '@core/config/schema'
import { matchingWeatherPreset, TM_WEATHER_PRESETS, TRAINING_PHASES, type TrainingPhase } from '@core/config/trainingManual'
import type { DataBundle } from '@core/model/dataBundle'
import type { StudentSettings } from '@core/model/people'
import type { FleetEntry } from '@core/model/resources'
import type { WeatherLimits } from '@core/model/weather'
import type { ReactNode } from 'react'
import { studentProgress, syllabusLabel } from '../../progress'
import { Button, NumberInput, Select } from '../ui'
import { cleanLimits } from './shared'

/** Egy hozzárendelt növendék kártyája: gépek, feladatsor, fázis és időjárási minimum. */

const CHOICE_LABELS: Record<AircraftChoice, string> = { none: 'nincs', allowed: 'engedélyezett', preferred: 'preferált' }
const NEXT_CHOICE: Record<AircraftChoice, AircraftChoice> = { none: 'allowed', allowed: 'preferred', preferred: 'none' }

/**
 * Gép- és szimulátorválasztó (NOV-03, NOV-04): egyetlen lista típusonként. Egy lajstromra
 * kattintva nincs → engedélyezett → preferált; a típus gombjai a típus összes lajstromát állítják.
 * A repülőgépek és a szimulátorok külön listában vannak; a másik lista jelölései változatlanok maradnak.
 */
function AircraftChoicePicker(props: { label: string; emptyText: string; hint: string; fleet: readonly FleetEntry[]; student: StudentSettings; onChange: (s: StudentSettings) => void }) {
  const { fleet, student } = props
  const set = (ids: readonly string[], choice: AircraftChoice): void => props.onChange(setAircraftChoice(student, fleet, ids, choice))
  // A beállított gépsorrendben: a típusok az első gépük helyén, a lajstromok a sorrendjükben.
  const groups = [...new Set(fleet.map((a) => a.model))].map((type) => ({ type, aircraft: fleet.filter((a) => a.model === type) }))
  return (
    <div className="ref-picker">
      <span className="field-label">{props.label}</span>
      {fleet.length === 0 ? (
        <span className="muted small">{props.emptyText}</span>
      ) : (
        <div className="aircraft-groups">
          {groups.map((g) => {
            const choices = g.aircraft.map((a) => aircraftChoice(student, a))
            const uniform = choices.every((c) => c === choices[0]) ? choices[0] : undefined
            return (
              <div key={g.type} className="aircraft-group">
                <div className="aircraft-group-head">
                  <strong>{g.type}</strong>
                  <div className="segmented" role="group" aria-label={`${g.type}: a típus összes lajstroma`}>
                    {(['none', 'allowed', 'preferred'] as const).map((c) => (
                      <button key={c} type="button" className={uniform === c ? 'active' : undefined} aria-pressed={uniform === c} onClick={() => set(g.aircraft.map((a) => a.id), c)}>
                        {c === 'none' ? 'egyik sem' : c === 'allowed' ? 'mind engedélyezett' : 'mind preferált'}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="row wrap">
                  {g.aircraft.map((a, i) => {
                    const c = choices[i]!
                    return (
                      <button
                        key={a.id}
                        type="button"
                        className={`aircraft-chip ${c}`}
                        aria-label={`${a.callSign}: ${CHOICE_LABELS[c]}`}
                        title={`${CHOICE_LABELS[c]} – kattintásra: ${CHOICE_LABELS[NEXT_CHOICE[c]]}`}
                        onClick={() => set([a.id], NEXT_CHOICE[c])}
                      >
                        {c === 'preferred' ? '★ ' : c === 'allowed' ? '✓ ' : ''}
                        {a.callSign}
                      </button>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      )}
      <span className="field-hint">{props.hint}</span>
    </div>
  )
}

export function StudentRow(props: {
  settings: Settings
  bundle: DataBundle | null
  st: Settings['students'][number]
  name: string
  fleet: readonly FleetEntry[]
  simulators: readonly FleetEntry[]
  detailed: boolean
  update: (userId: string, patch: Partial<Settings['students'][number]>) => void
  onRemove: () => void
}) {
  const { settings, st, update } = props
  const limits = st.weatherLimits ?? {}
  const preset = matchingWeatherPreset(st.weatherLimits)
  const setLimit = (key: keyof WeatherLimits, v: number | undefined): void => {
    const next = cleanLimits({ ...limits, [key]: v })
    update(st.userId, { weatherLimits: Object.keys(next).length > 0 ? next : undefined })
  }
  const setResources = (next: StudentSettings): void =>
    update(st.userId, { allowedResources: [...next.allowedResources], preferredResources: next.preferredResources ? [...next.preferredResources] : undefined })
  return (
    <section className="student-card">
      <header className="row between">
        <strong>{props.name}</strong>
        <Button small variant="ghost" onClick={props.onRemove}>
          Eltávolítás
        </Button>
      </header>
      <AircraftChoicePicker
        label="Gépek"
        emptyText="A gépek az adatok betöltése után jelennek meg."
        hint="Kattintás egy lajstromra: nincs → engedélyezett (✓) → preferált (★). A preferált gép egyben engedélyezett is; a motor előnyben részesíti, de nem kizáró."
        fleet={props.fleet}
        student={st}
        onChange={setResources}
      />
      {props.simulators.length > 0 && (
        <AircraftChoicePicker
          label="Szimulátorok"
          emptyText=""
          hint="Mint a gépeknél: nincs → engedélyezett (✓) → preferált (★). Ha egy szimulátor sincs engedélyezve, a növendék bármelyiket kaphatja."
          fleet={props.simulators}
          student={st}
          onChange={setResources}
        />
      )}
      {(props.bundle?.syllabi.length ?? 0) > 0 && <SyllabusPicker bundle={props.bundle} settings={settings} st={st} update={update} />}
      {props.detailed && (
        <div className="grid-4">
          <Labeled label="Sorrend a napon">
            <NumberInput width={70} ariaLabel="Napon belüli sorrend" min={0} value={st.dayOrder} onChange={(v) => update(st.userId, { dayOrder: v })} />
          </Labeled>
          <Labeled label="Prioritás 1–5 (5 = legfontosabb)">
            <NumberInput width={70} ariaLabel="Prioritás" min={1} max={5} value={st.priority} placeholder={String(settings.defaults.studentPriority)} onChange={(v) => update(st.userId, { priority: v })} />
          </Labeled>
          <Labeled label="„Régen repült” (nap)">
            <NumberInput width={70} ariaLabel="Régen repült küszöb" min={1} value={st.longNoFlyDays} placeholder={String(settings.defaults.longNoFlyDays)} onChange={(v) => update(st.userId, { longNoFlyDays: v })} />
          </Labeled>
          <Labeled label="Feladatválasztás">
            <Select
              ariaLabel="Feladatválasztás"
              value={st.taskSelectionMode ?? ''}
              onChange={(v) => update(st.userId, { taskSelectionMode: v === '' ? undefined : v })}
              options={[
                { value: '', label: 'alapértelmezett' },
                { value: 'automatic', label: 'automatikus' },
                { value: 'manual', label: 'kézi' },
                { value: 'none', label: 'feladat nélkül' },
              ]}
            />
          </Labeled>
        </div>
      )}
      <div className="grid-2">
        <Labeled label="Képzési fázis (TM II.6.4)">
          <Select
            ariaLabel="Képzési fázis"
            value={st.trainingPhase ?? ''}
            onChange={(v) => update(st.userId, { trainingPhase: v === '' ? undefined : (v as TrainingPhase) })}
            options={[{ value: '', label: 'nincs megadva (csak az általános 4 órás napi limit)' }, ...TRAINING_PHASES.map((p) => ({ value: p.value, label: `${p.label}: napi max. ${hoursLabel(p.maxDailyBlockHours)} blokkidő` }))]}
          />
        </Labeled>
        <Labeled label="Időjárási minimum (TM II.6.2)">
          <Select
            ariaLabel="Időjárási minimum a Training Manual szerint"
            value={preset?.id ?? (st.weatherLimits ? 'custom' : '')}
            onChange={(v) => {
              const chosen = TM_WEATHER_PRESETS.find((p) => p.id === v)
              if (v === '') update(st.userId, { weatherLimits: undefined })
              else if (chosen) update(st.userId, { weatherLimits: { ...chosen.limits } })
            }}
            options={[
              { value: '', label: 'iskolai minimum' },
              ...TM_WEATHER_PRESETS.map((p) => ({ value: p.id, label: p.label })),
              ...(preset || !st.weatherLimits ? [] : [{ value: 'custom', label: 'egyéni (kézzel átírva)' }]),
            ]}
          />
          {preset?.note && <span className="field-hint">A TM-ben még: {preset.note} (ezt a program nem tudja előre ellenőrizni).</span>}
        </Labeled>
      </div>
      <div className="grid-4">
        <Labeled label="Min. látástávolság (m)">
          <NumberInput width={130} ariaLabel="Növendéki látástávolság" min={0} step={500} value={limits.minVisibilityM} placeholder={placeholderOf(settings.weather.schoolMinima.minVisibilityM)} onChange={(v) => setLimit('minVisibilityM', v)} />
        </Labeled>
        <Labeled label="Max. oldalszél (csomó)">
          <NumberInput width={130} ariaLabel="Növendéki oldalszél" min={0} value={limits.maxCrosswindKt} placeholder={placeholderOf(settings.weather.schoolMinima.maxCrosswindKt)} onChange={(v) => setLimit('maxCrosswindKt', v)} />
        </Labeled>
        <Labeled label="Max. szél (csomó)">
          <NumberInput width={130} ariaLabel="Növendéki szél" min={0} value={limits.maxWindKt} placeholder={placeholderOf(settings.weather.schoolMinima.maxWindKt)} onChange={(v) => setLimit('maxWindKt', v)} />
        </Labeled>
        <Labeled label="Max. széllökés (csomó)">
          <NumberInput width={130} ariaLabel="Növendéki széllökés" min={0} value={limits.maxGustKt} placeholder={placeholderOf(settings.weather.schoolMinima.maxGustKt)} onChange={(v) => setLimit('maxGustKt', v)} />
        </Labeled>
        <Labeled label="Min. felhőalap (láb)">
          <NumberInput width={130} ariaLabel="Növendéki felhőalap" min={0} step={100} value={limits.minCloudBaseFt} placeholder={placeholderOf(settings.weather.schoolMinima.minCloudBaseFt)} onChange={(v) => setLimit('minCloudBaseFt', v)} />
        </Labeled>
      </div>
    </section>
  )
}

/**
 * Feladatsor (revízió) választása a növendékhez. Alapból automatikus: a FlightLoggerből
 * olvasott program és revízió neve alapján; kézzel felülírható.
 */
function SyllabusPicker(props: { bundle: DataBundle | null; settings: Settings; st: Settings['students'][number]; update: (userId: string, patch: Partial<Settings['students'][number]>) => void }) {
  const { bundle, st } = props
  const progress = studentProgress(bundle, props.settings, st.userId)
  const detected = syllabusLabel(bundle, progress?.autoSyllabusId)
  const fromApi = progress?.programName && progress?.revisionName ? `${progress.programName} – ${progress.revisionName}` : undefined
  const autoLabel = detected ? `automatikus: ${detected}` : fromApi ? `automatikus (nincs feladatsor ehhez: ${fromApi})` : 'automatikus (a program nem ismert)'
  return (
    <Labeled label="Feladatsor / revízió">
      <Select
        ariaLabel="Feladatsor"
        value={st.syllabusId ?? ''}
        onChange={(v) => props.update(st.userId, { syllabusId: v === '' ? undefined : v })}
        options={[{ value: '', label: autoLabel }, ...(bundle?.syllabi ?? []).map((s) => ({ value: s.id, label: `${s.program} – ${s.revision} (${s.tasks.length} feladat)` }))]}
      />
      {st.syllabusId && progress?.autoSyllabusId && st.syllabusId !== progress.autoSyllabusId && (
        <span className="warn-text small">Eltér a FlightLoggerben hozzárendelt revíziótól ({detected}).</span>
      )}
    </Labeled>
  )
}

function Labeled(props: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{props.label}</span>
      {props.children}
    </label>
  )
}

const placeholderOf = (v: number | undefined): string => (v === undefined ? 'nincs' : `iskolai: ${v}`)

const hoursLabel = (h: number): string => `${String(h).replace('.', ',')} óra`
