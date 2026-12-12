import type { RendererTerminalCost } from '@agentmux/core/control'
import {
  composeTerminalLiveOutputWrite, TerminalLiveOutputQueue,
  type TerminalByteSnapshot, type TerminalLiveOutputChunk
} from '@agentmux/client-ui/terminal/live-output'
import type { AgentMuxTerminalResize } from '@agentmux/core'
import { add, timing } from './renderer-work-timing'

export type TerminalLiveChange = TerminalLiveOutputChunk | AgentMuxTerminalResize

// Bound the added wait, including for queries that still belong to xterm.
const HIDDEN_BATCH_INTERVAL_MS = 80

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
    if (!canWait) this.flush()
  }

  // Only the drain owner waits. New bytes never reset its deadline. A background
  // document may throttle timers, so keep using the ordinary task queue there.
  waitForBatch(document: Document): Promise<void> | undefined {
    const delay = this.nextBatchAt - performance.now()
    if (delay <= 0 || document.visibilityState !== 'visible') return
    return new Promise<void>(resolve => {
      const finish = () => {
        clearTimeout(timer)
        document.removeEventListener('visibilitychange', finish)
        this.release = undefined
        resolve()
      }
      const timer = setTimeout(finish, delay)
      document.addEventListener('visibilitychange', finish)
      this.release = finish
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
    this.nextBatchAt = taken.batch.length && !this.queue.length ? now + HIDDEN_BATCH_INTERVAL_MS : 0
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
