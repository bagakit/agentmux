import { encodeAmuxText, renderAmuxProtocol } from '../amux-protocol.js'
import type { AgentMuxMessageApplication } from '../agent-message-envelope.js'

export const MOTE_GROUP_DISCUSSION_SCHEMA = 'agentmux.mote-group.discussion.v1'

export function moteGroupDiscussionGuidance(application: AgentMuxMessageApplication | undefined): string | undefined {
  if (application?.schema !== MOTE_GROUP_DISCUSSION_SCHEMA) return undefined
  // This is readable context. Group authorization uses the original Thread and membership.
  return renderAmuxProtocol('mote-group', 'peer', { original: encodeAmuxText(JSON.stringify(application.data)) })
}
