import { useSyncExternalStore } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ContextSource, ContextSubscription, HumanSource } from '@agentmux/core'
import { api } from '../../../lib/api'
import { sourceSetupDraftSession } from '../../../lib/source-setup-draft'
import { sourceKey } from '../../../lib/context-source'

type Operation = { kind: 'syncing' | 'revoking' } | { kind: 'failed'; error: string }
type InventoryListener = (target: ContextSubscription['target'],
  items: readonly Pick<ContextSubscription, 'source' | 'subscriptionId'>[], removed?: string) => void

// Settings owns the locks (including queue time) and routes invalidations to
// active readers. No grant or permission is inferred from a write receipt.
export class GrantWrites {
  private readonly waiting = new Set<string>()
  private readonly readers = new Set<InventoryListener>()

  // Subscription IDs are unique in this Host. Operations belong to the
  // subscription, including when the person switches Settings pages.
  private operations = new Map<string, Operation>()
  private readonly observers = new Set<() => void>()
  observe = (notify: () => void) => {
    this.observers.add(notify)
    return () => { this.observers.delete(notify) }
  }
  snapshot = (): ReadonlyMap<string, Operation> => this.operations

  private publish(id: string, operation?: Operation) {
    this.operations = new Map(this.operations)
    if (operation) this.operations.set(id, operation)
    else this.operations.delete(id)
    for (const notify of this.observers) notify()
  }

  async update(item: ContextSubscription, method: 'context.sync' | 'context.revoke', restart = false) {
    const { subscriptionId } = item
    const revoke = method === 'context.revoke'
    const pending = this.operations.get(subscriptionId)
    if (pending?.kind === 'revoking' || !revoke && pending?.kind === 'syncing') return
    const operation: Operation = { kind: revoke ? 'revoking' : 'syncing' }
    this.publish(subscriptionId, operation)
    try {
      const result = revoke
        ? await api.userContext.call(method, { subscriptionId })
        : await api.userContext.call(method, { subscriptionId, ...(restart && { restartWindow: true as const }) })
      // Revocation takes precedence over a slow sync. Its own read will settle the row.
      if (this.operations.get(subscriptionId) !== operation) return
      this.publish(subscriptionId)
      this.invalidate(item.target, [item], revoke && result.active === false ? subscriptionId : undefined)
    } catch (cause) {
      if (this.operations.get(subscriptionId) !== operation) return
      this.publish(subscriptionId, { kind: 'failed', error: revoke ? 'Revocation unconfirmed. Refresh to check access.' : presentError(cause) })
      // A missing receipt can still mean a committed revoke or a resumable page.
      this.invalidate(item.target, [item])
    }
  }

  pending(home: string, key: string) {
    return this.waiting.has(JSON.stringify([home, key]))
  }

  reserve(home: string, keys: string[]) {
    if (keys.some(key => this.pending(home, key))) return false
    for (const key of keys) this.waiting.add(JSON.stringify([home, key]))
    return true
  }

  finish(home: string, key: string) {
    this.waiting.delete(JSON.stringify([home, key]))
  }

  subscribe(listener: InventoryListener) {
    this.readers.add(listener)
    return () => { this.readers.delete(listener) }
  }

  invalidate(...change: Parameters<InventoryListener>) {
    for (const read of this.readers) read(...change)
  }
}

export function useSubscriptionOperations(writes: GrantWrites) {
  return useSyncExternalStore(writes.observe, writes.snapshot)
}

export function grantSelection({ source, retention, displayName }: Pick<HumanSource, 'source' | 'retention' | 'displayName'>) {
  return { source, retention, ...(displayName && { displayName }) }
}

// Only an explicit acknowledgement may advance the selected retention snapshot.
// A late source read must never put a removed row back into the selection.
export function acceptRetention(item: HumanSource) {
  const session = sourceSetupDraftSession(api.ui)
  const draft = session.get().draft
  const matches = (row: { source: ContextSource }) => sourceKey(row.source) === sourceKey(item.source)
  if (draft?.selected.some(matches)) session.edit({ ...draft,
    selected: draft.selected.map(row => matches(row) ? grantSelection(item) : row) })
}
