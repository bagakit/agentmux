import { AgentMuxError } from './errors.js'
import type { AgentSessionHistoryObservation, AgentSessionHistoryObservationHandle, AgentSessionHistorySource } from './types.js'

type Subscriber = { key: string; notify(value: AgentSessionHistoryObservation): void; release(reason: unknown): void }
type Entry = {
  controller: AbortController
  subscribers: Set<Subscriber>
  pending?: Promise<AgentSessionHistoryObservationHandle>
  source?: AgentSessionHistorySource
  close(reason: unknown): void
}
type Acquire = (
  signal: AbortSignal,
  notify: (value: AgentSessionHistoryObservation) => void,
  released: (reason: unknown) => void
) => Promise<AgentSessionHistoryObservationHandle>

const cancelled = () => new AgentMuxError('The history observation Consumer released its handle.', 'AGENT_SESSION_HISTORY_CANCELLED')

/** Shares only a live observation resource, never source facts, pages or Run authority. */
export class SessionHistoryObservationPool {
  private readonly entries = new Map<string, Entry>()

  source(key: string): AgentSessionHistorySource | undefined {
    return this.entries.get(key)?.source
  }

  private detach(entry: Entry, key: string): void {
    if (this.entries.get(key) === entry) this.entries.delete(key)
  }

  async observe(key: string, listener: Subscriber['notify'], signal: AbortSignal | undefined, acquire: Acquire,
    reuse?: string): Promise<AgentSessionHistoryObservationHandle> {
    signal?.throwIfAborted()
    let entry = this.entries.get(key) ?? (reuse ? this.entries.get(reuse) : undefined)
    if (!entry) {
      let closed = false
      const created: Entry = { controller: new AbortController(), subscribers: new Set(), close: reason => {
        if (closed) return
        closed = true
        for (const { key } of created.subscribers) this.detach(created, key)
        created.controller.abort(reason)
        for (const subscriber of [...created.subscribers]) subscriber.release(reason)
      } }
      entry = created
    }
    this.entries.set(key, entry)
    const shared = entry
    let rejectCancelled!: (reason: unknown) => void
    const cancellation = new Promise<never>((_resolve, reject) => { rejectCancelled = reject })
    let released = false
    const closed = new AbortController()
    const abort = () => subscriber.release(signal?.reason ?? cancelled())
    const subscriber: Subscriber = {
      key,
      notify: value => {
        if (released) return
        try { listener(value) } catch {
          // A Consumer cannot interrupt another Consumer or the original observation owner.
        }
      },
      release: reason => {
        if (released) return
        released = true
        signal?.removeEventListener('abort', abort)
        shared.subscribers.delete(subscriber)
        if (![...shared.subscribers].some(other => other.key === key)) this.detach(shared, key)
        closed.abort(reason)
        rejectCancelled(reason)
        if (!shared.subscribers.size) shared.close(reason)
      }
    }
    shared.subscribers.add(subscriber)
    signal?.addEventListener('abort', abort, { once: true })
    if (!shared.pending) {
      shared.pending = acquire(shared.controller.signal, value => {
        if (value.kind === 'unavailable' && value.code === 'AGENT_SESSION_HISTORY_SOURCE_CHANGED') {
          // A Consumer may synchronously acquire the replacement from this notification.
          for (const { key } of shared.subscribers) this.detach(shared, key)
        }
        for (const consumer of [...shared.subscribers]) consumer.notify(value)
      }, reason => shared.close(reason)).then(handle => {
        shared.source = handle.source
        return handle
      }).catch(error => {
        shared.close(error)
        throw error
      })
    }
    try {
      const handle = await Promise.race([shared.pending, cancellation])
      signal?.throwIfAborted()
      shared.controller.signal.throwIfAborted()
      return { source: handle.source, closed: closed.signal, dispose: () => subscriber.release(cancelled()) }
    } catch (error) {
      subscriber.release(error)
      throw error
    }
  }

  dispose(): void {
    const reason = new AgentMuxError('History observer client was disposed.', 'AGENT_SESSION_HISTORY_CANCELLED')
    for (const entry of [...this.entries.values()]) entry.close(reason)
  }
}
