import { acceptPlan, markExported } from '@core/draft/weekPlan'
import { flBookingMode } from '@core/config/schema'
import { CapacityNotice } from '../components/openings'
import { localParts, toMs } from '@core/time/zoned'
import { useState } from 'react'
import { importBookingsFor, importPackageText, openImportEntries, type ImportEntry } from '@core/flImport/importBookings'
import { importContext } from '../flImport'
import { api } from '../bridge'
import { Badge, Button, Card, Empty, PageHeader } from '../components/ui'
import { dateTimeShort, dayLabel, personName } from '../format'
import { useApp, useNow } from '../state'
import { WeekTag } from '../components/weekTag'
import { warningTotal } from '../warningCount'
import { changeRowViews } from './recording/changeRows'
import { CopyChip } from './recording/fields'
import { planRowViews } from './recording/planRows'
import { rowKit } from './recording/rowKit'
import { IMPORT_FRESH_MS, buildRows, dilemmaWaitText, openCounts, recordingStatusOf, waitingSplit, type Row } from './recording/rows'
import { WatchSection } from './recording/WatchSection'

/**
 * Az adat kora a kattintás pillanatában (ADT-08). Csak eseménykezelőből: renderelés közben a képernyő órája számol
 * (HJ-073). Modulszintű, mert a React Compiler a másik helyi függvényt is hívó kezelőben az órát renderelésnek venné.
 */
function ageSinceNow(fetchedAt: string): number {
  return Date.now() - Date.parse(fetchedAt)
}

const ageText = (ageMs: number): string => `${Math.max(1, Math.round(ageMs / 60_000))} perce`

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
export function RecordingList() {
  const app = useApp()
  const { result, weekPlan, bundle, settings, timezone } = app
  const [copied, setCopied] = useState<{ readonly key: string; readonly ok: boolean } | null>(null)
  /** A kinyitott FlightLogger-tételek (részletek) foglalás-azonosító szerint. */
  const [openBooked, setOpenBooked] = useState<ReadonlySet<string>>(new Set())
  /** Az importcsomag másolásának visszajelzése (a következő lépésekkel). */
  const [importNotice, setImportNotice] = useState<{ readonly kind: 'copied' | 'refreshing' | 'error'; readonly text: string } | null>(null)
  /** A képernyő saját, percenként frissülő órája (HJ-073): az adat kora renderelés közben ebből számol. */
  const now = useNow()
  if (!result || !weekPlan || !bundle) return null
  /** Kézi mód (FLI-17): másolómezők és kézi jelölés; különben minden az importtal megy. */
  const manual = settings !== null && flBookingMode(settings) === 'manual'
  const flContext = importContext(bundle, settings, timezone)
  const importEntries = manual ? [] : openImportEntries(result, weekPlan, bundle.snapshot.bookings)
  const importCount = importEntries.reduce((n, e) => n + importBookingsFor(flContext, e).length, 0)
  const hasEntry = (requestId: string, kind: ImportEntry['kind']): boolean =>
    importEntries.some((e) => e.kind === kind && (e.kind === 'single' ? [e.proposal.requestId] : e.kind === 'unit' ? e.unit.requestIds : e.requestIds).includes(requestId))

  // Az adat kora (ADT-08): a felirat a képernyő órájával (legfeljebb egy percet késik), a kattintás a pillanatnyi idővel.
  const dataAgeMs = now - Date.parse(bundle.fetchedAt)
  const staleForImport = dataAgeMs > IMPORT_FRESH_MS
  /** Régi adatnál előbb frissítés; a másolás a frissítés után egy újabb kattintással (ADT-08). */
  const importClicked = (): void => {
    const ageMs = ageSinceNow(bundle.fetchedAt)
    if (ageMs > IMPORT_FRESH_MS) {
      setImportNotice({ kind: 'refreshing', text: `Az adat ${ageText(ageMs)} frissült: előbb frissítek, hogy csak az kerüljön a csomagba, ami a FlightLoggerben még nincs meg. Utána nyomd meg újra.` })
      void app.refresh('auto')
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
  // A tételek időrendben (9.6, KBR-09); a nyitott dilemmára váró igény ideiglenes helyen (HJ-070).
  const { rows, undecided } = buildRows(result)
  const warningCount = warningTotal(result, bundle)
  const status = recordingStatusOf(result, weekPlan)
  const { rowStatus } = status
  const watchItems = app.watch?.items ?? []

  const { counted, openByLabel, openTotal, doneTotal } = openCounts(rows, rowStatus)
  // A még nyitott dilemmák igényei (HJ-067, HJ-070): a hét ezen része nincs a listán, vagy ideiglenes helyen vár.
  const { waiting, waitingOff } = waitingSplit(rows, undecided)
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

  const days = [...new Set(rows.map((r) => localParts(toMs(r.start), timezone).date))]
  const kit = rowKit({ app, bundle, settings, timezone, weekPlan, manual, hasEntry, chip, status, openBooked, setOpenBooked })
  const { changeRow, releasedRow, waitingRow, cancelRow, unitChangeRow } = changeRowViews(kit)
  const { unitRow, bookedRow, proposalRow } = planRowViews(kit)
  const { nowIso } = kit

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
                          ? `Az adat ${ageText(dataAgeMs)} frissült: importálás előtt friss adattal vetem össze a tervet (ADT-08)`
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
                      Az adat {ageText(dataAgeMs)} frissült.{' '}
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
            const open = dayRows.filter((r) => rowStatus(r).open).length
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


