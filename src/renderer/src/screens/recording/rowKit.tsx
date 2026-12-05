import type { Settings } from '@core/config/schema'
import { revertChange, setRecordingStatus, teamsOf, type RecordingStatus, type WeekPlan } from '@core/draft/weekPlan'
import type { ImportEntry } from '@core/flImport/importBookings'
import type { DataBundle } from '@core/model/dataBundle'
import type { PlanWarning, Proposal } from '@core/model/planning'
import type { Dispatch, ReactNode, SetStateAction } from 'react'
import { Badge, Button } from '../../components/ui'
import { RESTORE_LOCKED_NOTE } from '../../components/weekWatch'
import { dateTimeFull, personName, requestKindLabel, resolveText } from '../../format'
import { studentProgress, syllabusLabel } from '../../progress'
import type { AppContextValue } from '../../state/types'
import type { RecordingStatusFns, RowStatus } from './rows'

/** Amit a rögzítési lista sorai a képernyőtől kapnak (refaktor-terv 5.7). */
export interface RowContext {
  readonly app: AppContextValue
  readonly bundle: DataBundle
  readonly settings: Settings | null
  readonly timezone: string
  readonly weekPlan: WeekPlan
  /** Kézi mód (FLI-17): másolómezők és kézi jelölés. */
  readonly manual: boolean
  /** Van-e importtétel az igényre ebben a fajtában. */
  readonly hasEntry: (requestId: string, kind: ImportEntry['kind']) => boolean
  /** Egy érték: kézi módban másolható, automatikusban sima szöveg. */
  readonly chip: (k: string, value: string) => ReactNode
  readonly status: RecordingStatusFns
  /** A kinyitott FlightLogger-tételek (részletek) foglalás-azonosító szerint. */
  readonly openBooked: ReadonlySet<string>
  readonly setOpenBooked: Dispatch<SetStateAction<ReadonlySet<string>>>
}

/** A sorok közös segédei a képernyő adataiból. */
export function rowKit(ctx: RowContext) {
  const { app, bundle, settings, timezone, weekPlan, chip } = ctx
  /** Dátum és idő külön is másolható (U8): a FlightLogger űrlapja mezőnként kérheti. */
  const dateTime = (k: string, iso: string | undefined) => {
    if (!iso) return <span className="muted">–</span>
    const [date = '', time = ''] = dateTimeFull(iso, timezone).split(' ')
    return (
      <>
        {chip(`${k}-d`, date)}
        {chip(`${k}-t`, time)}
      </>
    )
  }

  /** A program a növendék haladásából (H21). */
  const programOf = (studentId: string | undefined): string => {
    if (!studentId) return ''
    const progress = studentProgress(bundle, settings, studentId)
    return syllabusLabel(bundle, progress?.syllabusId) ?? [progress?.programName, progress?.revisionName].filter(Boolean).join(' – ')
  }

  const setStatus = (p: Proposal, status: RecordingStatus): void =>
    app.updatePlan((plan) => setRecordingStatus(plan, p.requestId, status, status === 'recorded' ? p.slot : undefined, new Date().toISOString()))

  const reqOf = (id: string) => weekPlan.requests.find((r) => r.id === id)
  const teams = teamsOf(weekPlan)

  const nowIso = (): string => new Date().toISOString()
  const who = (requestId: string): { students: string; detail: string; kind: string | undefined } => {
    const req = reqOf(requestId)
    const task = req?.lectureId ? (bundle.directory.lectures[req.lectureId]?.name ?? '') : ''
    const type = req ? (req.kind === 'flight' ? 'Egynövendékes repülés' : requestKindLabel(req)) : ''
    return { students: req?.studentIds.map((id) => personName(bundle, id)).join(', ') ?? '', detail: task || type, kind: req?.kind }
  }
  const metaOf = (...parts: ReadonlyArray<string | undefined>): string => parts.filter(Boolean).join(' · ')

  /** A figyelmeztetések jelzése a sor állapota előtt (a részletek a címkén, rámutatva). */
  const warningBadge = (warnings: readonly PlanWarning[]) => {
    if (warnings.length === 0) return null
    const severe = warnings.some((w) => w.kind === 'limitExceeded' || w.kind === 'doubleBooking')
    return (
      <span title={warnings.map((w) => resolveText(w.message, bundle, weekPlan.requests)).join('\n')}>
        <Badge tone={severe ? 'danger' : 'warn'}>figyelmeztetés</Badge>
      </span>
    )
  }

  /** „Mégsem” egy tervbe tett változtatáson: a foglalás marad, ahol a FlightLoggerben van. */
  const revertButton = (requestIds: readonly string[], title: string) =>
    requestIds.some((id) => app.restoreLocked.includes(id)) ? (
      <span className="small muted" title={RESTORE_LOCKED_NOTE}>
        a következő héten már döntöttél róla
      </span>
    ) : (
      <Button small variant="ghost" onClick={() => app.updatePlan((plan) => requestIds.reduce((acc, id) => revertChange(acc, id), plan))} title={title}>
        Mégsem
      </Button>
    )

  return { ...ctx, ...ctx.status, dateTime, programOf, setStatus, reqOf, teams, nowIso, who, metaOf, warningBadge, revertButton }
}

export type RowKit = ReturnType<typeof rowKit>

/**
 * Egy sor egységes szerkezete: idő | ki, mi, hol (és a magyarázat) | állapot és műveletek.
 * A törzsben (kézi módban) a másolható mezők.
 */
export const rowShell = (o: {
  readonly id: string
  readonly time: ReactNode
  readonly title: ReactNode
  readonly meta: ReactNode
  readonly status: RowStatus
  readonly kind?: 'change' | 'team'
  readonly severe?: boolean
  readonly extra?: ReactNode
  readonly badges?: ReactNode
  readonly actions?: ReactNode
  readonly body?: ReactNode
  readonly open?: boolean
}) => (
  <article
    key={o.id}
    className={['rec-item', o.status.open ? 'todo' : 'done', o.open ? 'open' : '', o.kind === 'change' ? 'fl-change' : '', o.kind === 'team' ? 'rec-team' : '', o.severe ? 'warn' : ''].filter(Boolean).join(' ')}
  >
    <header className="rec-head">
      <span className="rec-time">{o.time}</span>
      <span className="rec-title">
        <strong>{o.title || '–'}</strong>
        <span className="small muted">{o.meta}</span>
        {o.extra}
      </span>
      <span className="rec-actions">
        {o.badges}
        <Badge tone={o.status.tone}>{o.status.label}</Badge>
        {o.actions}
      </span>
    </header>
    {o.body}
  </article>
)
