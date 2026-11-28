// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionHistoryPage, AgentTimelineItem } from '@agentmux/core'
import { conversationMessageSourceKey } from '@agentmux/client-ui/conversation-message-location'
import { StaticConversationView as ConversationView } from './helpers/conversation-static-fixture'
import { ClientUiProvider, type ClientUiPlatform } from '@agentmux/client-ui/platform'
import { fixtureEpoch as _historyFixtureEpoch } from '../../../test/fixture-values.mjs'

const sid = 'collected-reply-session', source = { providerId: 'codex', nativeSessionId: 'collected-native' }
const ref = { hostId: 'local', agentSessionId: sid, source: { kind: 'native' as const, ...source, recordId: 'original' } }
const page = (read: boolean, text = 'Original native reply'): AgentSessionHistoryPage => ({ agentSessionId: sid, sourceHostId: 'local', source,
  items: read ? [{ id: 'original', kind: 'assistant-message', contentParts: [{ kind: 'text', text }] }] : [], nextCursor: null })
const hook = (conversation?: AgentTimelineItem['conversation']): AgentTimelineItem => ({ id: 'hook', agentSessionId: sid, kind: 'assistant_message', source: 'native-hook', status: 'complete', createdAt: _historyFixtureEpoch(0, 0, 1), updatedAt: _historyFixtureEpoch(0, 0, 1), title: 'Observed original', eventName: 'Stop', content: 'Complete Hook reply', ...(conversation ? { conversation } : {}) })
let root: Root, host: HTMLDivElement
const copyText = vi.fn<ClientUiPlatform['copyText']>(async () => true)
const platform: ClientUiPlatform = { copyText, overlayContainer: () => document.body, bindComposerFocus: () => () => {}, renderMessageAvatar: () => null, renderProjectIcon: () => null, renderProjectLabel: () => null, renderIcon: () => null }
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); copyText.mockClear(); host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(async () => { getSelection()?.removeAllRanges(); await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
async function render(item: AgentTimelineItem, read: boolean, nativeSource = true, nativeText?: string) {
  await act(async () => root.render(<ClientUiProvider platform={platform}><ConversationView sessionId={sid} executionHostId="remote-route" page={nativeSource ? page(read, nativeText) : null} timeline={{ agentSessionId: sid, sourceHostId: 'local', revision: 1, items: [item] }} /></ClientUiProvider>))
  const expand = host.querySelector<HTMLButtonElement>('[data-captured-reply-observation] button[aria-expanded="false"]')
  if (expand) await act(async () => expand.click())
}
it('opens an independent reply snapshot as original evidence without a second speech card', async () => {
  const item = hook()
  await render(item, true, true, item.content)
  const row = host.querySelector('[data-captured-reply-observation]')!
  expect(row.textContent).toContain('回复快照')
  expect(row.querySelector('.log-turn__body')?.textContent).toBe(item.content)
  expect(row.querySelector('.log-turn__sender, .log-turn__avatar')).toBeNull()
  expect(host.querySelectorAll('.log-turn__sender')).toHaveLength(1)
  expect(row.querySelector('.log-turn')?.getAttribute('data-conversation-author')).toBe('{"kind":"unknown"}')
  const provenance = row.querySelector('[data-conversation-source="native-hook"]')!
  expect(provenance.textContent).toBe('CLI 事件回报')
  expect(provenance.getAttribute('title')).toContain('原事件：Stop')
  expect(row.textContent).not.toContain('跨来源关联未确认')
  await act(async () => row.querySelector<HTMLButtonElement>('[aria-label="Message details"]')!.click())
  const details = row.querySelector('.conversation-input-details__body')!
  expect(details.textContent).toContain('原事件未记录回复作者')
  expect(details.textContent).toContain('具体回调及安装方式须查原始回执')
  expect(details.textContent).toContain('Stop')
  expect(row.querySelector('[data-conversation-source-role]')?.getAttribute('title')).toContain('事件回报附带的回复文本快照；不单独代表一次新发言。')
  expect(row.querySelector('.log-row__title, .conversation-reply-observation__notice')).toBeNull()
  expect(row.textContent).not.toContain('回复观察')
  await act(async () => row.querySelector<HTMLButtonElement>('[aria-label="Copy message"]')!.click())
  expect(copyText).toHaveBeenCalledTimes(1)
  expect(copyText.mock.calls[0]?.[0]).toBe('Complete Hook reply')
  expect(host.querySelectorAll('[data-conversation-event-id]')).toHaveLength(2)
})
it.each([true, false])('uses only Core recorded target coverage when the observed native target is read=%s', async read => {
  await render(hook({ observes: ref }), read)
  const notice = host.querySelector('[data-conversation-source-role]')!.getAttribute('title')!
  expect(notice).toContain('事件回报附带的回复文本快照；不单独代表一次新发言。')
  if (read) {
    expect(notice).not.toContain('尚未读到')
    expect(notice).not.toContain('尚未确认')
    expect(host.textContent).not.toContain('跨来源关联未确认')
  } else expect(notice).toContain('对应的原始记录尚未读到。')
  expect(host.textContent).toContain('Complete Hook reply')
})
it('a sole directly readable Hook collection does not invent an unconfirmed native counterpart', async () => {
  await render(hook(), false, false)
  expect(host.querySelector('[data-conversation-source-role]')?.getAttribute('title')).toBe('事件回报附带的回复文本快照；不单独代表一次新发言。')
  expect(host.textContent).toContain('Complete Hook reply')
})

it('uses the linked original disclosure itself to read the captured reply', async () => {
  await render(hook({ sameEvent: ref }), true)
  const original = host.querySelector<HTMLDetailsElement>('[data-original-contribution]')!
  expect(original.querySelector('.log-turn__body')).toBeNull()
  await act(async () => { original.open = true; original.dispatchEvent(new Event('toggle')) })
  expect(original.querySelector('[data-conversation-role="observation"] .log-turn__body')?.textContent).toBe('Complete Hook reply')
  expect(original.querySelector('[data-captured-reply-observation], .log-turn__sender')).toBeNull()
  expect(host.querySelectorAll('.log-turn__sender')).toHaveLength(1)
})

it('preserves the original focus and body when a later snapshot joins, without hiding a failure', async () => {
  const first = hook()
  const second = { ...hook(), id: 'second', createdAt: first.createdAt + 1 }
  const failure: AgentTimelineItem = { ...hook(), id: 'failure', status: 'failed', createdAt: first.createdAt + 2 }
  const third = { ...hook(), id: 'third', createdAt: first.createdAt + 3 }
  const draw = async (items: AgentTimelineItem[]) => {
    await act(async () => root.render(<ClientUiProvider platform={platform}>
      <ConversationView sessionId={sid} executionHostId="remote-route" page={page(true)}
        timeline={{ agentSessionId: sid, sourceHostId: 'local', revision: items.length, items }} />
    </ClientUiProvider>))
  }
  await draw([first])
  const firstButton = host.querySelector<HTMLButtonElement>('[data-captured-reply-observation="hook"] button')!
  await act(async () => { firstButton.focus(); firstButton.click() })
  const body = host.querySelector('[data-captured-reply-observation="hook"] .log-turn__body')!
  const selection = getSelection()!, range = document.createRange()
  range.selectNodeContents(body)
  selection.addRange(range)
  const synchronousSelection = vi.spyOn(selection, 'isCollapsed', 'get')
  await draw([first, second, failure, third])
  const summary = host.querySelector<HTMLButtonElement>('[data-conversation-reply-snapshot-summary]')!
  expect(summary.textContent).toContain('2 条')
  expect(summary.getAttribute('aria-expanded')).toBe('true')
  expect(host.querySelector('[data-captured-reply-observation="hook"] .log-turn__body')).toBe(body)
  expect(document.activeElement).toBe(firstButton)
  expect(selection.getRangeAt(0)).toBe(range)
  expect(synchronousSelection).not.toHaveBeenCalled()
  synchronousSelection.mockRestore()
  await act(async () => { selection.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')) })

  await act(async () => { summary.focus(); summary.click() })
  expect(body.closest('[hidden]')).not.toBeNull()
  expect(host.querySelector('[data-captured-reply-observation="second"]')?.closest('[hidden]')).not.toBeNull()
  expect(host.querySelector('[data-captured-reply-observation="failure"]')?.closest('[hidden]')).toBeNull()
  expect(host.querySelector('[data-captured-reply-observation="third"]')?.closest('[hidden]')).toBeNull()
})

it('keeps a previously read singleton mounted when a folded group forms after blur', async () => {
  const first = hook()
  const draw = async (items: AgentTimelineItem[]) => {
    await act(async () => root.render(<ClientUiProvider platform={platform}>
      <ConversationView sessionId={sid} executionHostId="remote-route" page={page(true)}
        timeline={{ agentSessionId: sid, sourceHostId: 'local', revision: items.length, items }} />
    </ClientUiProvider>))
  }
  await draw([first])
  const toggle = host.querySelector<HTMLButtonElement>('[data-captured-reply-observation="hook"] button')!
  await act(async () => { toggle.focus(); toggle.click() })
  const original = host.querySelector('[data-captured-reply-observation="hook"] .log-turn__body')!
  expect(original.textContent).toContain('Complete Hook reply')
  await act(async () => toggle.click())
  await act(async () => toggle.blur())
  await draw([first, { ...first, id: 'next', createdAt: first.createdAt + 1 }])
  const summary = host.querySelector<HTMLButtonElement>('[data-conversation-reply-snapshot-summary]')!
  expect(summary.getAttribute('aria-expanded')).toBe('false')
  expect(original.isConnected).toBe(true)
  expect(host.querySelector('[data-captured-reply-observation="next"]')).toBeNull()
  await act(async () => summary.click())
  await act(async () => toggle.click())
  expect(host.querySelector('[data-captured-reply-observation="hook"] .log-turn__body')).toBe(original)
  expect(original.closest('[hidden],[inert]')).toBeNull()
})

it('checks the folded state once per group in a dense sequence of snapshots', async () => {
  const size = 64
  const originals = Array.from({ length: size }, (_, index) => ({
    ...hook(), id: `snapshot-cost-${index}`, createdAt: _historyFixtureEpoch(0, 0, index + 1)
  }))
  const has = Set.prototype.has
  let checks = 0
  const lookup = vi.spyOn(Set.prototype, 'has').mockImplementation(function (this: Set<unknown>, key: unknown) {
    if (this.size === 0 && typeof key === 'string' && key.includes('snapshot-cost-')) checks += 1
    return has.call(this, key)
  })
  try {
    await act(async () => root.render(<ClientUiProvider platform={platform}>
      <ConversationView sessionId={sid} executionHostId="remote-route" page={page(true)}
        timeline={{ agentSessionId: sid, sourceHostId: 'local', revision: 1, items: originals }} />
    </ClientUiProvider>))
  } finally { lookup.mockRestore() }
  const summary = host.querySelector('[data-conversation-reply-snapshot-summary]')!
  expect(summary.textContent).toContain(`${size} 条`)
  expect(summary.getAttribute('aria-expanded')).toBe('false')
  expect(host.querySelectorAll('[data-captured-reply-observation]')).toHaveLength(0)
  expect(host.querySelectorAll('[data-conversation-snapshot-original]')).toHaveLength(0)
  expect(checks).toBeGreaterThanOrEqual(size)
  expect(checks).toBeLessThanOrEqual(size * 12)
})

it('opens a cold group at the exact snapshot and retains only visited originals on a folded append', async () => {
  const items = ['first', 'second', 'third', 'fourth'].map((id, index) => ({
    ...hook(), id, createdAt: _historyFixtureEpoch(0, 0, index + 1), content: `Original ${id}`
  }))
  const draw = async (count: number, target?: string) => {
    const key = target && conversationMessageSourceKey(sid, { kind: 'captured', recordId: target })
    await act(async () => root.render(<ClientUiProvider platform={platform}>
      <ConversationView sessionId={sid} executionHostId="remote-route" page={page(true)} locatedMessageKey={key ?? null}
        timeline={{ agentSessionId: sid, sourceHostId: 'local', revision: count, items: items.slice(0, count) }} />
    </ClientUiProvider>))
  }
  await draw(2)
  await draw(3)
  const summary = host.querySelector<HTMLButtonElement>('[data-conversation-reply-snapshot-summary]')!
  expect(summary.getAttribute('aria-controls')).toBeNull()
  expect(host.querySelector('[data-captured-reply-observation]')).toBeNull()
  await draw(3, 'second')
  const body = () => host.querySelector('[data-captured-reply-observation="second"] .log-turn__body')
  const original = body()!
  expect(original.textContent).toContain('Original second')
  expect(original.closest('[hidden],[inert]')).toBeNull()
  expect(host.querySelectorAll('[data-captured-reply-observation] .log-turn__body')).toHaveLength(1)
  expect(summary.getAttribute('aria-expanded')).toBe('true')
  expect(summary.getAttribute('aria-controls')!.split(' ').map(id => document.getElementById(id)))
    .toEqual([...host.querySelectorAll('[data-conversation-snapshot-original]')])
  await draw(3)
  await act(async () => summary.click())
  await draw(4)
  expect(summary.getAttribute('aria-expanded')).toBe('false')
  expect(host.querySelector('[data-captured-reply-observation="fourth"]')).toBeNull()
  expect(body()).toBe(original)
  await act(async () => summary.click())
  expect(host.querySelectorAll('[data-captured-reply-observation]')).toHaveLength(4)
  expect(body()).toBe(original)
  expect(original.closest('[hidden],[inert]')).toBeNull()
})

it('preserves explicit Agent authors without promoting an unrecorded snapshot author', async () => {
  await render({ ...hook(), authorAgentSessionId: 'recorded-agent' }, true)
  expect(host.querySelector('[data-captured-reply-observation]')).toBeNull()
  const known = [...host.querySelectorAll<HTMLElement>('[data-conversation-author]')].find(row => row.dataset.conversationAuthor === '{"kind":"agent","agentSessionId":"recorded-agent"}')!
  expect(known).not.toBeUndefined()
  expect(known.getAttribute('data-speaker-role')).toBe('agent')
  expect(known.textContent).toContain('recorded-agent')
  expect(known.textContent).not.toContain('作者未记录')
})

it('keeps the original Core cycle diagnostic at its source scope with all bodies', async () => {
  const original = page(true).items[0]!
  const cycleRef = (recordId: string) => ({ ...ref, source: { ...ref.source, recordId } })
  const cyclic: AgentSessionHistoryPage = { ...page(true), items: [
    { ...original, id: 'cycle-a', conversation: { sameEvent: cycleRef('cycle-b') } },
    { ...original, id: 'cycle-b', contentParts: [{ kind: 'text', text: 'Other complete native original' }], conversation: { sameEvent: cycleRef('cycle-a') } }
  ] }
  await act(async () => root.render(<ClientUiProvider platform={platform}><ConversationView sessionId={sid} executionHostId="remote-route" page={cyclic} timeline={{ agentSessionId: sid, sourceHostId: 'local', revision: 1, items: [hook()] }} /></ClientUiProvider>))
  expect(host.querySelector('[data-conversation-gap="CONVERSATION_RELATION_CYCLE"]')).not.toBeNull()
  expect(host.textContent).toContain('Original native reply')
  expect(host.textContent).toContain('Other complete native original')
  expect(host.textContent).not.toContain('跨来源关联未确认')
})
