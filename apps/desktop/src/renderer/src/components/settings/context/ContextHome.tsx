import { ApprovalSessionProvider } from './ApprovalSession'
import { parseMotePreferencesTarget, sameMotePreferencesTarget, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import type { BatchHookDraft } from '../automation/BatchHooks'
import { GrantWrites } from './grantReview'
import { createContext, useContext, useState, type ReactNode } from 'react'

/** Related views in one Settings window share an exact Home, never a global preference. */
export const ContextHome = createContext<readonly [string, (key: string) => void] | null>(null)
// Drafts and in-flight writes survive a Settings route change, never a new window.
export const HookSetupSession = createContext<{
  drafts: Map<string, BatchHookDraft>
  pending: Map<string, Promise<void>>
} | null>(null)
export const GrantSession = createContext<GrantWrites | null>(null)
export function useGrantWrites() { return useContext(GrantSession)! }

export function ContextHomeProvider({ children }: { children: ReactNode }) {
  const [writes] = useState(() => new GrantWrites())
  const [setup] = useState(() => ({ drafts: new Map<string, BatchHookDraft>(), pending: new Map<string, Promise<void>>() }))
  return <ContextHome.Provider value={useState('')}>
    <GrantSession.Provider value={writes}>
      <HookSetupSession.Provider value={setup}>
        <ApprovalSessionProvider>{children}</ApprovalSessionProvider>
      </HookSetupSession.Provider>
    </GrantSession.Provider>
  </ContextHome.Provider>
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
