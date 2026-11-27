// @vitest-environment happy-dom
import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { nativeHistoryFixture, jsonl } from '../../../packages/core/test/fixtures/native-history-session'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import { createClientUiRoot } from './helpers/client-ui-render'
import { activityReadingProps } from './helpers/activity-reading-props'
import { ActivityView } from '../src/renderer/src/components/ActivityView'
import { api } from '../src/renderer/src/lib/api'

const closes: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => { getSelection()?.removeAllRanges(); for (const close of closes.splice(0).reverse()) await close(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const flush = (assertion: () => void) => vi.waitFor(async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) }); assertion() }, { timeout: 8000 })

it('the actual Reader through IPC renders an unassociated A2A message card and a distinct exact native-primary event', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  const body = 'Original addressed input with complete second paragraph.\n\nOriginal ending.'
  const repeated = 'A fully recorded ordinary submission.'
  const f = await nativeHistoryFixture('claude', jsonl([
    { type: 'user', uuid: 'unassociated-native', sessionId: 'native-main', message: { role: 'user', content: body } },
    { type: 'user', uuid: 'exact-native', sessionId: 'native-main', message: { role: 'user', content: 'Exact related original body' } },
    { type: 'user', uuid: 'identical-native', sessionId: 'native-main', message: { role: 'user', content: repeated } }
  ])); closes.push(f.close)
  const native = { hostId: 'local', agentSessionId: f.session.agentSessionId, source: { kind: 'native' as const, providerId: 'claude', nativeSessionId: 'native-main', recordId: 'exact-native' } }
  // These are explicit source facts of this private fixture. The UI neither
  // submits the input nor infers the relation from the equal text beside it.
  for (const [id, content, target] of [['original-message', body, null], ['exact-message', 'The original submission has its own wording.', 'exact-native'],
    ['identical-message', repeated, 'identical-native']] as const) {
    await f.store.applyTimelineMutation({ type: 'append', agentSessionId: f.session.agentSessionId, item: {
      id, agentSessionId: f.session.agentSessionId, kind: 'user_message', source: 'user', status: 'complete', title: 'Original submission',
      createdAt: fixtureEpoch(0, 0, 2), updatedAt: fixtureEpoch(0, 0, 2), content, publicContent: 'confirmed', sourceChannel: 'message-tool', authorAgentSessionId: 'original-sender',
      inputRef: { kind: 'message', agentSessionId: f.session.agentSessionId, expectedRun: f.session.run, messageId: id },
      ...(target ? { conversation: { sameEvent: { ...native, source: { ...native.source, recordId: target } } } } : {})
    } })
  }
  await desktopConversationReadBridge(f, closes)
  const rawNative = vi.spyOn(api.sessions, 'historyPage'), rawCaptured = vi.spyOn(api.sessions, 'timeline')
  const read = vi.spyOn(f.client, 'readAgentConversation'), copied = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const host = document.createElement('div'); document.body.append(host); const root = createClientUiRoot(host)
  closes.push(async () => { await act(async () => root.unmount()); host.remove() })
  await act(async () => root.render(<ActivityView {...activityReadingProps({ control: { hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.session.run }, workspaceRoot: f.root })} />))
  await flush(() => expect(host.querySelectorAll('[data-native-record-id]')).toHaveLength(3))
  const row = host.querySelector<HTMLElement>('.log-turn[data-message-id="captured:original-message"]')!
  expect(row, host.textContent).not.toBeNull()
  expect(row.querySelector('.log-turn__body')?.textContent).toContain('Original ending.')
  expect(row.querySelector('.conversation-submission-summary')?.textContent).toContain('接收待核实')
  expect(row.dataset.speakerRole).toBe('agent')
  const nativeCard = host.querySelector('[data-native-record-id="exact-native"]')!
  expect(nativeCard.querySelector('[data-submission-record]')).not.toBeNull()
  expect(nativeCard.querySelectorAll('[data-original-contribution]')).toHaveLength(0)
  const mark = nativeCard.querySelector<HTMLButtonElement>('[data-submission-record] .conversation-receipt-mark')!
  expect(mark.getAttribute('aria-expanded')).toBe('false')
  expect(host.querySelector('[data-submission-id="exact-message"]')).toBeNull()
  const primaryBody = nativeCard.querySelector(':scope > .log-turn > .log-turn__body')
  expect(primaryBody?.textContent).toBe('Exact related original body')
  await act(async () => mark.click())
  const panel = nativeCard.querySelector<HTMLElement>('[role="dialog"][aria-label="投递状态"]')!
  await act(async () => panel.querySelector<HTMLButtonElement>('.conversation-receipt-panel__original')!.click())
  expect(nativeCard.querySelector('[role="dialog"][aria-label="原提交"]')).toBe(panel)
  const original = panel.querySelector<HTMLElement>('.log-turn[data-send-receipt]')!
  expect(original.querySelector('.log-turn__body')?.textContent).toBe('The original submission has its own wording.')
  await act(async () => original.querySelector<HTMLButtonElement>('[aria-label="Copy message"]')!.click())
  expect(copied).toHaveBeenLastCalledWith('The original submission has its own wording.')
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  expect(document.activeElement).toBe(mark)
  expect(nativeCard.querySelector(':scope > .log-turn > .log-turn__body')).toBe(primaryBody)
  const identical = host.querySelector('[data-native-record-id="identical-native"]')!
  const trigger = identical.querySelector<HTMLButtonElement>('.conversation-receipt-mark')!
  await act(async () => trigger.click())
  const status = identical.querySelector<HTMLElement>('[aria-label="投递状态"]')!
  expect(status.textContent).toContain('Agent 已接收')
  expect(status.textContent).not.toContain(repeated)
  const details = status.querySelector<HTMLButtonElement>('.conversation-receipt-panel__original')!
  expect(details.textContent).toBe('记录详情')
  await act(async () => details.click())
  expect(identical.querySelector('[aria-label="记录详情"]')).toBe(status)
  expect(status.querySelector('.log-turn, pre')).toBeNull()
  expect(status.textContent).toContain('消息工具')
  const json = status.querySelector<HTMLDetailsElement>('details.conversation-original-json')!
  await act(async () => { json.open = true; json.dispatchEvent(new Event('toggle')) })
  const raw = JSON.parse(json.querySelector('pre')!.textContent!)
  expect(raw).toMatchObject({ id: 'identical-message', content: repeated, conversation: { sameEvent: { source: { recordId: 'identical-native' } } } })
  await act(async () => json.querySelector<HTMLButtonElement>('[aria-label="Copy original record"]')!.click())
  expect(JSON.parse(copied.mock.calls.at(-1)![0])).toEqual(raw)
  await act(async () => status.querySelector<HTMLButtonElement>('.conversation-receipt-record .conversation-receipt-panel__original')!.click())
  const full = status.querySelector<HTMLElement>('[data-reading-original] .log-turn')!
  expect(full.dataset.messageId).toBe('captured:identical-message')
  expect(full.querySelector('.log-turn__head .log-turn__who, .log-turn__head .log-turn__time')).toBeNull()
  await act(async () => full.querySelector<HTMLButtonElement>('[aria-label="Copy message"]')!.click())
  expect(copied).toHaveBeenLastCalledWith(repeated)
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  expect(document.activeElement).toBe(trigger)
  const originalRef = row.dataset.conversationItemRef, originalId = row.dataset.conversationEventId
  expect(row.querySelector('.log-turn__body')?.textContent).toContain('Original ending.')
  await act(async () => row.querySelector<HTMLButtonElement>('[aria-label="Copy message"]')!.click())
  expect(copied).toHaveBeenLastCalledWith(body)
  await act(async () => row.querySelector<HTMLButtonElement>('[aria-label="Message details"]')!.click())
  expect(row.textContent).toContain('original-sender'); expect(row.textContent).toContain('消息工具')
  expect(row.dataset.conversationItemRef).toBe(originalRef); expect(row.dataset.conversationEventId).toBe(originalId)
  expect(read).toHaveBeenCalled(); expect(rawNative).not.toHaveBeenCalled(); expect(rawCaptured).not.toHaveBeenCalled()
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})
