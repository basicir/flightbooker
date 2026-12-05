import type { Settings } from '@core/config/schema'
import { useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { DEFAULT_TZ } from './clock'
import type { Phase } from './types'

export interface SettingsStore {
  readonly phase: Phase
  readonly setPhase: Dispatch<SetStateAction<Phase>>
  readonly settings: Settings | null
  readonly setSettings: Dispatch<SetStateAction<Settings | null>>
  /** A legutóbbi beállítás a háttérben futó műveletekhez (ne írjunk felül közben mentett módosítást). */
  readonly settingsRef: RefObject<Settings | null>
  /** A repülőtér időzónája, amíg nincs repülőtér, az alapértelmezett. */
  readonly timezone: string
}

/**
 * A beállítások és az alkalmazás fázisa (refaktor-terv 5.2). Az `AppProvider` első hookja: az effektje (E1) az
 * effektek sorrendjében az első.
 */
export function useSettingsStore(): SettingsStore {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' })
  const [settings, setSettings] = useState<Settings | null>(null)
  const settingsRef = useRef<Settings | null>(null)
  useEffect(() => {
    settingsRef.current = settings
  }, [settings])
  const timezone = settings?.airport?.timezone ?? DEFAULT_TZ
  return { phase, setPhase, settings, setSettings, settingsRef, timezone }
}
