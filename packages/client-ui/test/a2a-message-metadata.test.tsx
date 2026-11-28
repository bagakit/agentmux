// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DurableAgentMuxMessage } from '@agentmux/core'
import { renderAgentMuxMessageReferences } from '@agentmux/core/agent-message-render'
import { ClientUiProvider, type ClientUiPlatform } from '../src/platform.js'
import { ConversationMessage } from '../src/components/ConversationMessage.js'
import { ConversationA2ATiming, ConversationA2ADetails, ConversationA2ASendTime } from '../src/components/ConversationA2AMetadata.js'

const sentAt = 1
const confirmedAt = sentAt + 25 * 60_000 + 29_000
const clockText = (at: number) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(at)
const datedClockText = (at: number) => new Date(at).toLocaleDateString('zh-CN') + ' ' + clockText(at)
const scope = { hostId: 'original-host', agentSessionId: 'recipient' }
const wire = renderAgentMuxMessageReferences([{ senderSessionId: 'sender', messageId: 'original-mid' }])
function original(): Omit<DurableAgentMuxMessage, 'notification' | 'envelope'> & { envelope: DurableAgentMuxMessage['envelope']; notification?: DurableAgentMuxMessage['notification'] } {
  return { sequence: 1, delivery: { state: 'queued', at: sentAt }, deliveryMode: 'reference', execution: 'default',
    notification: { state: 'submitted', notificationId: 'notice-one', mode: 'idle', preparedAt: confirmedAt - 200, resultRecordedAt: confirmedAt },
    envelope: { schema: 'agentmux.a2a.v1', messageId: 'original-mid', operationId: 'original-operation', createdAt: sentAt,
      sender: { kind: 'agent-session', agentSessionId: 'sender' }, recipient: { kind: 'agent-session', agentSessionId: 'recipient' },
      senderSessionId: 'sender', senderRunId: 'sender-run', recipientSessionId: 'recipient', recipientRunId: 'recipient-run',
      threadId: 'thread', correlationId: 'correlation', replyTo: null, workspaceId: null, body: '**完整原文**\n\n保留原工作面。' } }
}
const read = vi.fn<NonNullable<ClientUiPlatform['readA2AMessage']>>()
const copy = vi.fn(async () => true)
const platform: ClientUiPlatform = { copyText: copy, readA2AMessage: read, overlayContainer: () => document.body,
  bindComposerFocus: () => () => {}, renderMessageAvatar: () => null, renderProjectIcon: () => null,
  renderProjectLabel: () => null, renderIcon: () => null }
let host: HTMLDivElement, root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); read.mockReset(); copy.mockClear(); read.mockResolvedValue(original())
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() })
async function render(node: ReactNode) { await act(async () => root.render(<ClientUiProvider platform={platform}>{node}</ClientUiProvider>)) }
function notice(id = 'notice-one', timeFormatter?: (at: number) => string) {
  return <ConversationMessage speaker={{ role: 'system', id: 'agentmux' }} messageId="captured-notice" a2aNotificationId={id}
    itemRef={{ ...scope, source: { kind: 'captured', recordId: 'captured-notice' } }} content={wire} createdAt={confirmedAt + 5000} {...(timeFormatter ? { timeFormatter } : {})} />
}
async function click(selector: string) {
  const button = host.querySelector<HTMLElement>(selector); expect(button).not.toBeNull()
  await act(async () => button!.click())
}

it('reads the exact notice through the original card and separates sending from notification confirmation', async () => {
  await render(notice())
  expect(read).toHaveBeenCalledExactlyOnceWith(scope, 'original-mid', 'notice-one')
  const card = host.querySelector('[data-a2a-original-message-id="original-mid"]')!
  expect(card).not.toBeNull()
  const timing = card.querySelector('.conversation-a2a-letter__mark')!
  expect(timing.querySelector('summary')!.getAttribute('aria-label')).toContain('通知确认')
  expect(timing.querySelector('summary')!.textContent).toBe('')
  expect(timing.querySelector('[data-semantic-icon="conversation.delivery-admitted"]')).not.toBeNull()
  expect(card.querySelector('.conversation-a2a-sent')?.textContent).toBe(clockText(sentAt).slice(0, 5))
  expect([...card.querySelectorAll('time')].map(t => t.dateTime)).toEqual([new Date(sentAt).toISOString()])
  expect(timing.textContent).not.toContain('空闲后通知')
  await click('.conversation-a2a-notice__details > summary')
  const facts = timing.querySelector('.conversation-a2a-receipt-facts')!
  expect(facts.textContent).toContain('处理时间未记录')
  expect(facts.textContent).toContain('通知确认' + clockText(confirmedAt) + '空闲后通知')
  expect([...facts.querySelectorAll('time')].map(t => t.dateTime)).toEqual([new Date(sentAt).toISOString(), new Date(confirmedAt).toISOString()])
  expect(card.querySelector('.log-turn__sender-id')?.textContent).toContain('sender')
  expect(card.querySelector('.log-turn__body')?.textContent).toContain('完整原文')
  expect(card.querySelector('.conversation-a2a-metadata')).toBeNull()
  await click('[data-a2a-original-message-id] [aria-label="Copy message"]')
  expect(copy).toHaveBeenLastCalledWith(original().envelope.body, expect.any(Function))
  await click('[data-a2a-original-message-id] .conversation-input-details__toggle')
  expect(card.querySelector('.conversation-a2a-metadata')?.textContent).toContain('原消息创建时间')
  expect(card.querySelector('.conversation-a2a-metadata')?.textContent).toContain('默认发送')
  expect(card.querySelector('.conversation-a2a-metadata')?.textContent).not.toContain('发送至确认间隔')
  expect(read).toHaveBeenCalledTimes(1)
})

it('does not borrow later manual notification metadata for an older card', async () => {
  const newer = original(); newer.notification = { ...newer.notification!, notificationId: 'notice-two', mode: 'steer' }
  read.mockResolvedValue(newer)
  await render(notice())
  expect(host.querySelector('.conversation-a2a-letter__mark > details > summary')?.getAttribute('aria-label')).toContain('通知信息未关联')
  expect(host.querySelector('[aria-label="核对通知状态"]')).not.toBeNull()
  expect(host.querySelector('.log-turn__body')?.textContent).toContain('完整原文')
  await render(notice('notice-two'))
  expect(read.mock.calls).toEqual([[scope, 'original-mid', 'notice-one'], [scope, 'original-mid', 'notice-two']])
  await click('.conversation-a2a-notice__details > summary')
  expect(host.querySelector('.conversation-a2a-receipt-facts')?.textContent).toContain('立即通知')
})

it('does not invent notification timestamps from captured time, message time or the current clock', async () => {
  const message = original(); message.notification = { ...message.notification!, preparedAt: null, resultRecordedAt: null }
  read.mockResolvedValue(message)
  await render(notice())
  const timing = host.querySelector('.conversation-a2a-letter__mark')!
  expect(timing.querySelector('summary')!.getAttribute('aria-label')).toContain('通知时间未记录')
  expect(timing.querySelector('summary')!.textContent).toBe('时间未记录')
  expect(timing.querySelectorAll('time')).toHaveLength(0)
  await click('.conversation-a2a-notice__details > summary')
  expect([...timing.querySelectorAll('time')].map(t => t.dateTime)).toEqual([new Date(sentAt).toISOString()])
  await click('[data-a2a-original-message-id] .conversation-input-details__toggle')
  expect(host.querySelector('.conversation-a2a-metadata')?.textContent).not.toContain('发送至确认间隔')
})

it.each([['pending', '等待通知'], ['unconfirmed', '通知待核实'], ['not-applied', '本次未通知']] as const)(
  'keeps %s separate from confirmed delivery even when a result timestamp exists', async (state, label) => {
    const message = original(); message.notification = { ...message.notification!, state }
    await render(<ConversationA2ATiming message={message} notificationId="notice-one" />)
    expect(host.querySelector('summary')?.getAttribute('aria-label')).toContain(label)
    expect(host.querySelector('summary')?.textContent).toBe(state === 'pending' ? '' : state === 'not-applied' ? '未通知' : '通知待核实')
    await click('.conversation-a2a-member-receipt > summary')
    expect(host.querySelector('.conversation-a2a-receipt-facts')?.textContent).toContain('处理时间未记录')
    expect(host.querySelector('.conversation-a2a-receipt-facts')?.textContent).not.toContain('通知确认')
  })

it('shows missing association without hiding the original and does not assert reading or acceptance', async () => {
  const message = original(); message.notification = { state: 'unassociated', notificationId: 'notice-one', reason: 'notification-not-associated' }
  await render(<><ConversationA2ATiming message={message} notificationId="notice-one" />
    <ConversationA2ADetails message={message} notificationId="notice-one" hostId={scope.hostId} /></>)
  expect(host.querySelector('.conversation-a2a-timing summary')?.getAttribute('aria-label')).toContain('通知信息未关联')
  expect(host.querySelector('.conversation-a2a-timing summary')?.textContent).toBe('关联待核对')
  expect(host.querySelector('.conversation-a2a-metadata')?.textContent).toContain('不代表 Agent 已阅读、接单或完成')
  expect(host.querySelector('.conversation-a2a-metadata')?.textContent).not.toContain('发送至确认间隔')
})

it('keeps original send intent when a person explicitly notifies later', async () => {
  const message = original(); message.notification = { ...message.notification!, mode: 'steer' }
  await render(<ConversationA2ADetails message={message} notificationId="notice-one" hostId={scope.hostId} />)
  expect(host.textContent).toContain('默认发送 · 入箱后引用通知')
  expect(host.textContent).toContain('立即通知')
  expect(host.textContent).not.toContain('立即执行请求')
})

it('includes dates across days and does not turn reversed clocks into zero wait', async () => {
  const message = original(); message.notification = { ...message.notification!, resultRecordedAt: sentAt + 86400000 }
  await render(<><ConversationA2ASendTime message={message} notificationId="notice-one" /><ConversationA2ATiming message={message} notificationId="notice-one" /></>)
  expect(host.querySelector('.conversation-a2a-sent')?.textContent).toBe(datedClockText(sentAt).slice(0, -3))
  await click('.conversation-a2a-member-receipt > summary')
  expect(host.textContent).toContain(datedClockText(sentAt))
  expect(host.textContent).toContain(datedClockText(sentAt + 86400000))
  message.notification = { ...message.notification!, resultRecordedAt: sentAt - 1 }
  await render(<ConversationA2ADetails message={message} notificationId="notice-one" hostId={scope.hostId} />)
  expect(host.textContent).not.toContain('发送至确认间隔')
})


it('keeps the original body readable when a recorded timestamp is outside the Date display range', async () => {
  const message = original(); message.envelope = { ...message.envelope, createdAt: 1e20 }
  read.mockResolvedValue(message)
  await render(notice())
  expect(host.querySelector('.conversation-a2a-sent')?.textContent).toContain('时间值无法显示')
  expect(host.querySelector('.log-turn__body')?.textContent).toContain('完整原文')
  await click('[data-a2a-original-message-id] .conversation-input-details__toggle')
  expect(host.querySelector('.conversation-a2a-metadata')?.textContent).toContain('100000000000000000000')
})

it('rechecks a late notification result without clearing the original body or replaying input', async () => {
  const pending = original(); pending.notification = { ...pending.notification!, state: 'pending', resultRecordedAt: null }
  let finish!: (message: DurableAgentMuxMessage) => void
  read.mockResolvedValueOnce(pending).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await render(notice())
  const body = host.querySelector('[data-a2a-original-message-id] .log-turn__body')!
  expect(body).not.toBeNull(); expect(host.querySelector('.conversation-receipt-mark')?.getAttribute('aria-label')).toContain('等待通知')
  await click('[aria-label="核对通知状态"]')
  expect(host.textContent).toContain('正在核对')
  expect(host.querySelector('[data-a2a-original-message-id] .log-turn__body')).toBe(body)
  await click('[data-a2a-original-message-id] [aria-label="Copy message"]')
  expect(copy).toHaveBeenLastCalledWith(pending.envelope.body, expect.any(Function))
  await act(async () => finish(original()))
  expect(host.querySelector('[data-a2a-original-message-id] .log-turn__body')).toBe(body)
  expect(host.querySelector('.conversation-a2a-letter__mark > details > summary')?.getAttribute('aria-label')).toContain('通知确认')
  await click('.conversation-a2a-notice__details > summary')
  expect(host.querySelector('.conversation-a2a-receipt-facts')?.textContent).toContain('通知确认' + clockText(confirmedAt))
  expect(host.querySelector('[aria-label="核对通知状态"]')).toBeNull()
  expect(read.mock.calls).toEqual([[scope, 'original-mid', 'notice-one'], [scope, 'original-mid', 'notice-one']])
})

it('retains verified content and a retry after notification recheck fails', async () => {
  const message = original(); message.notification = { ...message.notification!, state: 'unconfirmed' }
  read.mockResolvedValueOnce(message).mockRejectedValueOnce(new Error('Owner unavailable')).mockResolvedValueOnce(original())
  await render(notice())
  const body = host.querySelector('[data-a2a-original-message-id] .log-turn__body')!
  expect(body).not.toBeNull()
  await click('[aria-label="核对通知状态"]')
  expect(host.querySelector('[data-a2a-original-message-id] .log-turn__body')).toBe(body)
  expect(host.querySelector('.conversation-a2a-timing__issue')?.textContent).toContain('Owner unavailable')
  await click('[aria-label="核对通知状态"]')
  expect(host.querySelector('[data-a2a-original-message-id] .log-turn__body')).toBe(body)
  expect(host.querySelector('.conversation-a2a-timing__issue')).toBeNull()
  expect(host.querySelector('.conversation-a2a-letter__mark > details > summary')?.getAttribute('aria-label')).toContain('通知确认')
  await click('.conversation-a2a-notice__details > summary')
  expect(host.querySelector('.conversation-a2a-receipt-facts')?.textContent).toContain('通知确认' + clockText(confirmedAt))
  expect(read).toHaveBeenCalledTimes(3)
})

it.each([
  ['delivered', '原信触达', true],
  ['accepted', '已接单', false],
  ['replied', '已回复', false],
  ['failed', '投递失败', true],
  ['timed-out', '投递超时', true],
  ['cancelled', '投递已取消', true]
] as const)('separates the exact %s receipt from submission and leaves missing start times unknown', async (state, label, unknown) => {
  const message = { ...original(), delivery: { state, at: confirmedAt + 45_000 } }
  read.mockResolvedValue(message)
  await render(notice())
  const timing = host.querySelector('.conversation-a2a-letter__mark')!
  const mark = timing.querySelector('summary.conversation-receipt-mark')!
  expect(mark.getAttribute('aria-label')).toBe(state === 'accepted' || state === 'replied' ? label : label + ' · 通知确认')
  const failure = state === 'failed' || state === 'timed-out'
  expect(mark.textContent).toBe(failure ? label : state === 'cancelled' ? '已取消' : '')
  expect(mark.hasAttribute('data-failed')).toBe(failure)
  expect(mark.querySelector('svg')?.getAttribute('data-semantic-icon')).toBe(failure ? 'status.failed' : state === 'cancelled' ? 'status.info' : 'conversation.delivery-admitted')
  expect(host.querySelectorAll('time')).toHaveLength(1)
  expect(timing.textContent).not.toContain(clockText(confirmedAt))
  await click('.conversation-a2a-notice__details > summary')
  const facts = timing.querySelector('.conversation-a2a-receipt-facts')!
  expect(facts.textContent).toContain(label + clockText(message.delivery.at))
  expect(facts.textContent).toContain('通知确认' + clockText(confirmedAt))
  expect(facts.textContent?.includes('处理时间未记录')).toBe(unknown)
  expect(facts.textContent).not.toContain('开始处理')
})

it('shares one qualified notification across four originals and retries only the unread member', async () => {
  const mids = ['original-mid', 'second-mid', 'third-mid', 'fourth-mid']
  read.mockRejectedValueOnce(new Error('Host unavailable'))
  read.mockImplementation(async (_scope, messageId) => {
    const message = original()
    return { ...message, envelope: { ...message.envelope, messageId } }
  })
  const content = renderAgentMuxMessageReferences(mids.map(messageId => ({ senderSessionId: 'sender', messageId })))
  await render(<ConversationMessage speaker={{ role: 'system', id: 'agentmux' }} messageId="notice-record" a2aNotificationId="notice-one"
    itemRef={{ ...scope, source: { kind: 'captured', recordId: 'captured-notice' } }} content={content} />)
  const shared = () => host.querySelector('.conversation-a2a-batch__head summary.conversation-receipt-mark')
  expect(shared()?.getAttribute('aria-label')).toBe('本批通知确认')
  expect(shared()?.textContent).toBe('')
  const retained = host.querySelector('[data-a2a-original-message-id="second-mid"] .log-turn__body')!
  expect(retained).not.toBeNull()
  await click('.conversation-a2a-originals__pending button')
  expect(host.querySelector('[data-a2a-original-message-id="second-mid"] .log-turn__body')).toBe(retained)
  expect(host.querySelectorAll('.conversation-a2a-batch__head summary.conversation-receipt-mark')).toHaveLength(1)
  expect(host.querySelectorAll('.conversation-a2a-sent')).toHaveLength(4)
  for (const original of host.querySelectorAll('[data-a2a-original-message-id]')) {
    const heading = original.querySelector('.log-turn__head[data-speech-heading]')
    expect(heading?.querySelector('.conversation-person .log-turn__who')).toBeTruthy()
    expect(heading?.querySelector('.conversation-a2a-sent time')).toBeTruthy()
    expect(heading?.querySelector('.conversation-input-details__toggle')).toBeTruthy()
  }
  expect(host.querySelectorAll('[data-a2a-original-message-id] .conversation-receipt-mark')).toHaveLength(0)
  expect(host.querySelectorAll('.conversation-a2a-originals .conversation-receipt-mark')).toHaveLength(1)
  expect(read.mock.calls.map(call => call[1])).toEqual([...mids, 'original-mid'])
  await click('.conversation-a2a-batch__head .conversation-a2a-notice__details > summary')
  expect(host.querySelector('[role="dialog"][aria-label="本批通知确认"]')).toBeTruthy()
  expect(host.querySelector('.conversation-a2a-batch__head .conversation-a2a-receipt-facts')?.textContent).toContain('通知确认' + clockText(confirmedAt))
  expect(host.querySelector('[aria-label="Copy notification protocol"]')).not.toBeNull()
  await click('[data-a2a-original-message-id="original-mid"] [aria-label="Message details"]')
  const info = host.querySelector('[data-a2a-original-message-id="original-mid"] .conversation-a2a-metadata')!
  expect(info.textContent).toContain('原消息创建时间')
  expect(info.textContent).toContain('通知确认')
  expect(info.textContent).toContain('原信投递已入队')
  expect(info.textContent).toContain('original-mid')
  expect(info.querySelector('[aria-label="核对原信回执"]')).not.toBeNull()
})

it('uses one confirmation for a batch with accepted originals and leaves each original receipt in its info', async () => {
  const mids = ['original-mid', 'second-mid', 'third-mid']
  read.mockImplementation(async (_scope, messageId) => {
    const message = original()
    return { ...message, envelope: { ...message.envelope, messageId }, delivery: { state: 'accepted', at: confirmedAt + 100 } }
  })
  const content = renderAgentMuxMessageReferences(mids.map(messageId => ({ senderSessionId: 'sender', messageId })))
  await render(<ConversationMessage speaker={{ role: 'system', id: 'agentmux' }} messageId="notice-record" a2aNotificationId="notice-one"
    itemRef={{ ...scope, source: { kind: 'captured', recordId: 'captured-notice' } }} content={content} />)
  const marks = host.querySelectorAll('.conversation-a2a-originals .conversation-receipt-mark')
  expect(marks).toHaveLength(1)
  expect(marks[0]?.getAttribute('aria-label')).toBe('本批通知确认')
  await click('[data-a2a-original-message-id="second-mid"] [aria-label="Message details"]')
  const facts = host.querySelectorAll('[data-a2a-original-message-id="second-mid"] .conversation-a2a-metadata dt')
  const accepted = [...facts].find(label => label.textContent === '已接单')
  expect(accepted?.nextElementSibling?.textContent).toContain(clockText(confirmedAt + 100))
})

it('retains independent delivery and association facts in a mixed batch', async () => {
  const members = [
    ['queued', 'regular', ''], ['delivered', 'arrived', ''], ['accepted', 'accepted', ''],
    ['replied', 'replied', ''], ['failed', 'failed', '投递失败'], ['timed-out', 'expired', '投递超时'],
    ['cancelled', 'cancelled', '投递已取消'], ['queued', 'gap', '已入队 · 本封通知关联未确认'],
    ['accepted', 'wrong-notice', '已接单 · 本封通知关联未确认']
  ] as const
  const refs = members.map(([state, messageId]) => {
    const message = original()
    message.envelope = { ...message.envelope, messageId }
    message.delivery = { state, at: confirmedAt + 100 }
    if (messageId === 'gap') message.notification = { state: 'unassociated', notificationId: 'notice-one' }
    if (messageId === 'wrong-notice') message.notification = { ...message.notification!, notificationId: 'another-notice' }
    read.mockResolvedValueOnce(message)
    return { senderSessionId: 'sender', messageId }
  })
  await render(<ConversationMessage speaker={{ role: 'system', id: 'agentmux' }} messageId="notice-record" a2aNotificationId="notice-one"
    itemRef={{ ...scope, source: { kind: 'captured', recordId: 'captured-notice' } }} content={renderAgentMuxMessageReferences(refs)} />)
  expect(host.querySelector('.conversation-a2a-batch__head summary')?.getAttribute('aria-label')).toBe('本批通知确认')
  for (const [, messageId, label] of members) {
    const card = host.querySelector(`[data-a2a-original-message-id="${messageId}"]`)!
    expect(card.querySelector('.conversation-a2a-sent')).not.toBeNull()
    expect(card.querySelector('.conversation-receipt-mark')?.getAttribute('aria-label') ?? '').toBe(label)
  }
  await click('[data-a2a-original-message-id="failed"] .conversation-receipt-mark')
  const failure = host.querySelector('[data-a2a-original-message-id="failed"] .conversation-a2a-receipt-facts')!
  expect(failure.textContent).toContain('投递失败' + clockText(confirmedAt + 100))
  expect(failure.textContent).not.toContain('通知确认')
  await click('[data-a2a-original-message-id="gap"] .conversation-receipt-mark')
  expect(host.querySelector('[data-a2a-original-message-id="gap"] .conversation-a2a-receipt-facts')?.textContent).toContain('通知关联待核对')
})

it('keeps opened source evidence mounted while the first original finishes reading', async () => {
  let finish!: (message: DurableAgentMuxMessage) => void
  read.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await render(notice())
  const disclosed = host.querySelector<HTMLDetailsElement>('.conversation-a2a-notice__details')!
  await click('.conversation-a2a-notice__details summary')
  expect(disclosed.open).toBe(true)
  await act(async () => finish(original()))
  expect(host.querySelector('.conversation-a2a-notice__details')).toBe(disclosed)
  expect(disclosed.open).toBe(true)
  expect(disclosed.querySelector('[aria-label="Copy notification protocol"]')).not.toBeNull()
})

it('rechecks the exact original after notification submission and shows a later processing receipt', async () => {
  read.mockResolvedValueOnce(original()).mockResolvedValueOnce({ ...original(), delivery: { state: 'replied', at: confirmedAt + 85_000 } })
  await render(notice())
  const body = host.querySelector('[data-a2a-original-message-id] .log-turn__body')
  await click('[data-a2a-original-message-id] .conversation-input-details__toggle')
  await click('[aria-label="核对原信回执"]')
  expect(host.querySelector('.conversation-a2a-letter__mark > details > summary')!.getAttribute('aria-label')).toContain('已回复')
  await click('.conversation-a2a-notice__details > summary')
  expect(host.querySelector('.conversation-a2a-receipt-facts')!.textContent).toContain('已回复' + clockText(confirmedAt + 85_000))
  expect(host.querySelector('[data-a2a-original-message-id] .log-turn__body')).toBe(body)
  expect(read.mock.calls).toEqual([[scope, 'original-mid', 'notice-one'], [scope, 'original-mid', 'notice-one']])
})

it('uses the supplied original clock on the header and receipt without shortening its display', async () => {
  await render(notice('notice-one', at => '时刻 ' + at))
  expect(host.querySelector('.conversation-a2a-sent')?.textContent).toBe('时刻 ' + sentAt)
  await click('.conversation-a2a-notice__details > summary')
  expect(host.querySelector('.conversation-a2a-receipt-facts')?.textContent).toContain('通知确认时刻 ' + confirmedAt)
})

it('keeps a failed member receipt recheck beside its original without duplicating the shared notice', async () => {
  const first = original(), second = original()
  second.envelope = { ...second.envelope, messageId: 'another-mid' }
  read.mockResolvedValueOnce(first).mockResolvedValueOnce(second).mockRejectedValueOnce(new Error('Original unavailable')).mockResolvedValueOnce(first)
  const content = renderAgentMuxMessageReferences([first, second].map(message => ({ senderSessionId: 'sender', messageId: message.envelope.messageId })))
  await render(<ConversationMessage speaker={{ role: 'system', id: 'agentmux' }} messageId="notice-record" a2aNotificationId="notice-one"
    itemRef={{ ...scope, source: { kind: 'captured', recordId: 'captured-notice' } }} content={content} />)
  const row = '[data-a2a-original-message-id="original-mid"]'
  const body = host.querySelector(row + ' .log-turn__body')
  await click(row + ' .conversation-input-details__toggle')
  await click(row + ' [aria-label="核对原信回执"]')
  await click(row + ' .conversation-input-details__toggle')
  expect(host.querySelector(row + ' .conversation-a2a-timing [role="status"]')?.textContent).toContain('Original unavailable')
  expect(host.querySelector('.conversation-a2a-batch__head')?.textContent).not.toContain('Original unavailable')
  await click(row + ' .conversation-a2a-timing__refresh')
  expect(host.querySelector(row + ' .log-turn__body')).toBe(body)
  expect(host.querySelector(row + ' .conversation-a2a-timing [role="status"]')).toBeNull()
  expect(read.mock.calls.map(call => call[1])).toEqual(['original-mid', 'another-mid', 'original-mid', 'original-mid'])
})

it('shows the original acceptance while preserving an unconfirmed notification and its separate batch marker', async () => {
  const message = original()
  message.delivery = { state: 'accepted', at: confirmedAt + 1 }
  message.notification = { ...message.notification!, state: 'unconfirmed', reason: 'Original notice observation missing' }
  await render(<ConversationA2ATiming message={message} notificationId="notice-one" />)
  expect(host.querySelector('summary')?.getAttribute('aria-label')).toBe('已接单')
  expect(host.querySelector('summary')?.textContent).toBe('')
  await click('summary')
  expect(host.querySelector('.conversation-a2a-receipt-facts')?.textContent).toContain('通知待核实')
  expect(host.querySelector('.conversation-a2a-receipt-facts')?.textContent).toContain('Original notice observation missing')
  await render(<ConversationA2ATiming message={message} scope="batch" notificationId="notice-one" />)
  expect(host.querySelector('summary')?.getAttribute('aria-label')).toBe('本批通知待核实')
})
