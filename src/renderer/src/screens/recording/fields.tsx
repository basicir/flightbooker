import type { ReactNode } from 'react'

/** Másolható érték: a gomb maga az érték, a másolás ikonja mindig látszik, kattintás után „másolva”. */
export function CopyChip(props: { value: string; state: 'copied' | 'failed' | undefined; onCopy: () => void }) {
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
export function RecField(props: { label: string; children: ReactNode; wide?: boolean }) {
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
