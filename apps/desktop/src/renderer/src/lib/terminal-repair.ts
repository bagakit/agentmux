import type { AgentMuxRunAttachment } from '@agentmux/core'
import { terminalPresentationBytes, type TerminalLiveOutputQueue, type TerminalLiveOutputChunk } from '@agentmux/client-ui/terminal/live-output'

/** A missing observation cannot advance a parser. A confirmed loss permits
 * later live bytes, but does not make the missing range a successful write. */
export function terminalRepairCut(terminal: AgentMuxRunAttachment['terminal'], observedPolicy: boolean,
  latest: number, failedThrough: number, cursor: number, revision: number) {
  if (latest < failedThrough) return 'wait'
  if (terminal.type === 'unavailable' && (terminal.reason === 'source_gap' || terminal.reason === 'tail_evicted')) return 'gap'
  if (terminal.type !== 'basic-vt' || !observedPolicy) return 'wait'
  return terminal.checkpoint.throughByte <= cursor && terminal.checkpoint.resizeRevision <= revision ? 'repair' : 'gap'
}

/** The caller validates the full ordered checkpoint and splits at resizes.
 * Preserve query masking from each originally admitted live byte range. The
 * rejected write itself is historical because it could already have replied. */
export function planTerminalRepair(queue: TerminalLiveOutputQueue, failedThrough: number, latest: number) {
  const pending: TerminalLiveOutputChunk[] = []
  for (const item of queue) {
    if ('startByte' in item && item.endByte > failedThrough && item.startByte < latest) pending.push(item)
  }
  pending.sort((a, b) => a.startByte - b.startByte)
  let index = 0
  return function* spans(chunks: readonly TerminalLiveOutputChunk[], cursor: number) {
    let group: { live: TerminalLiveOutputChunk | undefined; parts: { dataBytes: Uint8Array; endByte: number }[] } | undefined
    for (const raw of chunks) {
      while (cursor < raw.endByte) {
        while (index < pending.length && pending[index]!.endByte <= cursor) index++
        const next = pending[index]
        const boundary = next ? Math.max(failedThrough, next.startByte) : Infinity
        const live = cursor >= boundary ? next : undefined
        const source = live ?? raw
        const endByte = Math.min(raw.endByte, live?.endByte ?? boundary)
        // Reuse replay batching between ownership changes, even for thousands
        // of tiny Runtime chunks. Never join across a size or query guard.
        if (!group || !!group.live !== !!live || group.live?.unclassifiedNativeReplies !== live?.unclassifiedNativeReplies) {
          if (group) yield group
          group = { live, parts: [] }
        }
        group.parts.push({ endByte, dataBytes: terminalPresentationBytes(source, cursor, endByte) })
        cursor = endByte
      }
    }
    if (group) yield group
  }
}
