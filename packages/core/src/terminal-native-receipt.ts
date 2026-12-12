import type { TerminalReplyObservation } from '@ctxmux/sdk'
import type { AgentMuxTerminalReplyProfile } from './types.js'

function isCsiProfile(value: unknown): boolean {
  return value === 'native_dsr_da' || value === 'xterm_sixel_identity'
}

export function isTerminalReplyProfile(value: unknown): value is AgentMuxTerminalReplyProfile {
  return isCsiProfile(value) || value === 'xterm_sixel_with_default_colors'
}

/** A frozen launch contains the original palette, not just the observed profile name. */
export function isPreparedReplyProfile(value: unknown): boolean {
  if (isCsiProfile(value)) return true
  if (!value || typeof value !== 'object' || !('xterm_sixel_with_default_colors' in value) || Object.keys(value).length !== 1) return false
  const colors = value.xterm_sixel_with_default_colors
  const rgb = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every(n => Number.isInteger(n) && n >= 0 && n <= 255)
  return !!colors && typeof colors === 'object' && Object.keys(colors).length === 2 &&
    'foreground' in colors && rgb(colors.foreground) && 'background' in colors && rgb(colors.background)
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
