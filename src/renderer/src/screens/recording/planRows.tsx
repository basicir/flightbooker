import { setRecordingStatus, type RecordingStatus } from '@core/draft/weekPlan'
import type { BookedInFlightLogger, PlannedTeam, Proposal, TeamUnit } from '@core/model/planning'
import { toMs } from '@core/time/zoned'
import { Badge, Button } from '../../components/ui'
import { teamName } from '../../components/teams'
import { watchBadge, watchSummary, weatherLine } from '../../components/weekWatch'
import { BOOKING_STATUS_LABELS, personName, requestKindLabel, requestLabel, resourceLabel, timeOf } from '../../format'
import { RecField } from './fields'
import { rowShell, type RowKit } from './rowKit'
import { GONE_NOTE, LAPSED_NOTE, OTHER_STATUS, STATUS } from './rows'

/** A tervezett és a FlightLoggerben lévő foglalások sorai: csapatfoglalás, FlightLogger-tétel, önálló javaslat (refaktor-terv 5.7). */
export function planRowViews(kit: RowKit) {
  const { app, bundle, settings, timezone, weekPlan, manual, chip, dateTime, programOf, setStatus, reqOf, teams, nowIso, metaOf, warningBadge, openBooked, setOpenBooked, rowStatus, proposalStatus, statusOf } = kit
  /**
   * A közös briefing csapat egy FlightLogger-foglalása (KBR-09): pár (többnövendékes, Student 1 és
   * Student 2 a programjukkal és a feladatukkal) vagy egyéni foglalás. A kezdés és a vég a csapaté,
   * a repülés az egységé. A rögzítés a foglalás minden igényére szól.
   */
  const unitRow = (team: PlannedTeam, unit: TeamUnit, members: readonly Proposal[]) => {
    const k = `unit:${unit.requestIds.join('+')}`
    const first = members[0]
    if (!first) return null
    const multi = unit.bookingType === 'multiStudent'
    const type = multi ? 'Többnövendékes repülés' : 'Egynövendékes repülés'
    const status = rowStatus({ kind: 'unit', team, unit, members, start: unit.flightStart })
    const warnings = members.flatMap((m) => m.warnings)
    const label = teams.find((t) => t.id === team.teamId)
    const resource = resourceLabel(bundle, unit.resourceId)
    const people = members.map((m) => ({ m, req: reqOf(m.requestId) }))
    const setAll = (s: RecordingStatus): void =>
      app.updatePlan((plan) => members.reduce((acc, m) => setRecordingStatus(acc, m.requestId, s, s === 'recorded' ? m.slot : undefined, nowIso()), plan))
    const fillable = status === STATUS.toCreate || status === STATUS.resized
    return rowShell({
      id: k,
      kind: 'team',
      severe: warnings.some((w) => w.kind === 'limitExceeded' || w.kind === 'doubleBooking'),
      time: `${timeOf(first.slot.start, timezone)}–${timeOf(first.slot.end, timezone)}`,
      title: people.map(({ req }) => req?.studentIds.map((id) => personName(bundle, id)).join(', ') ?? '–').join(' + '),
      meta: metaOf(`Közös briefing: ${label ? teamName(label) : 'csapat'}, ${team.units.indexOf(unit) + 1}/${team.units.length}. foglalás`, `repülés ${timeOf(unit.flightStart, timezone)}–${timeOf(unit.flightEnd, timezone)}`, resource),
      status,
      badges: warningBadge(warnings),
      extra:
        status === STATUS.resized ? (
          <span className="small rec-note">A csapat ideje a rögzítés óta megváltozott: a FlightLoggerben a meglévő foglalást írd át (ne vegyél fel újat).</span>
        ) : status === STATUS.lapsed || status === STATUS.gone ? (
          <span className="small rec-note">{status === STATUS.lapsed ? LAPSED_NOTE : GONE_NOTE}</span>
        ) : null,
      actions: manual ? (
        status === STATUS.resized ? (
          <Button small variant="primary" onClick={() => setAll('recorded')} title="A FlightLoggerben a foglalást átírtam a terv szerinti időkre">
            Átírtam
          </Button>
        ) : status === STATUS.done ? (
          <Button small variant="ghost" onClick={() => setAll('planned')} title="Mégsem rögzítettem: a tétel újra tervezhető">
            Visszavonás
          </Button>
        ) : status === STATUS.toCreate ? (
          <Button small variant="primary" onClick={() => setAll('recorded')} title="Felvittem a FlightLoggerbe">
            Rögzítettnek jelölöm
          </Button>
        ) : null
      ) : null,
      body: manual && fillable && (
        <div className="rec-fields">
          <RecField label="Foglalástípus">{chip(`${k}-t`, type)}</RecField>
          {people.map(({ m, req }, i) => {
            const n = multi ? ` ${i + 1}` : ''
            return (
              <div key={m.requestId} className="rec-student">
                <RecField label={multi ? `Student${n}` : 'Növendék'}>{chip(`${k}-s${i}`, req?.studentIds.map((id) => personName(bundle, id)).join(', ') ?? '')}</RecField>
                <RecField label={`Program${n}`}>{chip(`${k}-p${i}`, programOf(req?.studentIds[0]))}</RecField>
                <RecField label={`Feladat${n}`}>{chip(`${k}-l${i}`, req?.lectureId ? (bundle.directory.lectures[req.lectureId]?.name ?? '') : '')}</RecField>
              </div>
            )
          })}
          <RecField label="Kezdés">{dateTime(`${k}-1`, first.slot.start)}</RecField>
          <RecField label="Repülés kezdete">{dateTime(`${k}-2`, unit.flightStart)}</RecField>
          <RecField label="Repülés vége">{dateTime(`${k}-3`, unit.flightEnd)}</RecField>
          <RecField label="Vége">{dateTime(`${k}-4`, first.slot.end)}</RecField>
          <RecField label="Gép">{chip(`${k}-r`, resource)}</RecField>
        </div>
      ),
    })
  }

  /** A FlightLoggerben lévő foglalás összecsukott sora (9.6); a részletek lenyitva. */
  const bookedRow = (b: BookedInFlightLogger) => {
    const req = reqOf(b.requestId)
    const students = req?.studentIds.map((id) => personName(bundle, id)).join(', ') ?? ''
    const task = req?.lectureId ? (bundle.directory.lectures[req.lectureId]?.name ?? '') : ''
    // A többnövendékes foglalás növendékenként egy igényé (KBR-10): mindegyiknek saját sora van.
    const multi = bundle.snapshot.bookings.find((x) => x.id === b.bookingId)?.type === 'multiStudent'
    const type = req ? (req.kind === 'flight' ? (multi ? 'Többnövendékes repülés' : 'Egynövendékes repülés') : requestKindLabel(req)) : ''
    const k = `fl:${b.bookingId}:${b.requestId}`
    const isOpen = openBooked.has(b.bookingId)
    const toggle = (): void =>
      setOpenBooked((all) => {
        const next = new Set(all)
        if (!next.delete(b.bookingId)) next.add(b.bookingId)
        return next
      })
    const watchItem = app.watch?.items.find((i) => i.requestId === b.requestId)
    const wx = b.slot.flightStart && b.slot.resourceId ? weatherLine(bundle, settings, b.slot) : undefined
    const status = bundle.snapshot.bookings.find((x) => x.id === b.bookingId)?.status
    // A FlightLogger-foglalás repült ideje eltér az igény mostani feladatáétól (például azóta váltott feladatot).
    const flMinutes = b.slot.flightStart && b.slot.flightEnd ? Math.round((toMs(b.slot.flightEnd) - toMs(b.slot.flightStart)) / 60_000) : undefined
    const lengthDiffers = req !== undefined && req.kind !== 'theory' && flMinutes !== undefined && flMinutes !== req.durations.main
    return rowShell({
      id: k,
      open: isOpen,
      time: `${timeOf(b.slot.start, timezone)}–${timeOf(b.slot.end, timezone)}`,
      title: students,
      meta: metaOf(task || type, resourceLabel(bundle, b.slot.resourceId ?? b.slot.classroomId)),
      // A megtalált foglalást a program átveszi és követi (FLI-18): a felismerés módja nem állapot.
      status: STATUS.inFlightLogger,
      badges: (
        <>
          {lengthDiffers && (
            <span title={`A FlightLoggerben ${flMinutes} perc repülés van, az igény feladata ${req.durations.main} perc. Ha a feladatot váltottad, ott is írd át a foglalást; a terv a FlightLogger szerinti hosszal számol.`}>
              <Badge tone="warn">
                {flMinutes} p a FlightLoggerben, az igényen {req.durations.main} p
              </Badge>
            </span>
          )}
          {watchItem && watchBadge(watchItem)}
        </>
      ),
      actions: (
        <Button small variant="ghost" onClick={toggle} title={isOpen ? 'A részletek bezárása' : 'A FlightLogger-foglalás adatai'}>
          {isOpen ? 'Bezárás' : 'Részletek'}
        </Button>
      ),
      body: isOpen && (
        <div className="rec-fields">
          <RecField label="Növendék">{chip(`${k}-s`, students)}</RecField>
          <RecField label="Program">{chip(`${k}-p`, req && req.kind !== 'theory' ? programOf(req.studentIds[0]) : '')}</RecField>
          <RecField label="Foglalástípus">{chip(`${k}-t`, type)}</RecField>
          <RecField label="Feladat">{chip(`${k}-l`, task)}</RecField>
          <RecField label="Kezdés">{dateTime(`${k}-1`, b.slot.start)}</RecField>
          {b.slot.flightStart && <RecField label="Repülés kezdete">{dateTime(`${k}-2`, b.slot.flightStart)}</RecField>}
          {b.slot.flightEnd && <RecField label="Repülés vége">{dateTime(`${k}-3`, b.slot.flightEnd)}</RecField>}
          <RecField label="Vége">{dateTime(`${k}-4`, b.slot.end)}</RecField>
          <RecField label={req?.kind === 'theory' ? 'Terem' : 'Gép'}>{chip(`${k}-r`, resourceLabel(bundle, b.slot.resourceId ?? b.slot.classroomId))}</RecField>
          {status && (
            <RecField label="Állapot">
              <span>{BOOKING_STATUS_LABELS[status]}</span>
            </RecField>
          )}
          {wx && (
            <RecField label="Időjárás a repülés kezdetén" wide>
              <span className="small">{wx}</span>
            </RecField>
          )}
          {watchItem && (
            <RecField label="Hét közbeni figyelés" wide>
              <span className="small">{watchSummary(watchItem, timezone)} – a javaslat a lap tetején van.</span>
            </RecField>
          )}
        </div>
      ),
    })
  }

  /** Önálló javaslat (nem csapat): új foglalás, rögzített, átírandó vagy lemondott; a standby elmélet is (HJ-072). */
  const proposalRow = (p: Proposal) => {
    const req = reqOf(p.requestId)
    const k = p.requestId
    const status = proposalStatus(p)
    const savedSlot = weekPlan.recordedSlots?.[p.requestId]
    const students = req?.studentIds.map((id) => personName(bundle, id)).join(', ') ?? ''
    const task = req?.lectureId ? (bundle.directory.lectures[req.lectureId]?.name ?? '') : ''
    const type = req ? (req.kind === 'flight' ? 'Egynövendékes repülés' : requestKindLabel(req)) : ''
    const resource = resourceLabel(bundle, p.slot.resourceId ?? p.slot.classroomId)
    const other = OTHER_STATUS[statusOf(p)]
    return rowShell({
      id: k,
      severe: p.warnings.some((w) => w.kind === 'limitExceeded' || w.kind === 'doubleBooking'),
      time: `${timeOf(p.slot.start, timezone)}–${timeOf(p.slot.end, timezone)}`,
      title: students,
      meta: metaOf(task || type, resource),
      status,
      badges: (
        <>
          {warningBadge(p.warnings)}
          {other && <Badge tone="info">{other}</Badge>}
          {p.standby && <Badge tone="info">standby</Badge>}
        </>
      ),
      extra:
        status === STATUS.resized && savedSlot ? (
          <span className="small rec-note">
            A rögzítés óta megváltozott a feladat vagy az időtartam: a FlightLoggerben {timeOf(savedSlot.start, timezone)}–{timeOf(savedSlot.end, timezone)} van, a terv szerint{' '}
            {timeOf(p.slot.start, timezone)}–{timeOf(p.slot.end, timezone)}. Írd át a meglévő foglalást (ne vegyél fel újat).
          </span>
        ) : status === STATUS.lapsed || status === STATUS.gone ? (
          <span className="small rec-note">{status === STATUS.lapsed ? LAPSED_NOTE : GONE_NOTE}</span>
        ) : p.standby && p.pairedRequestId ? (
          <span className="small rec-note">
            Standby: {requestLabel(bundle, reqOf(p.pairedRequestId))} idejében. Jó időben a repülés, rossz időben az elmélet valósul meg; a kommentje ezt a növendéknek is
            jelzi.
          </span>
        ) : null,
      actions: manual ? (
        status === STATUS.resized ? (
          <>
            <Button small variant="primary" onClick={() => setStatus(p, 'recorded')} title="A FlightLoggerben a foglalást átírtam az új időtartamra">
              Átírtam
            </Button>
            <Button small variant="ghost" onClick={() => setStatus(p, 'planned')} title="Mégsem rögzítettem: a tétel újra tervezhető">
              Visszavonás
            </Button>
          </>
        ) : status === STATUS.done ? (
          <Button small variant="ghost" onClick={() => setStatus(p, 'planned')} title="Mégsem rögzítettem: a tétel újra tervezhető">
            Visszavonás
          </Button>
        ) : status === STATUS.toCreate ? (
          <Button small variant="primary" onClick={() => setStatus(p, 'recorded')} title="Felvittem a FlightLoggerbe">
            Rögzítettnek jelölöm
          </Button>
        ) : null
      ) : null,
      body: manual && (status === STATUS.toCreate || status === STATUS.resized) && (
        <div className="rec-fields">
          <RecField label="Növendék">{chip(`${k}-s`, students)}</RecField>
          <RecField label="Program">{chip(`${k}-p`, req && req.kind !== 'theory' ? programOf(req.studentIds[0]) : '')}</RecField>
          <RecField label="Foglalástípus">{chip(`${k}-t`, type)}</RecField>
          <RecField label="Feladat">{chip(`${k}-l`, task)}</RecField>
          <RecField label="Kezdés">{dateTime(`${k}-1`, p.slot.start)}</RecField>
          {p.slot.flightStart && <RecField label="Repülés kezdete">{dateTime(`${k}-2`, p.slot.flightStart)}</RecField>}
          {p.slot.flightEnd && <RecField label="Repülés vége">{dateTime(`${k}-3`, p.slot.flightEnd)}</RecField>}
          <RecField label="Vége">{dateTime(`${k}-4`, p.slot.end)}</RecField>
          <RecField label={req?.kind === 'theory' ? 'Terem' : 'Gép'}>{chip(`${k}-r`, resource)}</RecField>
          {p.comment && (
            <RecField label="Komment" wide>
              {chip(`${k}-c`, p.comment)}
            </RecField>
          )}
        </div>
      ),
    })
  }

  return { unitRow, bookedRow, proposalRow }
}
