import { flyingParticipantIds } from '@core/model/bookingStudents'
import type { ExistingBooking, Proposal } from '@core/model/planning'
import { localParts, localToMs, toMs } from '@core/time/zoned'
import { BOOKING_TYPE_LABELS, personName, requestLabel, resourceLabel, timeOf } from '../../format'
import type { DragHandlers } from './dragHandlers'
import type { DraftKit } from './kit'
import { DAY_START, RANGE, shifted } from './timeline'

/** Az idővonal blokkjai: a tervezett, a FlightLoggerben lévő és az oktatói sáv foglalásai. */
export function timelineBlocks(kit: DraftKit, handlers: DragHandlers) {
  const { bundle, result, timezone, selected, setSelected, setDay, drag, me, pos, reqOf, priorityNote, teamLabels, rowOfProposal, groupOf, bookedById, bookedLabel, bookedNames, onDayOf, instructorExisting, relatedStudents, selectFl, flKey, bookingById } = kit
  const { onPointerDown, onPointerMove, onPointerUp, onBlockKey } = handlers
  const dragTeam = drag ? result.proposals.find((x) => x.requestId === drag.requestId)?.teamId : undefined
  const block = (p: Proposal) => {
    const rowId = rowOfProposal(p)
    const isDragging = drag?.requestId === p.requestId
    // A csapattárs a húzott taggal együtt mozog (a saját gépsorán).
    const withTeam = !isDragging && drag && dragTeam !== undefined && p.teamId === dragTeam && rowId
    const slot = isDragging && drag ? shifted(p.slot, drag.deltaMin, drag.rowId, drag.group) : withTeam ? shifted(p.slot, drag.deltaMin, rowId, groupOf(rowId) ?? drag.group) : p.slot
    // Csapattagnál a gépsoron csak a saját repülés: a közös briefing és a várakozás az oktatói sávon látszik.
    const team = p.teamId !== undefined && !p.standby && slot.flightStart !== undefined && slot.flightEnd !== undefined
    const left = pos(team ? slot.flightStart! : slot.start)
    const width = pos(team ? slot.flightEnd! : slot.end) - left
    const flightLeft = team ? 0 : slot.flightStart ? (pos(slot.flightStart) - left) / width : 0
    const flightWidth = team ? 1 : slot.flightStart && slot.flightEnd ? (pos(slot.flightEnd) - pos(slot.flightStart)) / width : 1
    const teamText = team ? `\nKözös briefing: ${teamLabels.get(p.teamId!) ?? 'csapat'}, ${timeOf(slot.start, timezone)}–${timeOf(slot.end, timezone)}` : ''
    const severe = p.warnings.some((w) => ['limitExceeded', 'doubleBooking', 'outsideAvailability', 'hardConstraintOverridden'].includes(w.kind))
    const mild = p.warnings.some((w) => w.kind === 'limitApproach' || w.kind === 'staleData')
    const req = reqOf(p.requestId)
    const classes = ['block', `kind-${req?.kind ?? 'flight'}`, team ? 'team' : '', severe ? 'severe' : mild ? 'mild' : '', p.standby ? 'standby' : '', p.recorded ? 'recorded' : '', p.change ? 'change' : '', p.dilemmaId ? 'tentative' : '', selected === p.requestId ? 'selected' : '', isDragging || withTeam ? 'dragging' : '']
    const state = severe ? ', jóváhagyott figyelmeztetéssel' : mild ? ', enyhe figyelmeztetéssel' : ''
    return (
      <div
        key={p.requestId}
        className={classes.join(' ')}
        data-row={isDragging && drag ? drag.rowId : rowId}
        style={{ left: `${left * 100}%`, width: `${width * 100}%` }}
        onPointerDown={(e) => onPointerDown(e, p)}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        role="button"
        tabIndex={0}
        aria-label={`${requestLabel(bundle, req)}${p.standby ? ' (standby)' : ''} ${timeOf(slot.start, timezone)}–${timeOf(slot.end, timezone)}${team ? `, közös briefing csapat, repülés ${timeOf(slot.flightStart!, timezone)}–${timeOf(slot.flightEnd!, timezone)}` : ''}${state}. Nyilakkal mozgatható${team ? ' (a csapattal együtt)' : ''}.`}
        onKeyDown={(e) => onBlockKey(e, p)}
        title={`${requestLabel(bundle, req)}${p.standby ? ' – standby' : ''}${p.recorded ? ' – rögzítve' : ''}${priorityNote(req)}\n${team ? `repülés ${timeOf(slot.flightStart!, timezone)}–${timeOf(slot.flightEnd!, timezone)}` : `${timeOf(slot.start, timezone)}–${timeOf(slot.end, timezone)}`}${teamText}`}
      >
        {req?.kind !== 'theory' && <span className="flight-part" style={{ left: `${flightLeft * 100}%`, width: `${flightWidth * 100}%` }} />}
        <span className="block-text">
          {team ? '⧉ ' : ''}
          {req?.studentIds.map((id) => personName(bundle, id).split(' ').slice(-1)[0]).join(', ')} {timeOf(team ? slot.flightStart! : slot.start, timezone)}
        </span>
      </div>
    )
  }

  const existingBlock = (b: ExistingBooking, rowId: string) => {
    const start = rowId === b.classroomId ? b.start : (b.flightStart ?? b.start)
    const end = rowId === b.classroomId ? b.end : (b.flightEnd ?? b.end)
    const left = Math.max(0, pos(start))
    const right = Math.min(1, pos(end))
    if (right <= 0 || left >= 1) return null
    const related = b.participantIds.some((id) => relatedStudents.has(id))
    const own = bookedById.get(b.id)
    if (own) {
      const req = reqOf(own[0]!.requestId)
      return (
        <div
          key={b.id}
          className={`block booked kind-${req?.kind ?? 'flight'}${related ? ' related' : ''}${selected === flKey(b.id) ? ' selected' : ''}`}
          style={{ left: `${left * 100}%`, width: `${(right - left) * 100}%` }}
          {...selectFl(b)}
          aria-label={`A FlightLoggerben: ${bookedLabel(own)} ${timeOf(b.start, timezone)}–${timeOf(b.end, timezone)}. Kattintásra a részletek.`}
          title={`A FlightLoggerben: ${bookedLabel(own)}\n${timeOf(b.start, timezone)}–${timeOf(b.end, timezone)}${own.some((l) => l.detected) ? '\nRögzítettnek nem jelölted, de felismertem.' : ''}\nKattintásra a részletek.`}
        >
          <span className="block-text">
            {bookedNames(own)} {timeOf(b.start, timezone)}
          </span>
        </div>
      )
    }
    return (
      <div
        key={b.id}
        className={`block existing${related ? ' related' : ''}${selected === flKey(b.id) ? ' selected' : ''}`}
        style={{ left: `${left * 100}%`, width: `${(right - left) * 100}%`, background: b.color ?? undefined }}
        {...selectFl(b)}
        aria-label={`FlightLogger-foglalás ${timeOf(b.start, timezone)}–${timeOf(b.end, timezone)}. Kattintásra a részletek.`}
        title={`FlightLogger-foglalás ${timeOf(b.start, timezone)}–${timeOf(b.end, timezone)}${related ? ' – a kijelölt növendék foglalása' : ''}\nKattintásra a részletek.`}
      />
    )
  }

  /** Egy nap oktatói sávja (U2): a saját foglalások és a tervezettek. */
  const instructorTrack = (date: string) => {
    const startMs = localToMs(date, 0, timezone)
    const at = (iso: string): number => ((toMs(iso) - startMs) / 60_000 - DAY_START) / RANGE
    const own = instructorExisting.filter((b) => localParts(toMs(b.start), timezone).date === date)
    // A standby elmélet a repülés idejében van: az oktatói sávon a repülés látszik, az elmélet a teremsorban (SZB-15).
    const planned = result.proposals.filter((p) => !p.standby && localParts(toMs(p.slot.start), timezone).date === date)
    // Foglalásonként egy blokk: a többnövendékes foglalás több igényé is lehet (KBR-10).
    const booked = [...new Set(result.recordedInFlightLogger.filter(onDayOf(date)).map((b) => b.bookingId))].map((id) => bookedById.get(id)!)
    return (
      <>
        {booked.map((links) => {
          const b = links[0]!
          const left = Math.max(0, at(b.slot.start))
          const right = Math.min(1, at(b.slot.end))
          const req = reqOf(b.requestId)
          return right > left ? (
            <div
              key={`fl:${b.bookingId}`}
              className={`block instr booked kind-${req?.kind ?? 'flight'}${selected === flKey(b.bookingId) ? ' selected' : ''}`}
              style={{ left: `${left * 100}%`, width: `${(right - left) * 100}%` }}
              {...(bookingById.get(b.bookingId) ? selectFl(bookingById.get(b.bookingId)!, date) : {})}
              aria-label={`A FlightLoggerben: ${bookedLabel(links)} ${timeOf(b.slot.start, timezone)}–${timeOf(b.slot.end, timezone)}`}
              title={`A FlightLoggerben: ${bookedLabel(links)}\n${timeOf(b.slot.start, timezone)}–${timeOf(b.slot.end, timezone)}\nKattintásra a részletek.`}
            >
              <span className="block-text">{bookedNames(links)}</span>
            </div>
          ) : null
        })}
        {own.map((b) => {
          const left = Math.max(0, at(b.start))
          const right = Math.min(1, at(b.end))
          // A FlightLoggeren (nem a tervezővel) foglalt saját óra: fajta, gép vagy terem, növendékek.
          const where = b.resourceId ?? b.classroomId
          const students = flyingParticipantIds(b)
            .filter((id) => id !== me && id !== b.instructorId)
            .map((id) => personName(bundle, id).split(' ').slice(-1)[0])
            .join(', ')
          const what = [BOOKING_TYPE_LABELS[b.type], where ? resourceLabel(bundle, where) : '', students].filter((x) => x).join(' · ')
          const time = `${timeOf(b.start, timezone)}–${timeOf(b.end, timezone)}`
          return right > left ? (
            <div
              key={b.id}
              className={`block instr existing${selected === flKey(b.id) ? ' selected' : ''}`}
              style={{ left: `${left * 100}%`, width: `${(right - left) * 100}%` }}
              {...selectFl(b, date)}
              aria-label={`Saját FlightLogger-foglalás: ${what} ${time}. Kattintásra a részletek.`}
              title={`Saját FlightLogger-foglalás (nem a tervezőből): ${what}\n${time}\nKattintásra a részletek.`}
            >
              <span className="block-text">{students || (where ? resourceLabel(bundle, where) : BOOKING_TYPE_LABELS[b.type])}</span>
            </div>
          ) : null
        })}
        {planned
          // A közös briefing csapat az oktató sávján egy blokk (KBR-01): a kezdéstől a közös debriefing végéig.
          .filter((p, i, all) => p.teamId === undefined || all.findIndex((x) => x.teamId === p.teamId) === i)
          .map((p) => {
            const left = at(p.slot.start)
            const width = at(p.slot.end) - left
            const req = reqOf(p.requestId)
            const members = p.teamId !== undefined ? planned.filter((x) => x.teamId === p.teamId) : [p]
            const label = p.teamId !== undefined ? `Közös briefing: ${teamLabels.get(p.teamId) ?? 'csapat'} – ${members.map((m) => requestLabel(bundle, reqOf(m.requestId))).join(', ')}` : `${requestLabel(bundle, req)}${priorityNote(req)}`
            const names = members.flatMap((m) => reqOf(m.requestId)?.studentIds ?? []).map((id) => personName(bundle, id).split(' ').slice(-1)[0]).join(', ')
            return (
              <div
                key={p.teamId !== undefined ? `team:${p.teamId}` : p.requestId}
                className={`block instr kind-${req?.kind ?? 'flight'}${p.teamId !== undefined ? ' team' : ''}${members.some((m) => selected === m.requestId) ? ' selected' : ''}`}
                style={{ left: `${left * 100}%`, width: `${width * 100}%` }}
                role="button"
                tabIndex={0}
                aria-label={`${label} ${timeOf(p.slot.start, timezone)}–${timeOf(p.slot.end, timezone)}`}
                onClick={() => {
                  setSelected(p.requestId)
                  setDay(date)
                }}
                onKeyDown={(e) => e.key === 'Enter' && setSelected(p.requestId)}
                title={`${label}\n${timeOf(p.slot.start, timezone)}–${timeOf(p.slot.end, timezone)}`}
              >
                <span className="block-text">
                  {p.teamId !== undefined ? '⧉ ' : ''}
                  {names}
                </span>
              </div>
            )
          })}
      </>
    )
  }
  return { block, existingBlock, instructorTrack }
}
