import type { BrowserInputHistoryScope, BrowserInputHistorySnapshot } from '../../../shared/browser-input-history'

type Listener = (receipt: BrowserInputHistorySnapshot) => void

// Workbench windows share one Renderer. Only consumers of a Main-confirmed scope
// receive its write receipts. Retain no history or scope after the last consumer leaves.
const listeners = new Map<string, Set<Listener>>()
const scopeKey = (scope: BrowserInputHistoryScope) => JSON.stringify([scope.workspaceId, scope.profileId])

export function observeInputHistory(scope: BrowserInputHistoryScope | undefined, listener: Listener) {
  if (!scope?.profileId) return
  const key = scopeKey(scope)
  const group = listeners.get(key) ?? new Set<Listener>()
  listeners.set(key, group)
  group.add(listener)
  return () => {
    group.delete(listener)
    if (!group.size) listeners.delete(key)
  }
}

export function publishInputHistory(receipt: BrowserInputHistorySnapshot) {
  listeners.get(scopeKey(receipt.scope))?.forEach(listener => listener(receipt))
}
