import { createContext, useState, type ReactNode } from 'react'

/** The three views in one Settings window share an exact Home, never a global preference. */
export const ContextHome = createContext<readonly [string, (key: string) => void] | null>(null)
export function ContextHomeProvider({ children }: { children: ReactNode }) {
  return <ContextHome.Provider value={useState('')}>{children}</ContextHome.Provider>
}
