import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { PromotionRun, PromotionState, StableImportSummary } from '../../../shared/api'
import { api } from '../bridge'
import { useUpdateState } from '../update/UpdateGate'
import { Button, Field, TextInput } from './ui'
import { shadowStore } from '@dev-tools/shadow'

/**
 * A fejlesztői (DEV) változat felületelemei (FRS-09–FRS-11). Csak a DEV-buildbe kerülnek: a fő
 * kiadásban a `@dev-tools/ui` alias a devToolsDisabled.tsx-re mutat (electron.vite.config.ts).
 * A DEV-buildben is csak DEV-csatornán jelennek meg.
 */

/** A „DEV” jelvény az oldalsáv tetején. */
export function DevBadge(props: { readonly version: string }) {
  return (
    <span className="dev-flag" title={`Fejlesztői változat (${props.version})`}>
      DEV
    </span>
  )
}

/**
 * Az árnyékfutás jelvénye (refaktor-terv 3.0): a legutóbbi tervezésnél ugyanazt adta-e az átalakított és a
 * befagyasztott (refaktor előtti) motor. Eltérésnél a részletek – csak mezőnevek és azonosítók – kinyithatók
 * és kimásolhatók, hogy a hibát szintetikus héten reprodukálni lehessen. Ha az átalakított motor futás közben
 * megsértette egy invariánsát (3.4), mellette külön jelvény mutatja. A lépésnapló (3.6) gombnyomásra kimásolható.
 */
export function ShadowBadge() {
  const state = useSyncExternalStore(shadowStore.subscribe, shadowStore.get)
  if (state.kind === 'idle') return null
  const done = state.kind === 'match' || state.kind === 'mismatch' ? state : undefined
  const invariants = done?.invariants
  return (
    <>
      {state.kind === 'mismatch' ? (
        <DetailsBadge
          label={`Árnyékmotor: ${state.differences.count} eltérés`}
          title="A két motor eredménye eltér: részletek"
          intro="A legutóbbi tervezésnél az átalakított motor mást adott, mint a befagyasztott. A lista csak mezőneveket és azonosítókat tartalmaz."
          items={state.differences.paths}
          count={state.differences.count}
        />
      ) : (
        <EngineFlag kind={state.kind} />
      )}
      {invariants && invariants.count > 0 && (
        <DetailsBadge
          label={`Invariáns: ${invariants.count} sértés`}
          title="Az átalakított motor futás közben megsértette egy belső szabályát: részletek"
          intro="A legutóbbi tervezésnél a motor egy belső szabálya sérült: egy igény nem pontosan egy helyen volt (elhelyezett, zárolt, FlightLoggerben rögzített, halasztott vagy el nem helyezett), vagy az elhelyezés és a tervezési kontextus eltért. A lista csak a szakaszt, a szabályt és az azonosítókat tartalmazza."
          items={invariants.items}
          count={invariants.count}
        />
      )}
      {done && done.trace.length > 0 && <TraceCopy lines={done.trace} />}
    </>
  )
}

/**
 * A legutóbbi tervezés lépésnaplójának kimásolása (refaktor-terv 3.6): melyik szakaszban hova került egy igény, és
 * miért. Csak azonosítók és idő; hibabejelentéshez.
 */
function TraceCopy(props: { readonly lines: readonly string[] }) {
  const { lines } = props
  const [copied, setCopied] = useState<readonly string[] | null>(null)
  const copy = async (): Promise<void> => {
    await api.copyText([`Lépésnapló – a legutóbbi tervezés, ${lines.length} lépés`, ...lines].join('\n'))
    setCopied(lines)
  }
  return (
    <button
      type="button"
      className="shadow-flag"
      onClick={() => void copy()}
      title="A legutóbbi tervezés lépésnaplója: melyik szakaszban hova került egy igény, ki döntött, melyik döntés vagy dilemma alapján. Csak azonosítók és idő. Kattintásra kimásolja."
    >
      {copied === lines ? 'Lépésnapló kimásolva' : `Lépésnapló (${lines.length})`}
    </button>
  )
}

/** Az árnyékmotor egyszerű állapota: számol, egyezik vagy hiba. */
function EngineFlag(props: { readonly kind: 'running' | 'match' | 'failed' }) {
  const [text, title, tone] =
    props.kind === 'running'
      ? ['számol…', 'A befagyasztott motor a legutóbbi tervet számolja.', '']
      : props.kind === 'match'
        ? ['egyezik', 'A legutóbbi tervezésnél az átalakított és a befagyasztott (refaktor előtti) motor ugyanazt adta.', ' ok']
        : ['hiba', 'A befagyasztott motor a legutóbbi tervezésnél hibát dobott (vagy a szála nem indult el).', ' diff']
  return (
    <span className={`shadow-flag${tone}`} title={title} role="status">
      Árnyékmotor: {text}
    </span>
  )
}

/** Kinyitható jelvény a részletekkel (csak azonosítók és mezőnevek) és a kimásolásukkal. */
function DetailsBadge(props: { readonly label: string; readonly title: string; readonly intro: string; readonly items: readonly string[]; readonly count: number }) {
  const { label, title, intro, items, count } = props
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const copy = async (): Promise<void> => {
    await api.copyText([label, ...items, ...(count > items.length ? [`… és még ${count - items.length}`] : [])].join('\n'))
    setCopied(true)
  }
  return (
    <>
      <button type="button" className="shadow-flag diff" aria-expanded={open} onClick={() => setOpen((o) => !o)} title={title}>
        {label}
      </button>
      {open && (
        <div className="shadow-details" role="status">
          <p>{intro}</p>
          <ul>
            {items.map((p, i) => (
              <li key={i}>
                <code>{p}</code>
              </li>
            ))}
          </ul>
          {count > items.length && <p>… és még {count - items.length}</p>}
          <button type="button" className="btn btn-small" onClick={() => void copy()}>
            {copied ? 'Kimásolva' : 'Részletek másolása'}
          </button>
        </div>
      )}
    </>
  )
}

/** A Frissítés fül fejlesztői része. */
export function DevTools() {
  // Az adatattribútum a csomagolási őr jelölője (tools/release/buildGuard.ts): csak a DEV-buildben lehet.
  return (
    <div className="stack" data-fejlesztoi-eszkozok="">
      <h4>Fejlesztői eszközök (csak a DEV-ben)</h4>
      <StableImport />
      <Promotion />
    </div>
  )
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const IMPORT_CONFIRM =
  'Beállítások átvétele a Foglalástervezőből\n\n' +
  'A DEV mostani beállítása, mentett heti tervei és saját feladatsorai helyére a fő változatéi kerülnek, a DEV gyorsítótára törlődik. ' +
  'A fő változathoz a program nem nyúl. Az API-kulcs nem jön át: a DEV-ben külön kell megadni.\n\n' +
  'Utána a program újraindul. Átveszed?'

const describeImport = (r: StableImportSummary): string =>
  [`beállítás (${r.students} növendékkel)`, `${r.plans} heti terv`, `${r.syllabi} saját feladatsor`, ...(r.weatherLog ? ['az időjárás-modellek mérése'] : [])].join(', ')

const API_KEY_CONFIRM =
  'API-kulcs átvétele a Foglalástervezőből\n\n' +
  'A macOS egy ablakban megkérdezi, hogy a „security” hozzáférhet-e a „Foglalástervező Safe Storage” Kulcskarika-elemhez. ' +
  'Írd be a Mac jelszavadat, és kattints az „Engedélyezés” gombra (a „Mindig engedélyez” nem kell).\n\n' +
  'A DEV a kulcsot kipróbálja a FlightLoggernél, és a saját titoktárolójába menti; a kulcs sehol nem jelenik meg.\n\nFolytatod?'

/** A fő változat API-kulcsának átvétele (FRS-11): a macOS Kulcskarika engedélyével. */
export function StableApiKeyButton(props: { readonly onImported: () => void; readonly small?: boolean }) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ readonly ok: boolean; readonly text: string } | null>(null)
  const run = async (): Promise<void> => {
    if (!window.confirm(API_KEY_CONFIRM)) return
    setBusy(true)
    setMessage(null)
    const result = await api.dev.importApiKey().catch((e: unknown) => ({ ok: false, message: messageOf(e) }))
    setBusy(false)
    setMessage({ ok: result.ok, text: result.message })
    if (result.ok) props.onImported()
  }
  return (
    <>
      <button type="button" className={`btn btn-primary${props.small ? ' btn-small' : ''}`} disabled={busy} onClick={() => void run()}>
        {busy ? 'Átvétel (nézd a Kulcskarika ablakát)…' : 'API-kulcs átvétele a Foglalástervezőből'}
      </button>
      {message && <span className={message.ok ? 'ok-text' : 'con-text'}>{message.text}</span>}
    </>
  )
}

/**
 * A DEV-sáv (FRS-10, FRS-11): ha az első indításkor magától átjöttek a fő változat adatai, mi jött
 * át; és amíg a DEV-ben nincs API-kulcs, az átvétel gombja. Csak a DEV-ben.
 */
export function DevImportNotice(props: { readonly onOpenSettings: () => void }) {
  const update = useUpdateState()
  const isDev = update?.channel === 'dev'
  const [summary, setSummary] = useState<StableImportSummary | null>(null)
  const [hasKey, setHasKey] = useState<boolean | null>(null)
  const [hidden, setHidden] = useState(false)
  useEffect(() => {
    if (!isDev) return
    let active = true
    Promise.all([api.dev.startupImport(), api.hasApiKey()]).then(
      ([s, k]) => {
        if (!active) return
        setSummary(s)
        setHasKey(k)
      },
      () => undefined,
    )
    return () => {
      active = false
    }
  }, [isDev])
  if (!isDev || hidden || (!summary && hasKey !== false)) return null
  return (
    <div className="banner info row" role="status">
      <span>
        {summary && <>A Foglalástervező adatait átvettem: {describeImport(summary)}. </>}
        {hasKey === false && 'A DEV-ben még nincs API-kulcs: átveheted a Foglalástervezőből, vagy beírhatod.'}
      </span>
      <span className="row">
        {hasKey === false && (
          <>
            {/* Sikeres átvétel után újratöltjük a felületet: az adatok már a kulccsal jönnek. */}
            <StableApiKeyButton small onImported={() => setTimeout(() => window.location.reload(), 1500)} />
            <button type="button" className="btn btn-ghost btn-small" onClick={props.onOpenSettings}>
              Beírom kézzel
            </button>
          </>
        )}
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setHidden(true)}>
          Bezárás
        </button>
      </span>
    </div>
  )
}

/** A fő változat beállításainak átvétele (FRS-10); a Frissítés fülön és a DEV első beállításában. */
export function StableImport() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = async (): Promise<void> => {
    if (!window.confirm(IMPORT_CONFIRM)) return
    setBusy(true)
    setError(null)
    try {
      const r = await api.dev.importFromStable()
      window.alert(`Átvéve: ${describeImport(r)}.\n\nA program most újraindul.`)
      await api.dev.relaunch()
    } catch (e) {
      setError(messageOf(e))
      setBusy(false)
    }
  }
  return (
    <div className="stack">
      <p>
        <strong>Beállítások átvétele.</strong> A Foglalástervező (fő változat) beállítása, növendékei, mentett heti tervei és saját feladatsorai átkerülnek ide, hogy a DEV-et
        ugyanazzal az adattal próbálhasd ki. Az API-kulcsot a Beállítások → Adatforrás fülön add meg.
      </p>
      <div className="row">
        <Button disabled={busy} onClick={() => void run()}>
          {busy ? 'Átvétel…' : 'Beállítások átvétele a Foglalástervezőből'}
        </Button>
      </div>
      {error && <p className="con-text">{error}</p>}
    </div>
  )
}

const TOKEN_HELP_URL = 'https://github.com/settings/personal-access-tokens/new'

/** A „Kiadás: dev → main” gomb (FRS-09): a futó DEV-verzió kiadása fő kiadásként. */
function Promotion() {
  const [state, setState] = useState<PromotionState | null>(null)
  const [token, setToken] = useState('')
  const [message, setMessage] = useState<{ readonly ok: boolean; readonly text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  // Minden lekérés egy „kör”: a refresh csak a kört lépteti, a lekérés a hatásban fut.
  const [round, setRound] = useState(0)
  const refresh = useCallback(() => setRound((r) => r + 1), [])
  useEffect(() => {
    let active = true
    api.dev.getPromotionState().then(
      (s) => {
        if (active) setState(s)
      },
      (e: unknown) => {
        if (active) setMessage({ ok: false, text: messageOf(e) })
      },
    )
    return () => {
      active = false
    }
  }, [round])
  // Amíg a kiadás a GitHubon fut, 10 másodpercenként frissül az állapota.
  const running = state?.lastRun ? state.lastRun.status !== 'completed' : false
  useEffect(() => {
    if (!running) return
    const timer = setInterval(refresh, 10_000)
    return () => clearInterval(timer)
  }, [running, refresh])

  if (!state) return null
  const shortCommit = state.buildCommit ? state.buildCommit.slice(0, 7) : null

  const saveToken = async (): Promise<void> => {
    setBusy(true)
    const result = await api.dev.saveGithubToken(token).catch((e: unknown) => ({ ok: false, message: messageOf(e) }))
    setToken('')
    setMessage({ ok: result.ok, text: result.message })
    refresh()
    setBusy(false)
  }

  const clearToken = async (): Promise<void> => {
    if (!window.confirm('Törlöd a mentett GitHub-tokent?')) return
    await api.dev.clearGithubToken()
    setMessage(null)
    refresh()
  }

  const start = async (): Promise<void> => {
    const confirmText =
      'Fő kiadás: dev → main\n\n' +
      `A most futó DEV-verzió (${state.buildVersion}, commit ${shortCommit ?? '?'}) kerül ki fő kiadásként. ` +
      'Minden telepített Foglalástervező a következő indításkor frissül rá.\n\nIndítod?'
    if (!window.confirm(confirmText)) return
    setBusy(true)
    setMessage(null)
    try {
      setState(await api.dev.startPromotion())
      setMessage({ ok: true, text: 'A kiadás elindult a GitHubon (kb. 5 perc). Az állapota itt frissül.' })
      // A GitHub pár másodperc múlva veszi fel az új futást.
      setTimeout(refresh, 5_000)
    } catch (e) {
      setMessage({ ok: false, text: messageOf(e) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="stack">
      <p>
        <strong>Kiadás: dev → main.</strong> A most futó DEV-verziót adja ki fő kiadásként: pontosan ezt a commitot, akkor is, ha a dev ágon azóta újabb változás van.
        Minden telepített Foglalástervező a következő indításkor frissül rá.
      </p>
      <p className="muted small">
        Kiadandó: <strong>{state.buildVersion}</strong> · commit {shortCommit ? <code>{shortCommit}</code> : 'ismeretlen (helyi build, nem adható ki)'}
      </p>
      {state.tokenSaved ? (
        <div className="row">
          <span>GitHub-token: mentve a Kulcskarikában.</span>
          <Button variant="ghost" onClick={() => void clearToken()}>
            Token törlése
          </Button>
        </div>
      ) : (
        <Field
          label="GitHub-token"
          hint="Egyszer kell. GitHub → Fine-grained token: Repository access → Only select repositories → flightbooker; Permissions → Actions: Read and write. A program kipróbálja, és a Kulcskarikába menti; a token sehol máshol nem jelenik meg."
        >
          <div className="row">
            <TextInput type="password" value={token} onChange={setToken} ariaLabel="GitHub-token" placeholder="github_pat_…" />
            <Button variant="primary" disabled={busy || token.trim().length < 20} onClick={() => void saveToken()}>
              Mentés és próba
            </Button>
            <a className="btn btn-ghost" href={TOKEN_HELP_URL} target="_blank" rel="noreferrer">
              Token létrehozása a GitHubon
            </a>
          </div>
        </Field>
      )}
      <div className="row">
        <Button variant="primary" disabled={busy || running || !state.tokenSaved || !state.buildCommit} onClick={() => void start()}>
          {running ? 'Kiadás folyamatban…' : 'Kiadás: dev → main'}
        </Button>
      </div>
      {state.lastRun && <RunStatus run={state.lastRun} />}
      {state.error && <p className="con-text">{state.error}</p>}
      {message && <p className={message.ok ? 'ok-text' : 'con-text'}>{message.text}</p>}
    </div>
  )
}

function runLabel(run: PromotionRun): string {
  if (run.status === 'in_progress') return 'fut'
  if (run.status !== 'completed') return 'várakozik'
  switch (run.conclusion) {
    case 'success':
      return 'sikeres – a fő kiadás elkészült'
    case 'failure':
      return 'sikertelen'
    case 'cancelled':
      return 'megszakítva'
    default:
      return run.conclusion ?? 'befejeződött'
  }
}

function RunStatus(props: { readonly run: PromotionRun }) {
  const { run } = props
  const failed = run.status === 'completed' && run.conclusion !== 'success'
  return (
    <p className={failed ? 'con-text' : undefined}>
      Utolsó kiadás ({new Date(run.createdAt).toLocaleString('hu-HU')}): <strong>{runLabel(run)}</strong>.{' '}
      <a href={run.url} target="_blank" rel="noreferrer">
        Megnyitás a GitHubon
      </a>
    </p>
  )
}
