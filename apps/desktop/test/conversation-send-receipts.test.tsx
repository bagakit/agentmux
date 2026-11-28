// @vitest-environment happy-dom
import { act } from 'react'
import { normalizeAgentTimelineItem } from '../../../packages/core/src/session-timeline.js'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionHistoryPage, AgentSessionHistoryResourceRequest, AgentTimelineItem } from '@agentmux/core'
import { fileUploadRevision } from '@agentmux/core/files'
import { renderHumanMessage } from '../../../packages/core/src/agent-message-render.js'
import { createNativeInputCorrelation } from '../../../packages/core/src/native-input-correlation.js'
import { fixturePath } from '../../../test/fixture-values.mjs'
import { ClientUiProvider, type ClientUiPlatform } from '@agentmux/client-ui/platform'
import { StaticConversationView as ConversationView, StaticActivityView as ActivityView } from './helpers/conversation-static-fixture'
import { conversationMessageSourceKey } from '@agentmux/client-ui/conversation-message-location'
import { iconShapes } from '@agentmux/client-ui/icons'
import { previewVisibility } from './helpers/preview-visibility'

const sid = 'receipt-session', hostId = 'receipt-host', nativeSource = { providerId: 'codex', nativeSessionId: 'receipt-native' }
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'
const original = 'The complete submitted message.\n\nKeep this original final paragraph.'
const target = { hostId, agentSessionId: sid, source: { kind: 'native' as const, ...nativeSource, recordId: 'native-input' } }
function submission(status: NonNullable<AgentTimelineItem['inputSubmission']>['status'] = 'waiting', linked = false): AgentTimelineItem {
  return normalizeAgentTimelineItem({ id: 'original-send', agentSessionId: sid, kind: 'user_message', source: 'user', status: 'complete', title: 'Submitted input',
    createdAt: 1000, updatedAt: 1000, content: original, publicContent: 'confirmed', authorHuman: true,
    inputRef: { kind: 'prompt', agentSessionId: sid, expectedRun: { runId: 'receipt-run' }, submissionId: 'original-send' },
    inputOrigin: { queueId: 'input-queue', incarnation: 'original', sequence: 1 },
    inputSubmission: { status, observation: status === 'waiting' ? 'owned' : 'closed' },
    ...(linked ? { conversation: { sameEvent: target } } : {}) })
}
const page = (text = original): AgentSessionHistoryPage => ({ agentSessionId: sid, sourceHostId: hostId, source: nativeSource,
  items: [{ id: target.source.recordId, kind: 'user-message', startedAt: 2000, contentParts: text ? [{ kind: 'text', text }] : [] }], nextCursor: null })
const base: ClientUiPlatform = { copyText: vi.fn(async () => true), overlayContainer: () => document.body, bindComposerFocus: () => () => {},
  renderMessageAvatar: () => null, renderProjectIcon: () => null, renderProjectLabel: () => null, renderIcon: () => null }
let element: HTMLDivElement, root: Root, visibility: ReturnType<typeof previewVisibility>
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  visibility = previewVisibility()
  element = document.createElement('div'); document.body.append(element); root = createRoot(element) })
afterEach(async () => { getSelection()?.removeAllRanges(); await act(async () => root.unmount()); element.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
async function draw(item = submission(), preference: Partial<ClientUiPlatform> = {}, options: { native?: AgentSessionHistoryPage; desktop?: boolean; active?: boolean; located?: string; images?: Pick<React.ComponentProps<typeof ConversationView>, 'readPastedImage' | 'readHistoryResource'> } = {}) {
  const timeline = { agentSessionId: sid, sourceHostId: hostId, revision: 1, items: [item] }
  await act(async () => root.render(<ClientUiProvider platform={{ ...base, ...preference }}>{options.desktop
    ? <ActivityView sessionId={sid} executionHostId={hostId} items={timeline.items} timelineSnapshot={timeline} {...(options.native ? { nativeHistoryPage: options.native } : {})} capability="complete-events" />
    : <ConversationView sessionId={sid} executionHostId={hostId} timeline={timeline} {...(options.native ? { page: options.native } : {})} {...options.images}
      {...(options.active === undefined ? {} : { active: options.active })} {...(options.located === undefined ? {} : { locatedMessageKey: options.located })} />}</ClientUiProvider>))
}
const receipt = () => element.querySelector<HTMLElement>('.conversation-send-receipt')!
const disclosure = () => receipt().querySelector<HTMLDetailsElement>(':scope > details')!
const linkedMark = () => receipt().querySelector<HTMLButtonElement>('.conversation-receipt-mark')!
const message = () => element.querySelector<HTMLElement>('.log-turn[data-send-receipt], .log-turn[data-message-id="captured:original-send"]')!
const receiptDetail = () => receipt().querySelector<HTMLButtonElement>('.conversation-receipt-panel__original')!

it('shows differing native content in the same original message receipt', async () => {
  const item = submission('unknown')
  const key = item.inputRef!, turnId = 'original-turn', different = 'Different text saved by the Provider'
  const native = page(different)
  Object.assign(native.items[0]!, { turnId, conversation: { inputContentDifference: key,
    nativeInput: { source: nativeSource, semanticItemId: target.source.recordId, turnId, clientCorrelation: createNativeInputCorrelation(key) } } })
  await draw(item, { conversationShowSendReceipts: false }, { native })
  expect(element.querySelectorAll('.log-turn')).toHaveLength(1)
  expect(message().textContent).toContain('The complete submitted message.')
  expect(element.textContent).not.toContain(different)
  expect(linkedMark().hidden).toBe(false)
  expect(linkedMark().textContent).toContain('内容有差异')
  expect(linkedMark().getAttribute('aria-label')).toContain('送达 Agent 未确认')
  await act(async () => linkedMark().click())
  await act(async () => receiptDetail().click())
  const panel = receipt().querySelector('[role="dialog"][aria-label="记录详情"]')!
  const summary = Array.from(panel.querySelectorAll('summary')).find(node => node.textContent === '原生记录与发送内容有差异')!
  expect(summary).toBeDefined()
  expect(panel.textContent).not.toContain(different)
  await act(async () => { summary.parentElement!.setAttribute('open', ''); summary.parentElement!.dispatchEvent(new Event('toggle')) })
  expect(panel.textContent).toContain(different)
  expect(panel.querySelector('.log-turn')).toBeNull()
})

it('keeps the admitted file references on the original bubble even with ordinary receipts hidden', async () => {
  const originalItem = submission('admitted')
  const key = originalItem.inputRef!, messageId = '9WpD6jPK3dHW'
  const path = fixturePath('.agentmux/pasted/selected.png'), token = '@' + path
  const content = `Before ${token} after`
  const bytes = Buffer.from(png, 'base64')
  const item = normalizeAgentTimelineItem({ ...originalItem,
    content, inputImages: [{ start: content.indexOf(token), end: content.indexOf(token) + token.length,
      bodyRevision: fileUploadRevision(new TextEncoder().encode(content)), upload: { hostId, agentSessionId: sid, expectedRun: key.expectedRun,
        name: 'selected.png', operationId: 'selected-image', mimeType: 'image/png', byteLength: bytes.length, revision: fileUploadRevision(bytes) } }],
    inputSubmission: { ...originalItem.inputSubmission, imageDelivery: 'file-references' } })
  const native = page(renderHumanMessage(messageId, 'Before [Image 1: "native-image-path"] after'))
  native.items[0]!.conversation = { adoptedInput: { key }, nativeInput: { source: nativeSource, semanticItemId: target.source.recordId, textMessage: true, messageId } }
  const readPastedImage = vi.fn(async () => ({ dataUrl: 'data:image/png;base64,' + png }))
  await draw(item, { conversationShowSendReceipts: false }, { native, images: { readPastedImage } })
  expect(element.querySelector('.log-turn__body')?.textContent).not.toContain('native-image-path')
  expect(element.querySelectorAll('.log-turn__body .md-conversation-image__thumb')).toHaveLength(1)
  expect(readPastedImage).toHaveBeenCalledExactlyOnceWith(path)
  const mark = linkedMark()
  expect(mark.hidden).toBe(false)
  expect(mark.textContent).toContain('文件引用')
  expect(mark.getAttribute('aria-label')).toContain('已按文件引用发送')
  expect(mark.hasAttribute('data-failed')).toBe(false)
  await act(async () => mark.click())
  expect(element.querySelector('[role="dialog"]')?.textContent).toContain('已按文件引用发送')
  expect(element.querySelectorAll('.log-turn')).toHaveLength(1)
})

it('keeps the exact unavailable image on its original bubble without a sending animation', async () => {
  const item = normalizeAgentTimelineItem({ ...submission('waiting', true),
    inputSubmission: { status: 'waiting', observation: 'owned', unavailableImage: 2 } })
  await draw(item)
  const mark = linkedMark()
  expect(mark.getAttribute('aria-label')).toContain('第 2 张图片无法发送')
  expect(mark.innerHTML).not.toContain('data-icon-animation')
  await act(async () => mark.click())
  expect(element.querySelector('[role="dialog"]')?.textContent).toContain('可从发送队列移回草稿后替换')
  expect(element.querySelectorAll('.log-turn')).toHaveLength(1)
})

it('renders the selected screenshot once from the exact resource in the new human message envelope', async () => {
  const reference = 'data:image/png;base64,' + png
  const token = '@' + fixturePath('.agentmux/pasted/selected.png')
  const content = `Before the screenshot\n\n${token}\n\nAfter the screenshot`
  const originalItem = submission('admitted', true)
  const key = originalItem.inputRef!
  const messageId = '9WpD6jPK3dHW', wire = renderHumanMessage(messageId, content.replace(token, '[Image 1]'))
  const bytes = Buffer.from(png, 'base64')
  const evidence = { mimeType: 'image/png', byteLength: bytes.length, revision: fileUploadRevision(bytes) } as const
  const item: AgentTimelineItem = { ...originalItem, content, inputImages: [{ start: content.indexOf(token), end: content.indexOf(token) + token.length,
    bodyRevision: fileUploadRevision(new TextEncoder().encode(content)), upload: { ...evidence, operationId: 'selected-screenshot', name: 'selected.png', hostId, agentSessionId: sid, expectedRun: key.expectedRun } }] }
  const native: AgentSessionHistoryPage = { ...page(), items: [{ ...page().items[0]!, contentParts: [{ kind: 'text', text: wire }, { kind: 'resource', resourceType: 'image', reference }],
    conversation: { adoptedInput: { key }, nativeInput: { source: nativeSource, semanticItemId: target.source.recordId, textMessage: true, messageId, images: [evidence] } } }] }
  const readPastedImage = vi.fn(async () => ({ dataUrl: reference }))
  const readHistoryResource = vi.fn(async (request: AgentSessionHistoryResourceRequest) => ({ ...request, reference: request.expectedReference,
    result: { status: 'read' as const, mimeType: evidence.mimeType, dataBase64: png, byteLength: evidence.byteLength, width: 1, height: 1 } }))
  await draw(item, {}, { native, images: { readPastedImage, readHistoryResource } })
  const body = element.querySelector('.log-turn__body')!
  expect(element.querySelectorAll('.log-turn')).toHaveLength(1)
  expect(body.textContent).toContain('Before the screenshot')
  expect(body.textContent).toContain('After the screenshot')
  expect(body.querySelectorAll('.md-conversation-image__thumb')).toHaveLength(1)
  expect(body.querySelector('.log-turn__resource--image')).toBeNull()
  expect(readPastedImage).not.toHaveBeenCalled()
  expect(readHistoryResource).toHaveBeenCalledTimes(1)
  expect(readHistoryResource).toHaveBeenCalledWith({ source: nativeSource, recordId: target.source.recordId, partIndex: 1, expectedReference: reference, representation: 'image' })
  const thumbnail = body.querySelector('.md-conversation-image__thumb')
  await draw(structuredClone(item), {}, { native: structuredClone(native), images: { readPastedImage, readHistoryResource } })
  expect(body.querySelector('.md-conversation-image__thumb')).toBe(thumbnail)
  expect(readHistoryResource).toHaveBeenCalledTimes(1)

  const newReference = 'native-image:original-attachment'
  const reread: AgentSessionHistoryPage = { ...native, items: native.items.map(record => ({
    ...record, contentParts: record.contentParts.map((part, index) => index === 1 && part.kind === 'resource' ? { ...part, reference: newReference } : part)
  })) }
  await draw(structuredClone(item), {}, { native: reread, images: { readPastedImage, readHistoryResource } })
  expect(readHistoryResource).toHaveBeenCalledTimes(2)
  expect(readHistoryResource).toHaveBeenLastCalledWith(expect.objectContaining({ expectedReference: newReference }))
})

it.each([false, true])('the same captured speech bubble follows its own receipt without moving the body or trigger (desktop=%s)', async desktop => {
  await draw(submission(), {}, { desktop })
  const card = message(), body = card.querySelector('.log-turn__body')!, mark = linkedMark()
  expect(card.hasAttribute('data-message-bubble')).toBe(true)
  expect(card.hasAttribute('data-send-receipt')).toBe(false)
  expect(card.closest('.message-disclosure')).toBeNull()
  expect(card.querySelector('.conversation-submission-summary')).toBeNull()
  expect(mark.closest('.conversation-submissions')?.parentElement).toBe(card)
  expect(mark.querySelector('[data-icon-animation="orbit"] [data-semantic-icon="conversation.delivery-sending"]')).not.toBeNull()
  expect(mark.getAttribute('aria-label')).toContain('发送中 · 等待 Agent 接收')
  expect(body.textContent).toContain('Keep this original final paragraph.')
  await act(async () => mark.click())
  const panel = receipt().querySelector<HTMLElement>('[role="dialog"][aria-label="投递状态"]')!
  expect(panel.textContent).toContain('等待 Agent 接收')
  for (const [status, label] of [['unknown', '送达 Agent 未确认'], ['not-applied', '未送达 Agent'], ['admitted', 'Agent 已接收']] as const) {
    await draw(submission(status), {}, { desktop })
    expect(message()).toBe(card); expect(card.querySelector('.log-turn__body')).toBe(body); expect(linkedMark()).toBe(mark)
    expect(mark.getAttribute('aria-label')).toContain(label); expect(panel.textContent).toContain(label)
    expect(mark.hasAttribute('data-unconfirmed')).toBe(status === 'unknown')
    expect(Boolean(mark.querySelector('[data-semantic-icon="conversation.delivery-unconfirmed"]'))).toBe(status === 'unknown')
    expect(mark.querySelector('[data-icon-animation]')).toBeNull()
    expect(mark.querySelector('[data-semantic-icon="conversation.delivery-admitted"]') !== null).toBe(status === 'admitted')
  }
  await act(async () => panel.querySelector<HTMLButtonElement>('.conversation-receipt-panel__original')!.click())
  expect(panel.getAttribute('aria-label')).toBe('记录详情')
  expect(panel.textContent).toContain('原始记录 JSON'); expect(panel.querySelector('.log-turn')).toBeNull()
  expect(panel.textContent).not.toContain('查看完整原提交')
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(document.activeElement).toBe(mark)
  await act(async () => card.querySelector<HTMLButtonElement>('[aria-label="Copy message"]')!.click())
  expect(base.copyText).toHaveBeenLastCalledWith(original, expect.any(Function))
  await act(async () => card.querySelector<HTMLButtonElement>('[aria-label="Message details"]')!.click())
  expect(card.textContent).toContain('original-send'); expect(card.textContent).toContain('admitted')
})

it.each(['terminal-confirmed', 'launch-carried', 'unknown', 'stopped', 'not-applied'] as const)('leaves an unconfirmed %s input readable beside unrelated equal native text', async status => {
  await draw(submission(status), { conversationShowSendReceipts: false, conversationConfirmedSendReceipt: 'hide' }, { native: page() })
  expect(element.querySelectorAll('[data-conversation-event-id]')).toHaveLength(2)
  expect(receipt().dataset.receiptConfirmed).toBe('false'); expect(linkedMark().hidden).toBe(false)
  expect(linkedMark().querySelector('[data-semantic-icon="conversation.delivery-admitted"], [data-icon-animation]')).toBeNull()
  expect(message().querySelector('.log-turn__body')?.textContent).toContain('Keep this original final paragraph.')
  expect([...element.querySelectorAll('[data-native-record-id="native-input"] .log-turn__body p')].map(node => node.textContent)).toEqual(original.split('\n\n'))
})

it('terminal confirmation preserves the selected captured text through an unrelated native arrival', async () => {
  await draw(submission())
  const body = message().querySelector('.log-turn__body')!, text = body.querySelector('p')!.firstChild!
  const range = document.createRange(); range.setStart(text, 0); range.setEnd(text, 8)
  await act(async () => { getSelection()!.addRange(range) })
  await draw(submission('terminal-confirmed'), {}, { native: page() })
  expect(receipt().dataset.receiptConfirmed).toBe('false'); expect(linkedMark().hidden).toBe(false)
  expect(message().querySelector('.log-turn__body')).toBe(body); expect(getSelection()!.getRangeAt(0)).toBe(range)
})

it('consumes only the accepted exact Core relationship and hides the receipt without hiding the native message', async () => {
  await draw(submission('terminal-confirmed', true), {}, { native: page() })
  expect(element.querySelectorAll('[data-conversation-event-id]')).toHaveLength(1)
  expect(receipt().dataset.receiptConfirmed).toBe('true')
  expect(linkedMark().getAttribute('aria-expanded')).toBe('false')
  expect(linkedMark().getAttribute('aria-label')).toContain('Agent 已接收')
  await draw(submission('terminal-confirmed', true), { conversationConfirmedSendReceipt: 'hide' }, { native: page() })
  expect(linkedMark().hidden).toBe(true)
  expect(element.querySelector('[data-native-record-id="native-input"] > .log-turn > .log-turn__body')?.textContent).toContain('Keep this original final paragraph.')
  await draw(submission('terminal-confirmed', true), { conversationConfirmedSendReceipt: 'keep', conversationShowSendReceipts: false }, { native: page() })
  expect(linkedMark().hidden).toBe(true)
})

it('the linked receipt fits a named human bubble and opens the original from its check', async () => {
  const item = submission('admitted', true)
  const card = () => element.querySelector<HTMLElement>('[data-native-record-id="native-input"] > .log-turn')!
  const name = () => card().querySelector('.log-turn__who')!.textContent
  await draw(item, { conversationSelfName: 'Robin' }, { native: page() })
  expect(name()).toBe('Robin')
  expect(receipt().hasAttribute('data-receipt-tail')).toBe(true)
  expect(receipt().closest('.conversation-submissions')?.parentElement).toBe(card())
  const mark = receipt().querySelector<HTMLButtonElement>('.conversation-receipt-mark')!
  expect(mark.getAttribute('aria-label')).toMatch(/Agent 已接收.*原提交/u)
  await act(async () => mark.click())
  await act(async () => receipt().querySelector<HTMLButtonElement>('.conversation-receipt-panel__original')!.click())
  const full = receipt().querySelector<HTMLButtonElement>('[aria-label="记录详情"] .conversation-receipt-panel__original')!
  expect(full.textContent).toBe('查看完整原提交')
  await act(async () => full.click())
  expect(message().closest('[role="dialog"]')?.getAttribute('aria-label')).toBe('原提交')
  expect(message().querySelector('.log-turn__body')?.textContent).toContain(original.split('\n').at(-1))
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  await draw({ ...item, authorProfile: { name: 'Original author' } }, { conversationSelfName: 'Robin' }, { native: page() })
  expect(name()).toBe('Original author')
  await draw(item, {}, { native: page() })
  expect(name()).toBe('You')
  await draw(submission('waiting', true), {}, { native: page() })
  expect(receipt().hasAttribute('data-receipt-tail')).toBe(true)
})

it.each([false, true])('native admission and explicit failure update one receipt and open the same original submission (desktop=%s)', async desktop => {
  const options = { native: page('The native history has its own words.'), desktop }
  await draw(submission('waiting', true), {}, options)
  const control = receipt().querySelector<HTMLButtonElement>('.conversation-receipt-mark')!
  const nativeText = element.querySelector('[data-native-record-id="native-input"] > .log-turn > .log-turn__body')
  const parent = control.closest('[data-submission-record]')
  expect(control.getAttribute('aria-label')).toContain('Agent 已接收')
  expect(control.querySelector(':scope > span')).toBeNull()
  await act(async () => control.click())
  const panel = receipt().querySelector<HTMLElement>('[role="dialog"][aria-label="投递状态"]')!
  expect(panel.textContent).toContain('Agent 已接收')
  expect(panel.textContent).toContain('原发送时间')
  await draw(submission('not-applied', true), {}, options)
  expect(receipt().querySelector('.conversation-receipt-mark')).toBe(control)
  expect(control.textContent).toContain('未送达')
  expect(control.getAttribute('aria-label')).toContain('未送达 Agent')
  expect(panel.textContent).toContain('未送达 Agent')
  expect(panel.textContent).not.toContain('等待 Agent 接收')
  expect(element.querySelector('[data-native-record-id="native-input"] > .log-turn > .log-turn__body')).toBe(nativeText)
  expect(receipt().querySelector('.log-turn__body')).toBeNull()
  await act(async () => panel.querySelector<HTMLButtonElement>('.conversation-receipt-panel__original')!.click())
  const reader = receipt().querySelector<HTMLElement>('[role="dialog"][aria-label="原提交"][popover="manual"]')
  expect(reader).toBe(panel)
  expect(control.getAttribute('aria-controls')).toBe(reader!.id)
  expect(receipt().querySelectorAll('[role="dialog"]')).toHaveLength(1)
  expect(message().closest('[role="dialog"]')).toBe(reader)
  expect(message().textContent).toContain('Keep this original final paragraph.')
  expect([...reader!.querySelectorAll('summary')].some(entry => entry.textContent === '原始记录 JSON')).toBe(true)
  await act(async () => message().querySelector<HTMLButtonElement>('[aria-label="Copy message"]')!.click())
  expect(base.copyText).toHaveBeenLastCalledWith(original, expect.any(Function))
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  expect(control.getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(control)
  expect(control.closest('[data-submission-record]')).toBe(parent)
  expect(element.querySelector('[data-native-record-id="native-input"] > .log-turn > .log-turn__body')).toBe(nativeText)
})

it('Keep and Hide preserve the sole readable captured message while Hide retires its confirmed mark', async () => {
  await draw(submission('admitted'), { conversationConfirmedSendReceipt: 'keep' })
  const body = message().querySelector('.log-turn__body')!
  expect(body.textContent).toContain('Keep this original final paragraph.'); expect(linkedMark().hidden).toBe(false)
  await draw(submission('admitted'), { conversationConfirmedSendReceipt: 'hide', conversationShowSendReceipts: false })
  expect(linkedMark().hidden).toBe(true); expect(message().querySelector('.log-turn__body')).toBe(body)
})

it.each(['waiting', 'unknown', 'stopped', 'terminal-confirmed', 'launch-carried'] as const)('renders native adoption over an older %s receipt while keeping its original observation', async status => {
  await draw({ ...submission(status, true), inputSubmission: { status, observation: 'rejoin-needed' } }, {}, { native: page() })
  expect(linkedMark().getAttribute('aria-label')).toContain('Agent 已接收')
  expect(linkedMark().querySelector('[data-semantic-icon="conversation.delivery-admitted"]')).not.toBeNull()
  expect(receipt().dataset.receiptAttention).toBe('false')
  await draw(submission(status, true), { conversationConfirmedSendReceipt: 'hide' }, { native: page() })
  expect(linkedMark().hidden).toBe(true)
})

it('keeps an explicit record failure visible with Hide and an exact native counterpart', async () => {
  await draw({ ...submission('admitted', true), status: 'failed' }, { conversationConfirmedSendReceipt: 'hide' }, { native: page() })
  expect(linkedMark().hidden).toBe(false)
  expect(linkedMark().getAttribute('aria-label')).toContain('Agent 已接收 · 原提交记录失败')
  expect(linkedMark().querySelector('[data-semantic-icon="conversation.delivery-admitted"]')).not.toBeNull()
})

it('an admitted receipt survives an interrupted observer even before the native record is loaded', async () => {
  await draw({ ...submission(), inputSubmission: { status: 'admitted', observation: 'rejoin-needed' } })
  expect(linkedMark().getAttribute('aria-label')).toContain('Agent 已接收')
})

it('keeps exact focus, selected original text and explicit location through compaction and hiding', async () => {
  const item = submission('admitted', true)
  await draw(item, { conversationConfirmedSendReceipt: 'keep' }, { native: page() })
  await act(async () => linkedMark().click())
  await act(async () => receiptDetail().click())
  await act(async () => receiptDetail().click())
  const body = message().querySelector('.log-turn__body')!, text = body.querySelector('p')!.firstChild!
  const range = document.createRange(); range.setStart(text, 0); range.setEnd(text, 8)
  await act(async () => { getSelection()!.addRange(range) })
  const copy = message().querySelector<HTMLButtonElement>('[aria-label="Copy message"]')!
  await act(async () => copy.focus())
  await draw(item, { conversationConfirmedSendReceipt: 'hide', conversationShowSendReceipts: false }, { native: page() })
  expect(receipt().querySelector('[role="dialog"][aria-label="原提交"]')).not.toBeNull()
  expect(message().querySelector('.log-turn__body')).toBe(body); expect(getSelection()!.getRangeAt(0)).toBe(range); expect(document.activeElement).toBe(copy)
  await act(async () => { getSelection()!.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')); copy.blur() })
  const located = conversationMessageSourceKey(sid, { kind: 'captured', recordId: item.id })!
  await draw(item, { conversationConfirmedSendReceipt: 'hide', conversationShowSendReceipts: false }, { native: page(), located })
  expect(linkedMark().hidden).toBe(false)
  expect(message().closest('[role="dialog"]')?.getAttribute('aria-label')).toBe('原提交')
  expect(message().querySelector('.log-turn__body')?.textContent).toContain('Keep this original final paragraph.')
})

it('stops pending motion when inactive or when the original input observation is no longer owned', async () => {
  await draw(submission(), {}, { active: false })
  expect(message().querySelector('[data-icon-animation]')).toBeNull()
  await draw({ ...submission(), inputSubmission: { status: 'waiting', observation: 'rejoin-needed' } })
  expect(message().querySelector('[data-icon-animation]')).toBeNull()
})

it('an accepted native counterpart keeps the original stale waiting receipt readable without restarting its motion', async () => {
  await draw(submission('waiting', true), { conversationConfirmedSendReceipt: 'keep' }, { native: page() })
  expect(disclosure()).toBeNull()
  expect(linkedMark().getAttribute('aria-label')).toContain('Agent 已接收')
  expect(receipt().dataset.receiptConfirmed).toBe('true')
  expect(receipt().querySelector('[data-icon-animation]')).toBeNull()
})

it('a focused compact summary survives Hide without opening its body, then hides after focus leaves', async () => {
  const item = submission('admitted', true)
  await draw(item, {}, { native: page() })
  const summary = receipt().querySelector<HTMLButtonElement>('.conversation-receipt-mark')!
  await act(async () => summary.focus())
  expect(summary.getAttribute('aria-expanded')).toBe('false')
  await draw(item, { conversationConfirmedSendReceipt: 'hide' }, { native: page() })
  expect(summary.hidden).toBe(false); expect(summary.getAttribute('aria-expanded')).toBe('false'); expect(document.activeElement).toBe(summary)
  await act(async () => summary.blur())
  expect(summary.hidden).toBe(true)
})

it('Off keeps an owned waiting mark static and a failure visible on the original message', async () => {
  await draw(submission(), { conversationShowSendReceipts: false })
  const mark = linkedMark(), body = message().querySelector('.log-turn__body')
  expect(mark.hidden).toBe(false); expect(mark.querySelector('[data-icon-animation]')).toBeNull()
  expect(mark.getAttribute('aria-label')).toContain('等待 Agent')
  await draw({ ...submission('admitted'), status: 'failed' }, { conversationShowSendReceipts: false })
  expect(linkedMark()).toBe(mark); expect(mark.hidden).toBe(false); expect(mark.textContent).toContain('记录失败')
  expect(message().querySelector('.log-turn__body')).toBe(body)
})

it('confirmed Keep uses one bubble and opens the exact original only from the check', async () => {
  await draw(submission('admitted', true), { conversationConfirmedSendReceipt: 'keep' }, { native: page() })
  expect(element.querySelectorAll('.log-turn')).toHaveLength(1)
  expect(element.querySelector('.conversation-send-receipt__summary, .conversation-original-record, .conversation-original-json')).toBeNull()
  expect(message()).toBeNull()
  await act(async () => linkedMark().click())
  await act(async () => receiptDetail().click())
  expect(receipt().querySelector('[role="dialog"] .conversation-original-json')).not.toBeNull()
})

it.each([false, true])('pending motion follows its actual document and viewport; admitted stays static after returning (desktop=%s)', async desktop => {
  await draw(submission(), {}, { desktop })
  const activity = message().querySelector('.conversation-send-receipt__activity')!, body = message().querySelector('.log-turn__body')!
  expect(activity.querySelector('[data-icon-animation="orbit"]')).not.toBeNull()
  const observer = visibility.observers.find(observer => observer.target === activity)!
  expect(observer).toBeDefined()
  await act(async () => visibility.foreground(false))
  expect(message().querySelector('.conversation-send-receipt__activity')).toBe(activity)
  expect(activity.querySelector('[data-icon-animation]')).toBeNull(); expect(message().querySelector('.log-turn__body')).toBe(body)
  await act(async () => visibility.foreground(true))
  expect(activity.querySelector('[data-icon-animation="orbit"]')).not.toBeNull()
  await act(async () => visibility.viewport(false))
  expect(activity.querySelector('[data-icon-animation]')).toBeNull()
  await act(async () => visibility.viewport(true))
  expect(activity.querySelector('[data-icon-animation="orbit"]')).not.toBeNull()
  await draw(submission('admitted'), {}, { desktop })
  expect(message().querySelector('.conversation-send-receipt__activity')).toBeNull()
  expect(observer.active).toBe(false)
  await act(async () => { visibility.foreground(false); visibility.foreground(true) })
  expect(message().querySelector('[data-icon-animation]')).toBeNull(); expect(message().querySelector('.log-turn__body')).toBe(body)
})

it.each([false, true])('shows native receipt contributors only in the check dialog and locates their exact source (desktop=%s)', async desktop => {
  const item = submission('terminal-confirmed', true)
  const witness = { id: 'native-observation', kind: 'activity' as const, contentParts: [],
    conversation: { sameEvent: target, adoptedInput: { key: item.inputRef! } } }
  const originalEcho = { ...page().items[0]!, id: 'native-input-echo', conversation: { sameEvent: target } }
  const native = { ...page(), items: [...page().items, witness, originalEcho] }
  await draw(item, { conversationConfirmedSendReceipt: 'keep' }, { native, desktop })
  const card = element.querySelector<HTMLElement>('[data-native-record-id="native-input"]')!
  expect(element.querySelectorAll('.log-turn')).toHaveLength(1)
  expect(element.querySelector('[data-original-contribution], .conversation-original-json')).toBeNull()
  await act(async () => linkedMark().click())
  await act(async () => receiptDetail().click())
  const details = card.querySelector('[role="dialog"][aria-label="记录详情"]')!
  expect(details.textContent).toContain(witness.id)
  const echo = [...details.querySelectorAll<HTMLDetailsElement>('[data-original-contribution]')].find(record => record.textContent?.includes(originalEcho.id))!
  expect(echo.open).toBe(false)
  await act(async () => { echo.open = true; echo.dispatchEvent(new Event('toggle')) })
  expect(echo.querySelector('.conversation-original-json')).not.toBeNull()
  expect(element.querySelectorAll('.log-turn')).toHaveLength(1)
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(document.activeElement).toBe(linkedMark())
  if (!desktop) {
    await draw(item, { conversationConfirmedSendReceipt: 'hide' }, { native, located: conversationMessageSourceKey(sid, { ...target.source, recordId: witness.id })! })
    expect(card.querySelector('[role="dialog"] details[data-original-contribution][open]')?.textContent).toContain(witness.id)
  }
})


it.each(['terminal-confirmed', 'launch-carried'] as const)('uses a static unconfirmed mark after %s with no native receipt', async status => {
  await draw(submission(status))
  const mark = linkedMark()
  expect(mark.hasAttribute('data-unconfirmed')).toBe(true)
  expect(mark.querySelector('[data-semantic-icon="conversation.delivery-unconfirmed"]')).not.toBeNull()
  expect(mark.querySelector('[data-icon-animation]')).toBeNull()
  expect(mark.getAttribute('aria-label')).toContain('Agent 接收未确认')
})

it.each([false, true])('keeps the terminal receipt icon-only with the original phase on demand (desktop=%s)', async desktop => {
  await draw(submission('terminal-confirmed'), {}, { desktop })
  const mark = linkedMark(), card = message()
  const label = '已送入终端 · Agent 接收未确认'
  expect(mark.querySelector(':scope > span')).toBeNull()
  const icon = mark.querySelector<SVGElement>('[data-semantic-icon="conversation.delivery-unconfirmed"]')
  expect(icon).not.toBeNull()
  expect(iconShapes('conversation.delivery-unconfirmed')).toEqual([
    ['path', expect.objectContaining({ fill: 'currentColor', stroke: 'none' })],
    ['circle', expect.objectContaining({ fill: 'currentColor', stroke: 'none' })]
  ])
  expect(mark.getAttribute('aria-label')).toContain(label)
  expect(mark.title).toBe(mark.getAttribute('aria-label'))
  expect(card.textContent).not.toContain('已送入终端')
  await act(async () => mark.click())
  expect(receipt().querySelector('[role="dialog"][aria-label="投递状态"]')?.textContent).toContain(label)
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(document.activeElement).toBe(mark)
  expect(message()).toBe(card)
})

it('keeps an unconfirmed captured message readable when only the saved record is complete', async () => {
  const item = submission()
  delete item.inputSubmission
  await draw(item, {}, { native: page() })
  expect(element.querySelectorAll('[data-conversation-event-id]')).toHaveLength(2)
  expect(linkedMark().getAttribute('aria-label')).toContain('原输入状态未确认')
  expect(linkedMark().querySelector('[data-semantic-icon="conversation.delivery-unconfirmed"]')).not.toBeNull()
  expect(linkedMark().querySelector('[data-icon-animation]')).toBeNull()
})
