// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionHistoryPage, AgentTimelineItem } from '@agentmux/core'
import { renderAgentMuxMessageEnvelope, renderAgentMuxMessageReferences } from '@agentmux/core/agent-message-render'
import { createNativeInputCorrelation } from '../../core/src/native-input-correlation.js'
import { normalizeAgentTimelineItem } from '../../core/src/session-timeline.js'
import { ConversationView } from '../src/components/ConversationView.js'
import { projectConversationReading } from '../src/lib/conversation-records.js'
import { ClientUiProvider, type ClientUiPlatform } from '../src/platform.js'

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
const copy = vi.fn<ClientUiPlatform['copyText']>(async () => true)
const platform: ClientUiPlatform = { copyText: copy, overlayContainer: () => document.body, bindComposerFocus: () => () => {},
  renderMessageAvatar: () => null, renderProjectIcon: () => null, renderProjectLabel: () => null, renderIcon: () => null }
let host: HTMLDivElement, root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  copy.mockClear()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() })
async function draw(items: AgentTimelineItem[], historyPage?: AgentSessionHistoryPage) {
  const timeline = { agentSessionId: recipient, sourceHostId: 'reader-host', revision: 1, items }
  const projection = projectConversationReading({ agentSessionId: recipient, timeline, ...(historyPage ? { historyPage } : {}) })
  await act(async () => root.render(<ClientUiProvider platform={platform}><ConversationView sessionId={recipient} page={historyPage ?? null}
    timeline={timeline} records={projection.records} originalRecords={projection.originalRecords} /></ClientUiProvider>))
  return projection
}
async function click(selector: string) {
  const button = host.querySelector<HTMLElement>(selector)
  expect(button).toBeTruthy()
  await act(async () => button!.click())
}
it.each([false, true])('shows one direct badge from its original delivery and preserves the complete wire, native=%s', async native => {
  const projection = await draw([captured], native ? page : undefined)
  expect(projection.records.map(record => record.original.kind)).toEqual([native ? 'native' : 'captured'])
  const badges = host.querySelectorAll('[data-direct-message]')
  expect(badges).toHaveLength(1)
  expect(badges[0]?.textContent).toBe('直发')
  const pending = host.querySelector('.conversation-progressive-body__placeholder button')
  if (pending) await click('.conversation-progressive-body__placeholder button')
  expect(host.querySelector('.log-turn__body')?.textContent).toContain('已完成复核。')
  expect(host.querySelector('.log-turn__body code')?.textContent).toContain(example)
  expect(host.querySelector('.log-turn__body .conversation-protocol')).toBeNull()
  expect(host.querySelector('.conversation-detail-popover')).toBeNull()
  await click('[aria-label="查看 AMUX 协议"]')
  await click('.conversation-detail-popover details > summary')
  expect(host.querySelector('.conversation-detail-popover pre')?.textContent).toBe(wire(body))
  await click('[aria-label="关闭AMUX 协议"]')
  await click('[aria-label="更多消息操作"]')
  const command = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(button => button.textContent === '复制完整消息')
  expect(command).toBeTruthy()
  await act(async () => command!.click())
  expect(copy).toHaveBeenCalledExactlyOnceWith(wire(body), expect.any(Function))
})
it('keeps independently authored or unmatched packet declarations distinct from a recorded direct message', async () => {
  const human = { ...captured, authorHuman: true }; delete human.authorAgentSessionId
  const inputs: AgentTimelineItem[] = [
    { ...captured, publicContent: 'unknown' }, { ...captured, authorAgentSessionId: 'other-agent' },
    { ...captured, inputRef: { ...key, messageId: 'other-letter' } }, { ...captured, inputRef: { ...key, agentSessionId: 'other-reader' } },
    { ...captured, inputRef: { kind: 'prompt', expectedRun: key.expectedRun, agentSessionId: recipient, submissionId: mid } },
    human,
    { ...captured, kind: 'system_message', source: 'agentmux', a2aNotificationId: 'notice', content: renderAgentMuxMessageReferences([{ senderSessionId: sender, messageId: mid }]) }
  ]
  for (const item of inputs) {
    expect((await draw([item])).records).toHaveLength(1)
    expect(host.querySelector('[data-direct-message]')).toBeNull()
  }
  expect((await draw([], page)).records).toHaveLength(1)
  expect(host.querySelector('[data-direct-message]')).toBeNull()
})
