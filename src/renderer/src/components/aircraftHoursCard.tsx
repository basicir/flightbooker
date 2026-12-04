import { aircraftNeedingHoursEntry, aircraftWithHoursEntry, recordAircraftHours, sheetEntryDate } from '@core/config/operations'
import type { Settings } from '@core/config/schema'
import { autoAcceptPlan, withoutAircraft, type AutoAcceptPlan } from '@core/maintenanceSheet/autoAccept'
import type { SheetReading, SheetRow } from '@core/maintenanceSheet/read'
import { MAINTENANCE_TYPES, type FleetEntry, type MaintenanceType } from '@core/model/resources'
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { api, isBrowserDemo } from '../bridge'
import { useApp } from '../state'
import { Badge, Button, Card, Empty, NumberInput, Select } from './ui'

/**
 * Kirepülhető idő ma (ERF-04, ERF-05): kézi megadás, vagy a maintenance crew táblázatáról
 * készült fotó beolvasása (helyi OCR). A fotó az Indítópulton egyszerű beillesztéssel (⌘V /
 * Ctrl+V) is beolvasható. A biztos (egyező) sorokat a program 5 másodperc után magától menti
 * (a felhasználó döntése, 2026-11-30), hacsak addig nem kéred az átnézést; a lebegő értesítés
 * fölé víve a visszaszámlálás megáll, mentés után visszavonható. Az ellenőrizendő sorok a kártyán
 * maradnak átnézésre, kiemelve.
 */

/** Ennyi idő után menti magától a biztos sorokat. */
const AUTO_ACCEPT_MS = 5000

type AircraftHoursEntry = Settings['aircraftHours'][string]

/** A beillesztett fotó lebegő értesítésének állapota. */
type SheetToastState =
  | { readonly kind: 'busy' }
  | { readonly kind: 'countdown'; readonly plan: AutoAcceptPlan; readonly endsAt: number; readonly pausedMs?: number }
  | { readonly kind: 'review'; readonly plan: AutoAcceptPlan }
  | { readonly kind: 'saved'; readonly count: number; readonly review: number; readonly undo: Readonly<Record<string, AircraftHoursEntry | undefined>> }
  | { readonly kind: 'error'; readonly text: string }

const PASTE_KEY = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘V' : 'Ctrl+V'

interface Imported {
  readonly reading: SheetReading
  readonly fileName: string
}

const sheetDateText = (date: string): string => `${date.replaceAll('-', '.')}.`

type TypeChoice = '' | `${MaintenanceType}`
const TYPE_OPTIONS: ReadonlyArray<{ value: TypeChoice; label: string }> = [{ value: '', label: '–' }, ...MAINTENANCE_TYPES.map((t) => ({ value: `${t}` as TypeChoice, label: `${t} órás` }))]
const typeFromChoice = (v: TypeChoice): MaintenanceType | undefined => (v === '' ? undefined : (Number(v) as MaintenanceType))

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  // Az Electron az IPC-hibát előtaggal adja vissza; a felhasználónak csak a lényeg kell.
  return message.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}

function isImageFile(file: File): boolean {
  return /^image\/(jpeg|png)$/.test(file.type) || /\.(jpe?g|png)$/i.test(file.name)
}

/** A meglévő érték újabb-e a fotónál (ilyenkor a fotó értéke nem írja felül). */
function isOlderThanStored(settings: Settings, aircraftId: string, sheetDate: string | null): boolean {
  const stored = settings.aircraftHours[aircraftId]
  return sheetDate !== null && stored !== undefined && stored.date > sheetDate
}

function StatusBadge(props: { row: SheetRow | undefined; inSheet: boolean; olderThanStored: boolean }) {
  const { row } = props
  if (!row) return props.inSheet ? null : <Badge>nincs a képen</Badge>
  if (props.olderThanStored) return <Badge>régebbi a meglévőnél</Badge>
  switch (row.status) {
    case 'ok':
      return (
        <span title={`Következő − Aktuális: ${row.next} − ${row.current} = ${row.hours}`}>
          <Badge tone="ok">egyezik</Badge>
        </span>
      )
    case 'check':
      return <Badge tone="warn">ellenőrizd</Badge>
    case 'empty':
      return <Badge>üres a táblázatban</Badge>
    default:
      return <Badge tone="danger">nem olvasható</Badge>
  }
}

/**
 * `photoButtonTarget`: ha meg van adva, a „Karbantartási táblázat beolvasása fotóról” gomb oda kerül (az Indítópulton a
 * lap tetejére), a beolvasás eredménye és a mentés viszont a kártyában marad.
 */
export function AircraftHoursCard(props: { settings: Settings; fleet: readonly FleetEntry[]; today: string; photoButtonTarget?: HTMLElement | null }) {
  const { settings, fleet, today } = props
  const app = useApp()
  const [hours, setHours] = useState<Record<string, number | undefined>>({})
  /** A következő karbantartás fajtája (SZB-06); hiányában a korábban megadott. */
  const [types, setTypes] = useState<Record<string, MaintenanceType | undefined>>({})
  const [imported, setImported] = useState<Imported | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [toast, setToast] = useState<SheetToastState | null>(null)
  const [clock, setClock] = useState(() => Date.now())
  const fileInput = useRef<HTMLInputElement>(null)

  const eligible = useMemo(() => aircraftWithHoursEntry(settings, fleet), [settings, fleet])
  const needHours = aircraftNeedingHoursEntry(settings, fleet, today)
  const rowByAircraft = useMemo(() => {
    const map = new Map<string, SheetRow>()
    for (const row of imported?.reading.rows ?? []) if (row.aircraftId && !map.has(row.aircraftId)) map.set(row.aircraftId, row)
    return map
  }, [imported])

  const runImport = useCallback(
    async (file: File) => {
      if (!isImageFile(file)) {
        setError('Csak JPEG vagy PNG kép olvasható be.')
        return
      }
      setBusy(true)
      setError(null)
      setToast({ kind: 'busy' })
      try {
        const bytes = new Uint8Array(await file.arrayBuffer())
        const reading = await api.readMaintenanceSheet(
          bytes,
          eligible.map((a) => ({ id: a.id, callSign: a.callSign })),
        )
        setImported({ reading, fileName: file.name || 'beillesztett kép' })
        // A biztos sorok 5 mp után maguktól mentődnek; a többi a kártyán marad átnézésre.
        const plan = autoAcceptPlan(reading, settings.aircraftHours, today)
        setToast(plan.accept.length > 0 ? { kind: 'countdown', plan, endsAt: Date.now() + AUTO_ACCEPT_MS } : { kind: 'review', plan })
        const usable = reading.rows.filter(
          // Régebbi fotó nem írja felül a már megadott, újabb értéket.
          (row) => row.aircraftId && row.hours !== null && (row.status === 'ok' || row.status === 'check') && !isOlderThanStored(settings, row.aircraftId, reading.date),
        )
        setHours((prev) => {
          const next = { ...prev }
          for (const row of usable) next[row.aircraftId!] = row.hours!
          return next
        })
        setTypes((prev) => {
          const next = { ...prev }
          for (const row of usable) if (row.maintenanceType !== null) next[row.aircraftId!] = row.maintenanceType
          return next
        })
      } catch (e) {
        setError(errorText(e))
        setToast({ kind: 'error', text: errorText(e) })
      } finally {
        setBusy(false)
      }
    },
    [eligible, settings, today],
  )

  /** A biztos sorok mentése (a visszaszámlálás végén vagy „Mentés most”); visszavonható. */
  const commitAuto = async (plan: AutoAcceptPlan): Promise<void> => {
    const enteredAt = new Date().toISOString()
    let next = settings
    const undo: Record<string, AircraftHoursEntry | undefined> = {}
    for (const r of plan.accept) {
      undo[r.aircraftId] = settings.aircraftHours[r.aircraftId]
      next = recordAircraftHours(next, r.aircraftId, r.hours, plan.date, enteredAt, r.maintenanceType ?? settings.aircraftHours[r.aircraftId]?.maintenanceType)
    }
    await app.saveSettings(next)
    const saved = new Set(plan.accept.map((r) => r.aircraftId))
    const without = <T,>(prev: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(prev).filter(([id]) => !saved.has(id)))
    setHours(without)
    setTypes(without)
    if (plan.review.length === 0) setImported(null)
    setToast({ kind: 'saved', count: plan.accept.length, review: plan.review.length, undo })
  }
  const commitRef = useRef(commitAuto)
  useEffect(() => {
    commitRef.current = commitAuto
  })

  /** A magától mentett értékek visszavonása (a korábbi érték vissza, vagy törlés). */
  const undoAuto = async (undo: Readonly<Record<string, AircraftHoursEntry | undefined>>): Promise<void> => {
    const aircraftHours = { ...settings.aircraftHours }
    for (const [id, prev] of Object.entries(undo)) {
      if (prev) aircraftHours[id] = prev
      else delete aircraftHours[id]
    }
    await app.saveSettings({ ...settings, aircraftHours })
    setToast(null)
  }

  // Visszaszámlálás: a végén ment; ha az értesítés fölött áll az egér (vagy a fókusz), megáll.
  useEffect(() => {
    if (toast?.kind !== 'countdown' || toast.pausedMs !== undefined) return
    const tick = setInterval(() => setClock(Date.now()), 100)
    const done = setTimeout(() => void commitRef.current(toast.plan), Math.max(0, toast.endsAt - Date.now()))
    return () => {
      clearInterval(tick)
      clearTimeout(done)
    }
  }, [toast])
  // A mentés visszajelzése és a hiba magától eltűnik.
  useEffect(() => {
    if (toast?.kind !== 'saved' && toast?.kind !== 'error') return
    const timer = setTimeout(() => setToast((t) => (t === toast ? null : t)), 8000)
    return () => clearTimeout(timer)
  }, [toast])

  /** Átnézés kérése: a visszaszámlálás leáll, a kártya a beolvasott értékekkel nyílik. */
  const review = (): void => {
    setToast(null)
    document.getElementById('aircraft-hours-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
  /**
   * Kézi módosításnál a szerkesztett gép kimarad a magától mentésből (a kártyán menthető); a többi
   * biztos sor visszaszámlálása folytatódik, ha nincs ilyen, az értesítés eltűnik (HJ-046).
   */
  const editRow = (aircraftId: string): void =>
    setToast((t) => {
      if (t?.kind !== 'countdown') return t
      const plan = withoutAircraft(t.plan, aircraftId)
      if (plan === t.plan) return t
      return plan.accept.length > 0 ? { ...t, plan } : null
    })
  const pause = (): void => setToast((t) => (t?.kind === 'countdown' && t.pausedMs === undefined ? { ...t, pausedMs: Math.max(0, t.endsAt - Date.now()) } : t))
  const resume = (): void => setToast((t) => (t?.kind === 'countdown' && t.pausedMs !== undefined ? { kind: 'countdown', plan: t.plan, endsAt: Date.now() + t.pausedMs } : t))

  // Beillesztés vágólapról (például képernyőkép vagy üzenetből másolt fotó).
  useEffect(() => {
    const onPaste = (event: ClipboardEvent): void => {
      const file = [...(event.clipboardData?.files ?? [])].find(isImageFile)
      if (!file) return
      event.preventDefault()
      void runImport(file)
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  }, [runImport])

  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    setDragOver(false)
    const file = [...event.dataTransfer.files].find(isImageFile) ?? event.dataTransfer.files[0]
    if (file) void runImport(file)
  }

  const discardImport = (): void => {
    setHours((prev) => {
      const next = { ...prev }
      for (const [id, row] of rowByAircraft) if (next[id] === row.hours) delete next[id]
      return next
    })
    setTypes((prev) => {
      const next = { ...prev }
      for (const [id, row] of rowByAircraft) if (next[id] === row.maintenanceType) delete next[id]
      return next
    })
    setImported(null)
    setToast(null)
  }

  const save = async (): Promise<void> => {
    const enteredAt = new Date().toISOString()
    const importDate = imported ? sheetEntryDate(imported.reading.date, today) : today
    let next = settings
    for (const [id, value] of Object.entries(hours)) {
      if (value === undefined) continue
      // A fotóból változatlanul átvett érték a táblázat napjára vonatkozik.
      const fromSheet = rowByAircraft.get(id)?.hours === value
      next = recordAircraftHours(next, id, value, fromSheet ? importDate : today, enteredAt, typeOf(id))
    }
    await app.saveSettings(next)
    setHours({})
    setTypes({})
    setImported(null)
    setToast(null)
  }

  /** A választott fajta; ha nem nyúltak hozzá, a korábban megadott. */
  const typeOf = (id: string): MaintenanceType | undefined => (Object.hasOwn(types, id) ? types[id] : settings.aircraftHours[id]?.maintenanceType)

  const shown = eligible.filter((a) => needHours.includes(a) || rowByAircraft.has(a.id))
  const reading = imported?.reading
  const counts = { ok: 0, check: 0, other: 0 }
  for (const [id, row] of rowByAircraft) {
    if (isOlderThanStored(settings, id, reading?.date ?? null)) counts.other++
    else if (row.status === 'ok') counts.ok++
    else if (row.status === 'check') counts.check++
    else counts.other++
  }
  const missing = reading ? eligible.filter((a) => reading.missingAircraftIds.includes(a.id)) : []
  const canSave = Object.values(hours).some((v) => v !== undefined)

  const photoButton = (
    <Button
      small
      onClick={() => fileInput.current?.click()}
      disabled={busy || isBrowserDemo}
      title={
        isBrowserDemo
          ? 'Csak az asztali alkalmazásban'
          : 'A gépek kirepülhető idejét (óra a karbantartásig) a karbantartási táblázatról készült fotóból tölti ki; mentés előtt átnézheted.'
      }
    >
      {busy ? 'Táblázat beolvasása…' : 'Karbantartási táblázat beolvasása fotóról'}
    </Button>
  )
  const pasteHint = !isBrowserDemo && !busy && (
    <span className="small muted" title="A táblázat fotóját az Indítópulton bárhol beillesztheted">
      vagy illeszd be: <kbd>{PASTE_KEY}</kbd>
    </span>
  )
  const external = props.photoButtonTarget ?? null

  return (
    <Card
      title="Kirepülhető idő ma"
      actions={
        <>
          {external
            ? createPortal(
                <>
                  {photoButton}
                  {pasteHint}
                  {imported && (
                    <Button small variant="ghost" onClick={() => document.getElementById('aircraft-hours-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' })} title="A beolvasott értékek a „Kirepülhető idő ma” kártyában nézhetők át és menthetők">
                      Átnézés és mentés ↓
                    </Button>
                  )}
                </>,
                external,
              )
            : photoButton}
          {/* Mentés csak akkor látszik, ha van mit menteni. */}
          {canSave && (
            <Button variant="primary" small onClick={() => void save()} disabled={busy}>
              Mentés
            </Button>
          )}
        </>
      }
    >
      <span id="aircraft-hours-card" className="anchor" />
      {toast &&
        createPortal(
          <SheetToast
            state={toast}
            now={clock}
            callSign={(id) => fleet.find((a) => a.id === id)?.callSign ?? id}
            onSaveNow={(plan) => void commitAuto(plan)}
            onReview={review}
            onUndo={(undo) => void undoAuto(undo)}
            onClose={() => setToast(null)}
            onPause={pause}
            onResume={resume}
          />,
          document.body,
        )}
      <input
        ref={fileInput}
        type="file"
        accept="image/jpeg,image/png"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void runImport(file)
        }}
      />
      <div
        className={`dropzone${dragOver ? ' active' : ''}`}
        onDragOver={(e) => {
          e.preventDefault()
          if (!busy && !isBrowserDemo) setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          if (busy || isBrowserDemo) {
            e.preventDefault()
            setDragOver(false)
          } else onDrop(e)
        }}
      >
        <div className="stack">
          {!isBrowserDemo && !reading && !busy && <p className="muted small">A karbantartási táblázat fotóját ide is húzhatod, vagy beillesztheted a vágólapról.</p>}
          <p className="muted small">
            A következő karbantartás fajtájából jön a túlrepülhető idő és a karbantartás hossza.{' '}
            <button type="button" className="link" onClick={() => app.navigate('settings', { settingsTab: 'Gépek' })}>
              Beállítások → Gépek
            </button>
          </p>
          {busy && <p className="muted">A fotó elemzése néhány másodpercig tart…</p>}
          {error && (
            <p className="error-list" role="alert">
              {error}
            </p>
          )}
          {reading && imported && (
            <div className="sheet-import stack-tight">
              <div className="row between wrap">
                <span>
                  <strong>Fotóból:</strong> {imported.fileName}
                  {reading.date ? ` – a táblázat dátuma ${sheetDateText(reading.date)}` : ' – a táblázat dátuma nem olvasható'}
                </span>
                <Button variant="ghost" small onClick={discardImport}>
                  Elvetés
                </Button>
              </div>
              {reading.date && reading.date !== today && (
                <p className="warn-text">
                  A fotón {sheetDateText(reading.date)} szerepel, nem a mai nap. Az átvett értékek{' '}
                  {sheetEntryDate(reading.date, today) === reading.date ? 'ezzel a dátummal kerülnek mentésre, a mai értéket a program továbbra is kéri.' : 'a mai dátummal kerülnek mentésre – ellenőrizd, hogy a jó táblázatot olvastad-e be.'}
                </p>
              )}
              {rowByAircraft.size > 0 && (
                <p>
                  {rowByAircraft.size} gép a képen: {counts.ok} egyezik
                  {counts.check > 0 && <>, <span className="warn-text">{counts.check} ellenőrizendő</span></>}
                  {counts.other > 0 && <>, {counts.other} átvett érték nélkül</>}.{' '}
                  {counts.check > 0 ? 'Mentés előtt nézd át a kiemelt sorokat a fotón.' : 'Mentés előtt egy pillantással vesd össze a fotóval.'}
                </p>
              )}
              {reading.warnings.map((w) => (
                <p key={w} className="warn-text small">
                  {w}
                </p>
              ))}
              {missing.length > 0 && <p className="muted small">Nincs a képen: {missing.map((a) => a.callSign).join(', ')}.</p>}
            </div>
          )}
          {shown.length === 0 ? (
            <Empty>Minden repülőgépnél megadtad a mai értéket.</Empty>
          ) : (
            <table className="table compact">
              <thead>
                <tr>
                  <th>Gép</th>
                  <th>Előző érték</th>
                  <th>Mai érték (óra a karbantartásig)</th>
                  <th>Következő karbantartás</th>
                  {reading && <th>Fotó</th>}
                </tr>
              </thead>
              <tbody>
                {shown.map((a) => {
                  const prev = settings.aircraftHours[a.id]
                  const row = rowByAircraft.get(a.id)
                  const older = row !== undefined && isOlderThanStored(settings, a.id, reading?.date ?? null)
                  const flagged = row !== undefined && !older && row.status !== 'ok'
                  return (
                    <tr key={a.id} className={flagged ? 'has-warning' : undefined}>
                      <td className="nowrap">{a.callSign}</td>
                      <td className="muted">{prev ? `${prev.hoursUntilMaintenance} óra${prev.maintenanceType ? `, ${prev.maintenanceType} órás` : ''} (${prev.date})` : '–'}</td>
                      <td>
                        <NumberInput
                          width={100}
                          step={0.1}
                          ariaLabel={`${a.callSign} kirepülhető ideje`}
                          value={hours[a.id]}
                          onChange={(v) => {
                            editRow(a.id)
                            setHours({ ...hours, [a.id]: v })
                          }}
                        />
                      </td>
                      <td>
                        <Select<TypeChoice>
                          ariaLabel={`${a.callSign} következő karbantartása`}
                          value={typeOf(a.id) === undefined ? '' : (`${typeOf(a.id)}` as TypeChoice)}
                          options={TYPE_OPTIONS}
                          onChange={(v) => {
                            editRow(a.id)
                            setTypes({ ...types, [a.id]: typeFromChoice(v) })
                          }}
                        />
                      </td>
                      {reading && (
                        <td>
                          <div className="stack-tight">
                            <StatusBadge row={row} inSheet={!reading.missingAircraftIds.includes(a.id)} olderThanStored={older} />
                            {older && prev && <span className="small muted">A meglévő érték ({prev.date}) újabb a fotónál, ezért nem töltöttem ki.</span>}
                            {row && !older && row.status !== 'ok' && row.notes.length > 0 && <span className="small">{row.notes.join(' ')}</span>}
                          </div>
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </Card>
  )
}

/**
 * A beillesztett karbantartási fotó lebegő értesítése a képernyő alján (nem veszi el a fókuszt):
 * beolvasás, visszaszámlálás a magától mentésig („Mentés most” / „Átnézem”), átnézendő sorok,
 * mentés visszavonással.
 */
function SheetToast(props: {
  state: SheetToastState
  now: number
  callSign: (aircraftId: string) => string
  onSaveNow: (plan: AutoAcceptPlan) => void
  onReview: () => void
  onUndo: (undo: Readonly<Record<string, AircraftHoursEntry | undefined>>) => void
  onClose: () => void
  onPause: () => void
  onResume: () => void
}) {
  const s = props.state
  const list = (ids: readonly string[]): string => ids.map(props.callSign).join(', ')
  let body: ReactNode
  let tone = ''
  if (s.kind === 'busy') {
    body = (
      <span className="row">
        <span className="spinner small-spinner" aria-hidden="true" />
        Karbantartási táblázat beolvasása…
      </span>
    )
  } else if (s.kind === 'countdown') {
    const left = s.pausedMs ?? Math.max(0, s.endsAt - props.now)
    const seconds = Math.ceil(left / 1000)
    body = (
      <>
        <div className="sheet-toast-text">
          <strong>
            {s.plan.accept.length} gép kirepülhető ideje beolvasva
            {s.plan.review.length > 0 ? `, ${s.plan.review.length} ellenőrizendő` : ''}.
          </strong>
          <span className="small muted">
            {s.pausedMs !== undefined ? 'Megállítva – ha elviszed az egeret, folytatódik.' : `Mentés ${seconds} mp múlva`}
            {s.plan.review.length > 0 ? ` (az ellenőrizendőt nem: ${list(s.plan.review)})` : ''}
          </span>
        </div>
        <div className="sheet-toast-actions">
          <Button small variant="primary" onClick={() => props.onSaveNow(s.plan)}>
            Mentés most
          </Button>
          <Button small onClick={props.onReview}>
            Átnézem
          </Button>
        </div>
        <div className="sheet-toast-bar" aria-hidden="true">
          <div style={{ width: `${(left / AUTO_ACCEPT_MS) * 100}%` }} />
        </div>
      </>
    )
  } else if (s.kind === 'review') {
    tone = ' warn'
    body = (
      <>
        <div className="sheet-toast-text">
          <strong>
            {s.plan.review.length > 0 ? `${s.plan.review.length} gép beolvasva – nézd át mentés előtt.` : 'A fotón nem találtam menthető sort.'}
          </strong>
          <span className="small muted">{s.plan.reason ?? (s.plan.review.length > 0 ? `Ellenőrizendő: ${list(s.plan.review)}.` : 'Próbáld élesebb vagy egyenesebb fotóval.')}</span>
        </div>
        <div className="sheet-toast-actions">
          {s.plan.review.length > 0 && (
            <Button small variant="primary" onClick={props.onReview}>
              Átnézem
            </Button>
          )}
          <Button small variant="ghost" onClick={props.onClose}>
            Bezárás
          </Button>
        </div>
      </>
    )
  } else if (s.kind === 'saved') {
    tone = ' ok'
    body = (
      <>
        <div className="sheet-toast-text">
          <strong>✓ {s.count} gép kirepülhető ideje mentve.</strong>
          {s.review > 0 && <span className="small muted">{s.review} ellenőrizendő sor a kártyán vár.</span>}
        </div>
        <div className="sheet-toast-actions">
          {s.review > 0 && (
            <Button small variant="primary" onClick={props.onReview}>
              Átnézem
            </Button>
          )}
          <Button small variant="ghost" onClick={() => props.onUndo(s.undo)}>
            Visszavonás
          </Button>
        </div>
      </>
    )
  } else {
    tone = ' error'
    body = (
      <>
        <div className="sheet-toast-text">
          <strong>A fotó nem olvasható be.</strong>
          <span className="small muted">{s.text}</span>
        </div>
        <div className="sheet-toast-actions">
          <Button small variant="ghost" onClick={props.onClose}>
            Bezárás
          </Button>
        </div>
      </>
    )
  }
  return (
    <div className={`sheet-toast${tone}`} role="status" aria-live="polite" onMouseEnter={props.onPause} onMouseLeave={props.onResume} onFocus={props.onPause} onBlur={props.onResume}>
      {body}
    </div>
  )
}
