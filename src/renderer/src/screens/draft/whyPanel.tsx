import { removeFromTeam, resetRequest, revertChange, planCancel, setComment, deferBooked } from '@core/draft/weekPlan'
import { CRITERION_LABELS } from '@core/model/criteria'
import type { DataBundle } from '@core/model/dataBundle'
import { outsidePreferredWindows, type BookingRequest, type Proposal } from '@core/model/planning'
import { localParts, toMs } from '@core/time/zoned'
import { hourCloudBase, NO_CEILING_FT } from '@core/weather/rating'
import { PriorityBadge } from '../../components/priority'
import { windowSummary } from '../../components/timingEditor'
import { Badge, Button, Card } from '../../components/ui'
import { dayLabel, requestKindShort, requestLabel, resolveText, resourceLabel, timeOf } from '../../format'
import type { DraftKit } from './kit'

/**
 * Miért van a foglalás a megadott időablakon kívül (TRV-02, HJ-064). A motor csak akkor tesz ilyen helyre, ha az
 * ablakban kezdődő megfelelő hely nincs; a kézi és a rögzített helyet az oktató választotta.
 */
function outsideWindowText(p: Proposal, summary: string): string {
  const windows = summary.replaceAll('Bármely nap', 'bármely nap')
  if (p.recorded) return `Rögzített foglalás, az időablakon (${windows}) kívül.`
  if (p.decidedBy === 'instructor') return `Kézzel választott hely, az időablakon (${windows}) kívül.`
  return `Az időablakban (${windows}) nem volt megfelelő hely; ez a legjobb hely azon kívül.`
}

/** Felhőalap a „Miért ide?” panelen (A8): a pont erre is támaszkodik. */
function cloudBaseOf(bundle: DataBundle, selectedProposal: Proposal | undefined) {
  const s = selectedProposal?.slot
  if (!s || !s.flightStart) return undefined
  const hourMs = Math.floor(toMs(s.flightStart) / 3_600_000) * 3_600_000
  const hour = bundle.snapshot.weather.find((w) => toMs(w.time) === hourMs)
  if (!hour) return undefined
  const base = hourCloudBase(hour)
  if (base.ft === null) return undefined
  return { ft: Math.round(base.ft / 100) * 100, none: base.ft >= NO_CEILING_FT, modelled: base.modelled }
}

/** A „Miért ide?” panel a kijelölt tervezett foglaláshoz: pontok, figyelmeztetések, csapat, komment, műveletek. */
export function whyCard(kit: DraftKit, selectedProposal: Proposal, selectedRequest: BookingRequest) {
  const { app, bundle, result, timezone, now, setSelected, moving, setMoving, requests, reqOf, teamLabels, teamMembers, teamLocked } = kit
  const cloudBase = cloudBaseOf(bundle, selectedProposal)
  return (
    <Card title="Miért ide?">
      <p>
        <strong>{requestLabel(bundle, selectedRequest)}</strong>
        <br />
        {dayLabel(localParts(toMs(selectedProposal.slot.start), timezone).date)} {timeOf(selectedProposal.slot.start, timezone)}–{timeOf(selectedProposal.slot.end, timezone)}
        {selectedProposal.slot.flightStart && (
          <>
            <br />
            {requestKindShort(selectedRequest)}: {timeOf(selectedProposal.slot.flightStart, timezone)}–{timeOf(selectedProposal.slot.flightEnd!, timezone)}
          </>
        )}
        <br />
        {resourceLabel(bundle, selectedProposal.slot.resourceId ?? selectedProposal.slot.classroomId)} · pont: {selectedProposal.score}
        {selectedProposal.decidedBy !== 'engine' && (
          <>
            {' '}
            <Badge tone="info">{selectedProposal.decidedBy === 'autoResolved' ? 'a rendszer döntötte el' : 'kézi döntés'}</Badge>
          </>
        )}
        {selectedProposal.standby && <Badge tone="info">standby</Badge>}
        {selectedProposal.recorded && <Badge tone="ok">rögzítve – a hely le van zárva</Badge>}
        {selectedProposal.change && <Badge tone="warn">a FlightLoggerben áthelyezendő</Badge>}
        <PriorityBadge settings={app.settings} request={selectedRequest} />
      </p>
      {selectedProposal.standby && selectedProposal.pairedRequestId && (
        <p className="small muted">
          Standby: {requestLabel(bundle, reqOf(selectedProposal.pairedRequestId))} idejében. Jó időben a repülés, rossz időben az elmélet valósul meg. A repüléssel
          együtt mozog; ha az elméletet máshová teszed, önálló helyet kap.
        </p>
      )}
      {cloudBase !== undefined && (
      <p className="small muted">
        {cloudBase.none
          ? 'Felhőalap a repülés kezdetén: kb. 10 000 láb alatt nincs plafon (a modell felhőprofilja szerint).'
          : `Felhőalap a repülés kezdetén: kb. ${cloudBase.ft} láb (${cloudBase.modelled ? 'a modell felhőprofiljából számolt plafon' : 'becslés a hőmérséklet és a harmatpont különbségéből'}).`}
      </p>
    )}
      <table className="table compact">
        <thead>
          <tr>
            <th>Feltétel</th>
            <th className="num">Súly</th>
            <th className="num">Részpont</th>
          </tr>
        </thead>
        <tbody>
          {selectedProposal.factors.map((f, i) => (
            <tr key={f.criterion} className={i < 3 ? 'top' : undefined}>
              <td>{CRITERION_LABELS[f.criterion]}</td>
              <td className="num">{f.weight}%</td>
              <td className="num">{f.subScore.toFixed(2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {selectedProposal.warnings.length > 0 && (
        <ul className="warnings">
          {selectedProposal.warnings.map((w) => (
            <li key={w.message} className={`w-${w.kind}`}>
              {resolveText(w.message, bundle, requests)}
            </li>
          ))}
        </ul>
      )}
      {selectedProposal.assumptions.map((a) => (
        <p key={a} className="small muted">
          {a}
        </p>
      ))}
      {selectedRequest.timing?.kind === 'preferred' && outsidePreferredWindows(selectedRequest.timing, toMs(selectedProposal.slot.start)) && (
        <p className="small">{outsideWindowText(selectedProposal, windowSummary(selectedRequest.timing.windows, app.weekStart, timezone))}</p>
      )}
      {selectedProposal.teamId !== undefined && (
        <div className="team-why">
          <p className="small">
            <strong>Közös briefing: {teamLabels.get(selectedProposal.teamId) ?? 'csapat'}</strong> · {timeOf(selectedProposal.slot.start, timezone)}–{timeOf(selectedProposal.slot.end, timezone)}
            <br />
            <span className="muted">A csapat egyszerre kezd, egymás után repül, a végén közös a debriefing; húzáskor együtt mozog.</span>
          </p>
          <ol className="plain small">
            {(result.teams.find((t) => t.teamId === selectedProposal.teamId)?.units ?? []).map((u) => (
              <li key={u.requestIds.join('+')}>
                {timeOf(u.flightStart, timezone)}–{timeOf(u.flightEnd, timezone)} {resourceLabel(bundle, u.resourceId)}: {u.requestIds.map((id) => requestLabel(bundle, reqOf(id))).join(' + ')}
                {u.bookingType === 'multiStudent' ? ' (többnövendékes)' : ''}
              </li>
            ))}
          </ol>
          {!selectedProposal.recorded && (
            <Button small variant="ghost" onClick={() => app.updatePlan((p) => removeFromTeam(p, selectedProposal.requestId))} title="Egyénileg tervezett lesz, a csapat a többiekkel marad">
              Kivétel a csapatból
            </Button>
          )}
        </div>
      )}
      <label className="field">
        <span className="field-label">Komment</span>
        <textarea
          className="input"
          rows={3}
          maxLength={500}
          defaultValue={selectedProposal.comment ?? ''}
          key={`${selectedProposal.requestId}-${selectedProposal.comment ?? ''}`}
          onBlur={(e) => app.updatePlan((p) => setComment(p, selectedProposal.requestId, e.target.value))}
        />
        <span className="field-hint">A növendék is látja a kommentet a FlightLoggerben; mást ne nevezz meg benne.</span>
      </label>
      <div className="row wrap">
        {!selectedProposal.recorded && !(selectedProposal.teamId !== undefined && teamLocked(selectedProposal.teamId)) && (
          <Button small onClick={() => setMoving(!moving)}>
            {moving ? 'Áthelyezés bezárása' : 'Áthelyezés…'}
          </Button>
        )}
        {selectedProposal.recorded ? (
          <>
            <span className="small muted">Rögzített (a FlightLoggerben van, vagy rögzítettnek jelölted): a helye le van zárva.</span>
            {toMs(selectedProposal.slot.start) > now && (
              <Button
                small
                variant="defer"
                title="A következő hétre halasztom; ha a FlightLoggerben is foglalva van, a lemondása a rögzítési listára kerül"
                onClick={() => {
                  const id = selectedProposal.requestId
                  app.updatePlan((p) => deferBooked(p, id, p.recordedBookings?.[id], new Date().toISOString()))
                  setSelected(null)
                }}
              >
                Halasztás
              </Button>
            )}
          </>
        ) : (
          <>
            <Button
              small
              onClick={() =>
                app.updatePlan((p) =>
                  selectedProposal.teamId !== undefined ? teamMembers(selectedProposal.teamId).reduce((acc, m) => resetRequest(acc, m.requestId), p) : resetRequest(p, selectedProposal.requestId),
                )
              }
            >
              Vissza a javaslatra
            </Button>
            <Button
              small
              variant="defer"
              title={selectedProposal.change ? 'A következő hétre halasztom; a FlightLogger-foglalást a rögzítési listáról mondod le' : undefined}
              onClick={() => {
                const change = selectedProposal.change
                if (change) app.updatePlan((p) => planCancel(p, selectedProposal.requestId, change.bookingId))
                else app.updatePlan((p) => ({ ...resetRequest(p, selectedProposal.requestId), decisions: [...resetRequest(p, selectedProposal.requestId).decisions, { kind: 'defer', requestId: selectedProposal.requestId }] }))
              }}
            >
              Halasztás
            </Button>
            {selectedProposal.change && (
              <Button small variant="ghost" onClick={() => app.updatePlan((p) => revertChange(p, selectedProposal.requestId))} title="A foglalás marad, ahol a FlightLoggerben van">
                Mégsem (marad a FlightLogger szerint)
              </Button>
            )}
          </>
        )}
      </div>
    </Card>
  )
}
