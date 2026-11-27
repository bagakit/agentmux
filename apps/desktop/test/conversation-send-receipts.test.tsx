// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionHistoryPage, AgentTimelineItem } from '@agentmux/core'
import { ClientUiProvider, type ClientUiPlatform } from '@agentmux/client-ui/platform'
import { StaticConversationView as ConversationView, StaticActivityView as ActivityView } from './helpers/conversation-static-fixture'
import { conversationMessageSourceKey } from '@agentmux/client-ui/conversation-message-location'
import { previewVisibility } from './helpers/preview-visibility'

const sid = 'receipt-session', hostId = 'receipt-host', nativeSource = { providerId: 'codex', nativeSessionId: 'receipt-native' }
const original = 'The complete submitted message.\n\nKeep this original final paragraph.'
const target = { hostId, agentSessionId: sid, source: { kind: 'native' as const, ...nativeSource, recordId: 'native-input' } }
function submission(status: NonNullable<AgentTimelineItem['inputSubmission']>['status'] = 'waiting', linked = false): AgentTimelineItem {
  return { id: 'original-send', agentSessionId: sid, kind: 'user_message', source: 'user', status: 'complete', title: 'Submitted input',
    createdAt: 1000, updatedAt: 1000, content: original, publicContent: 'confirmed', authorHuman: true,
    inputRef: { kind: 'prompt', agentSessionId: sid, expectedRun: { runId: 'receipt-run' }, submissionId: 'original-send' },
    inputSubmission: { status, observation: status === 'waiting' ? 'owned' : 'closed' },
    ...(linked ? { conversation: { sameEvent: target } } : {}) }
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
async function draw(item = submission(), preference: Partial<ClientUiPlatform> = {}, options: { native?: AgentSessionHistoryPage; desktop?: boolean; active?: boolean; located?: string } = {}) {
  const timeline = { agentSessionId: sid, sourceHostId: hostId, revision: 1, items: [item] }
  await act(async () => root.render(<ClientUiProvider platform={{ ...base, ...preference }}>{options.desktop
    ? <ActivityView sessionId={sid} executionHostId={hostId} items={timeline.items} timelineSnapshot={timeline} {...(options.native ? { nativeHistoryPage: options.native } : {})} capability="complete-events" />
    : <ConversationView sessionId={sid} executionHostId={hostId} timeline={timeline} {...(options.native ? { page: options.native } : {})}
      {...(options.active === undefined ? {} : { active: options.active })} {...(options.located === undefined ? {} : { locatedMessageKey: options.located })} />}</ClientUiProvider>))
}
const receipt = () => element.querySelector<HTMLElement>('.conversation-send-receipt')!
const disclosure = () => receipt().querySelector<HTMLDetailsElement>(':scope > details')!
const linkedMark = () => receipt().querySelector<HTMLButtonElement>('.conversation-receipt-mark')!
const message = () => element.querySelector<HTMLElement>('.log-turn[data-send-receipt]')!
async function toggle(node: HTMLDetailsElement, open: boolean) { await act(async () => { node.open = open; node.dispatchEvent(new Event('toggle')) }) }

it.each([false, true])('actual shared/desktop consumer changes waiting to a static compact receipt and retains the same original reader (desktop=%s)', async desktop => {
  await draw(submission(), {}, { desktop })
  expect(message()).not.toBeNull(); expect(disclosure().open).toBe(true)
  expect(message().querySelector('.log-turn__body')?.textContent).toContain('Keep this original final paragraph.')
  expect(message().querySelector('[data-icon-animation="spin"]')).not.toBeNull()
  const body = message().querySelector('.log-turn__body')
  await draw(submission('admitted'), {}, { desktop })
  expect(receipt().dataset.receiptConfirmed).toBe('true'); expect(receipt().dataset.receiptMode).toBe('compact')
  expect(disclosure().open).toBe(false); expect(receipt().querySelector('[data-icon-animation]')).toBeNull()
  expect(message().querySelector('.log-turn__body')).toBe(body)
  await toggle(disclosure(), true)
  expect(message().querySelector('.log-turn__body')?.textContent).toContain('Keep this original final paragraph.')
  await act(async () => message().querySelector<HTMLButtonElement>('[aria-label="Copy message"]')!.click())
  expect(base.copyText).toHaveBeenLastCalledWith(original, expect.any(Function))
  await act(async () => message().querySelector<HTMLButtonElement>('[aria-label="Message details"]')!.click())
  expect(message().textContent).toContain('original-send'); expect(message().textContent).toContain('admitted')
})

it.each(['terminal-confirmed', 'launch-carried', 'unknown', 'stopped', 'not-applied'] as const)('does not invent confirmation or pending motion from %s and unrelated equal native text', async status => {
  await draw(submission(status), { conversationShowSendReceipts: false, conversationConfirmedSendReceipt: 'hide' }, { native: page() })
  expect(receipt().dataset.receiptConfirmed).toBe('false'); expect(disclosure().hidden).toBe(false); expect(disclosure().open).toBe(false)
  expect(receipt().querySelector('[data-icon-animation]')).toBeNull()
  await toggle(disclosure(), true)
  expect(element.querySelectorAll('[data-conversation-event-id]')).toHaveLength(2)
  expect(message().querySelector('.log-turn__body')?.textContent).toContain('Keep this original final paragraph.')
  expect(message().querySelector('[data-icon-animation]')).toBeNull()
})

it.each([['terminal-confirmed', false], ['terminal-confirmed', true], ['launch-carried', false], ['launch-carried', true]] as const)('defaults an unconfirmed %s receipt to a truthful compact original beside separate native text (desktop=%s)', async (status, desktop) => {
  await draw(submission(status), {}, { native: page(), desktop })
  expect(receipt().dataset.receiptConfirmed).toBe('false')
  expect(receipt().dataset.receiptMode).toBe('compact')
  expect(disclosure().hidden).toBe(false); expect(disclosure().open).toBe(false)
  expect(disclosure().querySelector('summary')?.textContent).toContain('Agent 接收待核实')
  expect(disclosure().querySelector('.message-disclosure__preview')?.textContent).toContain('The complete submitted message.')
  expect(message()).toBeNull()
  expect(receipt().querySelector('[data-icon-animation]')).toBeNull()
  expect([...element.querySelectorAll('[data-native-record-id="native-input"] .log-turn__body p')].map(node => node.textContent)).toEqual(original.split('\n\n'))
  await toggle(disclosure(), true)
  expect(element.querySelectorAll('[data-conversation-event-id]')).toHaveLength(2)
  expect(message().querySelector('.log-turn__body')?.textContent).toContain('Keep this original final paragraph.')
  await act(async () => message().querySelector<HTMLButtonElement>('[aria-label="Copy message"]')!.click())
  expect(base.copyText).toHaveBeenLastCalledWith(original, expect.any(Function))
  await draw(submission(status), {}, { native: page(), desktop })
  expect(disclosure().open).toBe(true)
  expect(receipt().dataset.receiptConfirmed).toBe('false')
})

it('terminal confirmation preserves the selected original reader and compacts only after reading protection ends', async () => {
  await draw(submission())
  const body = message().querySelector('.log-turn__body')!, text = body.querySelector('p')!.firstChild!
  const range = document.createRange(); range.setStart(text, 0); range.setEnd(text, 8)
  await act(async () => { getSelection()!.addRange(range) })
  await draw(submission('terminal-confirmed'), {}, { native: page() })
  expect(receipt().dataset.receiptConfirmed).toBe('false'); expect(disclosure().open).toBe(true)
  expect(message().querySelector('.log-turn__body')).toBe(body); expect(getSelection()!.getRangeAt(0)).toBe(range)
  await act(async () => { getSelection()!.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')) })
  expect(disclosure().open).toBe(false)
  await toggle(disclosure(), true)
  expect(message().querySelector('.log-turn__body')).toBe(body)
})

it('consumes only the accepted exact Core relationship and hides the receipt without hiding the native message', async () => {
  await draw(submission('terminal-confirmed', true), {}, { native: page() })
  expect(element.querySelectorAll('[data-conversation-event-id]')).toHaveLength(1)
  expect(receipt().dataset.receiptConfirmed).toBe('true')
  expect(linkedMark().getAttribute('aria-expanded')).toBe('false')
  expect(linkedMark().getAttribute('aria-label')).toContain('Agent 接收未确认')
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

it.each([false, true])('waiting and failure update one truthful receipt and open the same original submission (desktop=%s)', async desktop => {
  const options = { native: page('The native history has its own words.'), desktop }
  await draw(submission('waiting', true), {}, options)
  const control = receipt().querySelector<HTMLButtonElement>('.conversation-receipt-mark')!
  const nativeText = element.querySelector('[data-native-record-id="native-input"] > .log-turn > .log-turn__body')
  const parent = control.closest('[data-submission-record]')
  expect(control.getAttribute('aria-label')).toContain('等待 Agent 接收')
  expect(control.querySelector(':scope > span')).toBeNull()
  await act(async () => control.click())
  const panel = receipt().querySelector<HTMLElement>('[role="dialog"][aria-label="投递状态"]')!
  expect(panel.textContent).toContain('等待 Agent 接收')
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

it('keep leaves the light original card open while hide and off retain the sole readable original', async () => {
  await draw(submission('admitted'), { conversationConfirmedSendReceipt: 'keep' })
  expect(disclosure().open).toBe(true); expect(message()?.querySelector('.log-turn__body')).not.toBeNull()
  await draw(submission('admitted'), { conversationConfirmedSendReceipt: 'hide', conversationShowSendReceipts: false })
  expect(disclosure().hidden).toBe(false); expect(disclosure().open).toBe(false)
  await toggle(disclosure(), true)
  expect(message().querySelector('.log-turn__body')?.textContent).toContain('Keep this original final paragraph.')
})

it('does not suppress a failed or pending receipt even beside an exactly related native message', async () => {
  for (const item of [submission('waiting', true), submission('unknown', true), { ...submission('admitted', true), status: 'failed' as const }]) {
    await draw(item, { conversationConfirmedSendReceipt: 'hide', conversationShowSendReceipts: false }, { native: page() })
    expect(linkedMark().hidden).toBe(false)
  }
})

it('keeps exact focus, selected original text and explicit location through compaction and hiding', async () => {
  const item = submission('admitted', true)
  await draw(item, { conversationConfirmedSendReceipt: 'keep' }, { native: page() })
  const body = message().querySelector('.log-turn__body')!, text = body.querySelector('p')!.firstChild!
  const range = document.createRange(); range.setStart(text, 0); range.setEnd(text, 8)
  await act(async () => { getSelection()!.addRange(range) })
  const copy = message().querySelector<HTMLButtonElement>('[aria-label="Copy message"]')!
  await act(async () => copy.focus())
  await draw(item, { conversationConfirmedSendReceipt: 'hide', conversationShowSendReceipts: false }, { native: page() })
  expect(disclosure().hidden).toBe(false); expect(disclosure().open).toBe(true)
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
  expect(disclosure().open).toBe(true)
  expect(message().textContent).toContain('等待 Agent')
  expect(receipt().dataset.receiptConfirmed).toBe('true')
  expect(message().querySelector('[data-icon-animation]')).toBeNull()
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

it('Off compacts a waiting receipt to a static status line and retains full original access', async () => {
  await draw(submission(), { conversationShowSendReceipts: false })
  expect(receipt().dataset.receiptMode).toBe('compact'); expect(disclosure().open).toBe(false); expect(disclosure().hidden).toBe(false)
  expect(disclosure().querySelector('summary')?.textContent).toContain('等待 Agent')
  expect(receipt().querySelector('[data-icon-animation]')).toBeNull()
  await toggle(disclosure(), true)
  expect(message().querySelector('.log-turn__body')?.textContent).toContain('Keep this original final paragraph.')
  expect(receipt().querySelector('[data-icon-animation]')).toBeNull()
})

it('Off keeps a failed receipt reason visible in the compact status line', async () => {
  await draw({ ...submission('admitted'), status: 'failed' }, { conversationShowSendReceipts: false })
  expect(disclosure().open).toBe(false); expect(disclosure().hidden).toBe(false)
  expect(disclosure().querySelector('summary')?.textContent).toContain('原记录失败')
  await toggle(disclosure(), true)
  expect(message().querySelector('[data-status="failed"]')).not.toBeNull()
})

it('confirmed Keep reuses one original reader with receipt facts confined to its original Info', async () => {
  await draw(submission('admitted', true), { conversationConfirmedSendReceipt: 'keep' }, { native: page() })
  expect(disclosure().open).toBe(true)
  expect(receipt().querySelectorAll('.log-turn__body')).toHaveLength(1)
  expect(receipt().querySelector('dl.conversation-input-details__facts')).toBeNull()
  await act(async () => message().querySelector<HTMLButtonElement>('[aria-label="Message details"]')!.click())
  expect(receipt().querySelector('dl.conversation-input-details__facts')).not.toBeNull()
  expect(message().textContent).toContain('admitted')
})

it.each([false, true])('pending motion follows its actual document and viewport; admitted stays static after returning (desktop=%s)', async desktop => {
  await draw(submission(), {}, { desktop })
  const activity = message().querySelector('.conversation-send-receipt__activity')!, body = message().querySelector('.log-turn__body')!
  expect(activity.querySelector('[data-icon-animation="spin"]')).not.toBeNull()
  const observer = visibility.observers.find(observer => observer.target === activity)!
  expect(observer).toBeDefined()
  await act(async () => visibility.foreground(false))
  expect(message().querySelector('.conversation-send-receipt__activity')).toBe(activity)
  expect(activity.querySelector('[data-icon-animation]')).toBeNull(); expect(message().querySelector('.log-turn__body')).toBe(body)
  await act(async () => visibility.foreground(true))
  expect(activity.querySelector('[data-icon-animation="spin"]')).not.toBeNull()
  await act(async () => visibility.viewport(false))
  expect(activity.querySelector('[data-icon-animation]')).toBeNull()
  await act(async () => visibility.viewport(true))
  expect(activity.querySelector('[data-icon-animation="spin"]')).not.toBeNull()
  await draw(submission('admitted'), {}, { desktop })
  expect(message().querySelector('.conversation-send-receipt__activity')).toBeNull()
  expect(observer.active).toBe(false)
  await act(async () => { visibility.foreground(false); visibility.foreground(true) })
  expect(message().querySelector('[data-icon-animation]')).toBeNull(); expect(message().querySelector('.log-turn__body')).toBe(body)
})
