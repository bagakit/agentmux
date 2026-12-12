import type { RendererTerminalCost } from '@agentmux/core/control'
import {
  composeTerminalLiveOutputWrite, TerminalLiveOutputQueue,
  type TerminalByteSnapshot, type TerminalLiveOutputChunk
} from '@agentmux/client-ui/terminal/live-output'
import type { AgentMuxTerminalResize } from '@agentmux/core'
import type { AgentMuxDesktopApi } from '../../../shared/contracts'
import { TERMINAL_BATCH_INTERVAL_MS } from '../../../shared/terminal-batch'
import { add, timing } from './renderer-work-timing'

export type TerminalLiveChange = TerminalLiveOutputChunk | AgentMuxTerminalResize

type BatchTimer = AgentMuxDesktopApi['waitForTerminalBatch']
type Wake = { deadline: number; waiters: Set<() => void> }
const hiddenWakes = new WeakMap<Document, Wake>()

/** One in-flight Main timer per hidden document. Otherwise keep the ordinary task turn. */
function hiddenWake(document: Document, now: number, deadline: number, wait: BatchTimer) {
  const wake = hiddenWakes.get(document)
  if (wake) {
    // Never revive an abandoned wait or extend a reader's deadline.
    if (wake.waiters.size && now < wake.deadline && wake.deadline <= deadline) return wake.waiters
    return
  }
  const waiters = new Set<() => void>()
  const release = () => {
    hiddenWakes.delete(document)
    for (const finish of waiters) finish()
  }
  try { wait(deadline - now).then(release, release) } catch { return }
  hiddenWakes.set(document, { deadline, waiters })
  return waiters
}

/** One attached reader. Only the original queue retains bytes; a batch is not a parser receipt. */
export class TerminalLiveDelivery {
  readonly queue = new TerminalLiveOutputQueue()
  private readonly cost: RendererTerminalCost['liveDelivery'] = {
    events: 0, bytes: 0, peakQueuedBytes: 0, peakQueuedItems: 0, evictedBytes: 0,
    queueWait: timing(), compose: timing()
  }
  private queuedAt: number | undefined
  private nextBatchAt = 0
  private release: (() => void) | undefined

  private recordPeak() {
    const { cost, queue } = this
    cost.peakQueuedItems = Math.max(cost.peakQueuedItems, queue.length)
    cost.peakQueuedBytes = Math.max(cost.peakQueuedBytes, queue.byteLength)
  }

  admitSnapshot(snapshot: TerminalByteSnapshot, preserve: boolean) {
    this.queue.admitSnapshot(snapshot, preserve ? 'preserve-live' : 'replace-covered')
    this.recordPeak()
    this.flush()
  }

  admit(item: TerminalLiveChange, continuous: boolean) {
    const { queue, cost } = this
    cost.evictedBytes += queue.admit(item)
    if ('dataBytes' in item) {
      this.queuedAt ??= performance.now()
      cost.events++
      cost.bytes += item.dataBytes.byteLength
    }
    this.recordPeak()
    // Even an empty native mark list still needs live parsing for client-owned effects.
    const canWait = continuous && 'dataBytes' in item && item.queryEndBytes?.length === 0 && !item.cancelBytes?.length && !queue.batchReady
    if (!canWait || (this.release && performance.now() >= this.nextBatchAt)) this.flush()
  }

  // Only the drain owner waits. New bytes never reset its deadline.
  waitForBatch(document: Document, wait: BatchTimer): Promise<void> | undefined {
    const now = performance.now(), delay = this.nextBatchAt - now
    if (delay <= 0) return
    const hidden = document.visibilityState === 'hidden'
    const waiters = hidden ? hiddenWake(document, now, this.nextBatchAt, wait) : undefined
    if (hidden && !waiters) return
    return new Promise<void>(resolve => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = () => {
        if (this.release !== finish) return
        if (timer !== undefined) clearTimeout(timer)
        waiters?.delete(finish)
        document.removeEventListener('visibilitychange', finish)
        this.release = undefined
        resolve()
      }
      this.release = finish
      document.addEventListener('visibilitychange', finish)
      if (waiters) waiters.add(finish)
      else timer = setTimeout(finish, delay)
    })
  }

  flush() {
    // An urgent item can arrive while the previous parser callback is still pending.
    // Later ordinary bytes must not rearm this batch.
    this.nextBatchAt = 0
    this.release?.()
  }

  take() {
    const now = performance.now()
    if (this.queuedAt !== undefined) {
      add(this.cost.queueWait, now - this.queuedAt)
      this.queuedAt = undefined
    }
    const taken = this.queue.take()
    this.nextBatchAt = taken.batch.length && !this.queue.length ? now + TERMINAL_BATCH_INTERVAL_MS : 0
    return taken
  }

  compose(batch: TerminalLiveOutputChunk[], cursor: number) {
    const start = performance.now()
    const result = composeTerminalLiveOutputWrite(batch, cursor)
    add(this.cost.compose, performance.now() - start)
    return result
  }

  snapshot(): RendererTerminalCost['liveDelivery'] {
    return { ...this.cost, queueWait: { ...this.cost.queueWait }, compose: { ...this.cost.compose } }
  }
}
