import type { AgentSessionHistoryPage } from '@agentmux/core'
import { renderAgentMuxMessageEnvelope } from '@agentmux/core/agent-message-render'
import { createNativeInputCorrelation } from '../../../core/src/native-input-correlation.js'
import { normalizeAgentTimelineItem } from '../../../core/src/session-timeline.js'

const sender = 'sender-session', recipient = 'reader-session', mid = 'original-letter'
const key = { kind: 'message', agentSessionId: recipient, expectedRun: { runId: 'reader-run' }, messageId: mid } as const
const wire = (body: string) => renderAgentMuxMessageEnvelope({ sender: { kind: 'agent-session', agentSessionId: sender }, senderSessionId: sender, messageId: mid, body })
const example = wire('这是一封示例来信。')
const body = ['已完成复核。', '', '```xml', example, '```'].join('\n')
const captured = normalizeAgentTimelineItem({ id: 'prompt:' + mid, agentSessionId: recipient, kind: 'user_message', source: 'user',
  authorAgentSessionId: sender, publicContent: 'confirmed', inputRef: key, status: 'complete', title: '原投递', content: wire(body), createdAt: 1, updatedAt: 1 })
const source = { providerId: 'codex', nativeSessionId: 'reader-native' }
const page: AgentSessionHistoryPage = { agentSessionId: recipient, sourceHostId: 'reader-host', source, nextCursor: null,
  items: [{ id: 'native-letter', kind: 'user-message', turnId: 'original-turn', contentParts: [{ kind: 'text', text: wire(body) }],
    conversation: { nativeInput: { source, semanticItemId: 'native-letter', turnId: 'original-turn', clientCorrelation: createNativeInputCorrelation(key) }, adoptedInput: { key } } }] }

export { sender, recipient, mid, captured, page, key, wire, example, body }
