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
let hiddenWake: Wake | undefined

/** The scheduled wake survives an individual reader's early flush. */
function joinHiddenWake(now: number, deadline: number, wait: BatchTimer) {
  if (hiddenWake) {
    if (now < hiddenWake.deadline && hiddenWake.deadline <= deadline) return hiddenWake.waiters
    return
  }
  const waiters = new Set<() => void>()
  const release = () => {
    hiddenWake = undefined
    for (const finish of waiters) finish()
  }
  try { wait(deadline - now).then(release, release) } catch { return }
  hiddenWake = { deadline, waiters }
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
  private activeUntil = 0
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
    if ('dataBytes' in item) {
      this.queuedAt ??= performance.now()
      cost.events++
      cost.bytes += item.dataBytes.byteLength
    }
    cost.evictedBytes += queue.admit(item)
    this.recordPeak()
    // Even an empty native mark list still needs live parsing for client-owned effects.
    const canWait = continuous && 'dataBytes' in item && item.queryEndBytes?.length === 0 && !item.cancelBytes?.length && !queue.batchReady
    if (!canWait || (this.release && performance.now() >= this.batchDeadline)) this.flush()
  }

  // The previous dispatch determines idleness. Only the oldest pending byte
  // sets the deadline, even if the previous write has yet to acknowledge.
  private get batchDeadline() {
    return this.queuedAt !== undefined && this.queuedAt < this.activeUntil
      ? this.queuedAt + TERMINAL_BATCH_INTERVAL_MS : 0
  }

  waitForBatch(wait: BatchTimer): Promise<void> | undefined {
    const now = performance.now(), deadline = this.batchDeadline, delay = deadline - now
    if (delay <= 0) return
    // A retained terminal can move to a different DOM. Its timers still run in this realm.
    const hidden = document.visibilityState === 'hidden'
    const waiters = hidden ? joinHiddenWake(now, deadline, wait) : undefined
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
    this.activeUntil = 0
    this.release?.()
  }

  take() {
    const now = performance.now()
    if (this.queuedAt !== undefined) {
      add(this.cost.queueWait, now - this.queuedAt)
      this.queuedAt = undefined
    }
    const taken = this.queue.take()
    this.activeUntil = taken.batch.length && !this.queue.length ? now + TERMINAL_BATCH_INTERVAL_MS : 0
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
