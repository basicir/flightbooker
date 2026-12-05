import { deferBooked } from '@core/draft/weekPlan'
import { bookingSlot } from '@core/engine/bookingLink'
import { flyingParticipantIds } from '@core/model/bookingStudents'
import type { ExistingBooking } from '@core/model/planning'
import { localParts, toMs } from '@core/time/zoned'
import { Badge, Button, Card } from '../../components/ui'
import { watchBadge, watchSummary, weatherLine } from '../../components/weekWatch'
import { BOOKING_STATUS_LABELS, BOOKING_TYPE_LABELS, dayLabel, personName, requestKindLabel, requestKindShort, requestLabel, resourceLabel, timeOf } from '../../format'
import type { DraftKit } from './kit'

/**
 * Egy FlightLogger-foglalás részletei (9.6): a terv igényéé név és feladat szerint, a máséé csak
 * a fajta, az időpont, a gép és az ismert résztvevők (a névjegyzék a hozzárendelt növendékeké).
 */
export function flDetails(kit: DraftKit, b: ExistingBooking) {
  const { app, bundle, settings, timezone, now, me, setSelected, reqOf, bookedById, bookedLabel } = kit
  const links = bookedById.get(b.id) ?? []
  const linked = links[0]
  const req = linked ? reqOf(linked.requestId) : undefined
  const multi = b.type === 'multiStudent'
  // A többnövendékes foglalás feladatai növendékenként (KBR-10).
  const lessonNames = [...new Set((b.lessons ?? []).map((l) => l.lectureName).filter((n): n is string => !!n))]
  const lecture = req?.lectureId && !multi ? bundle.directory.lectures[req.lectureId]?.name : multi ? lessonNames.join(' · ') || undefined : b.plannedLectureName
  const known = (ids: readonly string[]): string[] => ids.filter((id) => bundle.directory.people[id]).map((id) => personName(bundle, id))
  const observers = known(b.observerIds ?? [])
  const students = links.length > 0 ? links.flatMap((l) => reqOf(l.requestId)?.studentIds ?? []).map((id) => personName(bundle, id)) : known(flyingParticipantIds(b).filter((id) => id !== b.instructorId))
  const instructor = b.instructorId === undefined ? undefined : b.instructorId === me ? 'te' : (bundle.directory.people[b.instructorId]?.name ?? 'másik oktató')
  const slot = bookingSlot(b)
  const wx = b.flightStart && b.resourceId ? weatherLine(bundle, settings, slot) : undefined
  const watchItem = app.watch?.items.find((i) => links.some((l) => l.requestId === i.requestId))
  return (
    <Card title="FlightLogger-foglalás">
      <p>
        <strong>{req ? bookedLabel(links) : [BOOKING_TYPE_LABELS[b.type], lecture].filter(Boolean).join(' – ')}</strong>
        <br />
        {dayLabel(localParts(toMs(b.start), timezone).date)} {timeOf(b.start, timezone)}–{timeOf(b.end, timezone)}
        {b.flightStart && b.flightEnd && b.resourceId && (
          <>
            <br />
            {req ? requestKindShort(req) : 'Gépidő'}: {timeOf(b.flightStart, timezone)}–{timeOf(b.flightEnd, timezone)}
          </>
        )}
        <br />
        {resourceLabel(bundle, b.resourceId ?? b.classroomId)}
        <br />
        {linked ? (
          <Badge tone="ok">✓ a FlightLoggerben</Badge>
        ) : (
          <Badge tone="neutral">{b.instructorId === me ? 'saját foglalás, nem a terv igénye' : 'más foglalása'}</Badge>
        )}
      </p>
      <ul className="plain small">
        {req && <li>Foglalástípus: {multi ? BOOKING_TYPE_LABELS.multiStudent : req.kind === 'flight' ? BOOKING_TYPE_LABELS.singleStudent : requestKindLabel(req)}</li>}
        {req && lecture && <li>Feladat: {lecture}</li>}
        {students.length > 0 && <li>{students.length > 1 ? 'Növendékek' : 'Növendék'}: {students.join(', ')}</li>}
        {observers.length > 0 && <li>Megfigyelő: {observers.join(', ')}</li>}
        {instructor && <li>Oktató: {instructor}</li>}
        <li>Állapot: {BOOKING_STATUS_LABELS[b.status]}</li>
        {wx && <li>Időjárás a repülés kezdetén: {wx}</li>}
      </ul>
      {watchItem ? (
        <div className="stack-tight">
          <p className="small">
            {watchBadge(watchItem)} {watchSummary(watchItem, timezone)}
          </p>
          <Button small onClick={() => app.navigate('recording')}>
            Javaslat a rögzítési listán →
          </Button>
        </div>
      ) : linked ? (
        <p className="small muted">A terv ezt a helyet a FlightLoggerből veszi. Ha változtatnál rajta, a FlightLoggerben teheted; a hét közbeni javaslatok a rögzítési listán vannak.</p>
      ) : null}
      {linked && toMs(b.start) > now && (
        <div className="row wrap">
          {links.map((l) => (
            <Button
              key={l.requestId}
              small
              variant="defer"
              title="A következő hétre halasztom; a FlightLogger-foglalás lemondása a rögzítési listára kerül teendőként"
              onClick={() => {
                app.updatePlan((p) => deferBooked(p, l.requestId, l.bookingId, new Date().toISOString()))
                setSelected(null)
              }}
            >
              {links.length > 1 ? `Halasztás: ${requestLabel(bundle, reqOf(l.requestId))}` : 'Halasztás'}
            </Button>
          ))}
        </div>
      )}
    </Card>
  )
}
