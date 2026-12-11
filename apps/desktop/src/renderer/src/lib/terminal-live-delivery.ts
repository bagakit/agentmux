import type { RendererTerminalCost } from '@agentmux/core/control'
import {
  composeTerminalLiveOutputWrite, TerminalLiveOutputQueue,
  type TerminalLiveOutputChunk
} from '@agentmux/client-ui/terminal/live-output'
import type { AgentMuxTerminalResize } from '@agentmux/core'
import { add, timing } from './renderer-work-timing'

export type TerminalLiveChange = TerminalLiveOutputChunk | AgentMuxTerminalResize

/** One attached reader. Only the original queue retains bytes; a batch is not a parser receipt. */
export class TerminalLiveDelivery {
  readonly queue = new TerminalLiveOutputQueue()
  private readonly cost: RendererTerminalCost['liveDelivery'] = {
    events: 0, bytes: 0, peakQueuedBytes: 0, peakQueuedItems: 0, evictedBytes: 0,
    queueWait: timing(), compose: timing()
  }
  private queuedAt: number | undefined

  admit(item: TerminalLiveChange) {
    const { queue, cost } = this
    cost.evictedBytes += queue.admit(item)
    if ('dataBytes' in item) {
      this.queuedAt ??= performance.now()
      cost.events++
      cost.bytes += item.dataBytes.byteLength
    }
    cost.peakQueuedItems = Math.max(cost.peakQueuedItems, queue.length)
    cost.peakQueuedBytes = Math.max(cost.peakQueuedBytes, queue.byteLength)
  }

  take() {
    if (this.queuedAt !== undefined) {
      add(this.cost.queueWait, performance.now() - this.queuedAt)
      this.queuedAt = undefined
    }
    return this.queue.take()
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
