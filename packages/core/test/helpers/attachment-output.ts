import type { AgentMuxClientEvent } from '../../src/types.js'

/** One attached terminal. Reconnect may deliver bytes as catch-up or live output. */
export function attachmentOutput(events: readonly AgentMuxClientEvent[]) {
  return events.flatMap(event => {
    if (event.type === 'terminal-output') return [event.data]
    if (event.type !== 'terminal-snapshot') return []
    // Output can be published before the new reader opens. Count only bytes after its cursor.
    return event.replay.filter(chunk => chunk.endByte > event.afterByte)
      .map(chunk => Buffer.from(chunk.dataBytes).subarray(Math.max(0, event.afterByte - chunk.startByte)).toString())
  }).join('')
}
