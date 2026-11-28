import type { AgentMuxTerminalReplyProfile } from './types.js'

export function isTerminalReplyProfile(value: unknown): value is AgentMuxTerminalReplyProfile {
  return value === 'native_dsr_da' || value === 'xterm_sixel_identity'
}
