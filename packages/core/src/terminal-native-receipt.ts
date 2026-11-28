import type { TerminalReplyObservation } from '@ctxmux/sdk'
import type { AgentMuxTerminalReplyProfile } from './types.js'

export function isTerminalReplyProfile(value: unknown): value is AgentMuxTerminalReplyProfile {
  return value === 'native_dsr_da' || value === 'xterm_sixel_identity'
}

/** Check only the original input interval. Query completion offsets are output positions. */
export function nativeTerminalRepliesCoverInput(
  observation: TerminalReplyObservation,
  run: { runId: string; pid: number | null },
  startByte: number,
  endByte: number
): boolean {
  if (observation.run_id !== run.runId || observation.process_id !== run.pid ||
      endByte > observation.applied_input_bytes || endByte < startByte) return false
  if (startByte === endByte) return true

  const ranges = observation.replies.flatMap(({ outcome }) =>
    outcome.state === 'applied' && outcome.applied_range.end_byte > startByte && outcome.applied_range.start_byte < endByte
      ? [outcome.applied_range] : []).sort((left, right) => left.start_byte - right.start_byte)
  let cursor = startByte
  for (const range of ranges) {
    if (range.start_byte > cursor) return false
    cursor = Math.max(cursor, range.end_byte)
    if (cursor >= endByte) return true
  }
  return false
}
