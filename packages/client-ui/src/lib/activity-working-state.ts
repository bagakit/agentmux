import type { AgentDisplayState, AgentNativeSessionHandle, AgentTimelineItem } from '@agentmux/core'
import { isReadableMainTurnReply, type AgentConversationRecord } from '@agentmux/core/conversation'

/** Keep every display state explicit when Core adds a new one. */
const WORKING_BY_STATE: Record<AgentDisplayState, boolean> = {
  starting: true,
  running: false,
  disconnected: false,
  working: true,
  waiting: false,
  blocked: false,
  done: false,
  exited: false,
  error: false
}

/** The retained Session display determines whether the pane presents work. */
export function turnWorking(displayState: AgentDisplayState | undefined): boolean {
  return displayState !== undefined && WORKING_BY_STATE[displayState]
}

/** Only attributed prose in the accepted main turn can replace its working signal. */
export function showWorkingIndicator(
  displayState: AgentDisplayState | undefined,
  records: readonly AgentConversationRecord[],
  workingTurnId?: string,
  nativeHandle?: AgentNativeSessionHandle
): boolean {
  if (!turnWorking(displayState)) return false
  if (!workingTurnId || nativeHandle?.kind !== 'provider') return true
  const source = { providerId: nativeHandle.providerId, nativeSessionId: nativeHandle.sessionId }
  return !records.some(record => isReadableMainTurnReply(record, source, workingTurnId))
}

export function showEmptyState(
  displayState: AgentDisplayState | undefined,
  items: readonly AgentTimelineItem[]
): boolean {
  return items.length === 0 && !turnWorking(displayState)
}
