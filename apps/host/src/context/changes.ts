import { contextScopeId } from '@agentmux/core/mote-preferences'
import type { DatabaseSync } from 'node:sqlite'
import type { ContextSubscription, UserContextChange, UserContextPort } from '@agentmux/core'

type Grant = Pick<ContextSubscription, 'subscriptionId' | 'target' | 'source'>
type Reader = { changed(change: UserContextChange): void; ended(error?: Error): void }

/** Best-effort invalidations only. Opening a reader never opens or migrates the store. */
export class ContextChanges {
  private readonly readers = new Set<Reader>()
  constructor(private readonly database: () => DatabaseSync) {}

  watch: NonNullable<UserContextPort['watch']> = (changed, ended, signal) => {
    signal.throwIfAborted()
    const dispose = () => {
      this.readers.delete(reader)
      signal.removeEventListener('abort', dispose)
    }
    const reader: Reader = { changed, ended: error => {
      dispose()
      try { ended(error) } catch { /* A closed reader cannot block its owner. */ }
    } }
    this.readers.add(reader)
    signal.addEventListener('abort', dispose, { once: true })
    return dispose
  }

  close(error?: Error) {
    for (const reader of [...this.readers]) reader.ended(error)
  }

  publish(change: UserContextChange) {
    for (const reader of this.readers) {
      try { reader.changed(change) }
      catch { reader.ended(new Error('Refresh the original User Context page.')) }
    }
  }

  // A batch can settle long after the original rule was disabled. Resolve only
  // its retained grant, once per committed change, regardless of reader count.
  grant(kind: 'subscription' | 'review' | 'hook' | 'activity', original: Grant | string | number) {
    if (!this.readers.size) return
    try {
      let grant: Grant
      if (typeof original === 'object') grant = original
      else {
        const id = typeof original === 'number' ? '(SELECT subscription FROM context_ready WHERE id=?)' : '?'
        const row = this.database().prepare('SELECT grant_json FROM subscriptions WHERE id=' + id).get(original)
        grant = JSON.parse(String(row?.grant_json))
      }
      this.publish({ kind, source: grant.source, scopeId: contextScopeId(grant.target), subscriptionId: grant.subscriptionId })
    } catch {
      this.close(new Error('Recheck saved User Context changes on the original Host.'))
    }
  }
}
