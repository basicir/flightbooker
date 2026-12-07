import { orderFleet } from '@core/config/operations'
import { acceptPlan } from '@core/draft/weekPlan'
import { civilTwilight } from '@core/time/solar'
import { addDays, localParts, localToMs, toMs } from '@core/time/zoned'
import { assessHour, hourValues } from '@core/weather/rating'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Card, Empty, PageHeader } from '../components/ui'
import { dateTimeShort, dayLabel, hhmm, requestLabel } from '../format'
import { useApp, useNow } from '../state'
import { WeekTag } from '../components/weekTag'
import { OpeningsButton } from '../components/openings'
import { warningTotal } from '../warningCount'
import { SlotPicker } from './DilemmaWizard'
import { timelineBlocks } from './draft/blocks'
import { dragHandlers } from './draft/dragHandlers'
import { flDetails } from './draft/flDetails'
import { draftKit } from './draft/kit'
import { notPlannedCard } from './draft/notPlanned'
import { DAY_START, HOUR_GRID, hourGrid, RANGE, type Drag, type Row } from './draft/timeline'
import { whyCard } from './draft/whyPanel'

/**
 * Tervezet-nézet (9.5, TRV-09–11): idővonal gépek, szimulátorok és termek szerint.
 * A meglévő FlightLogger-foglalások halványan, a tervezettek húzhatóan; a mozgatás sosem
 * tiltott, minden mozgatás után a motor azonnal újraellenőriz.
 */

export function DraftView() {
  const app = useApp()
  const { result, weekPlan, bundle, settings, timezone } = app
  const [day, setDay] = useState(app.weekStart)
  const [selected, setSelected] = useState<string | null>(null)
  const now = useNow()
  const [view, setView] = useState<'day' | 'week'>('day')
  const [moving, setMoving] = useState(false)
  /** Az áthelyező térkép az idővonal alatt, teljes szélességben nyílik (HJ-065); megnyitáskor odagörget. */
  const pickerRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (moving) pickerRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [moving])
  const [drag, setDrag] = useState<Drag | null>(null)
  const trackRef = useRef<HTMLDivElement | null>(null)

  const days = Array.from({ length: 7 }, (_, i) => addDays(app.weekStart, i))
  const activeDay = days.includes(day) ? day : days[0]!

  const rows = useMemo((): Row[] => {
    if (!bundle || !settings) return []
    const kindOf = (id: string, cls: string): 'aircraft' | 'simulator' => settings.resources[id]?.kind ?? (cls === 'SIMULATOR' ? 'simulator' : 'aircraft')
    const fleet = orderFleet(bundle.snapshot.fleet, settings.aircraftOrder).filter((a) => !a.disabled)
    return [
      ...fleet.filter((a) => kindOf(a.id, a.aircraftClass) === 'aircraft').map((a) => ({ id: a.id, label: a.callSign, group: 'aircraft' as const })),
      ...fleet.filter((a) => kindOf(a.id, a.aircraftClass) === 'simulator').map((a) => ({ id: a.id, label: a.callSign, group: 'simulator' as const })),
      ...bundle.snapshot.classroomIds.map((id) => ({ id, label: bundle.directory.classrooms[id] ?? id, group: 'classroom' as const })),
    ]
  }, [bundle, settings])

  if (!result || !weekPlan || !bundle || !settings) return null
  // A kit a sáv refjét csak a húzás kezdetekor (pointerdown) olvassa, renderelés közben nem; a React Compiler lintje a
  // függvénynek átadott refet ettől függetlenül jelzi (refaktor-terv 5.9).
  // eslint-disable-next-line react-hooks/refs
  const kit = draftKit({ app, result, weekPlan, bundle, settings, timezone, now, activeDay, rows, selected, setSelected, setDay, drag, setDrag, trackRef, moving, setMoving })
  const { onDayOf, localMinute, onDay, superseded, instructorExisting, rowOfProposal, groupOf, moveTo, moveTeamTo, selectedProposal, selectedRequest, selectedFl } = kit
  const watchCount = app.watch?.items.length ?? 0

  const dayStartMs = localToMs(activeDay, 0, timezone)
  const dayEndMs = localToMs(addDays(activeDay, 1), 0, timezone)

  const proposals = result.proposals.filter((p) => onDay(p.slot.start))
  const existing = bundle.snapshot.bookings.filter(
    (b) => b.status !== 'CANCELLED' && !superseded.has(b.id) && (onDay(b.start) || onDay(b.end) || (toMs(b.start) < dayStartMs && toMs(b.end) > dayEndMs)),
  )
  /**
   * A nap foglalásainak száma a fülön: a tervezettek, a terv FlightLoggerben lévő igényei és a
   * FlightLoggeren (nem a tervezővel) foglalt saját órák, ahogy az oktatói sáv is mutatja.
   */
  const dayCount = (date: string): number =>
    result.proposals.filter((p) => localParts(toMs(p.slot.start), timezone).date === date).length +
    result.recordedInFlightLogger.filter(onDayOf(date)).length +
    instructorExisting.filter((b) => localParts(toMs(b.start), timezone).date === date).length

  // Időjárási jelzés óránként az iskolai minimum szerint (9.5)
  const runways = settings.airport?.runways.map((r) => r.trueHeadingDeg) ?? []
  const weatherStrip = Array.from({ length: RANGE / 60 }, (_, i) => {
    const hourMs = localToMs(activeDay, DAY_START + i * 60, timezone)
    const hour = bundle.snapshot.weather.find((w) => toMs(w.time) === hourMs)
    if (!hour) return 'unknown'
    return assessHour(hourValues(hour, runways), settings.weather.schoolMinima, {}).rating
  })
  const daylight = bundle.snapshot.daylight[activeDay]
  // Polgári szürkület a bázisrepülőtéren: napnyugta és a szürkület vége között halványabb,
  // utána (éjszaka) sötétebb sáv.
  const twilight = settings.airport ? civilTwilight(activeDay, settings.airport.latitude, settings.airport.longitude) : {}
  const frac = (ms: number): number => Math.min(1, Math.max(0, (localMinute(ms) - DAY_START) / RANGE))

  const warningCount = warningTotal(result, bundle)
  const handlers = dragHandlers(kit)
  const { onPointerMove, onPointerUp } = handlers
  const { block, existingBlock, instructorTrack } = timelineBlocks(kit, handlers)

  return (
    <div className="page">
      <PageHeader
        title="Tervezet" week={<WeekTag />}
        lead="Húzással mozgathatod a foglalást időben és a hasonló erőforrások között; a motor azonnal újraellenőriz. Kattintásra látszik, miért került oda."
        actions={
          <>
            {app.planning && <Badge tone="info">számolás…</Badge>}
            {warningCount > 0 ? (
              <Button variant="ghost" onClick={() => app.navigate('warnings')} title="A figyelmeztetések csoportosítva">
                <Badge tone="warn">{warningCount}</Badge> figyelmeztetés
              </Button>
            ) : (
              <Badge tone="ok">nincs figyelmeztetés</Badge>
            )}
            <OpeningsButton />
            <Button
              title="A mostani helyek lesznek az újratervezés alapja: hét közbeni változásnál a motor a lehető legkevesebbet mozdít (terv stabilitása)."
              onClick={() => app.updatePlan((p) => acceptPlan(p, result.proposals, new Date().toISOString()))}
            >
              {weekPlan.acceptedAt ? `Elfogadva: ${dateTimeShort(weekPlan.acceptedAt, timezone)} – újra elfogadom` : 'Terv elfogadása'}
            </Button>
            <Button variant="primary" onClick={() => app.navigate('recording')}>
              Tovább: rögzítési lista →
            </Button>
          </>
        }
      />
      {watchCount > 0 && (
        <div className="banner info row wrap" role="status">
          <span>
            Hét közbeni figyelés: <strong>{watchCount} javasolt változtatás</strong> a friss adat szerint (FlightLoggerben lévő vagy halasztott igény).
          </span>
          <Button small onClick={() => app.navigate('recording')}>
            Megnézem →
          </Button>
        </div>
      )}
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={view === 'week'} className={view === 'week' ? 'tab active' : 'tab'} onClick={() => setView('week')}>
          Heti áttekintés
        </button>
        {days.map((d) => (
          <button
            key={d}
            role="tab"
            aria-selected={view === 'day' && d === activeDay}
            className={view === 'day' && d === activeDay ? 'tab active' : 'tab'}
            onClick={() => {
              setDay(d)
              setView('day')
            }}
          >
            {dayLabel(d)} <span className="tab-count">{dayCount(d)}</span>
          </button>
        ))}
      </div>
      <div className="draft-layout">
        {view === 'week' ? (
          <div className="timeline" style={HOUR_GRID}>
            <div className="timeline-row axis">
              <div className="row-label" />
              <div className="track">
                {Array.from({ length: RANGE / 60 + 1 }, (_, i) => (
                  <span key={i} className="tick" style={{ left: `${((i * 60) / RANGE) * 100}%` }}>
                    {hhmm(DAY_START + i * 60).slice(0, 2)}
                  </span>
                ))}
              </div>
            </div>
            {days.map((d) => (
              <div key={d} className="timeline-row instructor">
                <div className="row-label">{dayLabel(d)}</div>
                <div className="track">
                  {hourGrid}
                  {instructorTrack(d)}
                </div>
              </div>
            ))}
            <p className="legend small muted">Az oktató napjai egymás alatt. Kattintásra kijelöl; másik napra az „Áthelyezés…” gombbal teheted.</p>
          </div>
        ) : (
        <div className="timeline" style={HOUR_GRID} onPointerMove={onPointerMove} onPointerUp={onPointerUp}>
          <div className="timeline-row axis">
            <div className="row-label" />
            <div className="track" ref={trackRef}>
              {Array.from({ length: RANGE / 60 + 1 }, (_, i) => (
                <span key={i} className="tick" style={{ left: `${((i * 60) / RANGE) * 100}%` }}>
                  {hhmm(DAY_START + i * 60).slice(0, 2)}
                </span>
              ))}
            </div>
          </div>
          <div className="timeline-row instructor">
            <div className="row-label small">Oktató</div>
            <div className="track">
              {hourGrid}
              {instructorTrack(activeDay)}
            </div>
          </div>
          <div className="timeline-row weather">
            <div className="row-label small muted">Időjárás</div>
            <div className="track">
              {weatherStrip.map((r, i) => (
                <span key={i} className={`wx wx-${r}`} style={{ left: `${((i * 60) / RANGE) * 100}%`, width: `${(60 / RANGE) * 100}%` }} title={{ flyable: 'repülhető', marginal: 'bizonytalan', unflyable: 'nem repülhető', unknown: 'nincs adat' }[r]} />
              ))}
              {hourGrid}
            </div>
          </div>
          {(['aircraft', 'simulator', 'classroom'] as const).map((group) => (
            <div key={group}>
              <div className="group-label">{{ aircraft: 'Repülőgépek', simulator: 'Szimulátorok', classroom: 'Termek' }[group]}</div>
              {rows
                .filter((r) => r.group === group)
                .map((row) => (
                  <div key={row.id} className="timeline-row" data-row-id={row.id}>
                    <div className="row-label">{row.label}</div>
                    <div className="track" data-row-id={row.id}>
                      {daylight && group === 'aircraft' && (
                        <>
                          {twilight.dawn !== undefined ? (
                            <>
                              <span className="night" style={{ left: 0, width: `${frac(twilight.dawn) * 100}%` }} title="éjszaka" />
                              <span className="twilight" style={{ left: `${frac(twilight.dawn) * 100}%`, width: `${Math.max(0, frac(toMs(daylight.sunrise)) - frac(twilight.dawn)) * 100}%` }} title="polgári szürkület" />
                            </>
                          ) : (
                            <span className="night" style={{ left: 0, width: `${frac(toMs(daylight.sunrise)) * 100}%` }} />
                          )}
                          {twilight.dusk !== undefined ? (
                            <>
                              <span className="twilight" style={{ left: `${frac(toMs(daylight.sunset)) * 100}%`, width: `${Math.max(0, frac(twilight.dusk) - frac(toMs(daylight.sunset))) * 100}%` }} title="polgári szürkület" />
                              <span className="night" style={{ left: `${frac(twilight.dusk) * 100}%`, right: 0 }} title="éjszaka (a polgári szürkület után)" />
                            </>
                          ) : (
                            <span className="night" style={{ left: `${frac(toMs(daylight.sunset)) * 100}%`, right: 0 }} />
                          )}
                        </>
                      )}
                      {hourGrid}
                      {existing.filter((b) => b.resourceId === row.id || b.classroomId === row.id).map((b) => existingBlock(b, row.id))}
                      {proposals.filter((p) => (drag?.requestId === p.requestId ? drag.rowId : rowOfProposal(p)) === row.id).map(block)}
                    </div>
                  </div>
                ))}
            </div>
          ))}
          <p className="legend small muted">
            <span className="swatch existing" /> FlightLogger-foglalás <span className="swatch booked" /> a terv igénye a FlightLoggerben <span className="swatch kind-flight" /> repülés <span className="swatch kind-simulator" /> szimulátor <span className="swatch kind-theory" /> elmélet <span className="swatch tentative" /> dilemma
            ajánlása <span className="swatch severe" /> jóváhagyott figyelmeztetés <span className="swatch twilight" /> polgári szürkület{' '}
            <span className="swatch night" /> éjszaka · ! enyhe, !! jóváhagyott figyelmeztetés · nyilakkal is mozgatható
          </p>
        </div>
        )}

        <aside className="why">
          {selectedProposal && selectedRequest ? (
            whyCard(kit, selectedProposal, selectedRequest)
          ) : selectedFl ? (
            flDetails(kit, selectedFl)
          ) : (
            <Card title="Miért ide?">
              <Empty>Kattints egy tervezett vagy FlightLogger-foglalásra.</Empty>
            </Card>
          )}
        </aside>
      </div>

      {moving && selectedProposal && selectedRequest && (
        <div ref={pickerRef} className="move-picker">
          <Card
            title={
              selectedProposal.teamId !== undefined
                ? `Áthelyezés bármelyik napra, együtt: ${kit.teamLabels.get(selectedProposal.teamId) ?? 'közös briefing csapat'}`
                : `Áthelyezés bármelyik napra: ${requestLabel(bundle, selectedRequest)}`
            }
            actions={
              <Button small variant="ghost" onClick={() => setMoving(false)}>
                Bezárás
              </Button>
            }
          >
            <SlotPicker
              key={selectedRequest.id}
              request={selectedRequest}
              onDecide={(d) => {
                if (d.kind === 'assign') {
                  // Csapattagnál az egész csapat tolódik ugyanannyival (KBR-08).
                  const own = selectedProposal.slot.flightStart ?? selectedProposal.slot.start
                  const target = d.slot.flightStart ?? d.slot.start
                  const row = d.slot.resourceId ?? d.slot.classroomId
                  const group = groupOf(row)
                  if (selectedProposal.teamId !== undefined && row && group) moveTeamTo(selectedProposal, Math.round((toMs(target) - toMs(own)) / 60_000), row, group)
                  else moveTo(d.requestId, d.slot)
                }
                setMoving(false)
              }}
            />
          </Card>
        </div>
      )}

      {notPlannedCard(kit)}
    </div>
  )
}
