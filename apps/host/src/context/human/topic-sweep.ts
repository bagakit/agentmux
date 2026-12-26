import type { ContextSignal, ContextSource, HumanSource, UserContextChannel } from '@agentmux/core'
import type { ContextStore } from '../store.js'
import { pageDelay } from './check-progress.js'
import { sourceKey } from './sources.js'
import { recheckTopics } from './topic-recheck.js'

type ReadPage = (saved: HumanSource, anchor: number, channel: UserContextChannel, signal: AbortSignal) => Promise<HumanSource>
type Pending = { source: ContextSource; channel: UserContextChannel; generation: number; hints: Set<string>; probe?: 'after' | 'next' }

/** One page per turn, round-robin by source. Never tie the primary check to
 * a thread's network request or leave a slow thread holding the worker. */
export class TopicSweep {
  private readonly pending = new Map<string, Pending>()
  private active: { key: string; stop: AbortController } | undefined
  private timer: NodeJS.Timeout | undefined

  constructor(private readonly store: ContextStore, private readonly read: ReadPage) {
    store.signal.addEventListener('abort', () => {
      this.pending.clear()
      clearTimeout(this.timer)
    }, { once: true })
  }

  changed(saved: HumanSource) {
    if (saved.enabled && saved.continuous && saved.retention === 'full') return
    const key = sourceKey(saved.source)
    this.pending.delete(key)
    if (this.active?.key === key) this.active.stop.abort()
  }

  wake(saved: HumanSource, channel: UserContextChannel, events: ContextSignal[], generation: number) {
    if (this.store.signal.aborted || !saved.enabled || !saved.continuous || saved.retention !== 'full') return
    const key = sourceKey(saved.source)
    const prior = this.pending.get(key)
    // Retain identifiers from one page, never hold bodies or a backlog of
    // messages in memory. The durable scan includes all new sequences.
    const hints = new Set(events.filter(item => item.threadId && !item.deleted).map(item => item.id))
    if (!hints.size && prior?.generation === generation) return
    this.pending.set(key, { source: saved.source, channel, generation, hints, ...(channel.recheckTopics && {probe:'after'}) })
    this.schedule(0)
  }

  private schedule(delay: number) {
    if (this.active || this.timer || !this.pending.size || this.store.signal.aborted) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.step()
    }, delay)
    this.timer.unref()
  }

  private async step() {
    const entry = this.pending.entries().next().value
    if (!entry) return
    const [key, job] = entry
    this.pending.delete(key)
    const stop = new AbortController()
    this.active = { key, stop }
    const timer = setTimeout(() => stop.abort(), 30_000)
    timer.unref()
    const signal = AbortSignal.any([this.store.signal, stop.signal])
    try {
      // The first known page keeps priority. Give an optional recheck a turn
      // even when a long import has many more pages to run.
      if (job.probe === 'next') {
        delete job.probe
        this.pending.set(key, job)
        await recheckTopics(this.store, job, signal)
        return
      }
      const next = this.store.nextScheduledTopic(job.source, job.generation, job.hints)
      job.hints.clear()
      if (job.probe && next.anchor !== undefined) job.probe = 'next'
      if (next.more && !this.pending.has(key)) this.pending.set(key, job)
      if (next.anchor !== undefined) await this.read(next.saved, next.anchor, job.channel, signal)
      else if (job.probe) {
        delete job.probe
        if (await recheckTopics(this.store, job, signal) && !this.pending.has(key)) this.pending.set(key, job)
      }
    } catch {
      // A failed read retained its cursor and delayed just that thread.
      // A stale policy or local lock will be revisited on the next check.
    } finally {
      clearTimeout(timer)
      this.active = undefined
      this.schedule(pageDelay)
    }
  }
}
