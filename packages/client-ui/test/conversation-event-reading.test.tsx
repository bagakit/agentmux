// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionHistoryPage, AgentTimelineItem } from '@agentmux/core'
import { composeAgentPrompt, composeOutboundMessage, formatAmuxTriggerNote } from '@agentmux/core/agent-outbound-message'
import { projectConversationReading } from '../src/lib/conversation-records.js'
import { ConversationView } from '../src/components/ConversationView.js'
import { ConversationMessage } from '../src/components/ConversationMessage.js'
import { ClientUiProvider, type ClientUiPlatform } from '../src/platform.js'
import { createSpeakerResolver, speakerOfExternalAuthor } from '../src/lib/conversation-speaker.js'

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

it('shows the exact native receipt across page boundaries and withdraws it on ambiguity', async () => {
  const key = { kind: 'prompt' as const, agentSessionId: sid, expectedRun: { runId: 'original-run' }, submissionId: 'original' }
  const item: AgentTimelineItem = { ...captured, inputRef: key, authorHuman: true,
    inputOrigin: { queueId: 'original', incarnation: 'original', sequence: 1 },
    inputSubmission: { status: 'terminal-confirmed', observation: 'closed' } }
  const timeline = { agentSessionId: sid, sourceHostId: 'original-host', revision: 1, items: [item] }
  const source = { providerId: 'original-provider', nativeSessionId: 'original-native' }
  const page = { agentSessionId: sid, sourceHostId: timeline.sourceHostId, source, nextCursor: null, items: [] }
  const show = async (ids: string[]) => {
    const witnesses = ids.map(id => ({ textMessage: true as const, messageId: 'original-message', key,
      record: { hostId: timeline.sourceHostId, agentSessionId: sid, source: { kind: 'native' as const, ...source, recordId: id } },
      recordRevision: 'original-revision', semanticItemId: id }))
    const projection = projectConversationReading({ agentSessionId: sid, timeline, historyPage: page, inputAdoption: { witnesses } })
    await act(async () => root.render(<ClientUiProvider platform={platform}><ConversationView sessionId={sid}
      page={page} timeline={timeline} records={projection.records} originalRecords={projection.originalRecords} /></ClientUiProvider>))
    expect(host.textContent).toContain(captured.content)
    expect(host.querySelectorAll('.conversation-receipt-mark')).toHaveLength(1)
    return host.querySelector('.conversation-receipt-mark [data-semantic-icon]')?.getAttribute('data-semantic-icon')
  }
  expect(await show([])).toBe('conversation.delivery-unconfirmed')
  expect(await show(['original'])).toBe('conversation.delivery-admitted')
  expect(await show(['original', 'second'])).toBe('conversation.delivery-unconfirmed')
})

it('renders a confirmed continuation on one event line and preserves the original protocol', async () => {
  const content = '<amux:continue />'
  await draw({ ...captured, content, declaredTrigger: 'continuation' })
  const row = host.querySelector<HTMLElement>('[data-conversation-event-kind="continuation"]')!
  expect(row.querySelector('.log-turn__event-title')?.textContent).toBe('恢复后继续')
  expect(row.querySelector('.log-turn__event-time .log-turn__time')).not.toBeNull()
  for (const selector of ['.log-turn__event-reading', '.log-turn__who', '.log-turn__system-toggle']) expect(row.querySelector(selector)).toBeNull()
  expect(row.textContent).not.toContain(content)
  await click(row, '[aria-label="查看 AMUX 协议"]')
  expect(row.querySelector('.conversation-detail-popover pre')?.textContent).toBe(content)

  for (const authorHuman of [true, undefined]) {
    await draw({ ...captured, content, ...(authorHuman ? { authorHuman } : {}) })
    expect(host.querySelector('[data-conversation-event-kind="continuation"]')).toBeNull()
    expect(host.querySelector('.log-turn__body')?.textContent).toBe(content)
  }
})
it.each(['heartbeat', 'calendar', 'automation'] as const)('puts short %s events in the reading line without an original-body toggle', async kind => {
  await draw({ ...captured, declaredTrigger: kind })
  const row = host.querySelector<HTMLElement>('[data-conversation-event-kind]')!
  expect(row.dataset.conversationEventKind).toBe(kind)
  expect(row.querySelector('.log-turn__event-reading .log-turn__body')?.textContent).toBe(captured.content)
  expect(row.querySelector('.log-turn__head')?.nextElementSibling).toBe(row.querySelector('.log-turn__event-reading'))
  expect(row.querySelector('.log-turn__system-toggle')).toBeNull()
  expect(row.querySelector('.log-turn__event-title')?.textContent).toBe({ heartbeat: 'Mote 心跳', calendar: '日历安排', automation: '自动化' }[kind])
  expect(row.querySelector(`.log-turn__event-icon [data-semantic-icon="${kind === 'automation' ? 'object.automation' : 'object.schedule'}"]`)).not.toBeNull()
})
it('renders the recorded system author and an explicit heartbeat as the same schedule event', async () => {
  const body = '请检查待办事项。'
  const content = composeAgentPrompt(body, formatAmuxTriggerNote('heartbeat', '原调度说明。')).text
  await act(async () => root.render(<ClientUiProvider platform={platform}><ConversationMessage active
    speaker={{ role: 'system', id: 'agentmux' }} declaredTrigger="heartbeat" content={content} /></ClientUiProvider>))
  const row = host.querySelector<HTMLElement>('[data-conversation-event-kind="heartbeat"]')!
  expect(row.querySelector('.log-turn__event-reading')?.textContent).toBe(body)
  expect(row.textContent).not.toContain('<amux>')
  await click(row, '[aria-label="查看 AMUX 协议"]')
  expect(row.querySelector('.conversation-detail-popover pre')?.textContent).toBe(content)
})
it('shows the readable summary of a system note and keeps its raw frame in the disclosure', async () => {
  const note = '继续核对原交付。'
  const content = composeOutboundMessage({ amux: note })
  await act(async () => root.render(<ClientUiProvider platform={platform}><ConversationMessage active
    speaker={{ role: 'system', id: 'agentmux' }} content={content} /></ClientUiProvider>))
  const row = host.querySelector<HTMLElement>('[data-conversation-event-kind="system"]')!
  expect(row.querySelector('.log-turn__system-summary')?.textContent).toBe(note)
  expect(row.textContent).not.toContain('<amux>')
  await click(row, '.log-turn__system-toggle')
  expect(row.querySelector('.log-turn__event-reading')?.textContent).toContain(note)
})
it('labels the original connector group or private chat without guessing a different room', async () => {
  const application = { domain: 'chat.example', appId: 'original-app' }
  const speaker = speakerOfExternalAuthor({ kind: 'external', connectionId: 'connection',
    actor: { application, userId: 'person', idType: 'user-id' }, externalConversationId: 'room', externalMessageId: 'original',
    bindingId: 'binding', bindingRevision: 1, grantId: 'grant', grantRevision: 1 })
  const draw = async (describeSpeaker: ReturnType<typeof createSpeakerResolver>) => {
    await act(async () => root.render(<ClientUiProvider platform={platform}><ConversationMessage active
      speaker={speaker} content="请核对。" describeSpeaker={describeSpeaker} /></ClientUiProvider>))
    return host.querySelector('.conversation-channel-origin')!
  }
  const exact = { application, externalConversationId: 'room' }
  let origin = await draw(createSpeakerResolver({ originalChannel: { ...exact, kind: 'group', name: '设计评审群' } }))
  expect(origin.textContent).toBe('设计评审群')
  expect(origin.querySelector('[role=img]')?.getAttribute('aria-label')).toBe('chat.example')
  origin = await draw(createSpeakerResolver({ originalChannel: { ...exact, kind: 'private' } }))
  expect(origin.textContent).toBe('私聊')
  origin = await draw(createSpeakerResolver({ originalChannel: { ...exact, externalConversationId: 'other-room', kind: 'private' } }))
  expect(origin.textContent).toBe('')
})
it('reads an adopted native heartbeat as a Schedule event with a single title and complete wire Copy', async () => {
  const note = '原调度说明。', body = '请检查还未跟进的事项。'
  const wire = composeAgentPrompt(body, formatAmuxTriggerNote('heartbeat', note)).text
  const source = { providerId: 'codex', nativeSessionId: 'native-reader' }
  await draw(undefined, { agentSessionId: sid, sourceHostId: 'original-host', source, nextCursor: null, items: [{ id: 'native-heartbeat',
    kind: 'user-message', turnId: 'original-turn', contentParts: [{ kind: 'text', text: wire }], conversation: {
      nativeInput: { source, semanticItemId: 'native-heartbeat', turnId: 'original-turn', clientCorrelation: 'original-correlation' },
      adoptedInput: { key: { kind: 'prompt', agentSessionId: sid, expectedRun: { runId: 'original-run' }, submissionId: 'scheduled-input' }, trigger: 'heartbeat' }
    } }] })
  const row = host.querySelector<HTMLElement>('[data-conversation-event-kind="heartbeat"]')!
  expect(row).not.toBeNull()
  expect(row.querySelector('.log-turn__event-reading')?.textContent).toBe(body)
  expect(row.querySelector('.log-turn__event-title')?.textContent).toBe('Mote 心跳')
  expect(row.querySelector('.conversation-protocol__original')).toBeNull()
  expect(row.querySelector('.log-turn__head > .log-turn__event-actions [aria-label="Copy message"]')).toBeNull()
  await click(row, '[aria-label="Message details"]')
  await click(row, '[aria-label="Copy message"]')
  expect(copy).toHaveBeenCalledWith(wire, expect.any(Function))
  await click(row, '[aria-label="关闭消息信息"]')
  await click(row, '[aria-label="查看 AMUX 协议"]')
  expect(row.querySelector('.conversation-detail-popover pre')?.textContent).toBe(wire)
})
it('keeps the accepted receipt with the long heartbeat time and the protocol beside it', async () => {
  const body = 'Review outstanding commitments, take one useful authorized action, and verify the result.'
  const wire = composeAgentPrompt(body, formatAmuxTriggerNote('heartbeat', 'Original Schedule guidance')).text
  const source = { providerId: 'codex', nativeSessionId: 'native-reader' }
  const key = { kind: 'prompt' as const, agentSessionId: sid, expectedRun: { runId: 'original-run' }, submissionId: 'schedule' }
  const original = { id: 'adopted-heartbeat', kind: 'user-message' as const, startedAt: 2, turnId: 'original-turn',
    contentParts: [{ kind: 'text' as const, text: wire }], conversation: {
      nativeInput: { source, semanticItemId: 'adopted-heartbeat', turnId: 'original-turn', clientCorrelation: 'amux-input-v1.original-correlation' },
      adoptedInput: { key, trigger: 'heartbeat' as const }
    } }
  await draw({ ...captured, content: body, inputRef: key, declaredTrigger: 'heartbeat' },
    { agentSessionId: sid, sourceHostId: 'original-host', source, nextCursor: null, items: [original] })
  const row = host.querySelector<HTMLElement>('[data-conversation-event-kind="heartbeat"]')!
  expect(host.querySelectorAll('[data-conversation-event-kind="heartbeat"]')).toHaveLength(1)
  expect(row.querySelector('.log-turn__event-reading')?.textContent).toBe(body)
  const time = row.querySelector('.log-turn__head > .log-turn__event-time')!
  expect(time.querySelector('.log-turn__time')).not.toBeNull()
  expect(time.querySelector('.conversation-receipt-mark [data-semantic-icon="conversation.delivery-admitted"]')).not.toBeNull()
  expect(row.querySelectorAll('.conversation-receipt-mark')).toHaveLength(1)
  expect(row.querySelector('.log-turn__event-actions [aria-label="查看 AMUX 协议"]')).not.toBeNull()
  await click(time, '.conversation-receipt-mark')
  expect(time.querySelector('[role=dialog]')?.textContent).toContain('Agent 已接收')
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
  await click(row, '[aria-label="Message details"]')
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
