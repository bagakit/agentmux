import { expect, it } from 'vitest'
import type { AgentMuxMessageEvent, AgentTimelineItem } from '@agentmux/core'
import { renderAgentMuxMessageReferences } from '@agentmux/core/agent-message-render'
import { projectConversationRecords } from '@agentmux/client-ui/conversation-records'
import { collaborationSubjectKey, createCollaborationProjector } from '../src/renderer/src/lib/agent-collaboration'
import { projectFocusCommunication } from '../src/renderer/src/lib/focus-communication-trace'
import { focusRecordSummary, focusRecordTitle, matchesNotice, type FocusNoticeIndex } from '../src/renderer/src/lib/focus-record-summary'

const recipient = { hostId: 'local', agentSessionId: 'reviewer' }
const letter = { messageId: 'first', senderSessionId: 'builder', recipientSessionId: recipient.agentSessionId,
  threadId: 'work', replyTo: null }
const original: AgentMuxMessageEvent = { sequence: 1, at: 10, kind: 'message', messages: [letter] }
const notice: AgentMuxMessageEvent = { sequence: 4, at: 20, kind: 'a2a-notification', state: 'pending', notificationId: 'notice', messages: [letter] }
const submitted: AgentMuxMessageEvent = { ...notice, sequence: 5, at: 30, kind: 'a2a-notification-result', state: 'submitted' }

function record(letters = [letter], executionHostId = 'local', sourceHostId = 'local', agentSessionId = recipient.agentSessionId) {
  const item: AgentTimelineItem = {
    id: 'system-context:notice', agentSessionId, kind: 'system_message', source: 'agentmux', status: 'complete',
    title: 'AgentMux context', content: renderAgentMuxMessageReferences(letters), a2aNotificationId: 'notice',
    inputRef: { kind: 'prompt', agentSessionId, expectedRun: { runId: 'run' }, submissionId: 'notice' },
    createdAt: 25, updatedAt: 25
  }
  return projectConversationRecords({ agentSessionId, executionHostId, timeline: { agentSessionId, sourceHostId, revision: 1, items: [item] } })[0]!
}

function project(events: AgentMuxMessageEvent[], subject = recipient, incarnation: string | null = 'journal') {
  const { relations } = createCollaborationProjector()([{ subject, incarnation, events, spawns: [] }])
  const card = { id: subject.agentSessionId, hostId: subject.hostId, name: 'Owner' }
  const hosts = new Map(['builder', 'tester'].map(id => [collaborationSubjectKey({ ...recipient, agentSessionId: id }),
    { id, hostId: recipient.hostId, name: id === 'builder' ? 'Build' : 'QA' }]))
  const notices: FocusNoticeIndex = new Map()
  projectFocusCommunication(relations, { subject, card, runtimeId: undefined }, { hosts, runtimes: new Map() }, 'Loaded', notices)
  return (item: ReturnType<typeof record>, needle?: string) => needle === undefined
    ? [focusRecordTitle(item, 'System', notices), focusRecordSummary(item, notices)] : matchesNotice(item, 'notice', needle, notices)
}

it('identifies incoming mail from the recipient window even when the original send has paged out', () => {
  const item = record()
  for (const events of [[original, notice, submitted], [notice], [submitted]]) {
    expect(project(events)(item)).toEqual(['Build', 'Incoming message · View original'])
  }
  expect(project([notice])(item, 'builder')).toBe(true)
  expect(project([notice])(item, 'build')).toBe(true)
  expect(project([])(item, 'builder')).toBe(false)
  expect(item.role).toBe('notice')
  expect(item.speaker?.role).toBe('system')
})

it('counts individual originals and names each sender once across a batch and its receipt', () => {
  const messages = [letter, { ...letter, messageId: 'second' }, { ...letter, messageId: 'third', senderSessionId: 'tester' }]
  const describe = project([{ ...notice, messages }, { ...submitted, messages }])
  expect(describe(record(messages))).toEqual(['Build · QA', '3 messages · View originals'])
})

it('does not identify mail from its wire, a sender-only window, an unsuccessful attempt or a different source', () => {
  const unknown = ['AgentMux notification', 'View notification']
  const item = record()
  for (const events of [[], [original], [{ ...notice, notificationId: 'other' }],
    [{ ...submitted, state: 'not-applied' }], [{ ...submitted, state: 'unconfirmed' }]]) {
    expect(project(events)(item)).toEqual(unknown)
  }
  expect(project([notice], { ...recipient, agentSessionId: letter.senderSessionId })(item)).toEqual(unknown)
  expect(project([notice], recipient, null)(item)).toEqual(unknown)
  const describe = project([notice])
  expect(describe(record([letter], 'other', 'other'))).toEqual(unknown)
  expect(describe(record([letter], 'local', 'other'))).toEqual(unknown)
  expect(describe(record([letter], 'other', 'local'))).toEqual(unknown)
  expect(describe(record([letter], 'local', 'local', 'other'))).toEqual(unknown)
})
