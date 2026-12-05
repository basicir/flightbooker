import { defaultLimitRules } from '@core/config/defaults'
import { TM_UNCHECKED_RULES } from '@core/config/trainingManual'
import { METRIC_LABELS, windowLabel } from '@core/limits/labels'
import type { LimitRule } from '@core/model/limits'
import { useState } from 'react'
import { Button, DateInput, Field, NumberInput } from '../ui'
import { canonical, type Props } from './shared'

/** A Limitek fül: a növendéki és oktatói limit-szabályok és a kézi repült idő. */

function LimitRulesTable(props: { rules: readonly LimitRule[]; setRule: (id: string, patch: Partial<LimitRule>) => void }) {
  return (
    <div className="table-scroll">
      <table className="table">
        <thead>
          <tr>
            <th>Be</th>
            <th>Szabály</th>
            <th>Határérték</th>
            <th>Jelzés (%)</th>
            <th>Szimulátor is</th>
            <th>Forrás</th>
          </tr>
        </thead>
        <tbody>
          {props.rules.map((r) => (
            <tr key={r.id} className={r.enabled ? undefined : 'muted'}>
              <td>
                <input type="checkbox" aria-label={`${r.id} bekapcsolva`} checked={r.enabled} onChange={(e) => props.setRule(r.id, { enabled: e.target.checked })} />
              </td>
              <td>
                {METRIC_LABELS[r.metric]} {windowLabel(r.window)}
                {r.metric === 'restTime' ? ' (legalább)' : ' (legfeljebb)'}
                {r.restAtLeastPreviousDuty && <span className="muted small"> – de legalább az előző szolgálat hossza</span>}
              </td>
              <td>
                <div className="row nowrap">
                  <NumberInput width={80} ariaLabel={`${r.id} határérték`} value={r.limit} min={0} step={r.metric === 'taskCount' ? 1 : 0.5} onChange={(v) => props.setRule(r.id, { limit: v ?? 0 })} />
                  <span className="muted small">{r.metric === 'taskCount' ? 'db' : 'óra'}</span>
                </div>
              </td>
              <td>{r.metric === 'restTime' ? <span className="muted">–</span> : <NumberInput width={70} ariaLabel={`${r.id} jelzés`} value={r.warnAtPercent} min={0} max={100} onChange={(v) => props.setRule(r.id, { warnAtPercent: v ?? 80 })} />}</td>
              <td>
                <input type="checkbox" aria-label={`${r.id} szimulátor`} checked={r.includeSimulator} onChange={(e) => props.setRule(r.id, { includeSimulator: e.target.checked })} />
              </td>
              <td className="muted small">{r.source}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function LimitsEditor({ settings, onChange }: Props) {
  const rules = settings.limits.rules
  const setRule = (id: string, patch: Partial<LimitRule>): void => onChange({ ...settings, limits: { ...settings.limits, rules: rules.map((r) => (r.id === id ? { ...r, ...patch } : r)) } })
  const [entryDate, setEntryDate] = useState('')
  const [entryMinutes, setEntryMinutes] = useState<number | undefined>(undefined)
  const defaults = defaultLimitRules()
  const isDefault = canonical(rules) === canonical(defaults)
  return (
    <div className="stack">
      <p className="muted">
        A túllépés nem tiltja a foglalást, hanem dilemmaként jóváhagyást kér; a jelzés a határérték megadott százalékánál figyelmeztet. A „24 egymást követő óra” szabályokat a program naptári nappal közelíti.
      </p>
      <h4>Növendék – Training Manual Rev 8, II.6.4</h4>
      <LimitRulesTable rules={rules.filter((r) => r.subject === 'student')} setRule={setRule} />
      <div className="muted small stack-tight">
        <span>
          A fázisfüggő napi blokkidőt (1–2. fázis 2,5 óra, 3–4. fázis 4 óra, 5. fázis 3 óra, 6. fázis 6 óra) a növendéknél a „Képzési fázis” választóval lehet bekapcsolni. A szolgálati időhöz csak a betöltött foglalások számítanak, a múltbeli szolgálati időt az API nem adja vissza; a repült időbe a növendék elmúlt egy évének repülései is beleszámítanak.
        </span>
        <span>A TM további előírásai, amelyeket a program nem ellenőriz:</span>
        <ul>
          {TM_UNCHECKED_RULES.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      </div>
      <h4>Oktató – Operations Manual</h4>
      <p className="muted small">A Training Manual (II.6.3) az oktatói szolgálati és pihenőidőt az Operations Manualhoz utalja. Az alábbi számok ORO.FTL-minták: az OM értékeivel írd felül.</p>
      <LimitRulesTable rules={rules.filter((r) => r.subject === 'instructor')} setRule={setRule} />
      {!isDefault && (
        <div className="row">
          <Button small onClick={() => onChange({ ...settings, limits: { ...settings.limits, rules: defaults } })} title="Minden limit-szabály a Training Manual szerinti (és az oktatói minta) alapértékre áll vissza">
            Alapértékek visszaállítása (TM Rev 8)
          </Button>
        </div>
      )}
      <Field label="Kézi repült idő" hint="Más munkahelyen vagy 2026. április 1. előtt repült idő, amelyet a FlightLogger API nem ad vissza.">
        <table className="table compact">
          <tbody>
            {settings.limits.manualFlightTime.map((m) => (
              <tr key={m.id}>
                <td>{m.date}</td>
                <td>{(m.minutes / 60).toFixed(1)} óra</td>
                <td>{m.note}</td>
                <td>
                  <Button small variant="ghost" onClick={() => onChange({ ...settings, limits: { ...settings.limits, manualFlightTime: settings.limits.manualFlightTime.filter((x) => x.id !== m.id) } })}>
                    Törlés
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="row">
          <DateInput ariaLabel="Kézi bejegyzés napja" value={entryDate} onChange={setEntryDate} />
          <NumberInput width={90} ariaLabel="Perc" placeholder="perc" value={entryMinutes} onChange={setEntryMinutes} />
          <Button
            small
            disabled={!entryDate || !entryMinutes}
            onClick={() => {
              onChange({ ...settings, limits: { ...settings.limits, manualFlightTime: [...settings.limits.manualFlightTime, { id: `kezi-${Date.now().toString(36)}`, date: entryDate, minutes: entryMinutes!, simulator: false }] } })
              setEntryDate('')
              setEntryMinutes(undefined)
            }}
          >
            + Bejegyzés
          </Button>
        </div>
      </Field>
    </div>
  )
}
