// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionHistoryPage, AgentSessionHistoryItem, AgentTimelineItem } from '@agentmux/core'
import { ConversationView } from '../src/components/ConversationView.js'
import { protectedConversationDetailRecords } from '../src/components/ConversationDetailRecord.js'
import { NativeProcessObservation } from '../src/components/NativeProcessObservation.js'
import { ClientUiProvider, type ClientUiPlatform } from '../src/platform.js'
import { projectConversationReading } from '../src/lib/conversation-records.js'
import { conversationRecordDetailLevel as tier, type ConversationDetailLevel } from '../src/lib/conversation-detail-level.js'

const sid = 'detail-session', source = { providerId: 'codex', nativeSessionId: 'detail-native' }
const item = (id: string, extra: Partial<AgentSessionHistoryItem> = {}): AgentSessionHistoryItem => ({ id, kind: 'activity', turnId: 'original-turn', contentParts: [{ kind: 'text', text: 'Original ' + id }], ...extra })
const answer = item('answer', { kind: 'assistant-message', messagePhase: 'final' })
const system = item('system', { recordPurpose: 'system-event', metrics: { scope: 'turn', usage: { outputTokens: 37 } } })
const peer = item('peer', { collaboration: { kind: 'message', source, sender: '/root/reporter', recipient: '/root' } })
const snapshot = (id: string, recordId?: string): AgentTimelineItem => ({ id, agentSessionId: sid, kind: 'assistant_message', source: 'native-hook', status: 'complete', createdAt: 10, updatedAt: 10, title: 'Original snapshot', content: 'Original reply snapshot',
  ...(recordId ? { conversation: { observes: { hostId: 'local', agentSessionId: sid, source: { kind: 'native', ...source, recordId } } } } : {}) })
function frame(items = [system, peer, answer], snapshots = [snapshot('snapshot', 'answer')]) {
  const page: AgentSessionHistoryPage = { agentSessionId: sid, sourceHostId: 'local', source, items, nextCursor: null }
  return { page, ...projectConversationReading({ agentSessionId: sid, executionHostId: 'local', historyPage: page,
    timeline: { agentSessionId: sid, sourceHostId: 'local', revision: 1, items: snapshots } }) }
}
let host: HTMLDivElement, root: Root
const platform: ClientUiPlatform = { copyText: async () => true, overlayContainer: () => document.body, bindComposerFocus: () => () => {}, renderMessageAvatar: () => null, renderProjectIcon: () => null, renderProjectLabel: () => null, renderIcon: () => null }
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(async () => { await act(async () => { getSelection()?.removeAllRanges(); root.unmount() }); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
async function draw(level: ConversationDetailLevel, value = frame(), active = true) {
  await act(async () => root.render(<ClientUiProvider platform={{ ...platform, conversationDetailLevel: level }}><ConversationView sessionId={sid} executionHostId="local" {...value} active={active}
    renderProcess={props => <NativeProcessObservation {...props} compact />} /><textarea aria-label="Original draft" defaultValue="Unsent original" /></ClientUiProvider>))
}
function node(id: string) { const row = host.querySelector<HTMLElement>(`[data-native-record-id="${id}"],[data-timeline-id="${id}"]`); expect(row, id).not.toBeNull(); return row! }
const shown = (node: Element) => !node.closest('[hidden],[inert]')
function watchArrayEntries<T>(items: T[], observed: (item: T) => boolean) {
  let reads = 0
  const value = new Proxy(items, {
    get(target, key, receiver) {
      const item = Reflect.get(target, key, receiver)
      if (typeof key === 'string' && /^\d+$/.test(key) && observed(item)) reads++
      return item
    }
  })
  return { value, reads: () => reads, reset: () => { reads = 0 } }
}
async function openUsageProcess() {
  const usage = [...host.querySelectorAll<HTMLButtonElement>('.wf-head')].find(head => head.textContent?.includes('输出 37 tokens'))!
  if (usage.getAttribute('aria-expanded') === 'false') await act(async () => usage.click())
}

it('uses cumulative typed tiers while keeping exact diagnostics, permissions, unknown records and unique readable replies', () => {
  const value = frame([system, peer, answer, item('impostor', { title: 'token_usage_record task_complete agent_state' }),
    item('failed', { recordPurpose: 'system-event', turnOutcome: { status: 'failed' } }), item('interrupted', { recordPurpose: 'system-event', turnOutcome: { status: 'interrupted' } })],
    [snapshot('snapshot', 'answer'), snapshot('sole'), snapshot('unread', 'outside-window'), { ...snapshot('notice'), kind: 'system_message', source: 'agentmux', a2aNotificationId: 'original-notice' }])
  const byId = new Map(value.records.map(record => [record.rawId, tier(record)]))
  expect(byId.get('system')).toBe('system'); expect(byId.get('peer')).toBe('collaboration')
  expect(byId.get('snapshot')).toBe('snapshots'); expect(byId.get('answer')).toBe('simple')
  expect(byId.get('sole'), 'unique-readable-snapshot-must-remain-in-simple').toBe('simple')
  expect(byId.get('unread')).toBe('simple'); expect(byId.get('impostor')).toBe('simple'); expect(byId.get('failed')).toBe('simple')
  expect(byId.get('interrupted')).toBe('simple'); expect(byId.get('notice')).toBe('simple')
})

it('switches the real shared consumer without hiding turn usage, deleting loaded originals or replacing the composer', async () => {
  const value = frame()
  await draw('simple', value)
  expect(host.textContent).toContain('输出 37 tokens')
  // Unread raw bodies remain lazy. Explicitly read the original carrier before
  // asserting that later preference changes preserve its already-mounted nodes.
  await openUsageProcess()
  const systemRow = node('system'), peerRow = node('peer'), answerRow = node('answer'), draft = host.querySelector('textarea')!
  draft.value = 'Preserve private unsent edit'
  expect(shown(systemRow), 'raw-system-is-hidden-at-simple').toBe(false); expect(shown(peerRow)).toBe(false)
  expect(shown(answerRow)).toBe(true); expect(host.textContent).toContain('输出 37 tokens')
  expect(host.querySelector('.conversation-detail-summary')?.textContent).toContain('3 条')
  await draw('snapshots', value); expect(shown(systemRow)).toBe(false); expect(shown(peerRow)).toBe(false)
  expect(host.querySelector('[data-captured-reply-observation]')?.closest('[hidden],[inert]')).toBeNull()
  await draw('collaboration', value); expect(shown(peerRow)).toBe(true); expect(shown(systemRow)).toBe(false)
  await draw('system', value); expect(shown(systemRow)).toBe(true)
  expect(node('system')).toBe(systemRow); expect(node('peer')).toBe(peerRow); expect(node('answer')).toBe(answerRow)
  expect(host.querySelector('textarea')).toBe(draft); expect(draft.value).toBe('Preserve private unsent edit')
  await draw('simple', value)
  const reveal = host.querySelector<HTMLButtonElement>('.conversation-detail-summary button')!
  await act(async () => reveal.click()); expect(shown(systemRow)).toBe(true); expect(shown(peerRow)).toBe(true)
  expect(reveal.getAttribute('aria-expanded')).toBe('true')
})

it.each([4, 64])('does not reindex %i unrelated originals when opening local details', async historySize => {
  const history = Array.from({ length: historySize }, (_, index) =>
    item(`retained-${index}`, { kind: 'assistant-message', messagePhase: 'final' }))
  const progress = (id: string) => item(id, { kind: 'assistant-message', messagePhase: 'progress' })
  const firstProgress = progress('first-progress')
  const value = frame([system, answer, ...history, firstProgress], [])
  const historyRecords = watchArrayEntries(value.records, record => record.rawId.startsWith('retained-'))
  const questionPage = watchArrayEntries(value.page.items, item => item.id.startsWith('retained-'))
  let indexReads = 0
  const originalRecords = value.originalRecords.map(original => original.rawId.startsWith('retained-') ? {
    ...original,
    get records() { indexReads++; return original.records }
  } : original)
  const accepted = { ...value, records: historyRecords.value, page: { ...value.page, items: questionPage.value }, originalRecords }
  await draw('simple', accepted)
  expect(indexReads).toBeGreaterThanOrEqual(historySize)
  expect(historyRecords.reads()).toBeGreaterThanOrEqual(historySize)
  expect(questionPage.reads()).toBeGreaterThanOrEqual(historySize)
  const answerRow = node('answer'), text = answerRow.querySelector('p')!.firstChild!
  const range = document.createRange()
  range.selectNodeContents(text)
  await act(async () => { getSelection()!.addRange(range); document.dispatchEvent(new Event('selectionchange')) })
  const control = host.querySelector<HTMLButtonElement>('.conversation-detail-summary button')!
  expect(control.getAttribute('aria-expanded')).toBe('false')
  indexReads = 0
  historyRecords.reset()
  questionPage.reset()
  await act(async () => control.click())
  expect(control.getAttribute('aria-expanded')).toBe('true')
  expect(node('answer')).toBe(answerRow)
  expect(getSelection()!.getRangeAt(0)).toBe(range)
  expect(indexReads, 'Local details must not rebuild the accepted original index').toBe(0)
  expect.soft(historyRecords.reads(), 'Local details must not rescan the accepted display records').toBe(0)
  expect.soft(questionPage.reads(), 'Local details must not rescan the accepted question page').toBe(0)

  const nextProgress = progress('next-progress')
  const next = item('next', { kind: 'assistant-message', messagePhase: 'final' })
  const linked = { ...snapshot('next-hook'), content: 'Original linked snapshot',
    conversation: { sameEvent: { hostId: 'local', agentSessionId: sid, source: { kind: 'native' as const, ...source, recordId: next.id } } } }
  const updated = frame([system, answer, ...history, firstProgress, nextProgress, next], [linked])
  const nextOriginals = updated.originalRecords.filter(original => [nextProgress.id, next.id, linked.id].includes(original.rawId))
  await draw('simple', { ...updated, originalRecords: [...originalRecords, ...nextOriginals] })
  expect(indexReads).toBeGreaterThanOrEqual(historySize)
  expect(node(firstProgress.id).querySelector('[data-message-continuation]')).toBeNull()
  expect(node(nextProgress.id).querySelector('[data-message-continuation="true"]'),
    'A new accepted progress message must continue the preceding message').not.toBeNull()
  const original = host.querySelector<HTMLDetailsElement>('[data-original-contribution]')
  expect(original, 'The accepted frame must expose its new linked contribution').not.toBeNull()
  await act(async () => { original!.open = true; original!.dispatchEvent(new Event('toggle')) })
  expect(original!.querySelector('.log-turn__body')?.textContent).toBe(linked.content)
  expect(node('answer')).toBe(answerRow)
  expect(getSelection()!.getRangeAt(0)).toBe(range)
})

it.each(['within a record', 'across the reader boundary'])('keeps selected raw detail %s when the preference changes', async scope => {
  const value = frame([system, peer], [])
  await draw('system', value)
  await openUsageProcess()
  const row = node('system'), head = row.querySelector<HTMLButtonElement>('[data-observation-step-id]')!
  await act(async () => head.click())
  const body = row.querySelector('.log-turn__body')!, text = body.querySelector('p')!.firstChild!
  const range = document.createRange()
  range.selectNodeContents(text)
  if (scope === 'across the reader boundary') {
    const before = document.createTextNode('Outside reader')
    host.prepend(before)
    range.setStart(before, 0)
  }
  await act(async () => { getSelection()!.addRange(range); document.dispatchEvent(new Event('selectionchange')) })
  const reader = host.querySelector('.conversation-native-thread')!
  const queries = vi.spyOn(reader, 'querySelectorAll')
  await draw('simple', value)
  expect(shown(row), 'selected-original-remains-readable-after-tier-change').toBe(true)
  expect(shown(node('peer'))).toBe(false)
  expect(row.querySelector('.log-turn__body')).toBe(body); expect(getSelection()!.getRangeAt(0)).toBe(range)
  expect(range.endContainer).toBe(text); expect(getSelection()!.toString()).toContain('Original system')
  if (scope === 'within a record') {
    expect(queries.mock.calls.filter(([selector]) => selector === '[data-conversation-layout-key]')).toHaveLength(0)
  }
})

it('protects the original detail from reading facts without querying document selection again', async () => {
  await draw('system')
  await openUsageProcess()
  const reader = host.querySelector<HTMLElement>('.conversation-native-thread')!
  const original = node('system').closest<HTMLElement>('[data-conversation-layout-key]')!
  const target = original.querySelector<HTMLButtonElement>('button')!
  const key = original.dataset.conversationLayoutKey!
  const selection = vi.spyOn(window, 'getSelection')
  const focus = vi.spyOn(document, 'activeElement', 'get')
  expect(protectedConversationDetailRecords(reader, new Set([key]), {
    focused: null, isCollapsed: false, rangeCount: 1,
    ranges: [{ start: target, startOffset: 0, end: target, endOffset: target.childNodes.length }],
  })).toEqual(new Set([key]))
  expect(protectedConversationDetailRecords(reader, new Set([key]), {
    focused: target, isCollapsed: true, rangeCount: 0, ranges: [],
  })).toEqual(new Set([key]))
  expect(selection).not.toHaveBeenCalled()
  expect(focus).not.toHaveBeenCalled()
})

it.each(['before', 'while'])('retains the selected original detail when the preference changes %s parking', async timing => {
  const value = frame([system, peer], [])
  await draw('system', value)
  await openUsageProcess()
  const row = node('system')
  await act(async () => row.querySelector<HTMLButtonElement>('[data-observation-step-id]')!.click())
  const body = row.querySelector('.log-turn__body')!
  const range = document.createRange()
  range.selectNodeContents(body.querySelector('p')!.firstChild!)
  await act(async () => { getSelection()!.addRange(range); document.dispatchEvent(new Event('selectionchange')) })
  if (timing === 'before') await draw('simple', value)
  expect(shown(row)).toBe(true)
  await draw('simple', value, false)
  expect(shown(row)).toBe(true)
  await draw('simple', value)
  expect(row.querySelector('.log-turn__body')).toBe(body)
  expect(getSelection()!.getRangeAt(0)).toBe(range)
  await act(async () => { getSelection()!.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')) })
  expect(shown(row)).toBe(false)
})

it('does no record enumeration for outside selection and keeps local keyboard focus', async () => {
  const value = frame()
  await draw('system', value)
  await openUsageProcess()
  const row = node('system')
  const head = row.querySelector<HTMLButtonElement>('[data-observation-step-id]')!
  const text = document.createTextNode('Outside reader')
  host.append(text)
  const range = document.createRange()
  range.selectNodeContents(text)
  await act(async () => { head.focus(); getSelection()!.addRange(range); document.dispatchEvent(new Event('selectionchange')) })
  const reader = host.querySelector('.conversation-native-thread')!
  const queries = vi.spyOn(reader, 'querySelectorAll')
  await draw('simple', value)
  expect(document.activeElement).toBe(head)
  expect(getSelection()!.getRangeAt(0)).toBe(range)
  expect(shown(row)).toBe(true)
  expect(shown(node('peer'))).toBe(false)
  expect(queries.mock.calls.filter(([selector]) => selector === '[data-conversation-layout-key]'),
    'outside selection must not enumerate reader records').toHaveLength(0)
})

it.each(['text endpoints', 'element offsets'] as const)('keeps a range across original records by %s without enumerating the rest of the reader', async endpoints => {
  const history = Array.from({ length: 24 }, (_, index) => item(`history-${index}`, { kind: 'assistant-message', messagePhase: 'final' }))
  const value = frame([answer, system, ...history, peer], [])
  await draw('system', value)
  await openUsageProcess()
  const row = node('system'), head = row.querySelector<HTMLButtonElement>('[data-observation-step-id]')!
  await act(async () => head.click())
  const start = node('answer').querySelector('p')!.firstChild!
  const end = row.querySelector('.log-turn__body p')!.firstChild!
  const reader = host.querySelector('.conversation-native-thread')!
  const range = document.createRange()
  if (endpoints === 'text endpoints') {
    range.setStart(start, 0); range.setEnd(end, end.textContent!.length)
  } else {
    const readerChild = (node: Node) => {
      while (node.parentNode !== reader) node = node.parentNode!
      return node
    }
    range.setStartBefore(readerChild(start)); range.setEndAfter(readerChild(end))
  }
  await act(async () => { getSelection()!.addRange(range); document.dispatchEvent(new Event('selectionchange')) })
  const queries = vi.spyOn(reader, 'querySelectorAll')
  await draw('simple', value)
  expect(shown(row)).toBe(true)
  expect(shown(node('peer'))).toBe(false)
  expect(getSelection()!.getRangeAt(0)).toBe(range)
  expect(queries.mock.calls.filter(([selector]) => selector === '[data-conversation-layout-key]'),
    'a range between two originals must not enumerate the entire reader').toHaveLength(0)
})
