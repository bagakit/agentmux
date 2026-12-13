import { useLayoutEffect } from 'react'
import type { ContextSource, HumanSource } from '@agentmux/core'
import { api } from '../../../lib/api'
import { sourceSetupDraftSession } from '../../../lib/source-setup-draft'
import { sourceKey } from '../../../lib/context-source'

// A transient lock belongs to one request, including the time it spends in the
// batch queue. Completion invalidates the other editor's observation, not its draft.
export class GrantWrites {
  private readonly waiting = new Map<string, Set<() => void>>()

  pending(home: string, key: string) {
    return this.waiting.get(JSON.stringify([home, key]))
  }

  reserve(home: string, keys: string[]) {
    if (keys.some(key => this.pending(home, key))) return false
    for (const key of keys) this.waiting.set(JSON.stringify([home, key]), new Set())
    return true
  }

  finish(home: string, key: string) {
    const readers = this.pending(home, key)
    this.waiting.delete(JSON.stringify([home, key]))
    readers?.forEach(reload => reload())
  }
}

export function useGrantWaiters(writes: GrantWrites, home: string, keys: string[], reload: () => void) {
  const waiting = new Map<string, Set<() => void>>()
  for (const key of keys) {
    const readers = writes.pending(home, key)
    if (readers) waiting.set(key, readers)
  }
  useLayoutEffect(() => {
    for (const [key, readers] of waiting) {
      if (writes.pending(home, key) !== readers) reload()
      else readers.add(reload)
    }
    return () => { for (const readers of waiting.values()) readers.delete(reload) }
  })
  return waiting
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
