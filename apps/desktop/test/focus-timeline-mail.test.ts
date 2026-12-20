import { focusPeerExcerpt } from '../src/renderer/src/lib/focus-work-clips'
import { expect, it, vi } from 'vitest'
import type { AgentTimelineItem } from '@agentmux/core'
import { projectConversationRecords } from '@agentmux/client-ui/conversation-records'
import { createTimelineMailIndex } from '../src/renderer/src/lib/focus-timeline-mail'
import type { FocusMessageConnection } from '../src/renderer/src/lib/focus-timeline-messages'

const item: AgentTimelineItem = {
  id: 'receipt', kind: 'user_message', source: 'user', status: 'complete', createdAt: 16, updatedAt: 16,
  agentSessionId: 'b', authorAgentSessionId: 'a', publicContent: 'confirmed', title: 'Request', content: 'Check the receipt',
  inputRef: { kind: 'message', messageId: 'm', agentSessionId: 'b', expectedRun: { runId: 'next' } }
}
const message = { key: 'journal:a', at: 10, messageId: 'm', from: 'left', senderSessionId: 'a', recipientSessionId: 'b',
  senderRunId: 'start', recipientRunId: 'original' }
const pair: FocusMessageConnection = { kind: 'communication', from: 'left', to: 'right', sender: 'A', recipient: 'B',
  sent: 1, received: 0, messages: [message], coverage: 'observed' }
function source(values: Partial<AgentTimelineItem> = {}) {
  const timeline = { agentSessionId: 'b', revision: 1, items: [{ ...item, ...values }] }
  return projectConversationRecords({ agentSessionId: 'b', executionHostId: 'local', timeline })
}

it('requires one visible input and one journal original, observing both the actual receiving Run and the send instant', () => {
  const index = createTimelineMailIndex()
  index.setEdges([pair])
  index.register('left', { hostId: 'local', sessionId: 'a', records: [] })
  const records = source()
  const right = { hostId: 'local', sessionId: 'b', records }
  const drop = index.register('right', right)
  expect(index.read('left')).toMatchObject([{ excerpt: 'Check the receipt', direction: 'sent', at: 10, runId: 'start' }])
  expect(index.read('right')).toMatchObject([{ excerpt: 'Check the receipt', direction: 'received', at: 16, runId: 'next' }])
  index.setEdges([{ ...pair, messages: [message, { ...message, key: 'journal:other', senderRunId: 'another' }] }])
  expect(index.read('left')).toEqual([])
  expect(index.read('right')).toEqual([])
  index.setEdges([pair])
  const detach = index.register('right', { ...right })
  expect(index.read('left')).toEqual([])
  detach()
  expect(index.read('left')).toHaveLength(1)
  drop()
  expect(index.read('left')).toEqual([])
  for (const hidden of [
    [...records, ...records], source({ createdAt: 9 }), source({ contentEligibility: 'private' }),
    source({ contentEligibility: 'unconfirmed' }), source({ a2aNotificationId: 'automatic' }),
    source({ authorAgentSessionId: 'other' }), records.map(record => ({ ...record, executionHostId: 'other' }))
  ]) {
    expect(hidden.length).toBeGreaterThan(0)
    const dispose = index.register('right', { ...right, records: hidden })
    expect(index.read('left')).toEqual([])
    expect(index.read('right')).toEqual([])
    dispose()
  }
})

it('keeps the mail projection stable when other participants update during reading', () => {
  const index = createTimelineMailIndex()
  index.setEdges([pair])
  index.register('left', { hostId: 'local', sessionId: 'a', records: [] })
  index.register('right', { hostId: 'local', sessionId: 'b', records: source() })
  const onChange = vi.fn(), unsubscribe = index.subscribe('left', onChange)
  const initial = index.read('left')
  expect(initial).toHaveLength(1)
  for (let i = 0; i < 60; i++) {
    index.setEdges([{ ...pair, messages: [{ ...message }] }, { ...pair, from: 'other', to: 'fourth',
      messages: [{ ...message, from: 'other', at: i, key: 'other' }] }])
    expect(index.read('left')).toBe(initial)
  }
  expect(onChange).not.toHaveBeenCalled()
  index.setEdges([])
  expect(onChange).toHaveBeenCalledTimes(1)
  expect(index.read('left')).toEqual([])
  unsubscribe()
})

it('notifies a synchronously reading peer once per change, regardless of message count', () => {
  const index = createTimelineMailIndex()
  const messages = Array.from({ length: 250 }, (_, i) => ({ ...message, key: String(i), messageId: 'm' + i }))
  index.setEdges([{ ...pair, messages }])
  index.register('left', { hostId: 'local', sessionId: 'a', records: [] })
  const update = vi.fn(() => index.read('left'))
  index.subscribe('left', update)
  index.read('left')
  const drop = index.register('right', { hostId: 'local', sessionId: 'b', records: source({ inputRef: {
    kind: 'message', messageId: 'm0', agentSessionId: 'b', expectedRun: { runId: 'next' }
  } }) })
  expect(update).toHaveBeenCalledTimes(1)
  expect(index.read('left')).toHaveLength(1)
  drop()
  expect(update).toHaveBeenCalledTimes(2)
})

it('reveals a future receipt only once its time arrives without another journal update', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(12)
    const index = createTimelineMailIndex()
    index.setEdges([pair])
    index.register('left', { hostId: 'local', sessionId: 'a', records: [] })
    index.register('right', { hostId: 'local', sessionId: 'b', records: source() })
    const update = vi.fn(() => index.read('left'))
    index.subscribe('left', update)
    expect(index.read('left')).toEqual([])
    expect(index.read('right')).toEqual([])
    index.advance()
    expect(update).not.toHaveBeenCalled()
    vi.setSystemTime(16)
    index.advance()
    expect(index.read('left')).toHaveLength(1)
    expect(index.read('right')).toHaveLength(1)
    index.advance()
    expect(update).toHaveBeenCalledTimes(1)
  } finally { vi.useRealTimers() }
})

it('does not copy text when one of the merged inputs is private or automatic', () => {
  const record = source()[0]!
  expect(focusPeerExcerpt(record)).toBe('Check the receipt')
  for (const hidden of [{ contentEligibility: 'private' as const }, { a2aNotificationId: 'automatic' }]) {
    const captured = { ...item, ...hidden }
    expect(focusPeerExcerpt({ ...record, records: [{
      id: 'supplement', revision: '1', reference: null, order: { kind: 'captured-window', revision: 1, indexInWindow: 0 },
      original: { kind: 'captured', item: captured }
    }] })).toBeUndefined()
  }
})
