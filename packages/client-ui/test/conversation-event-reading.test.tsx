// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionHistoryPage, AgentTimelineItem } from '@agentmux/core'
import { composeAgentPrompt, formatAmuxTriggerNote } from '@agentmux/core/agent-outbound-message'
import { projectConversationReading } from '../src/lib/conversation-records.js'
import { ConversationView } from '../src/components/ConversationView.js'
import { ConversationMessage } from '../src/components/ConversationMessage.js'
import { ClientUiProvider, type ClientUiPlatform } from '../src/platform.js'

const copy = vi.fn<ClientUiPlatform['copyText']>(async () => true)
const platform: ClientUiPlatform = { copyText: copy, overlayContainer: () => document.body, bindComposerFocus: () => () => {},
  renderMessageAvatar: () => null, renderProjectIcon: () => null, renderProjectLabel: () => null, renderIcon: () => null }
let host: HTMLDivElement, root: Root
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); copy.mockClear(); host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() })
const sid = 'event-reader'
const captured: AgentTimelineItem = { kind: 'user_message', source: 'user', agentSessionId: sid, id: 'original-event', title: '原提交',
  publicContent: 'confirmed', status: 'complete', createdAt: 1, updatedAt: 1, content: '请核对发布清单。' }
async function draw(item?: AgentTimelineItem, page?: AgentSessionHistoryPage) {
  const timeline = { agentSessionId: sid, sourceHostId: 'original-host', revision: 1, items: item ? [item] : [] }
  const projection = projectConversationReading({ agentSessionId: sid, timeline, ...(page ? { historyPage: page } : {}) })
  await act(async () => root.render(<ClientUiProvider platform={platform}><ConversationView sessionId={sid} page={page ?? null} timeline={timeline} records={projection.records} originalRecords={projection.originalRecords} /></ClientUiProvider>))
}
async function click(root: ParentNode, selector: string) {
  const target = root.querySelector<HTMLElement>(selector)
  expect(target, selector).not.toBeNull()
  await act(async () => target!.click())
}
it.each(['heartbeat', 'calendar', 'automation'] as const)('puts short %s events in the reading line without an original-body toggle', async kind => {
  await draw({ ...captured, declaredTrigger: kind })
  const row = host.querySelector<HTMLElement>('[data-conversation-event-kind]')!
  expect(row.dataset.conversationEventKind).toBe(kind)
  expect(row.querySelector('.log-turn__event-reading .log-turn__body')?.textContent).toBe(captured.content)
  expect(row.querySelector('.log-turn__event-reading')?.compareDocumentPosition(row.querySelector('.log-turn__event-title')!)! & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(row.querySelector('.log-turn__system-toggle')).toBeNull()
  expect(row.querySelector('.log-turn__event-title')?.textContent).toBe({ heartbeat: 'Mote 心跳', calendar: '日历安排', automation: '自动继续' }[kind])
  expect(row.querySelector(`.log-turn__event-icon [data-semantic-icon="${kind === 'automation' ? 'object.automation' : 'object.schedule'}"]`)).not.toBeNull()
})
it('reads an adopted native heartbeat as a Schedule event with a single title and complete wire Copy', async () => {
  const note = '原调度说明。', body = '请检查还未跟进的事项。'
  const wire = composeAgentPrompt(body, formatAmuxTriggerNote('heartbeat', note)).text
  const source = { providerId: 'codex', nativeSessionId: 'native-reader' }
  await draw(undefined, { agentSessionId: sid, sourceHostId: 'original-host', source, items: [{ id: 'native-heartbeat',
    kind: 'user-message', turnId: 'original-turn', contentParts: [{ kind: 'text', text: wire }], conversation: {
      nativeInput: { source, semanticItemId: 'native-heartbeat', turnId: 'original-turn', clientCorrelation: 'original-correlation' },
      adoptedInput: { key: { kind: 'prompt', agentSessionId: sid, expectedRun: { runId: 'original-run' }, submissionId: 'scheduled-input' }, trigger: 'heartbeat' }
    } }] })
  const row = host.querySelector<HTMLElement>('[data-conversation-event-kind="heartbeat"]')!
  expect(row).not.toBeNull()
  expect(row.querySelector('.log-turn__event-reading')?.textContent).toBe(body)
  expect(row.querySelector('.log-turn__event-title')?.textContent).toBe('Mote 心跳')
  expect(row.querySelector('.conversation-protocol__original')).toBeNull()
  await click(row, '[aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledWith(wire, expect.any(Function))
  await click(row, '[aria-label="查看 AMUX 协议"]')
  expect(row.querySelector('.conversation-detail-popover pre')?.textContent).toBe(wire)
})
it('keeps the full event in place behind a named disclosure, including failure and the exact raw copy', async () => {
  const body = '入口已准备。\n\n剩余两项需要核对。'
  const item: AgentTimelineItem = { ...captured, content: body, status: 'failed', declaredTrigger: 'calendar' }
  await draw(item)
  const row = host.querySelector<HTMLElement>('[data-conversation-event-kind="calendar"]')!
  expect(row.querySelector('.log-turn__system-summary')?.textContent).toBe('入口已准备。')
  expect(row.querySelector('[role=status]')?.textContent).toContain('失败')
  const button = row.querySelector<HTMLButtonElement>('.log-turn__system-toggle')!
  expect(button?.textContent).toBe('展开原文')
  expect(row.querySelector('.log-turn__body')).toBeNull()
  await click(row, '.log-turn__system-toggle')
  const original = row.querySelector('.log-turn__body')!
  expect(original.textContent).toContain('剩余两项需要核对。')
  const selection = getSelection()!, range = document.createRange()
  range.selectNodeContents(original.querySelector('p')!); selection.addRange(range)
  await draw({ ...item, updatedAt: 2 })
  expect(row.querySelector('.log-turn__body')).toBe(original)
  expect(selection.toString()).toContain('入口已准备。')
  await click(row, '[aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledWith(body, expect.any(Function))
  await click(row, '.log-turn__system-toggle')
  expect(document.getElementById(button.getAttribute('aria-controls')!)?.hidden).toBe(true)
})
it('retains the producer wire in protocol details and does not promote authors or body-only examples', async () => {
  const wire = composeAgentPrompt('请校对原文。', formatAmuxTriggerNote('heartbeat', '平台原文。')).text
  await act(async () => root.render(<ClientUiProvider platform={platform}><ConversationMessage content={wire} declaredTrigger="heartbeat" /></ClientUiProvider>))
  const event = host.querySelector<HTMLElement>('[data-conversation-event-kind="heartbeat"]')!
  expect(event.querySelector('.log-turn__event-reading')?.textContent).toBe('请校对原文。')
  expect(event.querySelector('.conversation-protocol__original')).toBeNull()
  await click(event, '[aria-label="查看 AMUX 协议"]')
  expect(event.querySelector('.conversation-detail-popover pre')?.textContent).toBe(wire)
  await draw({ ...captured, authorHuman: true, declaredTrigger: 'heartbeat' })
  expect(host.querySelector('[data-conversation-event-kind]')).toBeNull()
  await draw({ ...captured, content: wire })
  expect(host.querySelector('[data-conversation-event-kind]')).toBeNull()
})
