import { fixturePath as _historyFixturePath } from "../../../test/fixture-values.mjs"
import { fixtureIso as _hygiene_fixtureIso, fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { nativeHistoryFixture, jsonl } from '../../../packages/core/test/fixtures/native-history-session'
import { AgentProviderRegistry } from '../../../packages/core/src/agent-provider'
import { projectSessionUserMessages } from '@agentmux/core/session-user-messages'
import { ClientUiProvider, type ClientUiPlatform } from '@agentmux/client-ui/platform'
import { conversationMessageSourceKey } from '@agentmux/client-ui/conversation-message-location'
import { api } from '../src/renderer/src/lib/api'
import { ActivityView } from '../src/renderer/src/components/ActivityView'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import { activityReadingProps, ReadingRulerResizeObserver } from './helpers/activity-reading-props'
import { inspectConversationConsumers } from '../src/renderer/src/lib/conversation-consumer-observation'
import type { ComponentProps } from 'react'
import type { PastedImage } from '@agentmux/client-ui/pasted-images'
import type { AgentTimelineItem } from '@agentmux/core'

const copies: string[] = []
const platform: ClientUiPlatform = { copyText: async text => { copies.push(text); return true }, overlayContainer: () => document.body,
  bindComposerFocus: () => () => {}, renderMessageAvatar: () => null, renderProjectIcon: () => null,
  renderProjectLabel: () => null, renderIcon: () => null }
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true,
  IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
  ResizeObserver: ReadingRulerResizeObserver })
const fixtures: Awaited<ReturnType<typeof nativeHistoryFixture>>[] = []
afterEach(async () => { await Promise.all(fixtures.splice(0).map(f => f.close())); copies.length = 0; vi.restoreAllMocks() })
const raw = (uuid: string, content: string) => ({ sessionId: 'native-main', uuid, type: 'user', message: { role: 'user', content }, timestamp: _hygiene_fixtureIso(24257387486) })
const captured = (id: string, content: string, status: AgentTimelineItem['status'] = 'complete'): AgentTimelineItem => ({
  id, agentSessionId: 'private-agent', kind: 'user_message', source: 'user', status,
  createdAt: Date.parse(_hygiene_fixtureIso(24257380780)), updatedAt: Date.parse(_hygiene_fixtureIso(24257380780)), title: 'Submitted input', content
})
async function fixture(records: unknown[], receipts: AgentTimelineItem[] = []) {
  const f = await nativeHistoryFixture('claude', jsonl(records)); fixtures.push(f)
  for (const item of receipts) await f.store.applyTimelineMutation({ type: 'append', agentSessionId: 'private-agent', item })
  const timeline = await f.client.sessionTimeline('private-agent')
  const page = await f.client.sessionHistoryPage('private-agent')
  let stream = (await f.store.readCapturedHistory('private-agent', { limit: 1 })).stream
  return { ...f, timeline, page, get stream() { return stream },
    async publish(item: AgentTimelineItem) {
      await f.client['persistAndPublishTimeline']({ type: 'upsert', agentSessionId: 'private-agent', item },
        { source: 'agentmux', observedAt: item.updatedAt }, 'local')
      stream = (await f.store.readCapturedHistory('private-agent', { limit: 1 })).stream
    } }
}
async function mount(f: Awaited<ReturnType<typeof fixture>>,
  run: (node: HTMLDivElement, update: (props?: Partial<ComponentProps<typeof ActivityView>>) => Promise<void>) => Promise<void>,
  extras: Partial<ComponentProps<typeof ActivityView>> = {}) {
  const node = document.createElement('div'); document.body.append(node)
  const root = createRoot(node)
  const closes: Array<() => unknown | Promise<unknown>> = []
  await desktopConversationReadBridge(f, closes)
  const reference = { kind: 'agent' as const, hostId: 'local', agentSessionId: 'private-agent', run: { runId: 'private-run' } }
  const reading = { reference, identity: 'same-source', enabled: true, opened: true }
  const props: ComponentProps<typeof ActivityView> = { ...activityReadingProps({ control: reference }), conversationReading: reading, ...extras }
  const update = async (next: Partial<ComponentProps<typeof ActivityView>> = {}) => {
    Object.assign(props, next)
    await act(async () => { root.render(<ClientUiProvider platform={platform}><ActivityView {...props} /></ClientUiProvider>); for (let i = 0; i < 6; i++) await Promise.resolve() })
    if (props.conversationReading?.enabled) await vi.waitFor(async () => {
      await act(async () => { await Promise.resolve() })
      const consumer = inspectConversationConsumers(reference).consumers[0]
      expect(consumer?.accepted).toBeTruthy(); expect(consumer?.loading).toBe(false); expect(consumer?.inFlight).toBe(false)
      expect(consumer?.accepted?.checkpoint.frontier.cuts).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'captured', epoch: f.stream.epoch, sequence: f.stream.sequence })
      ]))
    })
  }
  try { await update(); await run(node, update) }
  finally { await act(async () => root.unmount()); node.remove(); for (const close of closes.reverse()) await close() }
}
const disclosure = (node: HTMLElement) => node.querySelector<HTMLDetailsElement>('.activity-feed__observations')!
const visibleInputs = (node: HTMLElement) => [...node.querySelectorAll<HTMLElement>('.log-turn[data-speaker-role="human"]')]
  .filter(n => !n.closest('details:not([open]), [hidden], [inert]'))
async function rendered<T extends HTMLElement = HTMLElement>(node: ParentNode, selector: string) {
  return vi.waitFor(async () => {
    await act(async () => {})
    const target = node.querySelector<T>(selector)
    expect(target, selector).not.toBeNull()
    return target!
  })
}
async function openStep(node: ParentNode, id: string) {
  const selector = `[data-deferred-process-id="${id}"] > button`
  expect(node.querySelector(selector)).toBeNull()
  await act(async () => node.querySelector<HTMLButtonElement>('.wf-head')!.click())
  const step = await rendered<HTMLButtonElement>(node, selector)
  expect(step.getAttribute('aria-expanded')).toBe('false')
  await act(async () => step.click())
}
async function openReply(node: ParentNode, id: string) {
  const target = await rendered(node, `[data-captured-reply-observation="${id}"]`)
  const toggle = target.querySelector<HTMLButtonElement>('[aria-expanded]')!
  if (toggle.getAttribute('aria-expanded') === 'false') await act(async () => toggle.click())
  return target.querySelector<HTMLElement>('.log-turn')!
}

it('native and distinct captured bodies retain their exact original sources and local full-body Copy', async () => {
  const body = 'same launch request'
  const f = await fixture([raw('native-launch', body)], [captured('capture-launch', body)])
  await mount(f, async node => {
    expect(disclosure(node)).toBeNull()
    await rendered(node, '[data-native-record-id="native-launch"] .log-turn__body')
    expect(f.timeline.items[0]!.createdAt).toBeLessThan(f.page.items[0]!.startedAt!)
    expect(visibleInputs(node).map(n => n.dataset.messageId)).toEqual(['captured:capture-launch', 'native:claude:native-main:native-launch'])
    const receipt = node.querySelector<HTMLElement>('[data-message-id="captured:capture-launch"]')!
    expect(receipt).not.toBeNull()
    expect(receipt.closest('details:not([open])')).toBeNull()
    expect(receipt.querySelector('.log-turn__body')!.textContent).toBe(body)
    await act(async () => { (receipt.querySelector('[aria-label="Copy message"]') as HTMLButtonElement).click(); await Promise.resolve() })
    expect(copies).toEqual([body])
    expect(node.querySelector('[data-message-id="captured:capture-launch"]')).toBe(receipt)
    f.controls.forEach(c => expect(c).not.toHaveBeenCalled())
  })
})

it('same-body native IDs and terminal-only speech stay visible; page-outside input projection remains native', async () => {
  const f = await fixture([raw('native-1', 'same input'), raw('native-2', 'same input')])
  const page = await f.client.sessionHistoryPage('private-agent', { limit: 1 })
  expect(page.items.map(item => item.id)).toEqual(['native-2'])
  const messages = projectSessionUserMessages({ agentSessionId: 'private-agent', historyPage: f.page, timeline: f.timeline })
  expect(messages.every(m => m.author.kind === 'unknown' && m.source.kind === 'native')).toBe(true)
  await mount(f, async node => {
    expect(disclosure(node)).toBeNull()
    await rendered(node, '[data-native-record-id="native-2"] .log-turn__body')
    expect(visibleInputs(node).map(n => n.dataset.messageId).sort()).toEqual(['native:claude:native-main:native-1', 'native:claude:native-main:native-2'])
    expect(visibleInputs(node).every(n => n.dataset.messageBubble === 'true')).toBe(true)
    expect(visibleInputs(node).map(n => n.querySelector('.log-turn__body')!.textContent)).toEqual(['same input', 'same input'])
  })
})

it('failed and unverified input states are visible beside their original bodies without Timeline duplicates', async () => {
  const f = await fixture([raw('native', 'old native body')], [captured('failed', 'failed submission', 'failed'), captured('pending', 'pending submission', 'streaming')])
  const device: AgentTimelineItem = { id: 'device-operation:filtered', agentSessionId: 'private-agent', kind: 'system_message',
    source: 'agentmux', status: 'failed', createdAt: 1, updatedAt: 1, title: 'Diagnostic', content: 'not conversation' }
  await f.publish(device)
  await mount(f, async node => {
    expect(disclosure(node)).toBeNull()
    await rendered(node, '[data-native-record-id="native"] .log-turn__body')
    const system = node.querySelector<HTMLElement>('[data-message-id="device-operation:filtered"]')!
    expect(system).not.toBeNull(); expect(system.dataset.speakerRole).toBe('system')
    expect(system.querySelector('.log-turn__system-toggle')).toBeNull()
    expect(system.querySelector('.log-turn__event-reading .log-turn__body')?.textContent).toBe(device.content)
    expect((await f.store.loadTimeline('private-agent')).items.find(item => item.id === device.id)).toEqual(device)
    expect(visibleInputs(node).map(n => n.querySelector('.log-turn__body')?.textContent)).toEqual(['failed submission', 'pending submission', 'old native body'])
    expect(node.querySelector('[data-message-id="captured:failed"]')!.textContent).toContain('Failed')
    expect(node.querySelector('[data-message-id="captured:pending"]')!.textContent).toContain('Unverified')
  })
})

it('native unavailable keeps submitted original and retries the same source without Run control', async () => {
  const f = await fixture([raw('recovered', 'recovered original')], [captured('capture-only', 'submitted original')])
  const unavailable = { ...f.session, nativeHandle: { kind: 'provider' as const, providerId: 'claude', sessionId: 'native-main' } }
  await f.store.compareAndSwap(f.session, unavailable)
  let error: Error | null = null
  try { await f.client.sessionHistoryPage('private-agent') } catch (cause) { error = cause as Error }
  expect(error).not.toBeNull()
  await mount(f, async node => {
    const retry = '.conversation-reading-retry[aria-label="Retry reading"]:not([disabled])'
    const button = await rendered<HTMLButtonElement>(node, retry)
    expect(node.textContent).toContain(error!.message)
    expect(disclosure(node)).toBeNull()
    expect(visibleInputs(node)).toHaveLength(1)
    const receipt = node.querySelector('[data-message-id="captured:capture-only"]')!
    expect(receipt.querySelector('.log-turn__body')!.textContent).toBe('submitted original')
    const reference = { hostId: 'local', agentSessionId: f.session.agentSessionId }
    const consumer = () => inspectConversationConsumers(reference).consumers[0]!
    const source = { providerId: 'claude', nativeSessionId: 'native-main' }
    expect(consumer().accepted!.checkpoint.frontier.cuts.map(cut => cut.kind)).toEqual(['captured'])
    const openings = () => vi.mocked(api.conversation.readAgentConversation).mock.calls
      .map(([address]) => address).filter(address => !address.view && !address.cursor)
    const before = openings().length
    await act(async () => button.click())
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(openings()[before]).toMatchObject({ ...reference, nativeSource: source })
      const state = consumer()
      expect(state).toMatchObject({
        loading: false, inFlight: false, dirty: false, watch: { bound: true, binding: false, windowId: state.accepted!.id }
      })
    })
    expect(node.textContent).toContain(error!.message)
    expect(node.querySelector('[data-message-id="captured:capture-only"]')).toBe(receipt)
    await f.store.compareAndSwap(unavailable, f.session)
    const second = await rendered<HTMLButtonElement>(node, retry)
    await act(async () => second.click())
    const original = await rendered(node, '[data-native-record-id="recovered"] .log-turn__body')
    expect(original.textContent).toBe('recovered original')
    expect(openings().slice(before)).toEqual(Array(2).fill(expect.objectContaining({ ...reference, nativeSource: source })))
    expect(consumer().accepted!.checkpoint.frontier.cuts.find(cut => cut.kind === 'native')).toMatchObject({ checkpoint: { source } })
    expect(node.textContent).not.toContain(error!.message)
    expect(node.querySelector('[data-message-id="captured:capture-only"]')).toBe(receipt)
    f.controls.forEach(c => expect(c).not.toHaveBeenCalled())
  })
})

it('visible captured images read immediately and hidden late bytes are discarded without hiding body', async () => {
  const path = _hygiene_fixturePath("controlled/.agentmux/pasted/native.png"), next = _hygiene_fixturePath("controlled/.agentmux/pasted/new.png")
  const f = await fixture([raw('native-image', path)], [
    { ...captured('capture-image', 'Image description\n'.repeat(16) + path), authorHuman: true }
  ])
  const image: PastedImage = { dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=' }
  const pending: Array<(value: PastedImage | null) => void> = []
  const reader = vi.fn((_path: string) => new Promise<PastedImage | null>(resolve => pending.push(resolve)))
  await mount(f, async (node, update) => {
    const capturedRow = await rendered(node, '[data-message-id="captured:capture-image"]')
    const details = capturedRow.querySelector<HTMLDetailsElement>('.message-disclosure')!
    expect(details.open).toBe(false)
    await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
    expect(details.querySelector('.message-disclosure__body:not([hidden]) .log-turn__body')).not.toBeNull()
    await rendered(node, '[data-native-record-id="native-image"] .log-turn')
    for (const owner of [node.querySelector('[data-native-record-id="native-image"]')!, capturedRow]) {
      const reveal = owner.querySelector<HTMLButtonElement>('.conversation-progressive-body__placeholder button')
      if (reveal) await act(async () => reveal.click())
    }
    expect(reader.mock.calls).toEqual([[path], [path]])
    const native = node.querySelector('[data-message-id="native:claude:native-main:native-image"]')!
    const capturedNode = node.querySelector('[data-message-id="captured:capture-image"]')!
    const body = capturedNode.querySelector('.log-turn__body')!
    await update({ conversationReading: { reference: { hostId: 'local', agentSessionId: 'private-agent' }, identity: 'same-source', enabled: false, opened: true } })
    await act(async () => { pending.forEach(resolve => resolve(image)); await Promise.resolve() })
    expect(native.querySelector('img')).toBeNull()
    expect(capturedNode.querySelector('img')).toBeNull()
    await f.publish(captured('new-image', next))
    await update()
    expect(reader).toHaveBeenCalledTimes(2)
    expect(node.querySelector('[data-message-id="captured:capture-image"]')).toBe(capturedNode)
    expect(capturedNode.querySelector('.log-turn__body')).toBe(body)
    await update({ conversationReading: { reference: { hostId: 'local', agentSessionId: 'private-agent' }, identity: 'same-source', enabled: true, opened: true } })
    const nextRow = await rendered(node, '[data-message-id="captured:new-image"]')
    const reveal = nextRow.querySelector<HTMLButtonElement>('.conversation-progressive-body__placeholder button')
    if (reveal) await act(async () => reveal.click())
    expect(reader.mock.calls.slice(2)).toEqual([[path], [path], [next]])
    await act(async () => { pending.slice(2).forEach(resolve => resolve(image)); await Promise.resolve() })
    expect(native.querySelector('img')?.getAttribute('src')).toBe(image.dataUrl)
    expect(capturedNode.querySelector('img')?.getAttribute('src')).toBe(image.dataUrl)
    expect(details.open).toBe(true)
    expect(capturedNode.querySelector('img')?.closest('details')).toBe(details)
  }, { readPastedImage: reader })
})

it('exact captured reveal and ruler target the visible body, preserving original native nodes and Range', async () => {
  const submission = 'submitted copy\n'.repeat(16) + 'original ending'
  const f = await fixture([raw('native', 'native selected body')], [{ ...captured('capture', submission), authorHuman: true }])
  await mount(f, async (node, update) => {
    const native = await rendered(node, '[data-message-id="native:claude:native-main:native"]')
    const body = native.querySelector('.log-turn__body')!, text = body.querySelector('p')!.firstChild!
    const range = document.createRange(); range.setStart(text, 0); range.setEnd(text, 6)
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range)
    const target = await rendered(node, '[data-message-id="captured:capture"]')
    expect(target.querySelector('.message-disclosure')?.hasAttribute('open')).toBe(false)
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {})
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, width: 400, height: 100, top: 0, bottom: 100, left: 0, right: 400, toJSON() {} })
    const complete = vi.fn(), present = vi.fn(() => true)
    try {
      await update({ revealRequest: { generation: 1, signal: new AbortController().signal, record: { hostId: f.timeline.sourceHostId!, agentSessionId: f.timeline.agentSessionId, source: { kind: 'captured', recordId: 'capture' } }, sourceKey: target.dataset.messageSourceKey!, isCurrent: () => true, present, complete } })
      await vi.waitFor(() => expect(complete).toHaveBeenCalledWith(true, undefined))
      expect(disclosure(node)).toBeNull()
      expect(present).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(target)
      expect(target.querySelector('.message-disclosure[open] .log-turn__body')?.textContent).toContain('original ending')
      expect(node.querySelector('[data-message-id="native:claude:native-main:native"]')).toBe(native)
      expect(native.querySelector('.log-turn__body')).toBe(body)
      expect(range.startContainer).toBe(text); expect(range.toString()).toBe('native')
      await update({ revealRequest: null })
      const slider = node.querySelector<HTMLElement>('[role="slider"]')!
      await act(async () => { slider.focus(); slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })) })
      expect(slider.getAttribute('aria-valuenow')).toBe('2')
      scroll.mockClear()
      await act(async () => { slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })) })
      await vi.waitFor(() => expect(scroll.mock.contexts.some(owner => owner instanceof HTMLElement &&
        (owner === target.closest('.activity-log__segment') || target.contains(owner)))).toBe(true))
      expect(document.activeElement).toBe(slider)
      expect(slider.getAttribute('aria-valuenow')).toBe('1')
      expect(disclosure(node)).toBeNull()
      expect(native.querySelector('.log-turn__body')).toBe(body)
      expect(range.startContainer).toBe(text); expect(range.toString()).toBe('native')
    } finally { selection.removeAllRanges() }
  })
})

it.each(['external', 'local'] as const)('the %s reveal confirms and focuses the exact deferred captured step in a folded group', async mode => {
  const f = await fixture([raw('adjacent-input', 'Selected original text')], [
    { ...captured('target-step', ''), kind: 'tool_call', source: 'native-hook', toolName: 'read', toolOutput: 'original result' },
    ...Array.from({ length: 25 }, (_, index): AgentTimelineItem => {
      const step = captured('later-' + index, ''), time = step.createdAt + index + 1
      return { ...step, kind: 'tool_call', source: 'native-hook', toolName: 'later tool', createdAt: time, updatedAt: time }
    })
  ])
  const record = { hostId: 'local', agentSessionId: 'private-agent', source: { kind: 'captured' as const, recordId: 'target-step' } }
  let local!: Parameters<NonNullable<ComponentProps<typeof ActivityView>['renderReadingTools']>>[1]
  await mount(f, async (node, update) => {
    await vi.waitFor(() => expect(node.querySelector('[data-native-record-id="adjacent-input"] .log-turn__body p')).not.toBeNull())
    const text = node.querySelector('[data-native-record-id="adjacent-input"] .log-turn__body p')!.firstChild!
    const range = document.createRange(); range.selectNodeContents(text)
    const selection = window.getSelection()!
    const head = node.querySelector('.wf-head')!
    expect(head.getAttribute('aria-expanded')).toBe('false')
    expect(node.querySelector('[data-deferred-process-id="target-step"]')).toBeNull()
    vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {})
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, width: 400, height: 100, top: 0, bottom: 100, left: 0, right: 400, toJSON() {} })
    const complete = vi.fn()
    try {
      selection.removeAllRanges(); selection.addRange(range)
      if (mode === 'external') {
        await update({ revealRequest: { generation: 1, signal: new AbortController().signal, record, sourceKey: conversationMessageSourceKey(record.agentSessionId, record.source)!,
          isCurrent: () => true, present: () => true, complete } })
      } else {
        await act(async () => { void local(record).then(result => complete(result.kind === 'located', undefined)) })
      }
      await vi.waitFor(async () => { await act(async () => {}); expect(complete).toHaveBeenCalledWith(true, undefined) })
      const step = node.querySelector('[data-deferred-process-id="target-step"] > button')!
      const addresses = vi.mocked(api.conversation.readAgentConversation).mock.calls.map(([address]) => address)
      expect(addresses.filter(address => address.record)).toEqual([expect.objectContaining({ view: expect.any(String), record, processDetails: 'deferred', limit: 1 })])
      expect(node.querySelectorAll('[data-deferred-process-id]')).toHaveLength(1)
      expect(step.getAttribute('aria-expanded')).toBe('true')
      expect(document.activeElement).toBe(step)
      expect(range.startContainer).toBe(text)
      expect(selection.toString()).toBe('Selected original text')
      f.controls.forEach(control => expect(control).not.toHaveBeenCalled())
    } finally { selection.removeAllRanges() }
  }, { renderReadingTools: (_active, reveal) => { local = reveal; return null } })
})

it('opens and releases an isolated child through strict IPC from a run-qualified Desktop target', async () => {
  const f = await fixture([], [{ ...captured('group-step', ''), kind: 'tool_call', source: 'native-hook', toolOutput: 'private saved result' }])
  let childView: string | null = null
  await mount(f, async node => {
    const head = node.querySelector<HTMLButtonElement>('[data-conversation-process-group] .wf-head')!
    await act(async () => head.click())
    await vi.waitFor(async () => { await act(async () => {}); expect(node.querySelector('[data-deferred-process-id="group-step"]')).not.toBeNull() })
    const requests = vi.mocked(api.conversation.readAgentConversation).mock
    const index = requests.calls.findIndex(([address]) => address.cursor && address.processDetails === 'deferred')
    expect(requests.calls[index]![0]).toEqual({ hostId: 'local', agentSessionId: 'private-agent', processDetails: 'deferred', cursor: expect.any(String), limit: 24, maxBytes: expect.any(Number) })
    childView = (await requests.results[index]!.value).window.view
    expect(childView).toBeTruthy()
  })
  expect(vi.mocked(api.conversation.releaseConversationView).mock.calls.map(([address]) => address)).toContainEqual({ hostId: 'local', agentSessionId: 'private-agent', view: childView })
})

it('locates a known captured group member while its unrelated native history is unavailable', async () => {
  const f = await fixture([], [{ ...captured('healthy-step', ''), kind: 'tool_call', source: 'native-hook', toolOutput: 'saved output' }])
  await f.store.compareAndSwap(f.session, { ...f.session, nativeHandle: { kind: 'provider', providerId: 'claude', sessionId: 'native-main' } })
  const reference = { hostId: 'local', agentSessionId: 'private-agent' }
  const record = { ...reference, source: { kind: 'captured' as const, recordId: 'healthy-step' } }
  await mount(f, async (node, update) => {
    await vi.waitFor(() => expect(inspectConversationConsumers(reference).consumers[0]?.sourceError).toBeTruthy())
    const observed = inspectConversationConsumers(reference).consumers[0]!
    expect(observed.accepted?.coverage.find(source => source.source.kind === 'captured')).toMatchObject({ current: 'partial', gaps: [] })
    const group = node.querySelector('[data-conversation-process-group]')!
    expect(group).not.toBeNull()
    vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {})
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, width: 400, height: 100, top: 0, bottom: 100, left: 0, right: 400, toJSON() {} })
    const complete = vi.fn()
    await update({ revealRequest: { generation: 1, signal: new AbortController().signal, record, sourceKey: conversationMessageSourceKey(record.agentSessionId, record.source)!,
      isCurrent: () => true, present: () => true, complete } })
    await vi.waitFor(async () => { await act(async () => {}); expect(complete).toHaveBeenCalledWith(true, undefined) })
    expect(group.querySelector('[data-deferred-process-id="healthy-step"] > button')).toBe(document.activeElement)
    expect(inspectConversationConsumers(reference).consumers[0]?.sourceError).toBeTruthy()
  })
})

it('Hook replies stay readable beside native history and original tool input/output use the shared payload reader', async () => {
  const input = '{"path":"a.ts", "n":1}', output = '{"ok":false, "error":"original failure"}'
  const f = await fixture([raw('old-native', 'old native input')], [
    { ...captured('step-a', ''), kind: 'tool_call', source: 'native-hook', title: 'Read', toolName: 'Read', toolInput: input, toolOutput: output, status: 'failed' },
    { ...captured('step-b', ''), kind: 'tool_call', source: 'native-hook', title: 'Check', toolName: 'Check', status: 'streaming' },
    { ...captured('hook-reply', 'latest Hook reply'), kind: 'assistant_message', source: 'native-hook' }
  ])
  await mount(f, async node => {
    const reply = await openReply(node, 'hook-reply')
    expect(reply.querySelector('.log-turn__body')!.textContent).toBe('latest Hook reply')
    expect(reply.closest('details')).toBeNull()
    await act(async () => (reply.querySelector('[aria-label="Message details"]') as HTMLButtonElement).click())
    expect(reply.textContent).toContain('原来源类型native-hook')
    const process = node.querySelector('[data-conversation-process-members]')!
    expect(process.textContent).toContain('执行过程')
    expect(process.querySelector('.wf-observation__summary')).toBeNull()
    const head = process.querySelector('.wf-head')!
    expect(head.getAttribute('title')).toContain(' – ')
    expect(head.getAttribute('aria-description')).toBe(head.getAttribute('title'))
    await openStep(process, 'step-a')
    await rendered(process, '[aria-label="Copy tool output"]')
    const payloads = [...process.querySelectorAll('pre')].map(p => p.textContent)
    expect(payloads).toEqual([input, output])
    await act(async () => { (process.querySelector('[aria-label="Copy tool output"]') as HTMLButtonElement).click(); await Promise.resolve() })
    expect(copies).toEqual([output])
    await act(async () => (process.querySelector('[aria-label="Format JSON"]') as HTMLButtonElement).click())
    expect([...process.querySelectorAll('pre')][0]!.textContent).toContain('\n')
    await act(async () => { (process.querySelector('[aria-label="Copy tool input"]') as HTMLButtonElement).click(); await Promise.resolve() })
    expect(copies).toEqual([output, input])
    f.controls.forEach(c => expect(c).not.toHaveBeenCalled())
  })
})

it('edit previews retain the complete raw input and shared exact Copy instead of truncating the source to the diff', async () => {
  const originalInput = { file_path: _historyFixturePath("private/work/a.ts"), old_string: 'const n = 1', new_string: 'const n = 2' }
  const event = new AgentProviderRegistry().get('claude').normalizeHook({ receiptId: 'original-edit', providerId: 'claude',
    agentSessionId: 'private-agent', runId: 'original-edit-run', eventName: 'PostToolUse',
    payload: { session_id: 'native-main', tool_use_id: 'edit-source', tool_name: 'Edit', tool_input: originalInput,
      tool_response: 'Original recorded output' } }, {})
  const mutation = event.timeline.find(change => change.type === 'upsert' || change.type === 'append')
  if (!mutation || mutation.type !== 'upsert' && mutation.type !== 'append') throw new Error('Original Provider edit was not recorded')
  const item = mutation.item, input = item.toolInput!
  expect(JSON.parse(input)).toEqual(originalInput)
  const f = await fixture([], [item])
  await mount(f, async node => {
    await openStep(node, item.id)
    await rendered(node, '.log-diff')
    expect(node.querySelector('.log-diff')!.textContent).toContain('const n = 1')
    expect(node.querySelector('.log-diff')!.textContent).toContain('const n = 2')
    const original = [...node.querySelectorAll('details')].find(d => d.querySelector('summary')?.textContent === 'Original tool input')!
    expect(original).toBeDefined()
    await act(async () => { original.open = true; original.dispatchEvent(new Event('toggle')) })
    expect(original.querySelector('pre')!.textContent).toBe(input)
    await act(async () => { (original.querySelector('[aria-label="Copy tool input"]') as HTMLButtonElement).click(); await Promise.resolve() })
    expect(copies).toEqual([input])
  })
})

it('keeps distinct native supplement and captured raw-ID collisions in separate stable DOM identities', async () => {
  const rawId = 'native:claude:native-main:native-1'
  const f = await fixture([raw('native-1', 'original native input'), raw('native-2', 'current native input')],
    [{ ...captured(rawId, 'independent Hook answer'), kind: 'assistant_message', source: 'native-hook' }])
  const page = await f.client.sessionHistoryPage('private-agent', { limit: 1 })
  const messages = projectSessionUserMessages({ agentSessionId: 'private-agent', historyPage: f.page, timeline: f.timeline })
  expect(page.items.map(item => item.id)).toEqual(['native-2'])
  expect(messages.filter(message => message.source.kind === 'native').map(message => message.rawId)).toEqual(['native-1', 'native-2'])
  await mount(f, async (node, update) => {
    await openReply(node, rawId)
    await rendered(node, '[data-native-record-id="native-2"] .log-turn__body')
    const log = node.querySelector('.conversation-native-thread')!
    const cards = [...log.querySelectorAll<HTMLElement>('.log-turn')]
    expect(cards).toHaveLength(3)
    expect(cards.every(card => Boolean(card.dataset.messageSourceKey))).toBe(true)
    expect(new Set(cards.map(card => card.dataset.messageSourceKey)).size).toBe(3)
    const layoutKeys = () => [...log.querySelectorAll('[data-native-record-id], .activity-log__segment')]
      .map(node => node.closest<HTMLElement>('[data-conversation-layout-key]')?.dataset.conversationLayoutKey)
    expect(layoutKeys().every(Boolean)).toBe(true); expect(new Set(layoutKeys()).size).toBe(3)
    const originalBodies = cards.map(card => card.querySelector('.log-turn__body')!)
    expect(originalBodies.map(n => n.textContent).sort()).toEqual(['current native input', 'independent Hook answer', 'original native input'])
    await f.publish({ ...captured('another-answer', 'another original answer'), kind: 'assistant_message', source: 'native-hook' })
    await update()
    const appended = await openReply(node, 'another-answer')
    expect(appended.querySelector('.log-turn__body')?.textContent).toBe('another original answer')
    expect(originalBodies.every(n => n.isConnected)).toBe(true)
    expect(originalBodies.map(n => n.textContent).sort()).toEqual(['current native input', 'independent Hook answer', 'original native input'])
    expect(new Set(layoutKeys()).size).toBe(4)
    f.controls.forEach(c => expect(c).not.toHaveBeenCalled())
  })
})
