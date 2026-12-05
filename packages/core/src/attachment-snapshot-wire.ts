import { gzipSync, gunzipSync } from 'node:zlib'
import { AgentMuxError } from './errors.js'
import { AGENTMUX_HOSTED_TRANSFER_CHUNK_BYTES, parseHostedTransferChunk } from './hosted-value.js'
import { rpcRecord } from './rpc-data.js'

/** A hop may offer compression only for a terminal reader. Authorization,
 * subscription identity, cursors and control events stay outside the codec. */
export function terminalSnapshotStream(method: string, params: Record<string, unknown>): boolean {
  const stream = method === 'space.member.watch' ? rpcRecord(params.call).method : method
  return stream === 'runtime.attachment-watch' || stream === 'runtime.replay-watch'
}

export function packTerminalSnapshot(event: { type: string; data?: unknown }): unknown {
  if (event.type !== 'snapshot') return event
  const chunk = parseHostedTransferChunk(event.data)
  // Small live updates should go straight to the reader. Never share a
  // dictionary across frames, accumulate history, or expand noisy data.
  if (chunk.dataBase64.length < 4096) return event
  let dataBase64: string
  try { dataBase64 = gzipSync(Buffer.from(chunk.dataBase64, 'base64'), { level: 1 }).toString('base64') }
  catch { return event }
  return dataBase64.length + 32 < chunk.dataBase64.length
    ? { type: 'snapshot', encoding: 'gzip', data: { ...chunk, dataBase64 } } : event
}

export function unpackTerminalSnapshot(value: unknown): unknown {
  const frame = rpcRecord(value, undefined, 'CONTROL_PROTOCOL_ERROR')
  if (!Object.hasOwn(frame, 'encoding')) return value
  rpcRecord(frame, ['type', 'encoding', 'data'], 'CONTROL_PROTOCOL_ERROR')
  if (frame.type === 'snapshot' && frame.encoding === 'gzip') {
    const chunk = parseHostedTransferChunk(frame.data)
    try {
      const bytes = gunzipSync(Buffer.from(chunk.dataBase64, 'base64'), { maxOutputLength: AGENTMUX_HOSTED_TRANSFER_CHUNK_BYTES })
      if (bytes.length) return { type: 'snapshot', data: { ...chunk, dataBase64: bytes.toString('base64') } }
    } catch { /* Reject the observation before the Hosted reader advances. */ }
  }
  throw new AgentMuxError('Invalid terminal snapshot encoding. Reconnect to the original terminal.', 'CONTROL_PROTOCOL_ERROR')
}
