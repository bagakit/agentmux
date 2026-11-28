// @vitest-environment happy-dom
/// <reference lib="es2024.promise" />
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { appendFile, writeFile } from 'node:fs/promises'
import { nativeHistoryFixture, jsonl } from '../../../packages/core/test/fixtures/native-history-session'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import { createClientUiRoot } from './helpers/client-ui-render'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { WorkspaceWorkbench } from '../src/renderer/src/components/WorkspaceWorkbench'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { inspectConversationConsumers } from '../src/renderer/src/lib/conversation-consumer-observation'

vi.mock('react-resizable-panels', async () => { const { createRequire } = await import('node:module'); return createRequire(import.meta.url)('../node_modules/react-resizable-panels/dist/react-resizable-panels.browser.development.cjs.js') })
vi.mock('../src/renderer/src/components/TerminalView', () => ({ TerminalView: () => <div>Controlled terminal rendering</div> }))
const initial = useAppStore.getState(), closes: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => {
  getSelection()?.removeAllRanges()
  for (const close of closes.splice(0).reverse()) await close()
  useAppStore.setState(initial, true); vi.restoreAllMocks(); vi.unstubAllGlobals()
})
async function until(check: () => void) { await vi.waitFor(async () => { await act(async () => {}); check() }, { timeout: 10000 }) }
async function fixture() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const readers = new Map<ResizeObserver, { targets: Set<Element>; notify: ResizeObserverCallback }>()
  vi.stubGlobal('ResizeObserver', class {
    private readonly targets = new Set<Element>()
    constructor(private readonly notify: ResizeObserverCallback) {}
    observe(target: Element): void {
      this.targets.add(target)
      readers.set(this as ResizeObserver, { targets: this.targets, notify: this.notify })
    }
    unobserve(target: Element): void { this.targets.delete(target) }
    disconnect(): void { readers.delete(this as ResizeObserver) }
  })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  HTMLElement.prototype.scrollIntoView = vi.fn()
  const f = await nativeHistoryFixture('claude', jsonl([{ type: 'assistant', uuid: 'original-answer', sessionId: 'native-main',
    message: { role: 'assistant', content: 'Original answer with **selected words** remains readable.' } }]))
  const reads = vi.spyOn(f.client as unknown as { withSessionRecordRead: typeof f.client['withSessionRecordRead'] }, 'withSessionRecordRead')
  closes.push(async () => {
    // A released watch can still be settling its original saved-input projection and file reads.
    await Promise.allSettled(reads.mock.results.map(result => result.value))
    await f.close()
  })
  const port = await desktopConversationReadBridge(f, closes)
  const bindingReads = vi.spyOn(api.connections, 'call').mockImplementation(async method => {
    if (method === 'connection.binding.ls') return { bindings: [] } as never
    throw new Error('Unexpected connection mutation in reading-only scenario: ' + method)
  })
  vi.spyOn(api.workspaces, 'listBranches').mockResolvedValue({ kind: 'not-a-git-repository', hostId: 'local', workspacePath: f.root })
  vi.spyOn(api.workspaces, 'appearance').mockResolvedValue({ kind: 'repository', icon: null })
  vi.spyOn(api.sessions, 'notifyInputOccupation').mockResolvedValue(undefined)
  const agent = { ...composerSession(f.session.agentSessionId, 'claude'), workspacePath: f.root, nativeHandle: f.session.nativeHandle!,
    control: { kind: 'agent' as const, hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.session.run } }
  const tab = createWorkbenchTab('reading-tab', { regionId: 'reading-region', workspaceId: 'workspace', kind: 'agent', phase: 'attached', sessionId: agent.id })
  const layout = { root: { type: 'leaf' as const, groupId: 'reading-group' }, groups: [{ id: 'reading-group', tabOrder: [tab.id], activeTabId: tab.id, recentTabIds: [tab.id] }], activeGroupId: 'reading-group' }
  useAppStore.setState({ loading: false, config: { ...composerConfig, workspaces: [{ ...composerConfig.workspaces[0]!, path: f.root }] },
    sessions: [agent], tabs: { [tab.id]: tab }, layouts: { workspace: layout }, activeWorkspaceId: 'workspace', mainSurface: 'workbench',
    viewModes: { [agent.id]: 'activity' }, agentNames: { [agent.id]: 'Original Agent' }, agentComposerDrafts: { [agent.id]: 'Original unsent draft 中' },
    pendingAgentLaunches: {}, recoveryCandidates: [], timelines: {}, agentSteerQueues: {}, agentSteerInFlight: {}, noticeReadReceipts: {} })
  const host = document.createElement('div'); document.body.append(host); const root = createClientUiRoot(host)
  closes.push(async () => {
    await act(async () => root.unmount()); host.remove()
    await Promise.allSettled(vi.mocked(api.conversation.releaseConversationView).mock.results.map(call => call.value))
  })
  const reader = () => host.querySelector<HTMLElement>('.activity-feed-frame')!
  const sample = () => inspectConversationConsumers({ hostId: 'local', agentSessionId: agent.id }).consumers.find(value => !value.viewport.hidden)
  const unchanged = async () => {
    expect(useAppStore.getState().sessions).toEqual([agent]); expect(useAppStore.getState().tabs[tab.id]).toEqual(tab)
    expect(useAppStore.getState().layouts.workspace).toEqual(layout)
    expect(useAppStore.getState().agentComposerDrafts[agent.id]).toBe('Original unsent draft 中')
    expect(host.querySelector('[role="textbox"]')?.getAttribute('contenteditable')).toBe('true')
    expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
    // Connection discovery is optional; original conversation IO above is the nonempty read proof.
    expect(bindingReads.mock.calls.length).toBeLessThanOrEqual(1)
    expect(bindingReads.mock.calls.every(([method]) => method === 'connection.binding.ls')).toBe(true)
  }
  const resize = (target: HTMLElement) => act(async () => {
    const active = [...readers].filter(([, reader]) => reader.targets.has(target))
    expect(active.length).toBeGreaterThan(0)
    for (const [observer, reader] of active) reader.notify([], observer)
  })
  return { f, port, agent, host, reader, sample, unchanged, resize, render: () => act(async () => root.render(<WorkspaceWorkbench workspaceId="workspace" />)) }
}
const button = (scope: ParentNode, label: string) => [...scope.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent?.trim() === label)!

it('measures original records only while reading away from the current tail', async () => {
  const h = await fixture()
  await h.render()
  await until(() => {
    expect(h.reader().querySelector('[data-native-record-id="original-answer"]')).not.toBeNull()
    expect(h.sample()?.loading).toBe(false)
  })
  const viewport = h.reader().querySelector<HTMLElement>('.activity-feed')!
  const row = viewport.querySelector<HTMLElement>('[data-native-record-id="original-answer"]')!
  const end = viewport.querySelector<HTMLElement>('[data-conversation-reading-tail]')!
  Object.defineProperties(viewport, { clientHeight: { value: 400 }, scrollHeight: { value: 1200 } })
  vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 400))
  vi.spyOn(end, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 1200 - viewport.scrollTop, 500, 0))
  let rowPosition = 330
  const readRow = vi.spyOn(row, 'getBoundingClientRect')
    .mockImplementation(() => new DOMRect(0, rowPosition - viewport.scrollTop, 500, 80))
  const scroll = async (top: number) => act(async () => {
    viewport.scrollTop = top
    viewport.dispatchEvent(new Event('scroll'))
  })
  await scroll(800)
  readRow.mockClear()
  await act(async () => {
    for (let index = 0; index < 12; index++) row.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 60 }))
    row.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'End' }))
    row.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'a' }))
  })
  expect(readRow).not.toHaveBeenCalled()
  await scroll(300)
  expect(readRow).toHaveBeenCalled()
  readRow.mockClear()
  await scroll(800)
  expect(readRow).not.toHaveBeenCalled()
  expect(viewport.scrollTop).toBe(800)
  expect(row.isConnected).toBe(true)
  await scroll(300)
  const selected = row.querySelector('strong')!
  const range = document.createRange()
  range.selectNodeContents(selected)
  document.getSelection()!.addRange(range)
  await act(async () => useAppStore.getState().setViewMode(h.agent.id, 'terminal'))
  rowPosition += 80
  readRow.mockClear()
  await act(async () => useAppStore.getState().setViewMode(h.agent.id, 'activity'))
  expect(readRow).not.toHaveBeenCalled()
  expect(viewport.scrollTop).toBe(300)
  await scroll(0)
  expect(readRow).not.toHaveBeenCalled()
  await h.resize(viewport)
  expect(viewport.scrollTop).toBe(380)
  expect(selected.isConnected).toBe(true)
  expect(document.getSelection()!.getRangeAt(0)).toBe(range)

  await act(async () => useAppStore.getState().setViewMode(h.agent.id, 'terminal'))
  rowPosition += 120
  await act(async () => useAppStore.getState().setViewMode(h.agent.id, 'activity'))
  // The user's own wheel and ensuing movement precede the first new layout observation.
  await act(async () => viewport.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 40 })))
  await scroll(420)
  await h.resize(viewport)
  expect(viewport.scrollTop).toBe(420)
  expect(document.getSelection()!.getRangeAt(0)).toBe(range)
  await h.unchanged()
})

it('the actual Workbench presents one floating initial reading failure and retries every failed original read owner without touching input or Run', async () => {
  const h = await fixture(), raw = 'RPC connection failed; its business outcome is unconfirmed.'
  let failed = true, attempts = 0
  const retryRead = Promise.withResolvers<void>()
  closes.push(retryRead.resolve)
  vi.mocked(api.conversation.readAgentConversation).mockImplementation(async (...args) => {
    attempts++
    if (failed) throw new Error(raw + ' Original read ' + attempts)
    await retryRead.promise
    return h.port.readAgentConversation(...args)
  })
  await h.render()
  await until(() => { expect(h.reader()?.querySelectorAll('[aria-label="View service notice: Conversation reading interrupted"]')).toHaveLength(1); expect(button(h.reader(), 'Retry reading')).toBeDefined() })
  expect(h.reader().querySelector('.full-page-loading--failed')).toBeNull()
  expect(h.reader().textContent).toContain('The original records are unavailable right now.')
  expect(h.reader().querySelectorAll('.activity-feed__read-notice')).toHaveLength(0)
  expect(h.reader().querySelectorAll('button')).not.toHaveLength(0)
  expect([...h.reader().querySelectorAll('button')].filter(node => node.textContent?.trim() === 'Retry')).toHaveLength(0)
  expect(h.reader().textContent).toContain(raw)
  const header = h.reader().querySelector('.activity-feed__reading-header')!
  const overlay = h.reader().querySelector('.activity-feed__overlay')!
  expect(overlay.previousElementSibling).toBe(h.reader().querySelector('.activity-feed'))
  const retry = button(overlay, 'Retry reading')
  expect(retry).toBeDefined()
  expect(header.querySelector('.reading-find__floating-trigger')).not.toBeNull()
  expect(overlay.querySelector('.service-disclosure__close[aria-label^="Collapse service notice"]')).toBeNull()
  expect(h.host.querySelector('[data-conversation-current-entry]')).toBeNull()
  const failedReads = vi.mocked(api.conversation.readAgentConversation).mock.calls.map(([input]) => input)
  expect(failedReads.length).toBeGreaterThan(0)
  expect(h.reader().textContent).not.toContain('Retry the source above')
  const before = attempts
  const initialCalls = vi.mocked(api.conversation.readAgentConversation).mock.calls.length
  failed = false
  await act(async () => retry.click())
  await until(() => expect(retry).toMatchObject({ disabled: true, textContent: 'Retrying…' }))
  expect(retry.getAttribute('aria-busy')).toBe('true')
  expect(button(overlay, 'Retrying…')).toBe(retry)
  expect(h.reader().querySelector('.full-page-loading')).toBeNull()
  expect(h.host.querySelector('[data-conversation-current-entry]')).toBeNull()
  await act(async () => retryRead.resolve())
  await until(() => { expect(h.reader().textContent).toContain('Original answer with'); expect(h.reader().querySelector('[aria-label="View service notice: Conversation reading interrupted"]')).toBeNull(); expect(h.sample()?.loading).toBe(false) })
  expect(attempts).toBeGreaterThan(before)
  const retries = vi.mocked(api.conversation.readAgentConversation).mock.calls.slice(initialCalls)
  expect(retries.map(([input]) => input)).toEqual(failedReads)
  const reads = vi.mocked(api.conversation.readAgentConversation).mock.calls
  expect(reads.length).toBeGreaterThan(0)
  expect(reads.map(([input]) => ({ hostId: input.hostId, agentSessionId: input.agentSessionId }))).toEqual(Array.from({ length: reads.length }, () => ({ hostId: 'local', agentSessionId: h.agent.id })))
  await h.unchanged()
})

it('accepted conversation text and selection survive failed catch-up behind one compact disclosure', async () => {
  const h = await fixture()
  await h.render()
  await until(() => {
    expect(h.reader()?.querySelector('.log-turn__body strong')).not.toBeNull()
    expect(h.sample()).toMatchObject({ accepted: expect.anything(), inFlight: false, dirty: false, watch: { bound: true, binding: false } })
  })
  const checkpoint = h.sample()!.accepted!.checkpoint
  if (process.env['AGENTMUX_READING_VISUAL_FRAME']) {
    const frame = await h.port.readAgentConversation({ hostId: 'local', agentSessionId: h.agent.id, limit: 100 })
    expect(frame.window.complete).toBe(true)
    await writeFile(process.env['AGENTMUX_READING_VISUAL_FRAME'], JSON.stringify(frame))
  }
  const selected = h.reader().querySelector('.log-turn__body strong')!, range = document.createRange()
  range.selectNodeContents(selected); getSelection()!.addRange(range)
  await act(async () => useAppStore.getState().setViewMode(h.agent.id, 'terminal'))
  expect(h.host.querySelector('[data-agent-surface-mode="terminal"]')).not.toBeNull()
  let failed = true
  const changes = vi.mocked(api.conversation.readConversationChanges)
  const original = (input: Pick<Parameters<typeof changes>[0], 'hostId' | 'agentSessionId' | 'processDetails'>) =>
    input.hostId === 'local' && input.agentSessionId === h.agent.id && input.processDetails === 'outline'
  const windows = vi.mocked(api.conversation.readAgentConversation)
  const beforeCatchUp = windows.mock.calls.length
  changes.mockClear().mockImplementation(async (...args) => {
    if (failed && original(args[0])) throw new Error('Original source read temporarily unavailable')
    return h.port.readConversationChanges(...args)
  })
  // Reopening the retained surface checks for changes after its accepted cut.
  await act(async () => useAppStore.getState().setViewMode(h.agent.id, 'activity'))
  await until(() => {
    expect(h.reader()?.querySelectorAll('[aria-label="View service notice: Conversation reading interrupted"]')).toHaveLength(1)
    expect(h.sample()?.inFlight).toBe(false)
    expect(button(h.reader(), 'Retry reading')?.disabled).toBe(false)
  })
  const failedCount = changes.mock.calls.length
  const failures = changes.mock.calls.map(([input]) => input).filter(original)
  expect(failures.length).toBeGreaterThan(0)
  expect(failures[0]).toMatchObject({ view: expect.any(String), checkpoint })
  expect(h.reader().querySelector('.full-page-loading--failed')).toBeNull()
  expect(h.reader().querySelectorAll('.activity-feed__read-notice')).toHaveLength(0)
  expect(selected.isConnected).toBe(true); expect(getSelection()!.getRangeAt(0)).toBe(range); expect(getSelection()!.toString()).toBe('selected words')
  expect(h.reader().textContent).toContain('Original source read temporarily unavailable')
  failed = false
  await act(async () => button(h.reader(), 'Retry reading').click())
  await until(() => expect(h.reader().querySelector('[aria-label="View service notice: Conversation reading interrupted"]')).toBeNull())
  const retries = changes.mock.calls.slice(failedCount).map(([input]) => input).filter(original)
  expect(retries.length).toBeGreaterThan(0)
  for (const input of retries) expect(failures).toContainEqual(input)
  expect(windows.mock.calls.slice(beforeCatchUp).map(([input]) => input).filter(original)).toEqual([])
  expect(selected.isConnected).toBe(true); expect(getSelection()!.toString()).toBe('selected words')
  await h.unchanged()
})

it('rechecks unconfirmed saved input updates through the open original view without replacing readable messages', async () => {
  const h = await fixture()
  const client = h.f.client, original = client['syncInputConversation']
  const watchNative = client['watchSessionHistory']
  const listeners = new Set<Parameters<typeof watchNative>[1]>()
  client['watchSessionHistory'] = async (id, notify, options, exact) => {
    const handle = await watchNative.call(client, id, notify, options, exact)
    if (!exact) return handle
    listeners.add(notify)
    return { ...handle, dispose() { listeners.delete(notify); handle.dispose() } }
  }
  closes.push(() => { client['watchSessionHistory'] = watchNative })
  let available = false
  const sync = vi.fn<typeof original>(async (...args) => {
    if (!available) throw new Error('Original saved inputs could not be synchronized')
    return original.apply(client, args)
  })
  client['syncInputConversation'] = sync
  closes.push(() => { client['syncInputConversation'] = original })
  await h.render()
  const details = () => h.reader()?.querySelector<HTMLDetailsElement>('[data-conversation-coverage]')
  const action = () => details() && button(details()!, '重新核实已保存的输入')
  await until(() => {
    expect(details()?.querySelector('summary')?.textContent).toContain('有输入待核实')
    expect(details()?.open).toBe(false)
    expect(h.reader().querySelector('.activity-feed__reading-service')).toBeNull()
    expect(h.reader().textContent).toContain('部分已保存的输入待核实')
    expect(h.reader().textContent).toContain('Original saved inputs could not be synchronized')
    expect(h.reader().textContent).toContain('Original answer with')
    expect(h.sample()?.watch.closed).toBe(false)
  })
  const native = { agentSessionId: h.agent.id, source: { providerId: 'claude', nativeSessionId: 'native-main' } }
  await until(() => { expect(h.sample()).toMatchObject({ dirty: false, inFlight: false }); expect(listeners.size).toBeGreaterThan(0) })
  await act(async () => {
    for (const notify of listeners) notify({ ...native, kind: 'unavailable', code: 'AGENT_SESSION_HISTORY_OBSERVATION_UNAVAILABLE', message: 'Original native watcher unavailable' })
  })
  await until(() => {
    expect(h.reader().querySelector('.activity-feed__reading-service')?.textContent).toContain('Live updates unconfirmed')
    expect(h.reader().textContent).toContain('Original native watcher unavailable')
    expect(h.reader().textContent).toContain('Original saved inputs could not be synchronized')
  })
  await appendFile(h.f.path, jsonl([{ type: 'assistant', uuid: 'independent-native', sessionId: 'native-main',
    message: { role: 'assistant', content: 'Independent native update remains readable' } }]))
  await until(() => {
    expect(h.reader().textContent).toContain('Independent native update remains readable')
    expect(details()?.querySelector('summary')?.textContent).toContain('有输入待核实')
  })
  await until(() => { expect(action()).toBeDefined(); expect(h.reader().querySelector('.activity-feed__reading-service')).toBeNull() })
  const selected = h.reader().querySelector('.log-turn__body strong')!, range = document.createRange()
  range.selectNodeContents(selected); getSelection()!.addRange(range)
  const observed = vi.mocked(api.conversation.observeConversation)
  await until(() => expect(h.sample()).toMatchObject({ dirty: false, inFlight: false }))
  const accepted = h.sample()!.accepted!, reads = vi.mocked(api.conversation.readAgentConversation)
  const readCount = reads.mock.calls.length
  expect(h.host.querySelector('[data-conversation-current-entry]')).toBeNull()
  expect(button(h.reader(), 'Retry reading')).toBeUndefined()
  const attempts = sync.mock.calls.length, watches = observed.mock.calls.length
  await act(async () => details()!.querySelector('summary')!.click())
  expect(details()?.open).toBe(true)
  available = true
  await act(async () => action()!.click())
  await until(() => {
    expect(sync.mock.calls.length).toBeGreaterThan(attempts)
    const rebinds = observed.mock.calls.slice(watches).map(([input]) => input.view)
    const resumed = reads.mock.settledResults.slice(readCount).some((result, index) => reads.mock.calls[readCount + index]?.[0].view &&
      result.type === 'fulfilled' && result.value.window.id === accepted.id && Boolean(result.value.window.view && rebinds.includes(result.value.window.view)))
    expect(resumed).toBe(true)
    expect(action()).toBeUndefined()
    expect(selected.isConnected).toBe(true); expect(getSelection()!.getRangeAt(0)).toBe(range)
  })
  await h.unchanged()
})

it('opens a confirmed different native source only through an explicit source action', async () => {
  const h = await fixture()
  await h.render()
  await until(() => { expect(h.reader()?.querySelector('.log-turn__body strong')).not.toBeNull(); expect(h.sample()?.watch.bound).toBe(true) })
  const original = h.reader().querySelector('.log-turn__body strong')!
  const oldPage = Promise.withResolvers<void>(), acceptOldPage = Promise.withResolvers<void>()
  closes.push(acceptOldPage.resolve)
  vi.mocked(api.conversation.readConversationChanges).mockImplementation(async (...args) => {
    const page = await h.port.readConversationChanges(...args)
    if (args[0].source?.kind === 'native' && page.update !== 'unchanged') {
      oldPage.resolve()
      await acceptOldPage.promise
    }
    return page
  })
  await appendFile(h.f.path, jsonl([{ type: 'assistant', uuid: 'last-original-a', sessionId: 'native-main',
    message: { role: 'assistant', content: 'Last update from the retained source' } }]))
  await oldPage.promise
  const metadata = (await h.f.store.readMetadata(h.agent.id))!
  const previous = metadata.nativeHandle!
  if (previous.kind !== 'provider') throw new Error('Expected the original Provider handle')
  const next = { ...previous, sessionId: 'confirmed-source', transcriptPath: h.f.root + '/confirmed.jsonl' }
  await writeFile(next.transcriptPath, jsonl([{ type: 'assistant', uuid: 'confirmed-original-reply', sessionId: next.sessionId,
    message: { role: 'assistant', content: 'Answer in the confirmed source' } }]))
  const observedAt = metadata.updatedAt + 1
  const nativeConfirmation = { operationId: 'confirm-original-source', run: metadata.run, previousNativeHandle: previous, nativeHandle: next,
    candidateObservedAt: metadata.updatedAt, observedAt, basis: 'run-main-candidate' as const }
  await h.f.store.compareAndSwap(metadata, { ...metadata, nativeHandle: next, nativeConfirmation, updatedAt: observedAt })
  await act(async () => useAppStore.setState({ sessions: [{ ...h.agent, nativeHandle: next, nativeConfirmation }] }))
  const action = () => h.reader()?.querySelector<HTMLButtonElement>('.conversation-reading-retry')
  await until(() => {
    expect(action()?.textContent).toBe('Open current source')
    expect(h.reader().textContent).toContain('Conversation source changed')
    expect(button(h.reader(), 'Previous source')).toBeDefined()
    expect(original.isConnected).toBe(true)
  })
  await act(async () => acceptOldPage.resolve())
  await until(() => {
    expect(h.reader().textContent).toContain('Last update from the retained source')
    expect(action()?.textContent).toBe('Open current source')
    expect(original.isConnected).toBe(true)
  })
  const reads = vi.mocked(api.conversation.readAgentConversation)
  const before = reads.mock.calls.length
  await act(async () => action()!.click())
  await until(() => {
    expect(reads.mock.calls.slice(before).find(([input]) => !input.view && !input.cursor)?.[0].nativeSource?.nativeSessionId).toBe(next.sessionId)
    expect(h.reader().textContent).toContain('Answer in the confirmed source')
    expect(action()).toBeNull()
  })
  expect(useAppStore.getState().agentComposerDrafts[h.agent.id]).toBe('Original unsent draft 中')
  expect(h.f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

it('keeps earlier records readable while the watch is disconnected and reconnects its original view', async () => {
  const h = await fixture()
  await writeFile(h.f.path, jsonl(Array.from({ length: 150 }, (_, index) => ({ type: 'assistant', uuid: 'native-' + index, sessionId: 'native-main',
    message: { role: 'assistant', content: 'Original answer ' + index } }))))
  const original = new AbortController()
  let available = true
  const observe = vi.mocked(api.conversation.observeConversation)
  observe.mockImplementation(async (...args) => {
    if (args[0].view && !available) throw new Error('Original observation is disconnected')
    const handle = await h.port.observeConversation(...args)
    if (!args[0].view || original.signal.aborted) return handle
    return { ...handle, closed: AbortSignal.any([original.signal, handle.closed]) }
  })
  await h.render()
  await until(() => {
    expect(h.reader().textContent).toContain('Original answer 149')
    expect(h.sample()).toMatchObject({ dirty: false, inFlight: false, watch: { bound: true, closed: false } })
  })
  const accepted = h.sample()!.accepted!.id
  available = false
  await act(async () => original.abort(new Error('Original observation is disconnected')))
  const reconnect = () => h.reader().querySelector<HTMLButtonElement>('[aria-label="Reconnect live updates"]')
  await until(() => {
    expect(reconnect()).toBeTruthy()
    expect(h.reader().textContent).toContain('Live updates disconnected')
    expect(h.reader().textContent).not.toContain('Conversation reading interrupted')
  })
  const older = button(h.reader(), 'Earlier')
  expect(older).toBeDefined()
  await act(async () => older.click())
  await until(() => {
    expect(h.reader().textContent).toContain('Original answer 0')
    expect(h.sample()?.accepted?.id).toBe(accepted)
    expect(reconnect()?.disabled).toBe(false)
  })
  available = true
  await act(async () => reconnect()!.click())
  await until(() => {
    expect(reconnect()).toBeNull()
    expect(h.sample()).toMatchObject({ accepted: { id: accepted }, watch: { bound: true, closed: false } })
  })
  await h.unchanged()
})
