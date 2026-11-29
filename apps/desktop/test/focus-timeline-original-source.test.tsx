// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AgentMuxClient, AgentMuxFileAgentSessionStore, type AgentSessionHistoryDescriptor } from '@agentmux/core'
import { composerDOM } from './helpers/composer-dom-fixture'
import { RecentFocusTimeline } from '../src/renderer/src/components/RecentFocusTimeline'
import { retainedFocusContext } from '../src/renderer/src/lib/focus-context'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import type { FocusContext } from '../src/renderer/src/lib/focus-context'

const dom = composerDOM(), cleanup: Array<() => Promise<unknown>> = []
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
})
afterEach(async () => { await dom.render(null); for (const close of cleanup.splice(0).reverse()) await close() })
async function fixture(_unused?: unknown, count = 2) {
  const directory = await mkdtemp(join(tmpdir(), 'focus-original-port-'))
  cleanup.push(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }))
  const store = new AgentMuxFileAgentSessionStore(join(directory, 'sessions.json'))
  for (let index = 0; index < count; index++) {
    const id = `archived-${index}`, path = join(directory, `${id}.jsonl`), at = Date.now() - 3_600_000
    await writeFile(path, JSON.stringify({ sessionId: `native-${id}`, uuid: `other-${index}`, type: 'user', message: { role: 'user', content: `Original source body ${index}` }, timestamp: new Date(at).toISOString() }) + '\n')
    await store.compareAndSwap(null, { kind: 'agent', agentSessionId: id, providerId: 'claude', executorId: 'claude', hostId: 'private-host', workspacePath: directory,
      run: { runId: `not-controlled-${id}` }, retiredRuns: [], createdAt: at, updatedAt: at, hookBindingId: `binding-${id}`, hookToken: 'private-secret',
      nativeHandle: { kind: 'provider', providerId: 'claude', sessionId: `native-${id}`, transcriptPath: path } })
  }
  const client = new AgentMuxClient({ store })
  cleanup.push(() => client.dispose())
  const wait = async (check: () => void) => { for (let i = 0; i < 120; i++) { await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) }); try { check(); return } catch (error) { if (i === 119) throw error } } }
  return { client, root: { render: (node: React.ReactNode) => dom.render(node) }, get element() { return dom.container }, wait,
    markers: () => Array.from(dom.container.querySelectorAll<HTMLElement>('[data-message-id]')) }
}

it('the production Timeline uses and retains each original source port and Runtime, never its presentation id or local same-SID metadata', async () => {
  const h = await fixture(undefined, 2)
  const local = vi.spyOn(api.conversation, 'readAgentConversation').mockRejectedValue(Error('Local reader must not be used'))
  const localObserve = vi.spyOn(api.conversation, 'observeConversation').mockRejectedValue(Error('Local observation must not be used'))
  const resync = vi.fn(async () => {})
  const ports = [0, 1].map(() => ({
    readAgentConversation: vi.fn(h.client.readAgentConversation.bind(h.client)),
    readConversationChanges: vi.fn(h.client.readConversationChanges.bind(h.client)),
    observeConversation: vi.fn(h.client.observeConversation.bind(h.client)),
    releaseConversationView: vi.fn(h.client.releaseConversationView.bind(h.client))
  }))
  const contexts = ports.map((port, i): FocusContext => ({ ...retainedFocusContext({ hostId: 'private-host', agentSessionId: `archived-${i}`, state: 'retained', history: null } as never, `Original task ${i}`),
    id: `presentation-runtime-${i}`, hostId: 'source-carrier', access: { identity: { runtimeId: `original-runtime-${i}`, agentSessionId: `archived-${i}` },
      locations: [], select() {}, open() {}, refresh() {}, conversationReference: { hostId: 'private-host', agentSessionId: `archived-${i}` }, conversationPort: port } }))
  useAppStore.setState({ agentNames: { 'presentation-runtime-0': 'WRONG LOCAL NAME', 'archived-0': 'WRONG LOCAL AUTHOR' },
    timelines: { 'presentation-runtime-0': { agentSessionId: 'presentation-runtime-0', revision: 1, items: [] } }, resyncTimeline: resync })
  const render = (current: number) => act(async () => h.root.render(createElement(RecentFocusTimeline, { contexts, entries: [], currentContext: contexts[current], currentSessionId: contexts[current]!.id, onSelect: vi.fn(),
    catalogue: { sources: [], loading: false, error: null, refresh() {} } as never })))
  await render(0)
  await h.wait(() => expect(ports[0]!.observeConversation).toHaveBeenCalled())
  // The original public view admits observation before reading its first frame.
  await act(async () => { await ports[0]!.observeConversation.mock.results[0]!.value })
  await h.wait(() => expect(ports[0]!.readAgentConversation).toHaveBeenCalled())
  await act(async () => { await ports[0]!.readAgentConversation.mock.results[0]!.value })
  await h.wait(() => expect(h.markers().length).toBeGreaterThan(0))
  expect(h.element.textContent).not.toContain('WRONG LOCAL')
  expect(h.element.querySelector('[data-focus-timeline-id="presentation-runtime-0"]')).not.toBeNull()
  await render(1)
  await h.wait(() => expect(ports[1]!.observeConversation).toHaveBeenCalled())
  await act(async () => { await ports[1]!.observeConversation.mock.results[0]!.value })
  await h.wait(() => expect(ports[1]!.readAgentConversation).toHaveBeenCalled())
  await act(async () => { await ports[1]!.readAgentConversation.mock.results[0]!.value })
  await h.wait(() => expect(h.markers().map(marker => marker.dataset.messageRawId)).toContain('other-1'))
  await render(0)
  await h.wait(() => expect(h.element.textContent).toContain('Original task 0'))
  for (let i = 0; i < ports.length; i++) {
    for (const call of ports[i]!.readAgentConversation.mock.calls) expect(call[0]).toMatchObject({ hostId: 'private-host', agentSessionId: `archived-${i}` })
    for (const call of ports[i]!.observeConversation.mock.calls) expect(call[0]).toMatchObject({ hostId: 'private-host', agentSessionId: `archived-${i}` })
  }
  expect(local).not.toHaveBeenCalled(); expect(localObserve).not.toHaveBeenCalled(); expect(resync).not.toHaveBeenCalled()
})

const retained = { hostId: 'private-host', agentSessionId: 'archived-0', state: 'retired' } as const
function catalogue(sources: readonly AgentSessionHistoryDescriptor[]) {
  return { sources, loading: false, available: true, error: null, readError: null, warnings: [], completedReads: 1,
    refresh() {}, acceptDeletion() {} }
}
const selector = () => document.querySelector<HTMLSelectElement>('[aria-label="Conversation records Context"]')!
const showSources = () => act(async () => dom.container.querySelector<HTMLButtonElement>('[aria-label="View conversation records"]')!.click())

it('reserves an unconfirmed mounted address without borrowing the local archive', async () => {
  const observe = vi.spyOn(api.conversation, 'observeConversation').mockRejectedValue(Error('Wrong local target'))
  const read = vi.spyOn(api.conversation, 'readAgentConversation').mockRejectedValue(Error('Wrong local target'))
  const refresh = vi.fn()
  const context = { ...retainedFocusContext(retained),
    access: { identity: { runtimeId: 'original-runtime', agentSessionId: retained.agentSessionId }, locations: [], select() {}, open() {}, refresh, issue: 'Original conversation owner unavailable' } }
  await dom.render(createElement(RecentFocusTimeline, { contexts: [context], entries: [], currentContext: context,
    currentSessionId: context.id, onSelect: vi.fn(), catalogue: catalogue([retained, { ...retained, hostId: 'other-host' }]) }))
  await showSources()
  expect(selector().value).toBe('')
  expect(selector().options.length).toBe(2)
  expect(selector().options[1]!.textContent).toContain('other-host')
  expect(document.querySelector('.recent-focus__input-reader')?.textContent).toContain(context.access.issue)
  await act(async () => Array.from(document.querySelectorAll<HTMLButtonElement>('.recent-focus__input-reader button'))
    .find(button => button.textContent === 'Refresh source')!.click())
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(observe).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()
})

it('does not let Context order pick a Host on an ambiguous automatic read', async () => {
  const observe = vi.spyOn(api.conversation, 'observeConversation').mockRejectedValue(Error('Unexpected automatic read'))
  const first = retainedFocusContext(retained, 'Shared task')
  const second = retainedFocusContext({ ...retained, hostId: 'other-host' }, 'Shared task')
  const render = (contexts: FocusContext[]) => dom.render(createElement(RecentFocusTimeline, {
    contexts, entries: [], currentContext: second, currentSessionId: first.id, onSelect: vi.fn(), catalogue: catalogue([retained])
  }))
  await render([first, second])
  await showSources()
  expect(selector().options.length).toBe(3)
  expect(selector().value).toBe('')
  expect(selector().options[1]!.textContent).not.toBe(selector().options[2]!.textContent)
  await render([second, first])
  expect(selector().value).toBe('')
  expect(observe).not.toHaveBeenCalled()
})

it('accepted partitions retain their own original port when two Runtime scopes share the exact Host and SID', async () => {
  const h = await fixture(undefined, 1)
  const ports = ['runtime-a', 'runtime-b'].map(() => ({
    readAgentConversation: vi.fn(h.client.readAgentConversation.bind(h.client)),
    readConversationChanges: vi.fn(h.client.readConversationChanges.bind(h.client)),
    observeConversation: vi.fn(h.client.observeConversation.bind(h.client)),
    releaseConversationView: vi.fn(h.client.releaseConversationView.bind(h.client))
  }))
  const contexts = ports.map((port, i): FocusContext => ({ ...retainedFocusContext({ hostId: 'private-host', agentSessionId: 'archived-0', state: 'retained', history: null } as never, `Runtime task ${i}`),
    id: `qualified-runtime-${i}`, hostId: 'source-carrier', access: { identity: { runtimeId: `runtime-${i}`, agentSessionId: 'archived-0' }, locations: [], select() {}, open() {}, refresh() {},
      conversationReference: { hostId: 'private-host', agentSessionId: 'archived-0' }, conversationPort: port } }))
  const render = (current: number) => dom.render(createElement(RecentFocusTimeline, { contexts, entries: [], currentContext: contexts[current], currentSessionId: contexts[current]!.id, onSelect: vi.fn(), catalogue: { sources: [], loading: false, error: null, refresh() {} } as never }))
  const readOriginal = async (current: number) => {
    await render(current)
    const port = ports[current]!
    await h.wait(() => expect(port.observeConversation).toHaveBeenCalled())
    await act(async () => { await port.observeConversation.mock.results[0]!.value })
    await h.wait(() => expect(port.readAgentConversation).toHaveBeenCalled())
    await act(async () => { await port.readAgentConversation.mock.results[0]!.value })
  }
  await readOriginal(0); await h.wait(() => expect(h.element.querySelector('.recent-focus')?.getAttribute('data-read-source-count')).toBe('1'))
  await readOriginal(1); await h.wait(() => expect(h.element.querySelector('.recent-focus')?.getAttribute('data-read-source-count')).toBe('2'))
  const bReads = ports[1]!.readAgentConversation.mock.calls.length
  await render(0); await h.wait(() => expect(h.element.querySelectorAll('[data-focus-timeline-id]')).toHaveLength(2))
  expect(ports[1]!.readAgentConversation).toHaveBeenCalledTimes(bReads)
  for (const port of ports) {
    expect(port.readAgentConversation).toHaveBeenCalled()
    for (const [reference] of port.readAgentConversation.mock.calls) expect(reference).toMatchObject({ hostId: 'private-host', agentSessionId: 'archived-0' })
  }
})

it('keeps an explicit archive choice on its own Host when a current namesake appears', async () => {
  const h = await fixture(undefined, 1)
  const archive = retained
  const other = { ...archive, hostId: 'other-host' }
  const local = retainedFocusContext(other, 'Other current task')
  const read = vi.spyOn(api.conversation, 'readAgentConversation').mockImplementation(h.client.readAgentConversation.bind(h.client))
  const observe = vi.spyOn(api.conversation, 'observeConversation').mockImplementation(h.client.observeConversation.bind(h.client))
  vi.spyOn(api.conversation, 'releaseConversationView').mockImplementation(h.client.releaseConversationView.bind(h.client))
  vi.spyOn(api.conversation, 'readConversationChanges').mockImplementation(h.client.readConversationChanges.bind(h.client))
  const render = (sources: AgentSessionHistoryDescriptor[], contexts: FocusContext[] = []) =>
    h.root.render(createElement(RecentFocusTimeline, {
      contexts, entries: [], currentSessionId: null, onSelect: vi.fn(), catalogue: catalogue(sources)
    }))
  await render([archive])
  await showSources()
  await act(async () => {
    selector().selectedIndex = 1
    selector().dispatchEvent(new Event('change', { bubbles: true }))
  })
  await h.wait(() => expect(document.querySelector('.recent-focus__input-reader')?.textContent).toContain('Original source body 0'))
  const original = selector().value
  const reads = read.mock.calls.length
  expect(reads).toBeGreaterThan(0)
  await render([other, archive])
  expect(selector().options.length).toBe(3)
  expect(selector().value).toBe(original)
  expect(selector().options[1]!.textContent).not.toBe(selector().options[2]!.textContent)
  await render([other, archive], [local])
  expect(selector().value).toBe(original)
  expect(selector().options.length).toBe(3)
  expect(document.querySelector('.recent-focus__input-reader')?.textContent).toContain('Original source body 0')
  expect(read).toHaveBeenCalledTimes(reads)
  const others = Array.from({ length: 64 }, (_, i) => ({ ...other, agentSessionId: 'older-' + i }))
  await render([...others, archive], [local])
  expect(selector().options.length).toBe(32)
  expect(selector().value).toBe(original)
  expect(read).toHaveBeenCalledTimes(reads)
  await render([other], [local])
  expect(selector().value).toBe('')
  await render([archive, other], [local])
  expect(selector().value).toBe(original)
  await h.wait(() => expect(document.querySelector('.recent-focus__input-reader')?.textContent).toContain('Original source body 0'))
  expect(observe).toHaveBeenCalled()
  for (const [reference] of [...read.mock.calls, ...observe.mock.calls]) {
    expect(reference).toMatchObject({ hostId: archive.hostId, agentSessionId: archive.agentSessionId })
  }
})

it.each([64, 1024])('formats only requested record choices across %i retained sources', async count => {
  const touched = new Set<number>()
  let keys = 0
  const sources = Array.from({ length: count }, (_, index) => new Proxy({
    hostId: 'source', agentSessionId: `candidate-${index}`, state: 'retired' as const
  }, {
    get(row, key, receiver) {
      if (key === 'history') touched.add(index)
      if (key === 'agentSessionId') keys++
      return Reflect.get(row, key, receiver)
    }
  }))
  const render = () => dom.render(createElement(RecentFocusTimeline, {
    contexts: [], entries: [], currentSessionId: null, onSelect: vi.fn(), catalogue: catalogue(sources)
  }))
  await render()
  const initialKeys = keys
  expect(initialKeys).toBeGreaterThanOrEqual(count)
  await render()
  expect(keys).toBe(initialKeys)
  expect(touched.size).toBe(0)
  await showSources()
  const options = () => document.querySelectorAll('[aria-label="Conversation records Context"] option:not([disabled])')
  expect(options().length).toBe(30)
  expect([...touched]).toEqual(Array.from({ length: 30 }, (_, i) => i))
  await act(async () => Array.from(document.querySelectorAll<HTMLButtonElement>('.recent-focus__input-reader button'))
    .find(button => button.textContent === 'Show more record sources')!.click())
  expect(options().length).toBe(60)
  expect([...touched]).toEqual(Array.from({ length: 60 }, (_, i) => i))
})
