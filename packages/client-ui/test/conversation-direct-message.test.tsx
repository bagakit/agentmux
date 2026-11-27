// @vitest-environment happy-dom
import { act } from 'react'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DurableAgentMuxMessageQueue } from '../../core/src/agent-global-message-queue.js'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionHistoryPage, AgentTimelineItem } from '@agentmux/core'
import { renderAgentMuxMessageReferences } from '@agentmux/core/agent-message-render'
import { ConversationView } from '../src/components/ConversationView.js'
import { projectConversationReading } from '../src/lib/conversation-records.js'
import { ClientUiProvider, type ClientUiPlatform } from '../src/platform.js'

import { sender, recipient, mid, captured, page, key, wire, example, body } from './helpers/direct-message-reading.js'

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
async function draw(items: AgentTimelineItem[], historyPage?: AgentSessionHistoryPage, readA2AMessage?: ClientUiPlatform['readA2AMessage']) {
  const timeline = { agentSessionId: recipient, sourceHostId: 'reader-host', revision: 1, items }
  const projection = projectConversationReading({ agentSessionId: recipient, timeline, ...(historyPage ? { historyPage } : {}) })
  await act(async () => root.render(<ClientUiProvider platform={readA2AMessage ? { ...platform, readA2AMessage } : platform}><ConversationView sessionId={recipient} page={historyPage ?? null}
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

it.each([false, true])('exposes direct delivery only after reading the exact journal original (native=%s)', async native => {
  const dir = await mkdtemp(join(tmpdir(), 'direct-receipt-'))
  try {
    const queue = new DurableAgentMuxMessageQueue(join(dir, 'messages.ndjson'))
    const envelope = { messageId: mid, operationId: 'original-send', createdAt: 1, threadId: 'thread', correlationId: mid,
      sender: { kind: 'agent-session' as const, agentSessionId: sender }, recipient: { kind: 'agent-session' as const, agentSessionId: recipient },
      senderSessionId: sender, recipientSessionId: recipient, senderRunId: null, recipientRunId: key.expectedRun.runId, body, replyTo: null, workspaceId: null }
    await queue.append(envelope)
    await queue.recordDelivery(mid, 'delivered', 2)
    const read = vi.fn<NonNullable<ClientUiPlatform['readA2AMessage']>>(async (_scope, id) => queue.readByMessageId(id))
    await draw([captured], native ? page : undefined, read)
    const card = host.querySelector<HTMLElement>('.log-turn:has([data-direct-message])')!
    const source = card.querySelector<HTMLButtonElement>('button[data-direct-message]')!
    const mark = () => card.querySelector<HTMLElement>(':scope > .conversation-submissions .conversation-receipt-mark')
    expect(read).not.toHaveBeenCalled(); expect(mark()).toBeNull()
    expect(source.getAttribute('aria-label')).toContain('查看原信回执')
    await act(async () => source.click())
    await act(async () => { await read.mock.results.at(-1)?.value })
    await vi.waitFor(() => expect(mark()?.getAttribute('aria-label')).toBe('原信触达'))
    expect(read).toHaveBeenCalledExactlyOnceWith({ hostId: 'reader-host', agentSessionId: recipient }, mid)
    expect(mark()!.querySelector('[data-semantic-icon="conversation.delivery-admitted"]')).not.toBeNull()
    expect(card.querySelector('[role="dialog"]')?.textContent).toContain('原信触达')
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(document.activeElement).toBe(source)
    await act(async () => mark()!.click())
    expect(read).toHaveBeenCalledTimes(1)
    expect(mark()!.closest('details')?.open).toBe(true)
    expect(card.querySelector('[aria-label="查看 AMUX 协议"]')).not.toBe(mark())
    expect(card.querySelectorAll(':scope > .conversation-submissions .conversation-receipt-mark')).toHaveLength(1)
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    await queue.recordDelivery(mid, 'accepted', 3)
    await queue.recordDelivery(mid, 'replied', 4)
    await click('[aria-label="Message details"]')
    const refresh = [...card.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '核对原信回执')
    expect(refresh).toBeTruthy()
    await act(async () => refresh!.click())
    await act(async () => { await read.mock.results.at(-1)?.value })
    await vi.waitFor(() => expect(mark()?.getAttribute('aria-label')).toBe('已回复'))
  } finally { await rm(dir, { recursive: true, force: true }) }
})

it('keeps a journal with a different sender, recipient, run or delivery mode out of a direct receipt', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'direct-receipt-scope-'))
  try {
    const queue = new DurableAgentMuxMessageQueue(join(dir, 'messages.ndjson'))
    await queue.append({ messageId: mid, operationId: 'retained-send', createdAt: 1, sender: { kind: 'agent-session', agentSessionId: sender },
      recipient: { kind: 'agent-session', agentSessionId: recipient }, senderSessionId: sender, recipientSessionId: recipient,
      senderRunId: null, recipientRunId: key.expectedRun.runId, threadId: 'thread', correlationId: mid, replyTo: null, workspaceId: null, body })
    const exact = (await queue.readByMessageId(mid))!
    for (const bad of [null, { ...exact, envelope: { ...exact.envelope, senderSessionId: 'other' } },
      { ...exact, envelope: { ...exact.envelope, recipientSessionId: 'other' } }, { ...exact, envelope: { ...exact.envelope, messageId: 'other' } },
      { ...exact, envelope: { ...exact.envelope, recipientRunId: 'other' } }, { ...exact, deliveryMode: 'reference' as const }]) {
      await draw([captured], undefined, async () => bad)
      await click('button[data-direct-message]')
      expect(host.querySelector('[role="dialog"]')?.textContent).toContain('没有找到与这条直发对应的投递记录')
      expect(host.querySelector(':scope .log-turn > .conversation-submissions')).toBeNull()
      await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    }
  } finally { await rm(dir, { recursive: true, force: true }) }
})
