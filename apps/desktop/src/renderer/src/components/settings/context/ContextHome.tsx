import { parseMotePreferencesTarget, sameMotePreferencesTarget, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { createContext, useState, type ReactNode } from 'react'

/** Related views in one Settings window share an exact Home, never a global preference. */
export const ContextHome = createContext<readonly [string, (key: string) => void] | null>(null)
export function ContextHomeProvider({ children }: { children: ReactNode }) {
  return <ContextHome.Provider value={useState('')}>{children}</ContextHome.Provider>
}

export function contextRoute(field: string | undefined) {
  if (!field?.startsWith('{')) return
  try {
    const { target, subscriptionId } = JSON.parse(field)
    return { target: parseMotePreferencesTarget(target),
      subscriptionId: typeof subscriptionId === 'string' && subscriptionId.length ? subscriptionId : undefined }
  } catch { return }
}

export function selectedSubscription(field: string | undefined, target: MotePreferencesTarget) {
  const route = contextRoute(field)
  return route && sameMotePreferencesTarget(route.target, target) ? route.subscriptionId : undefined
}
