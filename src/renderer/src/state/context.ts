import { createContext, useContext } from 'react'
import type { AppContextValue } from './types'

/** Az alkalmazás állapota a felület számára; az `AppProvider` (`state.tsx`) tölti ki. */
export const AppContext = createContext<AppContextValue | null>(null)

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useApp csak az AppProvideren belül használható.')
  return ctx
}
