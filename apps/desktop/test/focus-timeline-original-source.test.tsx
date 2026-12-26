// @vitest-environment happy-dom
import { waitForConversation } from './helpers/wait-for-conversation'
import { recordTotal, scanRecords, scrollRecords } from './helpers/focus-conversation-list'
import { act, createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AgentMuxClient, AgentMuxFileAgentSessionStore, type AgentConversationReadPage, type AgentSessionHistoryDescriptor } from '@agentmux/core'
import type { ConversationWindowSnapshot } from '@agentmux/core/conversation'
import * as conversationView from '@agentmux/client-ui/use-conversation-view'
import * as conversationRecords from '@agentmux/client-ui/conversation-records'
import { agent } from './helpers/workface-control-fixture'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { isolateCoreFixtureEnvironment } from './helpers/isolate-core-environment'
import { RecentFocusTimeline } from '../src/renderer/src/components/RecentFocusTimeline'
import { createFocusReadingBudget, EMPTY_READING_WINDOW, FOCUS_READING_BYTES, type FocusReadingWindow } from '../src/renderer/src/lib/focus-reading-budget'
import { createFocusProjectionSelector, retainedFocusContext } from '../src/renderer/src/lib/focus-context'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import type { FocusContext } from '../src/renderer/src/lib/focus-context'

const dom = composerDOM(), cleanup: Array<() => Promise<unknown>> = []
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
})
afterEach(async () => { await dom.render(null); for (const close of cleanup.splice(0).reverse()) await close() })
afterEach(() => vi.unstubAllEnvs())
async function fixture(count: number, records = 1, nativePrefix = 'native-', role: 'user' | 'assistant' = 'user', suffix = '') {
  const directory = await mkdtemp(join(tmpdir(), 'focus-original-port-'))
  isolateCoreFixtureEnvironment(directory)
  cleanup.push(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }))
  const store = new AgentMuxFileAgentSessionStore(join(directory, 'sessions.json'))
  for (let index = 0; index < count; index++) {
    const id = `archived-${index}`, path = join(directory, `${id}.jsonl`), at = Date.now() - 3_600_000
    await writeFile(path, Array.from({ length: records }, (_, row) => JSON.stringify({
      sessionId: nativePrefix + id, uuid: row ? `other-${index}-${row}` : `other-${index}`, type: role,
      message: { role, content: [{ type: 'text', text: `Original source body ${index}${suffix}` }] }, timestamp: new Date(at + row).toISOString()
    })).join('\n') + '\n')
    await store.compareAndSwap(null, { kind: 'agent', agentSessionId: id, providerId: 'claude', executorId: 'claude', hostId: 'private-host', workspacePath: directory,
      run: { runId: `not-controlled-${id}` }, retiredRuns: [], createdAt: at, updatedAt: at, hookBindingId: `binding-${id}`, hookToken: 'private-secret',
      nativeHandle: { kind: 'provider', providerId: 'claude', sessionId: nativePrefix + id, transcriptPath: path } })
  }
  const client = new AgentMuxClient({ store })
  cleanup.push(() => client.dispose())
  return { client, store, root: { render: (node: React.ReactNode) => dom.render(node) }, get element() { return dom.container }, wait: waitForConversation,
    markers: () => Array.from(dom.container.querySelectorAll<HTMLElement>('[data-message-id]')) }
}

function recordedPort(client: AgentMuxClient, sessionId = 'archived-0') {
  const views = new Map<string, string>()
  const releaseConversationView = vi.fn(client.releaseConversationView.bind(client))
  const remember = <Page extends AgentConversationReadPage>(page: Page) => {
    views.set(page.window.id, page.window.view ?? page.window.replay)
    return page
  }
  return {
    resource: vi.fn(client.sessionHistoryResource.bind(client, sessionId)),
    readAgentConversation: vi.fn((...args: Parameters<AgentMuxClient['readAgentConversation']>) => client.readAgentConversation(...args).then(remember)),
    readConversationChanges: vi.fn((...args: Parameters<AgentMuxClient['readConversationChanges']>) => client.readConversationChanges(...args).then(remember)),
    observeConversation: vi.fn(client.observeConversation.bind(client)),
    releaseConversationView,
    async returnConversationWindow({ hostId, agentSessionId, viewId }: { hostId: string; agentSessionId: string; viewId: string }) {
      const view = views.get(viewId)!
      views.delete(viewId)
      await releaseConversationView({ hostId, agentSessionId, view })
    }
  }
}

it('the production Timeline uses and retains each original source port and Runtime, never its presentation id or local same-SID metadata', async () => {
  const h = await fixture(2)
  const local = vi.spyOn(api.conversation, 'readAgentConversation').mockRejectedValue(Error('Local reader must not be used'))
  const localObserve = vi.spyOn(api.conversation, 'observeConversation').mockRejectedValue(Error('Local observation must not be used'))
  const resync = vi.fn(async () => {})
  const ports = [0, 1].map(i => recordedPort(h.client, `archived-${i}`))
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

it.each([4, 100])('charges one changed partition without rereading %i unrelated work histories during admission or eviction', peers => {
  const admit = createFocusReadingBudget()
  const identity = { name: '记录🧪', kind: 'agent', providerId: null, hostId: retained.hostId, workspacePath: 'work' } as const
  let peerReads = 0
  function partition(scope: string, count: number) {
    const items = Array.from({ length: count }, (_, i) => ({
      id: scope + i, agentSessionId: scope, kind: 'lifecycle', source: 'native-hook', status: 'complete', title: '工作🧪',
      createdAt: i, updatedAt: i, activityState: { run: { runId: scope }, state: 'working', stateEnteredAt: i }
    } as const))
    const identities = new Map(items.map(item => [item.id, identity]))
    return { scope, reference: { hostId: retained.hostId, agentSessionId: scope },
      work: { items, get identities() { if (scope !== 'current') peerReads++; return identities }, trimmed: false, error: null } }
  }
  let window: FocusReadingWindow<ReturnType<typeof partition>> = EMPTY_READING_WINDOW
  for (let i = 0; i < peers; i++) window = admit(window, partition(String(i), 1), 'current')
  expect(peerReads).toBeGreaterThanOrEqual(peers)
  peerReads = 0
  const current = partition('current', 1)
  window = admit(window, current, 'current')
  window = admit(window, current, 'current')
  expect(window.workCount).toBe(peers + 1)
  const withdrawn = admit(window, { deleted: new Set([JSON.stringify([retained.hostId, 'current'])]) }, 'current', 'current')
  expect(withdrawn.workCount).toBe(peers)
  expect(withdrawn.partitions.has('current')).toBe(false)
  expect(withdrawn.partitions.get('0')).toBe(window.partitions.get('0'))
  expect(withdrawn.bytes).toBeLessThan(window.bytes)
  expect(withdrawn.trimmed).toBe(false)
  const rereads = peerReads
  peerReads = 0
  const expanded = partition('current', 199)
  window = admit(window, expanded, 'current', '0')
  expect([...window.partitions.keys()]).toEqual(['0', 'current'])
  expect(window).toMatchObject({ workCount: 200, readerCount: 0, sourceCount: 0, trimmed: true })
  const size = (item: object) => Buffer.byteLength(JSON.stringify(item))
  expect(window.bytes).toBe([...expanded.work.items, ...window.partitions.get('0')!.work.items]
    .reduce((bytes, item) => bytes + size(item) + size(identity), 0))
  expect({ rereads, evictionReads: peerReads }).toEqual({ rereads: 0, evictionReads: 0 })
})

it('keeps whole partitions through the byte limit and releases only an unprotected partition one byte over', () => {
  const admit = createFocusReadingBudget()
  function part(scope: string, bytes: number) {
    const item = { id: scope, agentSessionId: scope, kind: 'lifecycle', source: 'native-hook', status: 'complete',
      title: '工作🧪', createdAt: 1, updatedAt: 1, activityState: { run: { runId: scope }, state: 'working', stateEnteredAt: 1 } } as const
    const title = item.title + 'x'.repeat(bytes - Buffer.byteLength(JSON.stringify(item)))
    return { scope, reference: { hostId: retained.hostId, agentSessionId: scope },
      work: { items: [{ ...item, title }], trimmed: false, error: null } }
  }
  const pin = part('pinned', 512), old = part('old', 512), current = part('current', FOCUS_READING_BYTES - 1024)
  const base = admit(admit(EMPTY_READING_WINDOW, pin, pin.scope), old, old.scope, pin.scope)
  const full = admit(base, current, current.scope, pin.scope)
  expect(full.bytes).toBe(FOCUS_READING_BYTES)
  expect(full.trimmed).toBe(false)
  const over = admit(full, part('old', 513), current.scope, pin.scope)
  expect([...over.partitions.values()]).toEqual([pin, current])
  expect(over.bytes).toBe(FOCUS_READING_BYTES - 512)
  expect(over.trimmed).toBe(true)
})

function catalogue(sources: readonly AgentSessionHistoryDescriptor[]) {
  return { sources, loading: false, available: true, error: null, readError: null, warnings: [], completedReads: 1,
    refresh() {}, acceptDeletion() {} }
}
const selector = () => document.querySelector<HTMLSelectElement>('[aria-label="Conversation records Context"]')!
const showSources = () => act(async () => dom.container.querySelector<HTMLButtonElement>('[aria-label="View conversation records"]')!.click())

function mountedArchive(port: ReturnType<typeof recordedPort>, index: number): FocusContext {
  const reference = { hostId: retained.hostId, agentSessionId: `archived-${index}` }
  return { ...retainedFocusContext({ ...retained, ...reference }), id: `mounted-${index}`, hostId: 'carrier',
    access: { identity: { runtimeId: `runtime-${index}`, agentSessionId: reference.agentSessionId },
      locations: [], select() {}, open() {}, refresh() {}, conversationReference: reference, conversationPort: port } }
}

const earlierButton = () => [...document.querySelectorAll<HTMLButtonElement>('.recent-focus__input-actions button')]
  .find(button => button.textContent === 'Read earlier records')!

it('waits for the original older cursor before spending the automatic page turn', async () => {
  const h = await fixture(1, 240), port = recordedPort(h.client), context = mountedArchive(port, 0)
  const { agentSessionId } = retained
  await h.store.applyTimelineMutation({ type: 'append', agentSessionId, item: {
    id: 'captured-first', agentSessionId, kind: 'assistant_message', source: 'agentmux',
    title: 'Reply', content: 'Captured first', status: 'complete', createdAt: 1, updatedAt: 1
  } })
  const provider = h.client.providers.get('claude')
  const read = provider.readSessionHistoryPage!.bind(provider)
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  vi.spyOn(provider as Required<Pick<typeof provider, 'readSessionHistoryPage'>>, 'readSessionHistoryPage').mockImplementationOnce(async input => {
    await held
    return read(input)
  })
  try {
    await dom.render(createElement(RecentFocusTimeline, {
      contexts: [context], entries: [], currentContext: context, currentSessionId: context.id, onSelect: vi.fn(), catalogue: catalogue([])
    }))
    await showSources()
    await h.wait(() => expect(recordTotal()).toBe(1))
    const first = await port.readAgentConversation.mock.results[0]!.value
    expect(first.window.navigation.older).toBeFalsy()
    release()
    await h.wait(() => expect(recordTotal()).toBe(201))
    const reads = port.readAgentConversation.mock
    const pages: AgentConversationReadPage[] = await Promise.all(reads.results.map(result => result.value))
    const changes: AgentConversationReadPage[] = await Promise.all(port.readConversationChanges.mock.results.map(result => result.value))
    expect(changes.some(page => page.window.itemCount === 101 && page.window.navigation.older)).toBe(true)
    expect(pages.at(-1)!.window.itemCount).toBe(201)
    expect(pages.every(page => page.window.id === first.window.id)).toBe(true)
  } finally {
    release()
  }
})

it('keeps the parked archive on its original page until an explicit earlier read', async () => {
  const h = await fixture(2, 240)
  const ports = [0, 1].map(i => recordedPort(h.client, `archived-${i}`))
  const contexts = ports.map(mountedArchive)
  const render = (i: number) => dom.render(createElement(RecentFocusTimeline, {
    contexts, entries: [], currentContext: contexts[i], currentSessionId: contexts[i]!.id, onSelect: vi.fn(), catalogue: catalogue([])
  }))
  const timeline = () => h.element.querySelector('.recent-focus')!
  await render(0)
  await h.wait(() => expect(timeline().getAttribute('data-native-record-count')).toBe('200'))
  const reads = ports[0]!.readAgentConversation.mock
  const first = await reads.results.at(-1)!.value
  expect(first.window.itemCount).toBe(200)
  expect(first.window.navigation.older).toBeTruthy()
  await render(1)
  await h.wait(() => expect(timeline().getAttribute('data-native-record-count')).toBe('400'))
  const before = reads.calls.length
  await render(0)
  await showSources()
  await h.wait(() => expect(earlierButton()?.disabled).toBe(false))
  expect(recordTotal()).toBe(200)
  // The public reader can resume its own view. Resuming must not turn a page.
  for (const [request] of reads.calls.slice(before)) {
    expect(request.view).toBe(first.window.view)
    expect(request.cursor).toBeUndefined()
  }
  const resumed = reads.calls.length
  await act(async () => earlierButton().click())
  await h.wait(() => expect(recordTotal()).toBe(240))
  expect(reads.calls).toHaveLength(resumed + 1)
  expect(reads.calls.at(-1)![0].cursor).toBeTruthy()
  expect((await reads.results.at(-1)!.value).window.id).toBe(first.window.id)
})

it('turns exactly one page per explicit read after choosing another live source and returning', async () => {
  const h = await fixture(2, 240)
  const contexts = [0, 1].map(i => {
    const id = `archived-${i}`, context = mountedArchive(recordedPort(h.client, id), i)
    const original = agent(id), hostId = retained.hostId
    const session = { ...original, hostId, control: { ...original.control, hostId } }
    return { ...context, access: { ...context.access!, session } }
  })
  await dom.render(createElement(RecentFocusTimeline, { entries: [], contexts, currentContext: contexts[0],
    currentSessionId: contexts[0]!.id, catalogue: catalogue([]), onSelect: vi.fn() }))
  await showSources()
  async function settled(total: number) {
    await h.wait(() => {
      expect(recordTotal()).toBe(total)
      expect(earlierButton()?.disabled).toBe(false)
    })
  }
  await settled(100)
  await act(async () => earlierButton().click())
  await settled(200)
  for (const i of [1, 0]) {
    await act(async () => {
      selector().selectedIndex = i + 1
      selector().dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settled(i ? 100 : 200)
  }
  await act(async () => earlierButton().click())
  await h.wait(() => expect(recordTotal()).toBe(240))
})

it.each([4, 40])('updates one timeline observation without rereading %i other records or work identities', async count => {
  const h = await fixture(1, count)
  const archive = mountedArchive(recordedPort(h.client), 0)
  let workReads = 0, messageReads = 0
  const describe = conversationRecords.describeConversationWindow
  vi.spyOn(conversationRecords, 'describeConversationWindow').mockImplementation(reading => {
    const projection = describe(reading)
    return { ...projection, records: projection.records.map(record => new Proxy(record, {
      get(target, key, receiver) {
        if (key === 'id' || key === 'recordedAt') messageReads++
        return Reflect.get(target, key, receiver)
      }
    })) }
  })
  const sessions = Array.from({ length: count + 1 }, (_, i) => composerSession('peer-' + i))
  const start = Date.now() - 1000
  const timeline = (session: typeof sessions[number], revision = 1) => ({
    agentSessionId: session.id, revision, items: [{
      get id() { if (session !== sessions[0]) workReads++; return session.id + '-item' },
      agentSessionId: session.id, kind: 'lifecycle', source: 'native-hook', status: 'complete',
      get createdAt() { if (session !== sessions[0]) workReads++; return start + revision },
      updatedAt: start + revision, title: 'Step' + '!'.repeat(revision),
      activityState: { run: session.control.run, state: 'working', stateEnteredAt: start + revision }
    } as const]
  })
  const timelines = Object.fromEntries(sessions.map(session => [session.id, timeline(session)]))
  useAppStore.setState({ loading: false, sessions, timelines, agentNames: {} })
  const contexts = [...createFocusProjectionSelector()(useAppStore.getState()).contexts, archive]
  await dom.render(createElement(RecentFocusTimeline, { entries: [], contexts, currentContext: archive,
    currentSessionId: archive.id, catalogue: catalogue([]), onSelect: vi.fn() }))
  const surface = h.element.querySelector('.recent-focus')!
  await h.wait(() => expect(surface.getAttribute('data-native-record-count')).toBe(String(count)))
  expect(surface.getAttribute('data-work-record-count')).toBe(String(count + 1))
  expect(workReads).toBeGreaterThanOrEqual(count)
  expect(messageReads).toBeGreaterThanOrEqual(count)
  const bytes = Number(surface.getAttribute('data-read-bytes'))
  messageReads = workReads = 0
  await act(async () => useAppStore.setState({ timelines: { ...timelines, 'peer-0': timeline(sessions[0]!, 2) } }))
  expect(Number(surface.getAttribute('data-read-bytes'))).toBe(bytes + 1)
  expect({ workReads, messageReads }).toEqual({ workReads: 0, messageReads: 0 })
})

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

function selectOriginalText(original: HTMLElement) {
  const walker = document.createTreeWalker(original, NodeFilter.SHOW_TEXT)
  let text: Node | null
  do { text = walker.nextNode() } while (text && !text.textContent?.includes('Original source body 0'))
  const range = document.createRange()
  range.setStart(text!, 0); range.setEnd(text!, 8)
  const selection = window.getSelection()!
  selection.removeAllRanges(); selection.addRange(range)
  expect(selection.toString()).toBe('Original')
  return { selection, range }
}

it('renews the same mounted reader after a source gap without losing the pinned original or its Range', async () => {
  const h = await fixture(1)
  const local = vi.spyOn(api.conversation, 'observeConversation').mockRejectedValue(Error('Wrong local observer'))
  const first = recordedPort(h.client), next = recordedPort(h.client)
  const render = (port?: typeof first) => {
    const context: FocusContext = { ...retainedFocusContext(retained), id: 'mounted-agent', hostId: 'source-carrier',
      access: { identity: { runtimeId: 'original-runtime', agentSessionId: retained.agentSessionId },
        locations: [], select() {}, open() {}, refresh() {},
        ...(port ? { conversationPort: port, conversationReference: { hostId: retained.hostId, agentSessionId: retained.agentSessionId } }
          : { issue: 'Private reader unavailable' }) } }
    return dom.render(createElement(RecentFocusTimeline, { contexts: [context], entries: [], currentSessionId: context.id,
      currentContext: context, onSelect: vi.fn(), catalogue: catalogue([]) }))
  }
  await render(first)
  await showSources()
  const row = () => document.querySelector<HTMLButtonElement>('.recent-focus__input-reader [data-conversation-record-id]')
  await h.wait(() => expect(row()?.textContent).toContain('Open original'))
  expect(row()!.textContent).not.toContain('Original source body 0')
  await act(async () => row()!.click())
  const body = () => document.querySelector<HTMLElement>('[data-input-preview-id]')
  await h.wait(() => expect(body()?.textContent).toContain('Original source body 0'))
  const original = body()!
  const { selection, range } = selectOriginalText(original)
  const reads = first.readAgentConversation.mock.calls.length
  await render()
  expect(document.querySelector('.recent-focus__input-reader')?.textContent).toContain('Private reader unavailable')
  expect(body()).toBe(original)
  await render(next)
  await h.wait(() => expect(next.observeConversation).toHaveBeenCalled())
  await h.wait(() => expect(next.readAgentConversation).toHaveBeenCalled())
  await act(async () => { await next.readAgentConversation.mock.results[0]!.value })
  await h.wait(() => expect(first.releaseConversationView).toHaveBeenCalled())
  expect(first.readAgentConversation).toHaveBeenCalledTimes(reads)
  expect(h.element.querySelector('.recent-focus')?.getAttribute('data-read-source-count')).toBe('1')
  expect(body()).toBe(original)
  expect(selection.getRangeAt(0)).toBe(range)
  expect(selection.toString()).toBe('Original')
  expect(local).not.toHaveBeenCalled()
  for (const [reference] of next.readAgentConversation.mock.calls) expect(reference).toMatchObject({
    hostId: retained.hostId, agentSessionId: retained.agentSessionId
  })
})

it('continues the original historical read on the fresh view after replacing the port', async () => {
  const h = await fixture(1, 130, 'native-', 'user', ' 消息🧪\n"\\'.repeat(30))
  const useView = vi.spyOn(conversationView, 'useConversationView')
  const encoded = vi.spyOn(TextEncoder.prototype, 'encode')
  const first = recordedPort(h.client), next = recordedPort(h.client)
  const render = (conversationPort: typeof first) => {
    const context: FocusContext = { ...retainedFocusContext(retained), id: 'mounted-archive', hostId: 'source-carrier',
      access: { identity: { runtimeId: 'original-runtime', agentSessionId: retained.agentSessionId },
        locations: [], select() {}, open() {}, refresh() {}, conversationPort,
        conversationReference: { hostId: retained.hostId, agentSessionId: retained.agentSessionId } } }
    return dom.render(createElement(RecentFocusTimeline, { contexts: [context], entries: [], currentSessionId: context.id,
      currentContext: context, onSelect: vi.fn(), catalogue: catalogue([]) }))
  }
  await render(first)
  await showSources()
  async function readWindow(port: typeof first) {
    const reads = port.readAgentConversation.mock
    await h.wait(() => {
      expect(recordTotal()).toBe(130)
      expect(reads.settledResults.at(-1)).toMatchObject({ type: 'fulfilled', value: { window: { itemCount: 130 } } })
    })
    expect(await scanRecords(button => button.dataset.recordRawId)).toEqual(Array.from({ length: 130 }, (_, i) => i ? `other-0-${i}` : 'other-0'))
    const pages: AgentConversationReadPage[] = await Promise.all(reads.results.map(result => result.value))
    expect(reads.calls[0]![0].cursor).toBeUndefined()
    // An empty source can win the opening race. Its continuation still
    // belongs to the same view and does not count as a turn to older records.
    if (!pages[0]!.window.itemCount) {
      const opening = pages[0]!.coverage.flatMap(source => source.gaps).find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')
      expect(opening?.continuation).toBeTruthy()
      expect(reads.calls[1]![0].cursor).toBe(opening!.continuation)
      pages.shift()
    }
    expect(pages.map(page => page.window.itemCount)).toEqual([100, 130])
    expect(pages[1]!.update).toMatchObject({ kind: 'relative', base: { id: pages[0]!.window.id } })
    const frames = useView.mock.results.flatMap(result => result.value?.snapshot ? [result.value.snapshot as ConversationWindowSnapshot] : [])
    const last = frames.at(-1)!, opening = frames.find(frame => frame.window.id === last.window.id && frame.units.length === 100)!
    expect(last.units).toHaveLength(130)
    expect(opening.units.every(unit => last.units.includes(unit))).toBe(true)
    const timeline = h.element.querySelector('.recent-focus')!
    expect(Number(timeline.getAttribute('data-read-bytes'))).toBe(Buffer.byteLength(JSON.stringify(last)))
    expect(timeline.getAttribute('data-native-record-count')).toBe('130')
    expect(timeline.getAttribute('data-captured-record-count')).toBe('0')
    const wholeFrames = encoded.mock.calls.flatMap(([text]) => text?.includes('"units":[') && text.includes('消息🧪') ? [Buffer.byteLength(text)] : [])
    expect(wholeFrames).toEqual([])
    const admit = createFocusReadingBudget()
    const part = { scope: last.window.id, reference: retained, frame: last, work: null, loading: false }
    const accepted = admit(EMPTY_READING_WINDOW, part, part.scope)
    encoded.mockClear()
    const unchanged = admit(accepted, { ...part, loading: true }, part.scope)
    expect(encoded).not.toHaveBeenCalled()
    expect(unchanged).toMatchObject({ bytes: accepted.bytes, nativeCount: 130, sourceCount: 1, readerCount: 1 })
    encoded.mockClear()
    useView.mockClear()
    return pages[0]!.window.id
  }
  const original = await readWindow(first)
  await render(next)
  expect(await readWindow(next)).not.toBe(original)
})

it('retires only the old partition when the original Run and reading port change together', async () => {
  const h = await fixture(1)
  const first = recordedPort(h.client), next = recordedPort(h.client)
  const render = (conversationPort: typeof first, runId: string) => {
    const { agentSessionId, hostId } = retained
    const original = agent(agentSessionId)
    const session = { ...original, hostId, control: { ...original.control, hostId, run: { runId } } }
    const context: FocusContext = { ...retainedFocusContext(retained), id: 'mounted-session', hostId: 'source-carrier',
      access: { identity: { runtimeId: 'original-runtime', agentSessionId }, locations: [], select() {}, open() {}, refresh() {},
        session, conversationPort, conversationReference: { hostId, agentSessionId } } }
    return dom.render(createElement(RecentFocusTimeline, { contexts: [context], entries: [], currentSessionId: context.id,
      currentContext: context, onSelect: vi.fn(), catalogue: catalogue([]) }))
  }
  const count = () => h.element.querySelector('.recent-focus')?.getAttribute('data-read-source-count')
  await render(first, 'original')
  await h.wait(() => expect(count()).toBe('1'))
  await render(next, 'replacement')
  await h.wait(() => expect(next.readAgentConversation).toHaveBeenCalled())
  await act(async () => { await next.readAgentConversation.mock.results[0]!.value })
  expect(count()).toBe('1')
  await h.wait(() => expect(first.releaseConversationView).toHaveBeenCalled())
  expect(h.markers().length).toBeGreaterThan(0)
})

it('accepted partitions retain their own original port when two Runtime scopes share the exact Host and SID', async () => {
  const h = await fixture(1)
  const ports = ['runtime-a', 'runtime-b'].map(() => recordedPort(h.client))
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

function connectLocalReader(client: AgentMuxClient) {
  const read = vi.spyOn(api.conversation, 'readAgentConversation').mockImplementation(client.readAgentConversation.bind(client))
  const observe = vi.spyOn(api.conversation, 'observeConversation').mockImplementation(client.observeConversation.bind(client))
  vi.spyOn(api.conversation, 'releaseConversationView').mockImplementation(client.releaseConversationView.bind(client))
  vi.spyOn(api.conversation, 'readConversationChanges').mockImplementation(client.readConversationChanges.bind(client))
  return { read, observe }
}

it('describes a pinned reply and a same-ID list row through their own Runtime, including after its presentation leaves', async () => {
  const h = await fixture(1, 1, 'native-', 'assistant')
  const port = recordedPort(h.client)
  let finishLocal!: (value: { kind: 'located' }) => void
  const onReveal = vi.fn(() => new Promise<{ kind: 'located' }>(resolve => { finishLocal = resolve }))
  const local = retainedFocusContext(retained, 'Local subject')
  const remote: FocusContext = { ...local, id: 'mounted', hostId: 'carrier', name: 'Mounted subject',
    access: { identity: { runtimeId: 'original-runtime', agentSessionId: retained.agentSessionId },
      locations: [], select() {}, open() {}, refresh() {}, conversationPort: port,
      conversationReference: { hostId: retained.hostId, agentSessionId: retained.agentSessionId } } }
  const snapshot = agent(retained.agentSessionId)
  useAppStore.setState({ sessions: [{ ...snapshot, hostId: retained.hostId, control: { ...snapshot.control, hostId: retained.hostId } }],
    agentNames: { [retained.agentSessionId]: 'Local author only' } })
  connectLocalReader(h.client)
  const render = (contexts: FocusContext[]) => dom.render(createElement(RecentFocusTimeline, {
    contexts, entries: [], currentSessionId: local.id, currentContext: local, onSelect: vi.fn(), onReveal, catalogue: catalogue([])
  }))
  await render([local, remote])
  await showSources()
  const row = () => document.querySelector<HTMLButtonElement>('.recent-focus__input-reader [data-conversation-record-id]')
  const caption = () => document.querySelector('.recent-focus__sender-details summary')?.textContent
  const choose = async (index: number) => {
    await act(async () => {
      selector().selectedIndex = index
      selector().dispatchEvent(new Event('change', { bubbles: true }))
    })
    await h.wait(() => expect(row()?.textContent).toContain('Original source body 0'))
  }
  await h.wait(() => expect(row()?.getAttribute('aria-label')).toContain('Local author only'))
  await act(async () => row()!.click())
  expect(caption()).toContain('Local subject')
  const id = row()!.dataset.conversationRecordId
  const back = () => [...document.querySelectorAll<HTMLButtonElement>('.recent-focus__navigation button')].find(b => b.textContent === 'Return to Context')!
  await act(async () => back().click())
  expect(onReveal).toHaveBeenCalledTimes(1)
  await choose(2)
  expect(port.readAgentConversation).toHaveBeenCalled()
  expect(row()!.dataset.conversationRecordId).toBe(id)
  expect(row()!.getAttribute('aria-label')).not.toContain('Local author only')
  expect(row()!.getAttribute('aria-pressed')).toBe('false')
  expect(caption()).toContain('Local subject')
  await act(async () => row()!.click())
  expect(row()!.getAttribute('aria-pressed')).toBe('true')
  expect(caption()).toContain('Unavailable')
  await act(async () => finishLocal({ kind: 'located' }))
  expect(caption()).toContain('Unavailable')
  await act(async () => back().click())
  expect(onReveal).toHaveBeenCalledTimes(1)
  expect(document.querySelector('.recent-focus__navigation')?.textContent).toContain('original reading location')
  await choose(1)
  expect(row()!.getAttribute('aria-label')).toContain('Local author only')
  expect(row()!.getAttribute('aria-pressed')).toBe('false')
  const body = document.querySelector<HTMLElement>('[data-record-preview-id]')!
  const { selection, range } = selectOriginalText(body)
  await render([local])
  expect(caption()).toContain('Unavailable')
  expect(document.querySelector('[data-record-preview-id]')).toBe(body)
  expect(selection.getRangeAt(0)).toBe(range)
  expect(document.querySelector('.recent-focus__message-caption')?.textContent).not.toContain('Local subject')
})

it('pins only the original Runtime when 17 readers share the same Host, Session and message ID', async () => {
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly deliver: ResizeObserverCallback) {}
    observe(target: Element) {
      if (!target.matches('.recent-focus__time-scale, .recent-focus__tick > time')) return
      const inlineSize = target.matches('time') ? 40 : 800
      const size = { inlineSize, blockSize: 18 }
      this.deliver([{ target, contentRect: new DOMRect(0, 0, inlineSize, size.blockSize),
        borderBoxSize: [size], contentBoxSize: [size], devicePixelContentBoxSize: [size] }], this)
    }
    unobserve() {}
    disconnect() {}
  })
  const h = await fixture(1)
  const fresh = recordedPort((await fixture(1, 130, 'replacement-')).client)
  const ports = Array.from({ length: 17 }, () => recordedPort(h.client))
  const render = (last = ports[16]!) => {
    const contexts = ports.map((port, index): FocusContext => ({ ...retainedFocusContext(retained, 'Runtime ' + index),
      id: 'mounted-' + index, hostId: 'source-carrier',
      access: { identity: { runtimeId: 'runtime-' + index, agentSessionId: retained.agentSessionId },
        locations: [], select() {}, open() {}, refresh() {}, conversationPort: index === 16 ? last : port,
        conversationReference: { hostId: retained.hostId, agentSessionId: retained.agentSessionId } } }))
    return dom.render(createElement(RecentFocusTimeline, { contexts, entries: [], currentSessionId: contexts[0]!.id,
      currentContext: contexts[0], onSelect: vi.fn(), catalogue: catalogue([]) }))
  }
  await render()
  await showSources()
  const row = () => document.querySelector<HTMLButtonElement>('.recent-focus__input-reader [data-conversation-record-id]')
  await h.wait(() => expect(row()?.textContent).toContain('Open original'))
  expect(row()!.textContent).not.toContain('Original source body 0')
  const id = row()!.dataset.conversationRecordId
  expect(id).toBeTruthy()
  await act(async () => row()!.click())
  const body = () => document.querySelector<HTMLElement>('[data-input-preview-id]')
  const original = body()!
  const { selection, range } = selectOriginalText(original)
  for (let index = 1; index < ports.length; index++) {
    await act(async () => {
      selector().selectedIndex = index + 1
      selector().dispatchEvent(new Event('change', { bubbles: true }))
    })
    await h.wait(() => expect(row()?.dataset.conversationRecordId).toBe(id))
    expect(ports[index]!.readAgentConversation).toHaveBeenCalled()
    expect(row()!.getAttribute('aria-pressed')).toBe('false')
  }
  const timeline = h.element.querySelector('.recent-focus')!
  expect(timeline.getAttribute('data-mounted-reader-count')).toBe('16')
  expect(timeline.getAttribute('data-read-source-count')).toBe('16')
  await h.wait(() => expect(ports[1]!.releaseConversationView).toHaveBeenCalled())
  expect(ports[0]!.releaseConversationView).not.toHaveBeenCalled()
  // A new latest frame outside this record must not be held by the other Runtime's pin.
  await render(fresh)
  await h.wait(() => expect(recordTotal()).toBe(130))
  expect(await scanRecords(button => button.dataset.recordRawId)).toEqual(Array.from({ length: 130 }, (_, i) => i ? `other-0-${i}` : 'other-0'))
  expect(fresh.readAgentConversation).toHaveBeenCalled()
  expect(body()).toBe(original)
  expect(selection.getRangeAt(0)).toBe(range)
  expect(selection.toString()).toBe('Original')
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close message"]')!.click())
  const marker = (index: number) => timeline.querySelector<HTMLButtonElement>(`[data-focus-timeline-id="mounted-${index}"] [data-message-id]`)!
  await act(async () => marker(0).focus())
  const recipient = () => document.querySelector('.recent-focus__message-caption')?.textContent
  expect(recipient()).toContain('Runtime 0')
  await act(async () => timeline.querySelector<HTMLButtonElement>('[data-focus-timeline-id="mounted-16"] .recent-focus__message--group')!.click())
  const group = document.querySelectorAll<HTMLButtonElement>('.recent-focus__input-reader [data-conversation-record-id]')
  expect(group.length).toBeGreaterThan(1)
  await act(async () => group[1]!.click())
  expect(body()?.dataset.recordPreviewId).toBe(group[1]!.dataset.conversationRecordId)
  const groupEnd = await scrollRecords(recordTotal() - 1)
  expect(body()?.dataset.recordPreviewId).toBe(group[1]!.dataset.conversationRecordId)
  await act(async () => groupEnd.click())
  expect(body()?.dataset.recordPreviewId).toBe(groupEnd.dataset.conversationRecordId)
  expect(recipient()).toContain('Runtime 16')
})

it('keeps an explicit archive choice on its own Host when a current namesake appears', async () => {
  const h = await fixture(1, 1, 'native-', 'assistant')
  const archive = retained
  const other = { ...archive, hostId: 'other-host' }
  const local = retainedFocusContext(other, 'Other current task')
  const { read, observe } = connectLocalReader(h.client)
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
  const touched: number[] = []
  let keys = 0
  const sources = Array.from({ length: count }, (_, index) => new Proxy({
    hostId: 'source', agentSessionId: `candidate-${index}`, state: 'retired' as const
  }, {
    get(row, key, receiver) {
      if (key === 'history') touched.push(index)
      if (key === 'agentSessionId') keys++
      return Reflect.get(row, key, receiver)
    }
  }))
  const render = () => dom.render(createElement(RecentFocusTimeline, {
    contexts: [], entries: [], currentSessionId: null, onSelect: vi.fn(), catalogue: catalogue(sources)
  }))
  await render()
  const initialKeys = keys
  expect(initialKeys).toBeLessThanOrEqual(count)
  await render()
  expect(keys).toBe(initialKeys)
  expect(touched).toHaveLength(0)
  await showSources()
  const options = () => document.querySelectorAll('[aria-label="Conversation records Context"] option:not([disabled])')
  expect(options().length).toBe(30)
  expect(touched).toEqual(Array.from({ length: 30 }, (_, i) => i))
  touched.length = 0
  await act(async () => Array.from(document.querySelectorAll<HTMLButtonElement>('.recent-focus__input-reader button'))
    .find(button => button.textContent === 'Show more record sources')!.click())
  expect(options().length).toBe(60)
  expect(touched).toEqual(Array.from({ length: 60 }, (_, i) => i))
})
