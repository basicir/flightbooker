import { requestPriorityOf } from '@core/config/operations'
import type { Settings } from '@core/config/schema'
import { moveRequest, moveTeam, teamsOf, type WeekPlan } from '@core/draft/weekPlan'
import { instructorOwnBookings } from '@core/draft/instructorTrack'
import type { DataBundle } from '@core/model/dataBundle'
import type { BookedInFlightLogger, BookingRequest, ExistingBooking, PlanResult, Proposal, Slot } from '@core/model/planning'
import { daysBetween, localParts, toMs } from '@core/time/zoned'
import type { Dispatch, KeyboardEvent as ReactKeyboardEvent, RefObject, SetStateAction } from 'react'
import { teamName } from '../../components/teams'
import { personName, requestLabel } from '../../format'
import type { AppContextValue } from '../../state/types'
import { DAY_START, RANGE, shifted, type Drag, type Row } from './timeline'

/** Amit a Tervezet részei a képernyőtől kapnak (refaktor-terv 5.9). */
export interface DraftContext {
  readonly app: AppContextValue
  readonly result: PlanResult
  readonly weekPlan: WeekPlan
  readonly bundle: DataBundle
  readonly settings: Settings
  readonly timezone: string
  readonly now: number
  /** A megjelenített nap (a hét egyik napja). */
  readonly activeDay: string
  readonly rows: readonly Row[]
  /** A kijelölt igény, vagy `fl:`-előtaggal a kijelölt FlightLogger-foglalás. */
  readonly selected: string | null
  readonly setSelected: Dispatch<SetStateAction<string | null>>
  readonly setDay: Dispatch<SetStateAction<string>>
  readonly drag: Drag | null
  readonly setDrag: Dispatch<SetStateAction<Drag | null>>
  /** Az idővonal sávja: csak a húzás kezdetekor (eseménykezelőben) olvasható. */
  readonly trackRef: RefObject<HTMLDivElement | null>
  /** Nyitva van-e az áthelyező térkép. */
  readonly moving: boolean
  readonly setMoving: Dispatch<SetStateAction<boolean>>
}

/** A Tervezet részeinek közös adatai és műveletei. */
export function draftKit(ctx: DraftContext) {
  const { app, result, weekPlan, bundle, settings, timezone, activeDay, rows, selected, setSelected, setDay } = ctx
  const requests = weekPlan.requests
  const reqOf = (id: string) => requests.find((r) => r.id === id)
  /** Az alapértéktől eltérő elsőbbség a buborékban (ELS-01). */
  const priorityNote = (r: BookingRequest | undefined): string => {
    const p = r ? requestPriorityOf(settings, r) : settings.defaults.requestPriority
    return p === settings.defaults.requestPriority ? '' : ` – ${p}. elsőbbség`
  }
  /** Mozgatás kézi döntéssel (TRV-10); a FlightLogger-jelölt igény is rendes tervezett tétel (9.7). */
  const moveTo = (requestId: string, slot: Slot): void => app.updatePlan((plan) => moveRequest(plan, requestId, slot))
  // Közös briefing csapatok (KBR-08): a csapat egyben mozog; a gépsoron a tag csak a saját repülésével látszik.
  const teamLabels = new Map(teamsOf(weekPlan).map((t) => [t.id, teamName(t)]))
  const teamMembers = (teamId: string): Proposal[] => result.proposals.filter((x) => !x.standby && x.teamId === teamId)
  const bookedRequests = new Set(result.recordedInFlightLogger.map((l) => l.requestId))
  /** A csapat kezdése kötött, ha egy tagja már rögzítve van (vagy a FlightLoggerben). */
  const teamLocked = (teamId: string): boolean =>
    teamMembers(teamId).some((x) => x.recorded) || (result.teams.find((t) => t.teamId === teamId)?.requestIds.some((id) => bookedRequests.has(id)) ?? false)
  // A FlightLoggerben már meglévő igények (9.6): a foglalásuk a saját nevükkel látszik. A
  // többnövendékes foglalás több igényé is lehet, növendékenként egyé (KBR-10).
  const bookedById = new Map<string, BookedInFlightLogger[]>()
  for (const b of result.recordedInFlightLogger) bookedById.set(b.bookingId, [...(bookedById.get(b.bookingId) ?? []), b])
  /** A foglaláshoz tartozó igények neve és a növendékek vezetékneve a blokkon. */
  const bookedLabel = (links: readonly BookedInFlightLogger[]): string => links.map((l) => requestLabel(bundle, reqOf(l.requestId))).join(' · ')
  const bookedNames = (links: readonly BookedInFlightLogger[]): string =>
    links.flatMap((l) => reqOf(l.requestId)?.studentIds ?? []).map((id) => personName(bundle, id).split(' ').slice(-1)[0]).join(', ')
  const onDayOf = (date: string) => (b: BookedInFlightLogger): boolean => localParts(toMs(b.slot.start), timezone).date === date
  /**
   * Helyi perc az aktív nap éjfélétől. Az óraskála és az időjárássáv helyi órákat mutat, ezért a
   * hely is a helyi óra szerint számol, nem az éjfél óta eltelt valós időből (óraátállítás, HJ-045).
   */
  const localMinute = (ms: number): number => {
    const p = localParts(ms, timezone)
    return p.minutes + 1440 * daysBetween(activeDay, p.date)
  }
  const pos = (iso: string): number => (localMinute(toMs(iso)) - DAY_START) / RANGE
  const onDay = (iso: string): boolean => localParts(toMs(iso), timezone).date === activeDay
  const me = bundle.snapshot.instructorId
  // Az áthelyezettnek jelölt foglalás régi helye a frissítésig sem látszik (a terv sem számol vele).
  const superseded = new Set(result.supersededBookings)
  // Az oktató minden FlightLogger-foglalása az oktatói sávon (U2), akkor is, ha nem a
  // foglalástervezővel került fel; a terv igényeihez kötötteket a sáv külön, a nevükkel mutatja.
  const instructorExisting = instructorOwnBookings(bundle.snapshot.bookings, me, new Set(bookedById.keys()), superseded)
  const rowOfProposal = (p: Proposal): string | undefined => p.slot.resourceId ?? p.slot.classroomId
  const groupOf = (id: string | undefined): Row['group'] | undefined => rows.find((r) => r.id === id)?.group

  /**
   * A csapat mozgatása (KBR-08): minden tag ugyanannyival tolódik; a húzott tag és a vele egy gépen lévő társai a célsor
   * gépére kerülnek, a többieké marad (mint az áthelyező térkép, `createSlotExplorer`). A párok a motorban újraképződnek.
   */
  function moveTeamTo(p: Proposal, deltaMin: number, rowId: string, group: Row['group']): void {
    const moved = rowOfProposal(p)
    const slots = teamMembers(p.teamId!).map((m) => {
      const own = rowOfProposal(m)
      const follows = m.requestId === p.requestId || (own !== undefined && own === moved)
      return { requestId: m.requestId, slot: follows ? shifted(m.slot, deltaMin, rowId, group) : shifted(m.slot, deltaMin, own ?? rowId, groupOf(own) ?? group) }
    })
    app.updatePlan((plan) => moveTeam(plan, p.teamId!, slots))
  }

  const selectedProposal = result.proposals.find((p) => p.requestId === selected)
  const selectedRequest = selectedProposal ? reqOf(selectedProposal.requestId) : undefined
  // A kijelölt FlightLogger-foglalás (a „fl:” előtagú kulcs): a részletei a jobb oldali panelen.
  const flKey = (bookingId: string): string => `fl:${bookingId}`
  const selectedFl = selected?.startsWith('fl:') ? bundle.snapshot.bookings.find((b) => flKey(b.id) === selected) : undefined
  const relatedStudents = new Set(selectedRequest?.studentIds ?? (selectedFl ? selectedFl.participantIds.filter((id) => id !== selectedFl.instructorId) : []))
  /** A FlightLogger-foglalás kijelölhető (kattintás, Enter, szóköz); a megadott napra is vált. */
  const selectFl = (b: ExistingBooking, date?: string) => ({
    role: 'button' as const,
    tabIndex: 0,
    onClick: () => {
      setSelected(flKey(b.id))
      if (date) setDay(date)
    },
    onKeyDown: (e: ReactKeyboardEvent) => {
      if (e.key !== 'Enter' && e.key !== ' ') return
      e.preventDefault()
      setSelected(flKey(b.id))
      if (date) setDay(date)
    },
  })
  const bookingById = new Map(bundle.snapshot.bookings.map((b) => [b.id, b]))
  return {
    ...ctx,
    requests,
    reqOf,
    priorityNote,
    moveTo,
    teamLabels,
    teamMembers,
    teamLocked,
    bookedById,
    bookedLabel,
    bookedNames,
    onDayOf,
    localMinute,
    pos,
    onDay,
    me,
    superseded,
    instructorExisting,
    rowOfProposal,
    groupOf,
    moveTeamTo,
    selectedProposal,
    selectedRequest,
    flKey,
    selectedFl,
    relatedStudents,
    selectFl,
    bookingById,
  }
}

export type DraftKit = ReturnType<typeof draftKit>
