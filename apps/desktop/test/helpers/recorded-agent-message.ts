import { fixtureEpoch as _tailFixtureEpoch } from "../../../../test/fixture-values.mjs"
import { expect } from 'vitest'
import { defineAgentProvider, type AgentMuxClient, type AgentMuxMessageEnvelope, type AgentTimelineSnapshot } from '@agentmux/core'
import { renderAgentMuxMessageEnvelope } from '@agentmux/core/agent-message-render'

/** These fixtures exercise captured terminal input on an existing Run.
 * Launch hooks and native conversation readers belong to separate scenarios. */
export function recordedMessageProvider() {
  return defineAgentProvider({
    catalog: {
      id: 'generic', label: 'Generic', executable: 'generic', expectedProcess: 'generic',
      promptDelivery: 'positional-argv', readySignal: { kind: 'foreground-process', expectedProcess: 'generic' },
      hookStrategy: { kind: 'none' }, resumeStrategy: { kind: 'none' }, acpStrategy: { kind: 'none' },
      capabilities: { terminal: true, timeline: 'streaming', permission: 'observe', providerResume: false, replyCorrelation: 'none' }
    },
    hook: { rules: [] },
    buildArgs: (_prompt, args) => [...args]
  })
}

/** Short fixture inputs fit in a display excerpt. Only Core retains the input reference and body. */
export function expectRecordedMessageSummary(summary: AgentTimelineSnapshot, original: AgentTimelineSnapshot) {
  expect(summary).toMatchObject({ bodyAvailable: false })
  expect(summary.items).toHaveLength(original.items.length)
  original.items.forEach(({ id, agentSessionId, kind, source, createdAt, content, authorAgentSessionId }, index) => {
    const item = summary.items[index]!
    expect(item).toMatchObject({ id, agentSessionId, kind, source, createdAt })
    if (kind === 'user_message') expect(item).toMatchObject({ displayExcerpt: content })
    else expect(item).not.toHaveProperty('displayExcerpt')
    expect(item.authorAgentSessionId).toBe(authorAgentSessionId)
    expect(item.content).toBeUndefined()
    expect(item.inputRef).toBeUndefined()
  })
}

/** A real authorized SDK input; only the fixture's Runtime byte port is controlled. */
export async function submitRecordedAgentMessage(client: AgentMuxClient, senderId: string, recipientId: string,
  operationId: string, body: string, capability: string) {
  const sender = client.agentSession(senderId), recipient = client.agentSession(recipientId)
  const envelope: AgentMuxMessageEnvelope = { schema: 'agentmux.a2a.v1', messageId: operationId, operationId: 'operation:' + operationId, createdAt: _tailFixtureEpoch(0, 0, 1),
    sender: { kind: 'agent-session', agentSessionId: senderId }, recipient: { kind: 'agent-session', agentSessionId: recipientId },
    senderSessionId: senderId, senderRunId: sender.run.runId, recipientSessionId: recipientId, recipientRunId: recipient.run.runId,
    threadId: operationId, correlationId: operationId, replyTo: null, workspaceId: null, body }
  await client.submitAgentMessage({ agentSessionId: recipientId, envelope, execution: 'immediate',
    admissionIntent: { kind: 'manual-actor', expectedRun: recipient.run }, caller: { agentSessionId: senderId, capability } })
  const key = { kind: 'message' as const, agentSessionId: recipientId, expectedRun: recipient.run, messageId: operationId }
  await expect.poll(async () => (await client.inspectAgentInput({ key }))?.status).toBe('terminal-confirmed')
  return { envelope, wire: renderAgentMuxMessageEnvelope(envelope) }
}
