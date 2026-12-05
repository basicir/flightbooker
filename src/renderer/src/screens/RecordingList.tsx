import { acceptPlan, completeMove, deferBooked, dismissWatch, keepBookedLength, markCancelled, markExported, planCancel, planMove, planReplan, planTeamMove, removeFromTeam, replanRequest, restoreDeferred, revertChange, setRecordingStatus, teamsOf, type RecordingStatus } from '@core/draft/weekPlan'
import { flBookingMode } from '@core/config/schema'
import { dismissalOf, watchWeatherText, WATCH_NOTICE_MINUTES, type WatchItem } from '@core/engine/weekWatch'
import { CapacityNotice } from '../components/openings'
import type { BookedInFlightLogger, PlannedTeam, PlanResult, PlanWarning, Proposal, Slot, TeamUnit } from '@core/model/planning'
import { localParts, toMs } from '@core/time/zoned'
import { useState, type ReactNode } from 'react'
import { awaitingDecision, importBookingsFor, importPackageText, openImportEntries, type ImportEntry } from '@core/flImport/importBookings'
import { importContext } from '../flImport'
import { api } from '../bridge'
import { Badge, Button, Card, Empty, PageHeader } from '../components/ui'
import { MoveDates, RESTORE_LOCKED_NOTE, slotLine, watchBadge, watchSummary, weatherLine } from '../components/weekWatch'
import { BOOKING_STATUS_LABELS, dateTimeFull, dateTimeShort, dayLabel, personName, requestKindLabel, requestLabel, resolveText, resourceLabel, timeOf } from '../format'
import { studentProgress, syllabusLabel } from '../progress'
import { useApp } from '../state'
import { WeekTag } from '../components/weekTag'
import { teamName } from '../components/teams'
import { flightLoggerGaps, recordingStateOf, type RecordingState } from '../recordingState'
import { warningTotal } from '../warningCount'

/**
 * Rögzítési lista (9.6, TRV-14): napokra bontva, időrendben, foglalásonként egy sor, az állapota
 * szöveges címkével. A lap tetején az állás és a fő lépés.
 *
 * Két mód (FLI-17, Beállítások → FlightLogger-import):
 * - automatikus (alap): a „Mind a FlightLoggerbe” gomb a FlightLogger-import szkriptnek adja az
 *   összes elvégzendő tételt (új foglalás, átírás, lemondás, kivétel a közös foglalásból). Az
 *   ablakba visszatérve az adatok azonnal frissülnek, és a FlightLogger szerint elvégzett tételek
 *   készre váltanak (visszaigazolás nincs, FLI-08). Kézi jelölőgomb és másolómező nincs.
 * - kézi: a mezők az űrlap sorrendjében másolhatók, és a tételt kézzel kell jelölni (rögzítve,
 *   átírva, lemondva; közös foglalásnál lemondva és a társnak újra felvéve).
 *
 * A „rögzített” állapot a helyet is lezárja (H02): a motor az igényt nem tervezi újra, és ha a
 * frissítés lehozza a FlightLogger-foglalást, a tétel onnan látszik. A hét közbeni figyelés
 * javaslatai (TRV-15) az állás alatt vannak; elfogadásuk után a tétel a listára kerül.
 */

const keyOf = (p: Proposal): string => (p.standby ? `${p.requestId}#standby` : p.requestId)

/** A rögzített, de a FlightLoggerben azóta lemondott tétel (9.6): nincs mit átírni vagy újra felvinni. */
const LAPSED_NOTE =
  'A FlightLoggerben lemondták ezt a foglalást, ezért a program nem veszi fel újra magától. Fent, a „Javasolt változtatások” között döntsd el: újratervezés vagy halasztás.'

/** A rögzített, de a FlightLoggerben nem található tétel (9.6, FLI-18): nem lesz magától újra felviendő. */
const GONE_NOTE =
  'A legutóbbi frissítés szerint ez a foglalás nincs meg a FlightLoggerben, ezért a program nem veszi fel újra magától. Fent, a „Javasolt változtatások” között döntsd el: újratervezés, halasztás, vagy megvan és marad.'

/**
 * Importálás előtt friss adat kell (ADT-08, HJ-050): ennél régebbi adatnál a „Mind a FlightLoggerbe”
 * előbb frissít, hogy a csomagba csak az kerüljön, ami a FlightLoggerben még nincs meg.
 */
const IMPORT_FRESH_MS = 15 * 60_000

/** A (még) hatás nélküli köztes állapotok jelzése (a párosítás az M5-ben jön). */
const OTHER_STATUS: Partial<Record<RecordingStatus, string>> = { checked: 'ellenőrzött', different: 'eltérő' }

type Tone = 'neutral' | 'info' | 'warn' | 'danger' | 'ok'

/** Egy sor állapota: szöveges címke (nem csak szín), és hogy van-e még teendő vele. */
interface RowStatus {
  readonly label: string
  readonly tone: Tone
  readonly open: boolean
}

const STATUS = {
  toCreate: { label: 'felviendő', tone: 'info', open: true },
  done: { label: '✓ rögzítve', tone: 'ok', open: false },
  inFlightLogger: { label: '✓ a FlightLoggerben', tone: 'ok', open: false },
  move: { label: 'áthelyezendő', tone: 'warn', open: true },
  rebook: { label: 'áthelyezendő, új foglalással', tone: 'warn', open: true },
  resized: { label: 'átírandó', tone: 'warn', open: true },
  lapsed: { label: 'a FlightLoggerben lemondták', tone: 'danger', open: true },
  gone: { label: 'nincs meg a FlightLoggerben', tone: 'danger', open: true },
  cancel: { label: 'lemondandó', tone: 'warn', open: true },
  takeOut: { label: 'közös foglalás: kézi teendő', tone: 'warn', open: true },
  cancelled: { label: '✓ lemondva', tone: 'ok', open: false },
  takenOut: { label: '✓ elvégezve', tone: 'ok', open: false },
  dilemma: { label: 'dilemmára vár', tone: 'warn', open: true },
  standby: { label: 'standby – nem kell felvinni', tone: 'neutral', open: false },
} as const satisfies Record<string, RowStatus>

export function RecordingList() {
  const app = useApp()
  const { result, weekPlan, bundle, settings, timezone } = app
  const [copied, setCopied] = useState<{ readonly key: string; readonly ok: boolean } | null>(null)
  /** A kinyitott FlightLogger-tételek (részletek) foglalás-azonosító szerint. */
  const [openBooked, setOpenBooked] = useState<ReadonlySet<string>>(new Set())
  /** Az importcsomag másolásának visszajelzése (a következő lépésekkel). */
  const [importNotice, setImportNotice] = useState<{ readonly kind: 'copied' | 'refreshing' | 'error'; readonly text: string } | null>(null)
  if (!result || !weekPlan || !bundle) return null
  /** Kézi mód (FLI-17): másolómezők és kézi jelölés; különben minden az importtal megy. */
  const manual = settings !== null && flBookingMode(settings) === 'manual'
  const flContext = importContext(bundle, settings, timezone)
  const importEntries = manual ? [] : openImportEntries(result, weekPlan, bundle.snapshot.bookings)
  const importCount = importEntries.reduce((n, e) => n + importBookingsFor(flContext, e).length, 0)
  const hasEntry = (requestId: string, kind: ImportEntry['kind']): boolean =>
    importEntries.some((e) => e.kind === kind && (e.kind === 'single' ? [e.proposal.requestId] : e.kind === 'unit' ? e.unit.requestIds : e.requestIds).includes(requestId))

  const dataAgeMs = (): number => Date.now() - Date.parse(bundle.fetchedAt)
  const staleForImport = dataAgeMs() > IMPORT_FRESH_MS
  const ageText = (): string => `${Math.max(1, Math.round(dataAgeMs() / 60_000))} perce`
  /** Régi adatnál előbb frissítés; a másolás a frissítés után egy újabb kattintással (ADT-08). */
  const importClicked = (): void => {
    if (dataAgeMs() > IMPORT_FRESH_MS) {
      setImportNotice({ kind: 'refreshing', text: `Az adat ${ageText()} frissült: előbb frissítek, hogy csak az kerüljön a csomagba, ami a FlightLoggerben még nincs meg. Utána nyomd meg újra.` })
      void app.refresh()
      return
    }
    void copyForImport()
  }

  /** Importcsomag a vágólapra (FLI-03): a FlightLogger oldalán az Import panelbe illeszthető. */
  const copyForImport = async (): Promise<void> => {
    const bookings = importEntries.flatMap((e) => importBookingsFor(flContext, e))
    if (bookings.length === 0) return
    if (!(await copy('fli:all', importPackageText(bookings, timezone, new Date().toISOString(), weekPlan.weekStart)))) {
      setImportNotice({ kind: 'error', text: 'A vágólapra másolás nem sikerült. Próbáld újra; ha továbbra sem megy, indítsd újra az alkalmazást.' })
      return
    }
    // A visszatéréskori frissítés (FLI-08) ezen a helyen keresi az új foglalásokat.
    const sent = importEntries.flatMap((e) =>
      e.kind === 'single' && !e.update && !e.perStudent
        ? [{ requestId: e.proposal.requestId, slot: e.proposal.slot }]
        : e.kind === 'unit' && !e.update
          ? e.members.map((m) => ({ requestId: m.request.id, slot: m.proposal.slot }))
          : [],
    )
    app.updatePlan((plan) => markExported(plan, sent))
    app.markImportSent()
    const updates = bookings.filter((b) => b.update).length
    const cancels = bookings.filter((b) => b.cancel).length
    const extra = [updates > 0 ? `${updates} átírás` : '', cancels > 0 ? `${cancels} lemondás` : ''].filter(Boolean).join(', ')
    setImportNotice({ kind: 'copied', text: `${bookings.length} tétel a vágólapon${extra ? ` (ebből ${extra})` : ''}.` })
  }

  const instructor = personName(bundle, bundle.snapshot.instructorId)
  // A tervezett tételek és a FlightLoggerben már meglévők egy időrendben (9.6).
  // A foglalási tervbe tett lemondások (9.7) a FlightLogger-foglalás napján teendők.
  // A közös briefing csapat tagjai FlightLogger-foglalásonként (pár vagy egyéni) egy tételben,
  // a repülés sorrendjében (KBR-09).
  const unitOf = new Map<string, { readonly team: PlannedTeam; readonly unit: TeamUnit }>()
  for (const t of result.teams) if (t.state === 'placed') for (const u of t.units) for (const id of u.requestIds) unitOf.set(id, { team: t, unit: u })
  const seenUnits = new Set<string>()
  const proposalRows: Row[] = []
  // A nyitott dilemmára váró igény ideiglenes helyen van; az import kihagyja (HJ-070).
  const undecided = awaitingDecision(result)
  for (const p of result.proposals) {
    if (!p.standby && undecided.has(p.requestId)) {
      proposalRows.push({ kind: 'waiting', p, start: p.slot.start })
      continue
    }
    const tu = !p.standby ? unitOf.get(p.requestId) : undefined
    const unitMembers = tu ? tu.unit.requestIds.map((id) => result.proposals.find((x) => x.requestId === id && !x.standby)).filter((x): x is Proposal => x !== undefined) : []
    // Az áthelyezendő csapatfoglalás egy tételben, ha minden tagja a FlightLoggerben átírandó (KBR-11).
    const allChanged = unitMembers.length > 0 && unitMembers.every((x) => x.change)
    if (!tu || (p.change && !allChanged)) {
      proposalRows.push({ kind: 'proposal', p, start: p.slot.start })
      continue
    }
    const key = tu.unit.requestIds.join('+')
    if (seenUnits.has(key)) continue
    seenUnits.add(key)
    // A tétel ideje a FlightLogger-foglalásé (a csapat kezdete), mint a többi tételnél (HJ-066).
    if (allChanged) proposalRows.push({ kind: 'unitChange', team: tu.team, unit: tu.unit, members: unitMembers, start: unitMembers[0]!.slot.start })
    else proposalRows.push({ kind: 'unit', team: tu.team, unit: tu.unit, members: unitMembers.filter((x) => !x.change), start: unitMembers[0]!.slot.start })
  }
  const rows: Row[] = [
    ...proposalRows,
    ...result.recordedInFlightLogger.map((b): Row => ({ kind: 'booked', b, start: b.slot.start })),
    ...result.plannedCancels.map((c): Row => ({ kind: 'cancel', c, start: c.slot.start })),
    // Az elengedett foglalás a régi helyén látszik, amíg a Dilemmáknál el nem dől, hová kerül.
    ...result.plannedMoves
      .filter((m) => !result.proposals.some((p) => p.requestId === m.requestId && !p.standby))
      .flatMap((m): Row[] => (m.from ? [{ kind: 'released', m, from: m.from, start: m.from.start }] : [])),
  ].sort((a, b) => toMs(a.start) - toMs(b.start) || flightOrder(a) - flightOrder(b))
  const warningCount = warningTotal(result, bundle)
  // A tervbe tett áthelyezés a FlightLoggerben még elvégzendő, akkor is, ha az igény rögzített volt.
  const statusOf = (p: Proposal): RecordingStatus => (p.standby || p.change ? 'planned' : (weekPlan.recording[p.requestId] ?? 'planned'))
  // A rögzített, de a FlightLoggerben azóta lemondott vagy nem található tétel nem átírandó, hanem döntésre vár.
  const gaps = flightLoggerGaps(result, weekPlan)
  const stateOf = (p: Proposal): RecordingState => recordingStateOf(p, weekPlan, gaps)
  const watchItems = app.watch?.items ?? []

  const proposalStatus = (p: Proposal): RowStatus => {
    if (p.standby) return STATUS.standby
    if (p.change) return p.change.shared || p.change.rebook ? STATUS.rebook : STATUS.move
    const state = stateOf(p)
    return state === 'cancelled' ? STATUS.lapsed : state === 'missing' ? STATUS.gone : state === 'resized' ? STATUS.resized : state === 'done' ? STATUS.done : STATUS.toCreate
  }
  const rowStatus = (row: Row): RowStatus => {
    switch (row.kind) {
      case 'booked':
        return STATUS.inFlightLogger
      case 'cancel':
        return row.c.done ? (row.c.shared ? STATUS.takenOut : STATUS.cancelled) : row.c.shared ? STATUS.takeOut : STATUS.cancel
      case 'released':
      case 'waiting':
        return STATUS.dilemma
      case 'unitChange':
        return STATUS.move
      case 'unit': {
        const states = row.members.map(stateOf)
        return states.includes('cancelled')
          ? STATUS.lapsed
          : states.includes('missing')
            ? STATUS.gone
            : states.includes('resized')
              ? STATUS.resized
              : states.every((s) => s === 'done')
                ? STATUS.done
                : STATUS.toCreate
      }
      case 'proposal':
        return proposalStatus(row.p)
    }
  }
  const counted = rows.filter((r) => !(r.kind === 'proposal' && r.p.standby))
  const openByLabel = new Map<string, { readonly status: RowStatus; n: number }>()
  for (const r of counted) {
    const s = rowStatus(r)
    if (!s.open) continue
    const entry = openByLabel.get(s.label)
    if (entry) entry.n++
    else openByLabel.set(s.label, { status: s, n: 1 })
  }
  const openTotal = [...openByLabel.values()].reduce((n, x) => n + x.n, 0)
  const doneTotal = counted.length - openTotal
  // A még nyitott dilemmák igényei (HJ-067, HJ-070): a hét ezen része nincs a listán, vagy ideiglenes helyen vár.
  const listed = new Set(rows.flatMap((r) => (r.kind === 'proposal' && !r.p.standby ? [r.p.requestId] : r.kind === 'unit' || r.kind === 'unitChange' ? r.members.map((m) => m.requestId) : r.kind === 'released' ? [r.m.requestId] : r.kind === 'waiting' ? [r.p.requestId] : [])))
  const waiting = [...undecided]
  const waitingOff = waiting.filter((id) => !listed.has(id)).length
  const dilemmaLine =
    waiting.length > 0 ? (
      <div className="rec-hero-notice warn" role="status">
        <span>{dilemmaWaitText(waitingOff, waiting.length - waitingOff)}</span>
        <Button small variant="ghost" onClick={() => app.navigate('dilemmas')}>
          Dilemmák →
        </Button>
      </div>
    ) : null

  const copy = async (key: string, value: string): Promise<boolean> => {
    let ok = true
    try {
      await api.copyText(value)
    } catch {
      ok = false
    }
    const state = { key, ok }
    setCopied(state)
    setTimeout(() => setCopied((c) => (c === state ? null : c)), 1500)
    return ok
  }

  /** Egy érték: kézi módban másolható (lásd `CopyChip`), automatikusban sima szöveg. */
  const chip = (k: string, value: string) =>
    manual ? <CopyChip value={value} state={copied?.key === k ? (copied.ok ? 'copied' : 'failed') : undefined} onCopy={() => void copy(k, value)} /> : <span className="rec-value">{value || '–'}</span>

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

  const days = [...new Set(rows.map((r) => localParts(toMs(r.start), timezone).date))]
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

  /**
   * Egy sor egységes szerkezete: idő | ki, mi, hol (és a magyarázat) | állapot és műveletek.
   * A törzsben (kézi módban) a másolható mezők.
   */
  const rowShell = (o: {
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

  /**
   * Tervbe tett áthelyezés (9.7): a FlightLoggerben a meglévő foglalást kell átírni az új helyre;
   * ha a foglalás összetétele változik (közös foglalásból kiválás, KBR-13), új foglalás kell, és a régit
   * le kell mondani. A közös foglalásban bent maradó is saját foglalást kap a repülése idejére, a
   * briefing az igénye szerint (a kiválás jelölése hozza, `companionOf`).
   */
  const changeRow = (p: Proposal, change: NonNullable<Proposal['change']>) => {
    const w = who(p.requestId)
    const k = `chg:${p.requestId}`
    const mark = weekPlan.flChanges?.[p.requestId]
    const companionOf = mark?.kind === 'move' ? mark.companionOf : undefined
    const newBooking = change.shared || change.rebook
    const why = companionOf
      ? `A közös foglalás megszűnik (${who(companionOf).students || 'a társa'} kiválik belőle): saját foglalást kap a repülése idejére, a briefing az igénye szerint.`
      : 'A foglalás összetétele változik, ezt a FlightLogger nem engedi átírni: új foglalást kap.'
    const how = !change.from
      ? manual
        ? 'A FlightLogger-foglalás a legutóbbi frissítés szerint már nincs meg: vedd fel újként ide.'
        : 'A régi foglalás már nincs meg: az import újként veszi fel.'
      : change.shared
        ? manual
          ? 'Közös foglalásból válik ki: vegyél fel neki új foglalást ide. A közös foglaláson más is van, akinek a héten nincs teendője: azt kézzel rendezd.'
          : 'Közös foglalásból válik ki: az import új foglalást vesz fel neki. A közös foglaláson más is van, akinek a héten nincs teendője: azt kézzel rendezd.'
        : change.rebook
          ? `${why} ${
              change.created
                ? `Az új foglalás már a FlightLoggerben van; a régit ${manual ? 'mondd le' : 'az import lemondja'}.`
                : manual
                  ? 'Vegyél fel új foglalást ide, és a régit mondd le.'
                  : hasEntry(p.requestId, 'single') || hasEntry(p.requestId, 'unit')
                    ? 'Az import a régit lemondja, és újat vesz fel.'
                    : 'A régi foglalás idejére esik: az importba a régi lemondásával együtt kerül, amikor a többiek helye is eldőlt.'
            }`
          : manual
            ? 'A FlightLoggerben a meglévő foglalást írd át az új helyre, ne vegyél fel újat.'
            : 'Az import a meglévő foglalást írja át az új helyre.'
    return rowShell({
      id: k,
      kind: 'change',
      time: `${timeOf(p.slot.start, timezone)}–${timeOf(p.slot.end, timezone)}`,
      title: w.students,
      meta: metaOf(w.detail, resourceLabel(bundle, p.slot.resourceId ?? p.slot.classroomId)),
      status: proposalStatus(p),
      extra: (
        <>
          {change.from && <MoveDates from={change.from} to={p.slot} bundle={bundle} tz={timezone} />}
          <span className="small muted">{how}</span>
        </>
      ),
      actions: (
        <>
          {manual && (
            <Button
              small
              variant="primary"
              // Új foglalásnál az azonosítót a frissítés párosítja (a régi foglalás azonosítója nem az övé).
              onClick={() => app.updatePlan((plan) => completeMove(plan, p.requestId, p.slot, nowIso(), newBooking ? null : undefined))}
              title={newBooking ? 'A FlightLoggerben felvettem az új foglalást, és a régit lemondtam' : 'A FlightLoggerben átírtam a foglalást erre a helyre'}
            >
              {newBooking ? 'Kész a FlightLoggerben' : 'Áthelyeztem'}
            </Button>
          )}
          {revertButton([p.requestId], companionOf ? 'A kiválás visszavonása: a közös foglalás marad, ahol a FlightLoggerben van' : 'A foglalás marad, ahol a FlightLoggerben van')}
        </>
      ),
      body: manual && (
        <div className="rec-fields">
          <RecField label="Új kezdés">{dateTime(`${k}-1`, p.slot.start)}</RecField>
          {p.slot.flightStart && <RecField label="Repülés kezdete">{dateTime(`${k}-2`, p.slot.flightStart)}</RecField>}
          {p.slot.flightEnd && <RecField label="Repülés vége">{dateTime(`${k}-3`, p.slot.flightEnd)}</RecField>}
          <RecField label="Vége">{dateTime(`${k}-4`, p.slot.end)}</RecField>
          <RecField label={w.kind === 'theory' ? 'Terem' : 'Gép'}>{chip(`${k}-r`, resourceLabel(bundle, p.slot.resourceId ?? p.slot.classroomId))}</RecField>
        </div>
      ),
    })
  }

  /**
   * Újratervezésre elengedett FlightLogger-foglalás (9.7), amelynek a motor még nem talált helyet:
   * a Dilemmáknál dől el (vállalás, csere, erőltetés, halasztás). Addig a FlightLoggerben nincs teendő.
   */
  const releasedRow = (m: PlanResult['plannedMoves'][number], from: Slot) => {
    const w = who(m.requestId)
    return rowShell({
      id: `rel:${m.requestId}`,
      kind: 'change',
      time: `${timeOf(from.start, timezone)}–${timeOf(from.end, timezone)}`,
      title: w.students,
      meta: metaOf(w.detail, resourceLabel(bundle, from.resourceId ?? from.classroomId)),
      status: STATUS.dilemma,
      extra: <span className="small muted">Újratervezés alatt: a héten nincs tiszta helye, a Dilemmáknál döntesz róla. Addig a FlightLoggerben nincs teendő.</span>,
      actions: (
        <>
          <Button small variant="primary" onClick={() => app.navigate('dilemmas')}>
            Dilemmák →
          </Button>
          {revertButton([m.requestId], 'Az újratervezés visszavonása: a foglalás marad, ahol a FlightLoggerben van')}
        </>
      ),
    })
  }

  /** Nyitott dilemmára váró igény (HJ-070): ideiglenes helyen van, az import addig kihagyja. */
  const waitingRow = (p: Proposal) => {
    const w = who(p.requestId)
    return rowShell({
      id: `wait:${p.requestId}`,
      kind: 'change',
      time: `${timeOf(p.slot.start, timezone)}–${timeOf(p.slot.end, timezone)}`,
      title: w.students,
      meta: metaOf(w.detail, resourceLabel(bundle, p.slot.resourceId ?? p.slot.classroomId)),
      status: STATUS.dilemma,
      extra: (
        <span className="small muted">
          Ideiglenes hely: egy nyitott dilemma döntésétől függ, ezért az import addig kihagyja{p.change?.from ? ', és a FlightLoggerben a régi helyén marad' : ''}. Döntés után a
          végleges helyén jelenik meg.
        </span>
      ),
      actions: (
        <Button small variant="primary" onClick={() => app.navigate('dilemmas')}>
          Dilemmák →
        </Button>
      ),
    })
  }

  /**
   * Tervbe tett lemondás (9.7): a FlightLogger-foglalást le kell mondani; közös foglalásnál utána a társnak
   * újat kell felvenni ugyanarra az időre (KBR-13). Az igény halasztott.
   */
  const cancelRow = (c: PlanResult['plannedCancels'][number]) => {
    const w = who(c.requestId)
    // A közös foglalás bent maradói saját foglalást kapnak (KBR-13); ők a saját soruknál látszanak.
    const mates = Object.entries(weekPlan.flChanges ?? {})
      .filter(([, x]) => x.kind === 'move' && x.companionOf === c.requestId)
      .map(([id]) => who(id).students)
      .filter(Boolean)
    const matesText = mates.length > 0 ? ` A közös foglalás megszűnik: ${mates.join(', ')} saját foglalást kap a repülése idejére.` : ''
    const how = c.done
      ? 'Kész; a következő frissítés megerősíti.'
      : c.shared
        ? 'Halasztva a következő hétre. Közös foglalás, amelyen más is van, akinek a héten nincs teendője: a növendék nem vehető ki belőle, ezért a FlightLoggerben kézzel rendezd.'
        : manual
          ? `Halasztva a következő hétre: a FlightLoggerben ezt a foglalást mondd le.${matesText}`
          : hasEntry(c.requestId, 'cancel')
            ? `Halasztva a következő hétre: az import megnyitja a foglalást lemondásra.${matesText}`
            : `Halasztva a következő hétre.${matesText} A lemondás akkor kerül az importba, amikor a társnak is megvan az új helye.`
    return rowShell({
      id: `cnc:${c.requestId}`,
      ...(c.done ? {} : { kind: 'change' as const }),
      time: `${timeOf(c.slot.start, timezone)}–${timeOf(c.slot.end, timezone)}`,
      title: w.students,
      meta: metaOf(w.detail, resourceLabel(bundle, c.slot.resourceId ?? c.slot.classroomId)),
      status: rowStatus({ kind: 'cancel', c, start: c.slot.start }),
      extra: <span className="small muted">{how}</span>,
      actions: (
        <>
          {manual && !c.done && (
            <Button
              small
              variant="primary"
              onClick={() => app.updatePlan((plan) => markCancelled(plan, c.requestId, nowIso()))}
              title={c.shared ? 'A FlightLoggerben elvégeztem' : 'A FlightLoggerben lemondtam a foglalást'}
            >
              {c.shared ? 'Kész a FlightLoggerben' : 'Lemondtam'}
            </Button>
          )}
          {revertButton([c.requestId], 'Kiveszem a tervből: a foglalás marad, a halasztás megszűnik')}
        </>
      ),
    })
  }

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

  /**
   * Áthelyezendő csapatfoglalás (KBR-11, 9.7): a FlightLoggerben a meglévő foglalást kell átírni a
   * csapat új idejére; párnál a repülési ablak a két tag repülése a cserével együtt.
   */
  const unitChangeRow = (team: PlannedTeam, unit: TeamUnit, members: readonly Proposal[]) => {
    const k = `uchg:${unit.requestIds.join('+')}`
    const first = members[0]
    const change = first?.change
    if (!first || !change) return null
    const label = teams.find((t) => t.id === team.teamId)
    const to = { ...first.slot, flightStart: unit.flightStart, flightEnd: unit.flightEnd }
    // Felbomló vagy új összetételű pár: a FlightLogger nem engedi átírni, új foglalás kell (KBR-13, FLI-14).
    const rebook = members.some((m) => m.change?.rebook)
    const how = !change.from
      ? manual
        ? 'A FlightLogger-foglalás a legutóbbi frissítés szerint már nincs meg: vedd fel újként ide.'
        : 'A régi foglalás már nincs meg: az import újként veszi fel.'
      : rebook
        ? manual
          ? 'A foglalás összetétele változik, ezt a FlightLogger nem engedi átírni: vegyél fel új foglalást ide, és a régit mondd le.'
          : 'A foglalás összetétele változik, ezt a FlightLogger nem engedi átírni: az import új foglalást vesz fel, és a régit lemondja.'
        : manual
          ? 'A FlightLoggerben a meglévő foglalást írd át a csapat új idejére, ne vegyél fel újat.'
          : 'Az import a meglévő foglalást írja át a csapat új idejére.'
    return rowShell({
      id: k,
      kind: 'change',
      time: `${timeOf(first.slot.start, timezone)}–${timeOf(first.slot.end, timezone)}`,
      title: members.map((m) => who(m.requestId).students || '–').join(' + '),
      meta: metaOf(
        `Közös briefing: ${label ? teamName(label) : 'csapat'}, ${team.units.indexOf(unit) + 1}/${team.units.length}. foglalás`,
        `${unit.bookingType === 'multiStudent' ? 'többnövendékes repülés' : 'repülés'} ${timeOf(unit.flightStart, timezone)}–${timeOf(unit.flightEnd, timezone)}`,
        resourceLabel(bundle, unit.resourceId),
      ),
      status: STATUS.move,
      extra: (
        <>
          {change.from && <MoveDates from={change.from} to={to} bundle={bundle} tz={timezone} />}
          <span className="small muted">{how}</span>
        </>
      ),
      actions: (
        <>
          {manual && (
            <Button
              small
              variant="primary"
              onClick={() => app.updatePlan((plan) => members.reduce((acc, m) => completeMove(acc, m.requestId, m.slot, nowIso(), rebook ? null : undefined), plan))}
              title={rebook ? 'A FlightLoggerben felvettem az új foglalást, és a régit lemondtam' : 'A FlightLoggerben átírtam a foglalást erre a helyre'}
            >
              {rebook ? 'Kész a FlightLoggerben' : 'Áthelyeztem'}
            </Button>
          )}
          {revertButton(
            members.map((m) => m.requestId),
            'A foglalás marad, ahol a FlightLoggerben van',
          )}
        </>
      ),
      body: manual && (
        <div className="rec-fields">
          <RecField label="Új kezdés">{dateTime(`${k}-1`, first.slot.start)}</RecField>
          <RecField label="Repülés kezdete">{dateTime(`${k}-2`, unit.flightStart)}</RecField>
          <RecField label="Repülés vége">{dateTime(`${k}-3`, unit.flightEnd)}</RecField>
          <RecField label="Vége">{dateTime(`${k}-4`, first.slot.end)}</RecField>
          <RecField label="Gép">{chip(`${k}-r`, resourceLabel(bundle, unit.resourceId))}</RecField>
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

  /** Önálló javaslat (nem csapat): új foglalás, rögzített, átírandó, standby vagy lemondott. */
  const proposalRow = (p: Proposal) => {
    const req = reqOf(p.requestId)
    const k = keyOf(p)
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

  const renderRow = (row: Row) => {
    if (row.kind === 'booked') return bookedRow(row.b)
    if (row.kind === 'cancel') return cancelRow(row.c)
    if (row.kind === 'released') return releasedRow(row.m, row.from)
    if (row.kind === 'waiting') return waitingRow(row.p)
    if (row.kind === 'unit') return unitRow(row.team, row.unit, row.members)
    if (row.kind === 'unitChange') return unitChangeRow(row.team, row.unit, row.members)
    if (row.p.change) return changeRow(row.p, row.p.change)
    return proposalRow(row.p)
  }

  const accept = (): void => app.updatePlan((plan) => acceptPlan(plan, result.proposals, nowIso()))

  return (
    <div className="page">
      <PageHeader
        title="Rögzítési lista"
        week={<WeekTag />}
        actions={
          warningCount > 0 ? (
            <Button variant="ghost" onClick={() => app.navigate('warnings')} title="Ellenőrizd rögzítés előtt">
              <Badge tone="warn">{warningCount}</Badge> figyelmeztetés
            </Button>
          ) : undefined
        }
        lead={
          manual
            ? 'Kézi mód: a tételek mezői az űrlap sorrendjében másolhatók; felvitel után jelöld a tételt. A terv a rögzített helyet megtartja.'
            : 'A foglalásokat az import szkript viszi fel a FlightLoggerbe. Ide visszatérve az adatok azonnal frissülnek, és a FlightLoggerben elvégzett tételek maguktól készre váltanak.'
        }
      />

      {rows.length > 0 && (
        <section className="rec-hero" aria-label="A rögzítés állása">
          <div className="rec-hero-main">
            <div className="rec-hero-progress">
              <div className="rec-hero-count">
                <strong>
                  {doneTotal}/{counted.length}
                </strong>{' '}
                kész
              </div>
              <div className="progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={counted.length} aria-valuenow={doneTotal} aria-label="Elvégzett tételek">
                <div className="progress-fill" style={{ width: `${counted.length ? (doneTotal / counted.length) * 100 : 0}%` }} />
              </div>
              <div className="rec-hero-chips">
                {openTotal === 0 ? (
                  <span className="ok-text">✓ Minden tétel a FlightLoggerben van.</span>
                ) : (
                  [...openByLabel.values()].map(({ status, n }) => (
                    <Badge key={status.label} tone={status.tone}>
                      {n} {status.label}
                    </Badge>
                  ))
                )}
              </div>
            </div>
            <div className="rec-hero-cta">
              {!manual && importCount > 0 && (
                <>
                  <Button
                    variant="primary"
                    disabled={app.dataLoading}
                    onClick={importClicked}
                    title={
                      app.dataLoading
                        ? 'Frissítés folyamatban: utána látszik, mi került már fel'
                        : staleForImport
                          ? `Az adat ${ageText()} frissült: importálás előtt friss adattal vetem össze a tervet (ADT-08)`
                          : 'Az összes elvégzendő tétel a FlightLogger-import szkriptjének (FLI-03)'
                    }
                  >
                    {app.dataLoading
                      ? 'Frissítés…'
                      : copied?.key === 'fli:all'
                        ? copied.ok
                          ? '✓ Vágólapon'
                          : 'Nem sikerült'
                        : staleForImport
                          ? 'Frissítés, utána import'
                          : `Mind a FlightLoggerbe (${importCount})`}
                  </Button>
                  {staleForImport && !app.dataLoading ? (
                    <span className="small muted">
                      Az adat {ageText()} frissült.{' '}
                      <button type="button" className="link" onClick={() => void copyForImport()}>
                        Import a mostani adattal ({importCount})
                      </button>
                    </span>
                  ) : (
                    <span className="small muted">Utána a FlightLoggerben: Import → beillesztés (⌘V / Ctrl+V) → Foglalás megkezdése.</span>
                  )}
                </>
              )}
              {manual && openTotal > 0 && (
                <span className="small muted">
                  Kézi mód.{' '}
                  <button type="button" className="link" onClick={() => app.navigate('settings', { settingsTab: 'FlightLogger-import' })}>
                    Automatikusra váltás
                  </button>
                </span>
              )}
            </div>
          </div>
          {dilemmaLine}
          {importNotice && (
            <div className={`rec-hero-notice ${importNotice.kind === 'error' ? 'error' : 'ok'}`} role="status">
              <span>
                {importNotice.text}
                {importNotice.kind === 'copied' && ' A FlightLoggerben nyisd meg az Import panelt, és illeszd be. Ide visszatérve az adatok azonnal frissülnek, és a felvitt tételek készre váltanak.'}
              </span>
              <Button small variant="ghost" onClick={() => setImportNotice(null)}>
                Bezárás
              </Button>
            </div>
          )}
          <div className="rec-hero-foot">
            {/* A terv elfogadása (TRV-18) innen is: ugyanaz, mint a Tervezetben. */}
            {weekPlan.acceptedAt ? (
              <span className="small muted">
                Terv elfogadva: {dateTimeShort(weekPlan.acceptedAt, timezone)} ·{' '}
                <button type="button" className="link" onClick={accept} title="A mostani helyek lesznek az újratervezés alapja.">
                  újra elfogadom
                </button>
              </span>
            ) : (
              <span className="row wrap">
                <Button small onClick={accept} title="A mostani helyek lesznek az újratervezés alapja: hét közbeni változásnál a motor a lehető legkevesebbet mozdít (terv stabilitása).">
                  Terv elfogadása
                </Button>
                <span className="small muted">a hét közbeni változásoknál ehhez képest mozdít a lehető legkevesebbet</span>
              </span>
            )}
            {manual && (
              <span className="rec-field inline">
                <span className="rec-label">Oktató</span>
                <span className="rec-values">{chip('instructor', instructor)}</span>
              </span>
            )}
          </div>
        </section>
      )}

      {app.watch?.capacity && <CapacityNotice capacity={app.watch.capacity} />}
      {watchItems.length > 0 && <WatchSection items={watchItems} />}

      {rows.length === 0 ? (
        <Card>
          {dilemmaLine}
          <Empty>Nincs rögzítendő foglalás.</Empty>
        </Card>
      ) : (
        <>
          {days.map((day) => {
            const dayRows = rows.filter((r) => localParts(toMs(r.start), timezone).date === day)
            const open = dayRows.filter((r) => !(r.kind === 'proposal' && r.p.standby) && rowStatus(r).open).length
            return (
              <section key={day} className="rec-day" aria-label={dayLabel(day)}>
                <div className="rec-day-head">
                  <h2>{dayLabel(day)}</h2>
                  {open === 0 ? <span className="small ok-text">✓ kész</span> : <span className="small muted">{open} teendő</span>}
                </div>
                {dayRows.map(renderRow)}
              </section>
            )
          })}

          {result.recordedInFlightLogger.length > 0 && (
            <p className="small muted">
              A „✓ a FlightLoggerben” tételeket a terv a FlightLoggerből veszi, nem tervezi újra. Ha ott áthelyezed vagy lemondod, a következő frissítés után a terv is
              követi; a hét közbeni változásokra a lap tetején kapsz javaslatot.
            </p>
          )}
        </>
      )}
    </div>
  )
}

/**
 * A nyitott dilemmák jelzése a rögzítési listán (HJ-067): a hét egy része még nincs a listán (például „nincs hely”), vagy
 * ideiglenes helyen vár a döntésre (a verseny nyertese és vesztese); ezeket az import kihagyja (HJ-070).
 */
function dilemmaWaitText(off: number, on: number): string {
  if (on === 0) return `${off} igény még dilemmára vár, nincs a listán.`
  if (off === 0) return `${on} igény még dilemmára vár, ideiglenes helyen; az import addig kihagyja.`
  return `${off + on} igény még dilemmára vár: ${off} nincs a listán, ${on} ideiglenes helyen (az import addig kihagyja).`
}

/** Azonos kezdésű tételeknél (egy csapat foglalásai) a repülés sorrendje dönt (KBR-09, HJ-066). */
function flightOrder(row: Row): number {
  return row.kind === 'unit' || row.kind === 'unitChange' ? toMs(row.unit.flightStart) : toMs(row.start)
}

type Row =
  | { readonly kind: 'proposal'; readonly p: Proposal; readonly start: string }
  | { readonly kind: 'unit'; readonly team: PlannedTeam; readonly unit: TeamUnit; readonly members: readonly Proposal[]; readonly start: string }
  | { readonly kind: 'unitChange'; readonly team: PlannedTeam; readonly unit: TeamUnit; readonly members: readonly Proposal[]; readonly start: string }
  | { readonly kind: 'booked'; readonly b: BookedInFlightLogger; readonly start: string }
  | { readonly kind: 'cancel'; readonly c: PlanResult['plannedCancels'][number]; readonly start: string }
  /** Nyitott dilemmára váró igény ideiglenes helyen (HJ-070); az import kihagyja. */
  | { readonly kind: 'waiting'; readonly p: Proposal; readonly start: string }
  /** Újratervezésre elengedett foglalás, amelynek a motor még nem talált helyet (dilemma vár rá). */
  | { readonly kind: 'released'; readonly m: PlanResult['plannedMoves'][number]; readonly from: Slot; readonly start: string }

/**
 * A hét közbeni figyelés javaslatai (TRV-15), egyenként elfogadhatóan. Az elfogadás csak a
 * foglalási tervbe teszi a változtatást; a FlightLoggerben a lenti listából kell elvégezni (ott az
 * áthelyezés új mezői másolhatók, és a meglévő foglalást kell átírni, nem újat felvinni).
 */
function WatchSection(props: { items: readonly WatchItem[] }) {
  const app = useApp()
  const { bundle, weekPlan, settings, timezone } = app
  if (!bundle || !weekPlan) return null
  const nowIso = (): string => new Date().toISOString()
  const reqOf = (id: string) => weekPlan.requests.find((r) => r.id === id)
  const keep = (item: WatchItem): void => {
    const d = dismissalOf(item)
    // A módosított hossznál a FlightLogger-foglalás a régi hosszal marad (9.7).
    const resized = (item.kind === 'move' || item.kind === 'atRisk') && item.resized ? item.resized.requestIds : []
    if (d || resized.length > 0) app.updatePlan((p) => (d ? dismissWatch(keepBookedLength(p, resized), item.requestId, d.kind, d.from, nowIso()) : keepBookedLength(p, resized)))
  }
  return (
    <section className="watch-section" aria-label="Javasolt változtatások">
      <div className="rec-day-head">
        <h2>Javasolt változtatások ({props.items.length})</h2>
        <span className="small muted">
          a friss adat szerint; legkorábban {WATCH_NOTICE_MINUTES / 60} óra múlva kezdődő helyre. Az elfogadott javaslat a foglalási tervbe kerül; a FlightLoggerben a lenti
          listából viszed át.
        </span>
      </div>
      {props.items.map((item) => {
        const req = reqOf(item.requestId)
        const k = `w:${item.kind}:${item.requestId}`
        const title = <strong>{requestLabel(bundle, req)}</strong>
        if (item.kind === 'move') {
          const fromWx = weatherLine(bundle, settings, item.from)
          const toWx = weatherLine(bundle, settings, item.to)
          return (
            <article key={k} className={`rec-item watch-item${item.urgent ? ' warn' : ''}`}>
              <header className="rec-head">
                <span className="rec-title">
                  <span>
                    {watchBadge(item)} {item.team ? <strong>Közös briefing csapat ({item.team.members.length} fő)</strong> : title}
                    {item.leavesTeam && <Badge tone="warn">kiválva a csapatból</Badge>}
                  </span>
                  {item.team && (
                    <ul className="plain small">
                      {item.team.members.map((m) => (
                        <li key={m.requestId}>
                          {requestLabel(bundle, reqOf(m.requestId))}: {timeOf(m.from.flightStart ?? m.from.start, timezone)} → {dayLabel(localParts(toMs(m.to.start), timezone).date)}{' '}
                          {timeOf(m.to.flightStart ?? m.to.start, timezone)}
                          {m.bookingId ? '' : ' (még csak a tervben)'}
                        </li>
                      ))}
                    </ul>
                  )}
                  <MoveDates
                    from={item.from}
                    to={item.to}
                    bundle={bundle}
                    tz={timezone}
                    fromNote={item.weather || fromWx ? [item.weather ? `${watchWeatherText(item.weather.from)} idő` : '', fromWx ?? ''].filter(Boolean).join(' · ') : undefined}
                    toNote={item.weather || toWx ? [item.weather ? `${watchWeatherText(item.weather.to)} idő` : '', toWx ?? ''].filter(Boolean).join(' · ') : undefined}
                  />
                </span>
                <span className="rec-actions">
                  <Button
                    small
                    variant="primary"
                    onClick={() =>
                      app.updatePlan((p) => {
                        const team = item.team
                        // A csapat együtt mozog (KBR-11); a kiváló tag a terv csapatából is kikerül.
                        if (team) return planTeamMove(p, team.teamId, team.members.map((m) => ({ requestId: m.requestId, ...(m.bookingId ? { bookingId: m.bookingId } : {}), slot: m.to })), nowIso())
                        if (item.leavesTeam) return planMove(removeFromTeam(p, item.requestId), item.requestId, item.bookingId, item.to)
                        return planMove(p, item.requestId, item.bookingId, item.to)
                      })
                    }
                    title="A terv az új helyet követi; a FlightLoggerben a lenti listából írod át"
                  >
                    Foglalási tervbe teszem
                  </Button>
                  <Button small variant="ghost" onClick={() => keep(item)} title={item.resized ? keepLengthTitle(item.resized.also) : item.urgent ? 'A foglalás marad; amíg itt van, erről nem szólok újra' : 'A foglalás marad; amíg itt van, csak új akadály esetén szólok újra'}>
                    Marad így
                  </Button>
                </span>
              </header>
              <div className="watch-why">
                <ul className="plain small">
                  {item.reasons.map((r) => (
                    <li key={r}>⚠ {resolveText(r, bundle, weekPlan.requests)}</li>
                  ))}
                  {item.pros.map((r) => (
                    <li key={`p${r}`} className="pro">
                      + {r}
                    </li>
                  ))}
                  {item.cons.map((r) => (
                    <li key={`c${r}`} className="con">
                      − {r}
                    </li>
                  ))}
                </ul>
              </div>
            </article>
          )
        }
        if (item.kind === 'atRisk') {
          const detached = item.detached !== undefined
          return (
            <article key={k} className="rec-item watch-item warn">
              <header className="rec-head">
                <span className="rec-title">
                  <span>
                    {watchBadge(item)} {title}
                    {detached && <Badge tone="warn">közös briefing csapat tagja</Badge>}
                  </span>
                  <span className="small">
                    {slotLine(item.from, bundle, timezone)} – a héten nincs tiszta hely, ahová {item.resized ? 'az új hosszal ' : ''}áttehetném{item.weather === 'unflyable' || item.weather === 'marginal' ? ' repülhető idővel' : ''}
                    {detached ? ': a csapattal együtt sem, és kiválva, egyénileg sem' : ''}.
                  </span>
                </span>
                <span className="rec-actions">
                  <Button
                    small
                    variant="primary"
                    onClick={() => app.updatePlan((p) => planReplan(p, item.requestId, item.bookingId, item.detached?.teamId !== undefined))}
                    title={`${detached ? 'Kiválik a közös briefing csapatból (a többiek maradnak), és ' : ''}a FlightLogger-foglalás helyét elengedem: a motor a héten új helyet keres neki. Ha csak figyelmeztetéssel fér be (vagy sehol), a Dilemmáknál döntesz: vállalás, csere, erőltetés vagy halasztás. A FlightLoggerben a lenti listából viszed át.`}
                  >
                    {detached ? 'Leválasztás és újratervezés' : 'Újratervezés a héten'}
                  </Button>
                  <Button variant="defer" small onClick={() => app.updatePlan((p) => planCancel(p, item.requestId, item.bookingId))} title="Az igény a következő hétre kerül; a FlightLoggerben a lenti listából mondod le (közös foglalásból csak őt veszed ki)">
                    Halasztás a foglalási tervbe
                  </Button>
                  <Button small variant="ghost" onClick={() => keep(item)} title={item.resized ? keepLengthTitle(item.resized.also) : 'A foglalás marad; amíg itt van, erről nem szólok újra'}>
                    Marad így
                  </Button>
                </span>
              </header>
              <div className="watch-why">
                <ul className="plain small">
                  {item.reasons.map((r) => (
                    <li key={r}>⚠ {resolveText(r, bundle, weekPlan.requests)}</li>
                  ))}
                  {item.closest && (
                    <li className="con">
                      Legközelebbi lehetőség: {slotLine(item.closest.slot, bundle, timezone)} – itt is akadályoz: {item.closest.reasons.map((r) => resolveText(r, bundle, weekPlan.requests)).join('; ')}.
                    </li>
                  )}
                  {item.blockers && <li className="con">Máshol sincs hely, akadályok: {item.blockers}.</li>}
                </ul>
              </div>
            </article>
          )
        }
        if (item.kind === 'restore') {
          const wx = weatherLine(bundle, settings, item.to)
          return (
            <article key={k} className="rec-item watch-item">
              <header className="rec-head">
                <span className="rec-title">
                  <span>
                    {watchBadge(item)} {title}
                  </span>
                  <span className="small">
                    A következő hétre halasztottad; most van helye: <strong>{slotLine(item.to, bundle, timezone)}</strong>
                    {item.weather ? ` – ${watchWeatherText(item.weather)} idő` : ''}
                    {wx ? <span className="muted"> ({wx})</span> : null}
                  </span>
                  {item.displaced.length > 0 && (
                    <span className="small con-text">Ezzel kiszorul a tervből: {item.displaced.map((id) => requestLabel(bundle, reqOf(id))).join(', ')}.</span>
                  )}
                  {item.moved.length > 0 && <span className="small muted">Ezzel máshová kerül a tervben: {item.moved.map((id) => requestLabel(bundle, reqOf(id))).join(', ')}.</span>}
                </span>
                <span className="rec-actions">
                  <Button small variant="primary" onClick={() => app.updatePlan((p) => restoreDeferred(p, item.requestId, item.to))} title="Visszakerül erre a hétre a javasolt helyre; a FlightLoggerbe a lenti listából viszed fel">
                    Foglalási tervbe teszem
                  </Button>
                  <Button small variant="ghost" onClick={() => keep(item)}>
                    Marad halasztva
                  </Button>
                </span>
              </header>
            </article>
          )
        }
        if (item.kind === 'missing') {
          return (
            <article key={k} className="rec-item watch-item">
              <header className="rec-head">
                <span className="rec-title">
                  <span>
                    {watchBadge(item)} {title}
                  </span>
                  <span className="small">
                    {item.cancelled
                      ? `A FlightLoggerben lemondták ezt a foglalást (${slotLine(item.slot, bundle, timezone)}). Újratervezésnél a motor a mostani időponttól keres új helyet, és újra felviendő lesz; halasztásnál a következő hétre kerül.`
                      : `A legutóbbi frissítés szerint ez a foglalás nincs meg a FlightLoggerben (${slotLine(item.slot, bundle, timezone)}): törölték, másik hétre került, vagy fel sem vitték. Ha most viszed fel, a következő frissítés után ez a jelzés eltűnik.`}
                  </span>
                </span>
                <span className="rec-actions">
                  <Button small onClick={() => app.updatePlan((p) => replanRequest(p, item.requestId, nowIso()))} title="A motor a mostani időponttól keres új helyet; a régi hely és a korábbi kézi döntés megszűnik">
                    {item.cancelled ? 'Újratervezés' : 'Nincs meg – újratervezés'}
                  </Button>
                  <Button small variant="defer" onClick={() => app.updatePlan((p) => deferBooked(p, item.requestId, undefined, nowIso()))} title="A következő hétre kerül">
                    Halasztás
                  </Button>
                  {!item.cancelled && (
                    <Button small variant="ghost" onClick={() => keep(item)} title="A hely továbbra is le van zárva">
                      Megvan, marad
                    </Button>
                  )}
                </span>
              </header>
            </article>
          )
        }
        if (item.kind === 'leftInShared') {
          return (
            <article key={k} className="rec-item watch-item">
              <header className="rec-head">
                <span className="rec-title">
                  <span>
                    {watchBadge(item)} {title}
                  </span>
                  <span className="small">
                    Az igénye már egy másik foglalásé, de a legutóbbi frissítés szerint ebben a közös (többnövendékes) foglalásban is szerepel: {slotLine(item.slot, bundle, timezone)}.
                    A növendék nem vehető ki belőle: a FlightLoggerben mondd le a közös foglalást, és a többieknek vegyél fel újat ugyanarra az időre; utána a következő
                    frissítéssel ez eltűnik.
                  </span>
                </span>
              </header>
            </article>
          )
        }
        return (
          <article key={k} className="rec-item watch-item">
            <header className="rec-head">
              <span className="rec-title">
                <span>
                  {watchBadge(item)} {title}
                </span>
                <span className="small">
                  A következő hétre halasztottad, de a legutóbbi frissítés szerint a FlightLoggerben még foglalva van: {slotLine(item.slot, bundle, timezone)}. Ha már lemondtad, a
                  következő frissítés után ez eltűnik.
                </span>
              </span>
              <span className="rec-actions">
                {app.restoreLocked.includes(item.requestId) ? (
                  <span className="small muted" title={RESTORE_LOCKED_NOTE}>
                    a következő héten már döntöttél róla
                  </span>
                ) : (
                  <Button small variant="ghost" onClick={() => app.updatePlan((p) => ({ ...p, decisions: p.decisions.filter((d) => !(d.kind === 'defer' && d.requestId === item.requestId)) }))} title="A FlightLogger-foglalás marad, a halasztás megszűnik">
                    Mégsem halasztom
                  </Button>
                )}
              </span>
            </header>
          </article>
        )
      })}
    </section>
  )
}

/** Másolható érték: a gomb maga az érték, a másolás ikonja mindig látszik, kattintás után „másolva”. */
function CopyChip(props: { value: string; state: 'copied' | 'failed' | undefined; onCopy: () => void }) {
  if (!props.value) return <span className="muted">–</span>
  return (
    <button type="button" className={props.state ? `copy-chip ${props.state}` : 'copy-chip'} onClick={props.onCopy} title="Másolás a vágólapra" aria-label={`${props.value} másolása`}>
      <span className="copy-chip-text">{props.value}</span>
      <span className="copy-chip-state" aria-live="polite">
        {props.state === 'copied' ? 'másolva' : props.state === 'failed' ? 'nem sikerült' : <CopyIcon />}
      </span>
    </button>
  )
}

/** Egy űrlapmező: címke és egy vagy több másolható érték. */
function RecField(props: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={props.wide ? 'rec-field wide' : 'rec-field'}>
      <span className="rec-label">{props.label}</span>
      <div className="rec-values">{props.children}</div>
    </div>
  )
}

/** Másolás ikon (két egymásra tett lap), a szöveg színét követi. */
function CopyIcon() {
  return (
    <svg className="copy-icon" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <rect x="5" y="5" width="9" height="9" rx="1.5" />
      <path d="M11 5V3.5A1.5 1.5 0 0 0 9.5 2h-6A1.5 1.5 0 0 0 2 3.5v6A1.5 1.5 0 0 0 3.5 11H5" />
    </svg>
  )
}

/** A „Marad így” magyarázata a módosított hosszú javaslatnál (9.7). */
function keepLengthTitle(also: 'problem' | 'improve' | undefined): string {
  return `A FlightLogger-foglalás a régi hosszal marad; erről nem szólok újra, amíg a hosszt ismét nem módosítod${also ? ', és amíg itt van, a hely többi gondjáról sem' : ''}`
}
