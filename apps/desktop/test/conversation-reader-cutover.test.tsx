// @vitest-environment happy-dom
import { act, useLayoutEffect } from 'react'
import { desktopConversationReadBridge } from './helpers/conversation-read-bridge'
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isolateCoreFixtureEnvironment } from './helpers/isolate-core-environment'
import { nativeHistoryFixture, seedUnrelatedHistory, jsonl } from '../../../packages/core/test/fixtures/native-history-session'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client'
import { useSessionUserMessages } from '../src/renderer/src/lib/session-user-messages'
import { api } from '../src/renderer/src/lib/api'
import type { AgentSessionControl } from '../src/shared/contracts'
import { createClientUiRoot } from './helpers/client-ui-render'
import { ConversationView } from '@agentmux/client-ui/components/ConversationView'
import { useConversationView } from '@agentmux/client-ui/use-conversation-view'
import { consumeConversationWindowPage, originalRelativeConversationView, requestRelativeConversationView, parseConversationReadPage, projectConversationWindow as projectCoreWindow,
  type ConversationReadRecord, type ConversationWindowSnapshot } from '@agentmux/core/conversation'
import { projectConversationWindow } from '@agentmux/client-ui/conversation-records'
import { ActivityView } from '../src/renderer/src/components/ActivityView'
import { activityReadingProps } from './helpers/activity-reading-props'
import { unifiedConversationOriginals } from '../../../packages/core/test/helpers/conversation-unified-originals'
import { AgentMuxHostedRuntimeService } from '../../../packages/core/src/hosted-runtime-service'
import { connectHostedAgentMux } from '../../../packages/core/src/hosted-client'
import { MobileConversationSurface } from '../../mobile/src/conversation/MobileConversationSurface'
import { RecentFocusTimeline } from '../src/renderer/src/components/RecentFocusTimeline'
import { useAppStore } from '../src/renderer/src/store'
import { createFocusProjectionSelector } from '../src/renderer/src/lib/focus-context'
import { composerSession, composerConfig } from './helpers/composer-dom-fixture'
import { savedQuestionFixture, savedQuestionSource, savedQuestionId, savedQuestionPrompt, savedQuestionAnswer } from '../../../packages/core/test/helpers/codex-saved-question'
import { fixtureEpoch as _historyFixtureEpoch } from '../../../test/fixture-values.mjs'

const projectionWork = vi.hoisted(() => ({ accepted: [] as Array<{
  snapshot: ConversationWindowSnapshot; reading: ReturnType<typeof projectCoreWindow>; active: boolean; inspect: ReturnType<typeof useConversationView>['inspect']
}> }))
vi.mock('@agentmux/core/conversation', async importOriginal => {
  const actual = await importOriginal<typeof import('@agentmux/core/conversation')>()
  return { ...actual, projectConversationWindow: vi.fn(actual.projectConversationWindow) }
})
// Count Core projections by accepted snapshot, including work reused from admission.
vi.mock('@agentmux/client-ui/use-conversation-view', async importOriginal => {
  const actual = await importOriginal<typeof import('@agentmux/client-ui/use-conversation-view')>()
  return { ...actual, useConversationView: (...args: Parameters<typeof actual.useConversationView>) => {
    const view = actual.useConversationView(...args)
    useLayoutEffect(() => {
      if (view.snapshot && view.reading) projectionWork.accepted.push({ snapshot: view.snapshot, reading: view.reading, active: args[2], inspect: view.inspect })
    }, [view.snapshot, view.reading, args[2]])
    return view
  } }
})


const closes: Array<() => unknown | Promise<unknown>> = []
beforeEach(async () => {
  const directory = await mkdtemp(join(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), 'amx-reader-'))
  closes.push(() => rm(directory, { recursive: true, force: true }))
  isolateCoreFixtureEnvironment(directory)
  // Each adopted FileStore owns its queue; separate real clients must not share
  // an inherited or phase-wide queue merely because they use the same native SID.
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', undefined)
})
afterEach(async () => {
  getSelection()?.removeAllRanges(); for (const close of closes.splice(0).reverse()) await close()
  projectionWork.accepted.length = 0; vi.mocked(projectCoreWindow).mockClear()
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs()
})

function originalId({ original }: ConversationReadRecord) {
  return original.kind === 'deferred' ? original.item.item.id : original.item.id
}

function expectAcceptedProjectionWork(agentSessionId: string, original: ReturnType<typeof unifiedConversationOriginals>) {
  const accepted = projectionWork.accepted.filter(value => value.active && value.snapshot.agentSessionId === agentSessionId)
  expect(accepted.length, 'The actual consumer must commit nonempty original Core readings').toBeGreaterThan(0)
  const snapshots = [...new Set(accepted.map(value => value.snapshot))]
  expect(accepted.some(({ reading }) => reading.historyPage?.items.some(item => item.id === original.native.id) &&
    reading.captured.items.some(item => item.id === original.captured.id)), 'Both original sources must reach the same reading').toBe(true)
  for (const snapshot of snapshots) {
    const readings = accepted.filter(value => value.snapshot === snapshot).map(value => value.reading)
    expect(new Set(readings).size, 'Unchanged accepted snapshots keep the original Core reading object').toBe(1)
    const reading = readings[0]!
    expect(snapshot.sourceHostId).toBe('local')
    // Either source can arrive first. Every complete item in this frame must be projected.
    const records = [...snapshot.units].reverse().flatMap(unit => unit.records)
    if (reading.historyPage) expect(reading.historyPage.source).toEqual(original.source)
    expect(reading.historyPage?.items.map(item => item.id) ?? []).toEqual(records.filter(r => r.original.kind === 'native').map(originalId))
    expect(reading.captured.items.map(item => item.id)).toEqual(records.filter(r => r.original.kind === 'captured').map(originalId))
    expect(reading.originalRecords.length).toBeGreaterThan(0)
    const calls = vi.mocked(projectCoreWindow).mock.calls.flatMap(([frame], index) =>
      frame === snapshot ? [index] : [])
    expect(calls.length, 'Accepted original frame reuses its Core reading without another host projection').toBe(1)
    expect(vi.mocked(projectCoreWindow).mock.results[calls[0]!]!.value).toBe(reading)
  }
}
let current: ReturnType<typeof useSessionUserMessages>
function Consumer({ control, active = true }: { control: AgentSessionControl; active?: boolean }) {
  current = useSessionUserMessages(control, { enabled: active })
  const snapshot = current.conversation.snapshot, reading = snapshot ? projectConversationWindow(snapshot) : null
  return <ConversationView sessionId={control.agentSessionId} page={reading?.historyPage ?? null} timeline={reading?.captured}
    records={reading?.records ?? []} originalRecords={reading?.originalRecords ?? []} coverage={reading?.timeline.coverage ?? []} active={active} />
}
const flush = (assertion: () => void) => vi.waitFor(async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) }); assertion() }, { timeout: 10000 })

const desktopBridge = (f: Parameters<typeof desktopConversationReadBridge>[0], clients?: Parameters<typeof desktopConversationReadBridge>[2]) => desktopConversationReadBridge(f, closes, clients)

function mount() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  const host = document.createElement('div'); document.body.append(host); const root = createClientUiRoot(host)
  closes.push(async () => { await act(async () => root.unmount()); host.remove() })
  return { host, root }
}
it('actual Desktop bridge consumes one original public Reader frame and same-cut changes, then releases inactive observation', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  const f = await nativeHistoryFixture('claude', jsonl([{ type: 'user', uuid: 'input-original', sessionId: 'native-main',
    message: { role: 'user', content: 'Exact original first body' } }]))
  closes.push(f.close)
  await desktopBridge(f)
  const nativeRaw = vi.spyOn(api.sessions, 'historyPage'), capturedRaw = vi.spyOn(api.sessions, 'timeline')
  const inspect = vi.spyOn(f.client, 'readAgentConversation'), changes = vi.spyOn(f.client, 'readConversationChanges')
  const watches = vi.spyOn(f.client, 'observeConversation')
  const control: AgentSessionControl = { kind: 'agent', hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.session.run }
  const host = document.createElement('div'); document.body.append(host); const root = createClientUiRoot(host)
  closes.push(async () => { await act(async () => root.unmount()); host.remove() })
  await act(async () => root.render(<Consumer control={control} />))
  await flush(() => { expect(host.textContent, current.error?.stack ?? current.observationError?.stack).toContain('Exact original first body'); expect(current.loading).toBe(false) })
  const windowId = current.conversation.snapshot!.window.id
  expect(inspect).toHaveBeenCalled(); await flush(() => expect(changes).toHaveBeenCalled())
  await appendFile(f.path, jsonl([{ type: 'assistant', uuid: 'reply-original', sessionId: 'native-main', message: { role: 'assistant', content: [{ type: 'text', text: 'Exact later original answer' }] } }]))
  const settled = () => flush(() => expect(current.conversation.inspect()).toMatchObject({
    loading: false, inFlight: false, dirty: false, error: null, observationError: null,
    watch: { binding: false, bound: true, closed: false, windowId }
  }))
  await flush(() => expect(host.textContent).toContain('Exact later original answer'))
  await settled()
  expect(current.conversation.snapshot!.window.id).toBe(windowId)
  expect(current.conversation.snapshot!.units.flatMap(unit => unit.records.map(originalId)).sort()).toEqual(['input-original', 'reply-original'])
  const originalObservation = await watches.mock.results.at(-1)!.value
  const observed = watches.mock.calls.length, start = inspect.mock.calls.length
  const accepted = current.conversation.snapshot!.window.view
  const desktop = vi.mocked(api.conversation.readAgentConversation)
  const issued = desktop.mock.calls.length
  expect(originalObservation.closed.aborted).toBe(false)
  await act(async () => {
    originalObservation.dispose()
    await appendFile(f.path, jsonl([{ type: 'assistant', uuid: 'after-observer-reopen', sessionId: 'native-main', message: { role: 'assistant', content: 'Original reader reconnected without reopening the source head' } }]))
  })
  await flush(() => expect(host.textContent).toContain('Original reader reconnected without reopening the source head'))
  await settled()
  expect(current.conversation.snapshot!.window.id).toBe(windowId)
  expect(originalObservation.closed.aborted).toBe(true)
  expect(watches.mock.calls.length).toBeGreaterThan(observed)
  const recovery = inspect.mock.calls.slice(start).map(([input]) => input)
  expect(recovery).toHaveLength(1)
  expect(desktop.mock.calls[issued]![0].view).toBe(accepted)
  expect(nativeRaw).not.toHaveBeenCalled(); expect(capturedRaw).not.toHaveBeenCalled()
  const calls = inspect.mock.calls.length + changes.mock.calls.length
  const parked = current.conversation.snapshot!.window.view
  const reads = vi.mocked(api.conversation.readConversationChanges)
  const before = reads.mock.calls.length, heads = inspect.mock.calls.length
  await act(async () => root.render(<Consumer control={control} active={false} />))
  await appendFile(f.path, jsonl([{ type: 'assistant', uuid: 'inactive-original', sessionId: 'native-main', message: { role: 'assistant', content: 'Inactive answer' } }]))
  await new Promise(resolve => setTimeout(resolve, 120))
  expect(inspect.mock.calls.length + changes.mock.calls.length).toBe(calls)
  expect(host.textContent).toContain('Exact later original answer')
  await act(async () => root.render(<Consumer control={control} />))
  await flush(() => { expect(current.conversation.snapshot!.window.id).toBe(windowId); expect(host.textContent).toContain('Inactive answer') })
  const resumed = reads.mock.calls[before]![0].view
  expect(originalRelativeConversationView(resumed) ?? resumed).toBe(parked)
  expect(inspect.mock.calls).toHaveLength(heads)
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

async function inventory() {
  const original = unifiedConversationOriginals(), usage = original.native.metrics!.usage!
  const native = { sessionId: original.source.nativeSessionId, uuid: original.native.id, type: 'assistant',
    timestamp: new Date(original.native.startedAt!).toISOString(), message: { role: 'assistant',
      content: original.native.contentParts.map(part => { if (part.kind !== 'text') throw Error('Bounded original changed shape'); return { type: 'text', text: part.text } }),
      usage: { input_tokens: usage.inputTokens, output_tokens: usage.outputTokens, cache_read_input_tokens: usage.cachedInputTokens } } }
  const f = await nativeHistoryFixture('claude', jsonl([native, original.claudeTool]), { nativeSessionId: original.source.nativeSessionId, agentSessionId: original.agentSessionId }); closes.push(f.close)
  for (const item of [original.captured, original.capturedTool, { id: 'joint-unread-observation', agentSessionId: original.agentSessionId,
    kind: 'tool_call' as const, source: 'native-hook' as const, status: 'complete' as const, title: 'Original target remains unread',
    content: 'Readable observation with an unread exact target', createdAt: _historyFixtureEpoch(0, 0, 400), updatedAt: _historyFixtureEpoch(0, 0, 400),
    conversation: { observes: { hostId: 'local', agentSessionId: original.agentSessionId, source: { kind: 'native' as const, ...original.source, recordId: 'joint-unread-target' } } } }])
    await f.store.applyTimelineMutation({ type: 'append', agentSessionId: original.agentSessionId, item })
  return { f, original }
}
it('actual Activity reads the retained unified inventory through IPC/RPC and keeps unjoined Hook speech in an expandable observation', async () => {
  const { f, original } = await inventory(); await desktopBridge(f)
  const rawNative = vi.spyOn(api.sessions, 'historyPage'), rawCaptured = vi.spyOn(api.sessions, 'timeline')
  const { host, root } = mount(), control = { hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.session.run }
  const props = activityReadingProps({ control, workspaceRoot: f.root })
  await act(async () => root.render(<ActivityView {...props} />))
  await flush(() => {
    expect(host.querySelectorAll('[data-native-record-id]'), host.textContent).toHaveLength(2)
    expect(host.querySelector('[data-captured-reply-observation]')?.getAttribute('data-captured-reply-observation')).toBe(original.captured.id)
  })
  const observation = host.querySelector<HTMLElement>('[data-captured-reply-observation]')!
  const toggle = observation.querySelector<HTMLButtonElement>('button[aria-expanded]')!
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  expect(observation.querySelector('.log-turn')).toBeNull()
  expect(host.querySelectorAll('.log-turn[data-speaker-role="agent"]')).toHaveLength(2)
  await act(async () => toggle.click())
  expect(observation.textContent).toContain('6ff13b0bb3832586eea50913951a50d7de2cb9715ea6b72274d8beec806a0ba5')
  expect(observation.querySelector('.log-turn')?.getAttribute('data-recorded-identity')).toBe('true')
  const copied = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  await act(async () => observation.querySelector<HTMLButtonElement>('[aria-label="Copy message"]')!.click())
  expect(copied).toHaveBeenLastCalledWith(original.captured.content)
  expect(host.querySelector('[data-native-record-id="' + original.native.id + '"]')?.textContent).toContain('ac700ed633')
  expect(rawNative).not.toHaveBeenCalled(); expect(rawCaptured).not.toHaveBeenCalled()
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
  expectAcceptedProjectionWork(f.session.agentSessionId, original)
})
it('automatic Activity coverage keeps the retained head live and clears the latest affordance after catch-up', async () => {
  const at = Date.now(), originals = Array.from({ length: 150 }, (_, index) => ({ type: 'user', uuid: 'coverage-' + index, sessionId: 'native-main',
    timestamp: new Date(at - (150 - index) * 1000).toISOString(), message: { role: 'user', content: 'Original coverage body ' + index } }))
  const f = await nativeHistoryFixture('claude', jsonl(originals)); closes.push(f.close); await desktopBridge(f)
  const inspect = vi.spyOn(f.client, 'readAgentConversation'), changes = vi.spyOn(f.client, 'readConversationChanges')
  const { host, root } = mount(), props = activityReadingProps({ control: { hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.session.run }, workspaceRoot: f.root })
  await act(async () => root.render(<ActivityView {...props} />))
  await flush(() => { expect(host.querySelectorAll('[data-native-record-id]')).toHaveLength(150); expect(inspect.mock.calls.some(([input]) => Boolean(input.cursor))).toBe(true) })
  await appendFile(f.path, jsonl([{ type: 'assistant', uuid: 'after-coverage', sessionId: 'native-main', timestamp: new Date(at + 1000).toISOString(), message: { role: 'assistant', content: 'A live tail after automatic coverage' } }]))
  await flush(() => { expect(host.textContent).toContain('A live tail after automatic coverage'); expect(host.querySelector('[data-message-tool-control="jump-to-latest"]')).toBeNull() })
  expect(changes).toHaveBeenCalled(); expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})
it('explicit latest supersedes an in-flight older read and rejects its late frame without losing the live watch', async () => {
  const f = await nativeHistoryFixture('claude', jsonl(Array.from({ length: 150 }, (_, index) => ({ type: 'user', uuid: 'inflight-' + index,
    sessionId: 'native-main', message: { role: 'user', content: 'Original in-flight body ' + index } })))); closes.push(f.close)
  const port = await desktopBridge(f), reference = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  // A late transport may ignore cancellation. The real RPC/IPC chain still
  // returns its original frame; the presentation generation must reject it.
  vi.mocked(api.conversation.readAgentConversation).mockImplementation(input => port.readAgentConversation(input))
  let view: ReturnType<typeof useConversationView>
  function NavigationConsumer() { view = useConversationView(api.conversation, reference, true); return <output>{view.snapshot?.window.id}</output> }
  const { root } = mount(); await act(async () => root.render(<NavigationConsumer />))
  await flush(() => {
    expect(view!.snapshot?.units).toHaveLength(100)
    expect(view!.inspect()).toMatchObject({ loading: false, inFlight: false, dirty: false, error: null,
      watch: { binding: false, bound: true, closed: false, windowId: view!.snapshot!.window.id } })
  })
  await act(async () => { await view!.settle() })
  const prior = view!.snapshot!, original = f.client.readAgentConversation.bind(f.client)
  let release!: () => void, entered!: () => void, returned = false, delayed = false
  const gate = new Promise<void>(resolve => { release = resolve }), started = new Promise<void>(resolve => { entered = resolve })
  const inspect = vi.spyOn(f.client, 'readAgentConversation').mockImplementation(async (input, options) => {
    const hold = Boolean(input.cursor && !delayed)
    if (hold) delayed = true
    const page = await original(input, options)
    if (hold) { entered(); await gate; returned = true }
    return page
  })
  let older!: Promise<unknown>
  try {
    await act(async () => { older = view!.earlier(); await started })
    let latest!: Promise<void>
    await act(async () => { latest = view!.refresh() })
    await flush(() => expect(inspect.mock.calls.some(([input]) => !input.cursor && !input.view),
      'latest must start before the older frame returns').toBe(true))
    expect(returned).toBe(false)
    await act(async () => { await latest })
    const accepted = view!.snapshot!
    expect(accepted.window.id).not.toBe(prior.window.id); expect(accepted.units).toHaveLength(100)
    release(); await act(async () => { await older })
    expect(returned).toBe(true); expect(view!.snapshot).toBe(accepted)
    await act(async () => { await view!.settle() })
    await flush(() => expect(view!.inspect()).toMatchObject({ loading: false, inFlight: false, dirty: false, error: null, observationError: null }))
    expect(view!.snapshot!.window.id).toBe(accepted.window.id)
    await appendFile(f.path, jsonl([{ type: 'assistant', uuid: 'after-superseded-read', sessionId: 'native-main',
      message: { role: 'assistant', content: 'The latest watch survived the superseded original frame' } }]))
    await flush(() => expect(view!.snapshot!.units.some(unit => unit.records.some(record => originalId(record) === 'after-superseded-read'))).toBe(true))
    expect(view!.snapshot!.window.id).toBe(accepted.window.id)
    expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
  } finally { release(); await act(async () => { await older }) }
})

async function admissionFixture(limit = 3, count = 3) {
  const f = await nativeHistoryFixture('claude', jsonl(Array.from({ length: count }, (_, index) => ({
    type: 'user', uuid: 'lease-original-' + index, sessionId: 'native-main',
    message: { role: 'user', content: 'Original admission body ' + index }
  })))); closes.push(f.close)
  await f.store.readCapturedHistory(f.session.agentSessionId, { limit: 1 })
  const metadata = await f.store.loadMetadata(), nativeBytes = await readFile(f.path)
  await desktopBridge(f)
  const reference = { hostId: f.session.hostId, agentSessionId: f.session.agentSessionId }
  const reads = vi.mocked(api.conversation.readAgentConversation), changes = vi.mocked(api.conversation.readConversationChanges)
  const watches = vi.mocked(api.conversation.observeConversation)
  let view!: ReturnType<typeof useConversationView>, present = true
  function NavigationConsumer() {
    // Exercise the original shared Hook's public admission callback, with real
    // Core frames. This is one consumer, not a borrowed frame or another Store.
    view = useConversationView(api.conversation, reference, true, { limit, beforeCommit: () => present })
    const reading = view.reading
    return <ConversationView sessionId={reference.agentSessionId} executionHostId={reference.hostId}
      records={reading?.records ?? []} originalRecords={reading?.originalRecords ?? []}
      page={reading?.historyPage ?? null} timeline={reading?.captured} coverage={reading?.timeline.coverage ?? []} />
  }
  const { host, root } = mount()
  await act(async () => root.render(<NavigationConsumer />))
  await flush(() => {
    expect(host.querySelectorAll('.log-turn__body')).toHaveLength(limit)
    expect(view.inspect()).toMatchObject({ loading: false, inFlight: false, dirty: false, error: null,
      watch: { binding: false, bound: true, closed: false, windowId: view.snapshot!.window.id } })
  })
  const previous = view.snapshot!, record = previous.units.flatMap(unit => unit.records)
    .find(record => originalId(record) === `lease-original-${count - limit}`)!
  expect(record.reference).toBeDefined()
  const nodes = [...host.querySelectorAll<HTMLElement>('.log-turn__body')]
  type Watch = Awaited<ReturnType<typeof api.conversation.observeConversation>>
  const watch = async (snapshot: typeof previous): Promise<Watch> => {
    // A view token advances with each revision, even when the original watch survives.
    const frames = await Promise.all([...reads.mock.results, ...changes.mock.results].map(result => result.value))
    const views = new Set(frames.filter(page => page.window?.id === snapshot.window.id).map(page => page.window.view))
    const handles = await Promise.all(watches.mock.calls.flatMap(([input], index) =>
      input.view && views.has(input.view) ? [watches.mock.results[index]!.value] : []))
    const live = handles.filter(handle => !handle.closed.aborted)
    expect(live).toHaveLength(1)
    return live[0]!
  }
  const originalWatch = await watch(previous)
  const heads = () => reads.mock.calls.filter(([input]) => !input.view && !input.cursor && !input.record && !input.anchor).length
  closes.push(async () => {
    expect(await f.store.loadMetadata()).toEqual(metadata); expect(await readFile(f.path)).toEqual(nativeBytes)
    expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
  })
  return { host, nodes, previous, originalWatch, record, reads, changes, watch, heads,
    view: () => view, present: (allow: boolean) => { present = allow } }
}

it('keeps the located record representation while paging and restores the configured representation on a fresh head', async () => {
  const f = await admissionFixture(2, 105)
  expect(f.previous.processDetails).toBe('deferred')
  await act(async () => { await f.view().selectRecord(f.record.reference!) })
  await flush(() => expect(f.view().inspect()).toMatchObject({ loading: false, inFlight: false, dirty: false, error: null }))
  const located = f.view().snapshot!
  expect(located.window.id).not.toBe(f.previous.window.id)
  expect(located.processDetails).toBeUndefined()
  expect(located.window.navigation.older).toBeTruthy()
  const issued = f.reads.mock.calls.length
  await act(async () => { await f.view().earlier() })
  expect(f.view().error).toBeNull()
  const requests = f.reads.mock.calls.slice(issued).map(([input]) => input)
  expect(requests).toHaveLength(2)
  expect(requests[0]!.cursor).toBe(requestRelativeConversationView(located.window.navigation.older!))
  const first = await f.reads.mock.results[issued]!.value
  expect(first.window.complete).toBe(false)
  expect(first.nextCursor).toBeTruthy()
  expect(requests[1]!.cursor).toBe(first.nextCursor)
  expect(requests.every(input => input.processDetails === undefined)).toBe(true)
  expect(f.view().snapshot!.window.id).toBe(located.window.id)
  expect(f.view().snapshot!.units.length).toBeGreaterThan(located.units.length)
  await act(async () => { await f.view().refresh() })
  expect(f.view().error).toBeNull()
  expect(f.view().snapshot!.processDetails).toBe('deferred')
  expect(f.view().snapshot!.window.id).not.toBe(located.window.id)
})

it('pages from the displayed window when a held navigation has no earlier page', async () => {
  const f = await admissionFixture(2)
  const lease = new AbortController()
  const heads = f.heads()
  f.present(false)
  await act(async () => { await f.view().selectRecord(f.record.reference!, { signal: lease.signal }) })
  const held = f.view().inspect().pending!
  expect(held.window.id).not.toBe(f.previous.window.id)
  expect(f.previous.window.navigation.older).toBeTruthy()
  expect(held.window.navigation.older).toBeNull()
  const issued = f.reads.mock.calls.length
  f.present(true)
  await act(async () => { await f.view().earlier() })
  expect(f.reads.mock.calls.slice(issued)).toHaveLength(1)
  expect(f.reads.mock.calls[issued]![0].cursor).toBe(requestRelativeConversationView(f.previous.window.navigation.older!))
  expect(f.view().error).toBeNull()
  expect(f.view().snapshot?.window.id).toBe(f.previous.window.id)
  expect(f.view().held).toBe(false)
  expect(f.host.textContent).toContain('Original admission body 0')
  expect(f.heads()).toBe(heads)
  expect(f.originalWatch.closed.aborted).toBe(false)
})

it('same held original record resume and changes retain its navigation lease until cancellation restores only its prior frame and observer', async () => {
  const f = await admissionFixture(), lease = new AbortController(), heads = f.heads()
  f.present(false)
  await act(async () => { await f.view().selectRecord(f.record.reference!, { signal: lease.signal }) })
  const held = f.view().inspect().pending!
  expect(held).not.toBeNull(); expect(held.window.id).not.toBe(f.previous.window.id)
  expect(f.view().snapshot).toBe(f.previous); expect(f.view().held).toBe(true)
  const resumed = f.reads.mock.calls.length
  await act(async () => { await f.view().resume() })
  expect(f.reads.mock.calls.slice(resumed)).toHaveLength(1)
  expect(f.reads.mock.calls[resumed]![0].view).toEqual(held.window.view)
  expect(f.reads.mock.calls[resumed]![0].processDetails).toBe(held.processDetails)
  expect(f.view().error).toBeNull()
  expect(f.view().inspect().pending?.window.id).toBe(held.window.id)
  expect(f.view().snapshot).toBe(f.previous); expect(f.view().held).toBe(true)
  const changes = f.changes.mock.calls.length
  await act(async () => { await f.view().changes() })
  expect(f.changes.mock.calls.slice(changes)).toHaveLength(1)
  expect(f.changes.mock.calls[changes]![0].view).toBe(requestRelativeConversationView(held.window.view!))
  expect(f.changes.mock.calls[changes]![0].processDetails).toBe(held.processDetails)
  expect(f.view().error).toBeNull()
  expect(f.view().inspect().pending?.window.id).toBe(held.window.id)
  expect(lease.signal.aborted).toBe(false); expect(f.heads()).toBe(heads)
  await act(async () => lease.abort())
  await flush(() => {
    expect(f.view().inspect()).toMatchObject({ loading: false, inFlight: false, held: false, pending: null,
      watch: { bound: true, closed: false, windowId: f.previous.window.id } })
    expect(f.view().snapshot).toBe(f.previous)
  })
  expect([...f.host.querySelectorAll('.log-turn__body')]).toEqual(f.nodes)
  expect(f.nodes.every(node => node.isConnected)).toBe(true); expect(f.originalWatch.closed.aborted).toBe(false)
  f.present(true); await act(async () => f.view().acceptHeld())
  expect(f.view().snapshot).toBe(f.previous); expect(f.heads()).toBe(heads)
})

it('an original candidate observer closed while held is not installed and existing observation recovery keeps the original body readable', async () => {
  const f = await admissionFixture(), lease = new AbortController(), heads = f.heads()
  f.present(false)
  await act(async () => { await f.view().selectRecord(f.record.reference!, { signal: lease.signal }) })
  const held = f.view().inspect().pending!, candidate = await f.watch(held)
  expect(held).not.toBeNull(); expect(f.view().snapshot).toBe(f.previous)
  expect(f.view().inspect().watch.windowId).toBe(f.previous.window.id)
  await act(async () => candidate.dispose())
  expect(candidate.closed.aborted).toBe(true)
  const reason: unknown = candidate.closed.reason
  expect(reason).toBeDefined()
  f.present(true); await act(async () => f.view().acceptHeld())
  expect(f.view().observationError?.message).toBe(reason instanceof Error ? reason.message : String(reason))
  expect(f.view().inspect().watch).toMatchObject({ bound: true, closed: false, windowId: f.previous.window.id })
  expect(f.originalWatch.closed.aborted).toBe(false)
  const body = f.host.querySelector('[data-native-record-id="lease-original-0"] .log-turn__body')
  expect(body).toBe(f.nodes[0]); expect(body!.isConnected).toBe(true)
  expect(body!.textContent).toContain('Original admission body 0')
  const start = f.reads.mock.calls.length
  const selection = window.getSelection()!, range = document.createRange()
  range.selectNodeContents(body!)
  selection.removeAllRanges(); selection.addRange(range)
  expect(f.view().retry).not.toBeNull()
  await act(async () => { await f.view().retry!() })
  expect(f.view().error).toBeNull()
  expect(f.reads.mock.calls.slice(start)).toHaveLength(1)
  expect(f.reads.mock.calls[start]![0].view).toBe(held.window.view)
  expect(f.reads.mock.calls[start]![0].processDetails).toBe(held.processDetails)
  await flush(() => {
    expect(f.view().inspect()).toMatchObject({ loading: false, inFlight: false, held: false, observationError: null,
      watch: { bound: true, closed: false, windowId: held.window.id } })
    expect(f.host.querySelector('[data-native-record-id="lease-original-0"] .log-turn__body')).toBe(body)
  })
  expect(selection.getRangeAt(0)).toBe(range)
  expect(selection.toString()).toContain('Original admission body 0')
  selection.removeAllRanges()
  expect(f.heads()).toBe(heads)
})

it('the actual shared consumer holds an evicted head, then catches up its original cut when newer navigation returns to the head', async () => {
  const originals = Array.from({ length: 1400 }, (_, index) => ({ type: 'user', uuid: 'bounded-' + index, sessionId: 'native-main', message: { role: 'user', content: 'Bounded original ' + index } }))
  const f = await nativeHistoryFixture('claude', jsonl(originals)); closes.push(f.close); await desktopBridge(f)
  const changes = vi.spyOn(f.client, 'readConversationChanges'), reference = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  let view: ReturnType<typeof useConversationView>
  function NavigationConsumer() { view = useConversationView(api.conversation, reference, true); return <output>{view.snapshot?.units.length ?? 0}</output> }
  const { host, root } = mount(); await act(async () => root.render(<NavigationConsumer />))
  await flush(() => { expect(host.textContent).toBe('100'); expect(changes).toHaveBeenCalled() })
  await act(async () => { await view!.settle() })
  for (let index = 0; index < 12; index++) await act(async () => { await view!.earlier() })
  expect(view!.historical).toBe(true); expect(view!.snapshot!.window.navigation.newer).toBeTruthy(); expect(host.textContent).toBe('1200')
  const frame = view!.snapshot, reads = changes.mock.calls.length
  await act(async () => { await appendFile(f.path, jsonl([{ type: 'assistant', uuid: 'after-evicted-head', sessionId: 'native-main', message: { role: 'assistant', content: 'Original update after the retained head left' } }])); await new Promise(resolve => setTimeout(resolve, 160)) })
  expect(changes.mock.calls.length).toBe(reads); expect(view!.snapshot).toBe(frame); expect(view!.newerAvailable).toBe(true)
  await act(async () => { await view!.newer() })
  await flush(() => {
    expect(view!.snapshot!.units.some(unit => unit.records.some(record => originalId(record) === 'after-evicted-head'))).toBe(true)
    expect(view!.historical).toBe(false); expect(view!.newerAvailable).toBe(false)
  })
  await act(async () => { await view!.settle() })
  const original = view!.snapshot!.units.at(-1)!.records[0]!, frontier = view!.snapshot!.window.checkpoint
  await act(async () => { await view!.reveal({ record: original.reference!, revision: original.revision, frontier }) })
  expect(view!.snapshot!.units.flatMap(unit => unit.records).map(record => record.id)).toEqual([original.id])
  expect(view!.snapshot!.units[0]!.records[0]!.original).toEqual(original.original)
  const anchored = view!.snapshot!
  expect(anchored.window.anchor).toEqual({ record: original.reference!, revision: original.revision, frontier })
  expect(anchored.window.navigation).toEqual({ older: null, newer: null }); expect(view!.historical).toBe(true)
  expect(anchored.sourceHostId).toBe(frontier.sourceHostId); expect(anchored.scope).toEqual(frontier.frontier.scope)
  expect(anchored.coverage.every(source => source.current !== 'complete-through-cut')).toBe(true)
  const anchoredReads = changes.mock.calls.length
  await act(async () => { await appendFile(f.path, jsonl([{ type: 'assistant', uuid: 'after-exact-anchor', sessionId: 'native-main', message: { role: 'assistant', content: 'Later, outside the exact original version' } }])); await new Promise(resolve => setTimeout(resolve, 160)) })
  expect(view!.snapshot).toBe(anchored); expect(changes.mock.calls.length).toBe(anchoredReads); expect(view!.newerAvailable).toBe(true)
  await expect(api.conversation.readConversationChanges({ ...reference, view: anchored.window.view!, checkpoint: anchored.window.checkpoint })).rejects.toThrow(/exact original version/)
  const anchorInput = { ...reference, view: anchored.window.view!, limit: 100 }
  const anchorPage = await api.conversation.readAgentConversation(anchorInput)
  const wrongRecord = structuredClone(anchorPage)
  wrongRecord.window.anchor = { ...wrongRecord.window.anchor!, record: { ...wrongRecord.window.anchor!.record, source: { ...wrongRecord.window.anchor!.record.source, recordId: 'another-original' } } }
  expect(() => consumeConversationWindowPage(parseConversationReadPage(wrongRecord, anchorInput))).toThrow(/anchor|original record/)
  const missingAnchor = structuredClone(anchorPage); delete missingAnchor.window.anchor
  expect(() => parseConversationReadPage(missingAnchor, { ...anchorInput, anchor: anchored.window.anchor! })).toThrow(/anchor/)
  await act(async () => { await view!.resume() }); expect(view!.error).toBeNull(); expect(view!.snapshot!.window.anchor).toEqual(anchored.window.anchor); expect(view!.historical).toBe(true)
  await act(async () => { await view!.refresh() })
  await flush(() => { expect(view!.snapshot!.units.some(unit => unit.records.some(record => originalId(record) === 'after-exact-anchor'))).toBe(true); expect(view!.historical).toBe(false); expect(view!.newerAvailable).toBe(false) })
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
}, 30000)
it('actual Mobile uses the original Hosted public Reader for the same inventory and parks its frame while hidden', async () => {
  const { f, original } = await inventory()
  vi.spyOn(f.client, 'connect').mockRejectedValue(new Error('Declared unavailable isolated Runtime'))
  vi.spyOn(f.client, 'statusAgent').mockRejectedValue(new Error('Declared unavailable isolated Runtime observation'))
  const service = new AgentMuxHostedRuntimeService(f.client, f.store.path, () => ({ runtimeId: 'original-isolated-runtime', ownerInstanceId: 'original-isolated-owner', protocolVersion: 2, processId: process.pid, availability: 'connected', ctxmux: null })); closes.push(() => service.dispose())
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'mobile.sock'), coreClients: () => [{ hostId: 'local', client: f.client }], hostedRuntime: () => service })
  await server.start(); closes.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } }); closes.push(() => rpc.dispose())
  const client = await connectHostedAgentMux({ rpc, waitForReady: false }); closes.push(() => client.dispose())
  const rawNative = vi.spyOn(client, 'sessionHistoryPage'), rawCaptured = vi.spyOn(client, 'sessionTimeline')
  const inspect = vi.spyOn(f.client, 'readAgentConversation'), changes = vi.spyOn(f.client, 'readConversationChanges')
  const platform = { copyText: vi.fn(async () => true), overlayContainer: () => document.body, bindComposerFocus: () => () => {}, renderMessageAvatar: () => null, renderProjectIcon: () => null, renderProjectLabel: () => null, renderIcon: () => null }
  const { host, root } = mount()
  const render = (visible = true) => root.render(<MobileConversationSurface client={client} agentSessionId={f.session.agentSessionId}
    connection={{ state: 'connected', message: 'Original private Host' }} platform={platform} visible={visible} />)
  await act(async () => render())
  await flush(() => {
    expect(host.querySelectorAll('[data-native-record-id]'), host.textContent).toHaveLength(2)
    expect(host.querySelector('[data-captured-reply-observation]')?.getAttribute('data-captured-reply-observation')).toBe(original.captured.id)
  })
  expect(host.querySelector('[data-captured-reply-observation] button[aria-expanded]')?.getAttribute('aria-expanded')).toBe('false')
  await flush(() => expect(changes).toHaveBeenCalled())
  const parked = projectionWork.accepted.at(-1)!.snapshot
  const hosted = vi.spyOn(client, 'readConversationChanges')
  await act(async () => render(false))
  const heads = inspect.mock.calls.length, before = changes.mock.calls.length
  await act(async () => { await appendFile(f.path, jsonl([{ type: 'assistant', uuid: 'mobile-hidden-new', sessionId: original.source.nativeSessionId, message: { role: 'assistant', content: 'Mobile hidden original update' } }])); await new Promise(resolve => setTimeout(resolve, 120)) })
  expect(inspect.mock.calls).toHaveLength(heads)
  expect(changes.mock.calls).toHaveLength(before)
  await act(async () => render())
  await flush(() => expect(host.textContent).toContain('Mobile hidden original update'))
  expect(projectionWork.accepted.at(-1)!.snapshot.window.id).toBe(parked.window.id)
  expect(changes.mock.calls.length).toBeGreaterThan(before)
  const resumed = hosted.mock.calls[0]![0].view
  expect(originalRelativeConversationView(resumed) ?? resumed).toBe(parked.window.view)
  expect(inspect.mock.calls).toHaveLength(heads)
  expect(rawNative).not.toHaveBeenCalled(); expect(rawCaptured).not.toHaveBeenCalled()
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
  expectAcceptedProjectionWork(f.session.agentSessionId, original)
})
// Work tracks have their own Store demand. Keep their original timelines available
// across visibility changes so the reading path cannot hide a redundant raw read.
async function focusWorkTracks(client: Awaited<ReturnType<typeof nativeHistoryFixture>>['client'], sessions: ReturnType<typeof composerSession>[]) {
  const timelines = Object.fromEntries(await Promise.all(sessions.map(async session =>
    [session.id, await client.sessionTimeline(session.id)] as const)))
  useAppStore.setState({ sessions, config: composerConfig, timelines, tabs: {}, layouts: {}, agentNames: {} })
  for (const session of sessions) closes.push(useAppStore.getState().observeTimeline(session.id, session.control))
  return createFocusProjectionSelector()(useAppStore.getState()).contexts
}

it('actual Focus retains read Context frames and exact pinned versions while unread Contexts perform no conversation reads', async () => {
  const at = new Date().toISOString()
  const row = (id: string, content: string, sessionId = 'native-main') => ({ type: 'user', uuid: id, sessionId, timestamp: at, message: { role: 'user', content } })
  const f = await nativeHistoryFixture('claude', jsonl([row('focus-original', 'Focus original input')])); closes.push(f.close)
  const second = await nativeHistoryFixture('claude', jsonl([row('focus-second', 'Second Context original input', 'second-native')]), { agentSessionId: 'second-context', nativeSessionId: 'second-native' }); closes.push(second.close)
  const secondSession = { ...second.session, run: { runId: 'second-original-run' }, hookBindingId: 'second-original-binding' }
  await f.store.compareAndSwap(null, secondSession)
  await desktopBridge(f)
  const baseline = useAppStore.getState(); closes.push(() => useAppStore.setState(baseline, true))
  const session = { ...composerSession(f.session.agentSessionId, 'claude'), control: { kind: 'agent' as const, hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.session.run } }
  const another = { ...composerSession(secondSession.agentSessionId, 'claude'), control: { kind: 'agent' as const, hostId: 'local', agentSessionId: secondSession.agentSessionId, run: secondSession.run } }
  const unread = composerSession(await seedUnrelatedHistory(f), 'claude')
  const nativeRaw = vi.spyOn(api.sessions, 'historyPage'), capturedRaw = vi.spyOn(api.sessions, 'timeline')
  vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: [], warnings: [] })
  useAppStore.setState({ agentComposerDrafts: { [session.id]: 'Original Focus draft' } })
  const contexts = await focusWorkTracks(f.client, [session, another, unread])
  const { host, root } = mount(), inspect = vi.mocked(api.conversation.readAgentConversation), changes = vi.mocked(api.conversation.readConversationChanges)
  const watches = vi.mocked(api.conversation.observeConversation)
  expect(contexts.some(context => context.id === unread.id)).toBe(true)
  const select = vi.fn(), selectContext = vi.fn()
  const render = (id: string, visible = true) => root.render(<RecentFocusTimeline contexts={contexts} entries={[]} currentSessionId={id} visible={visible} onSelect={select} onSelectContext={selectContext} />)
  const count = () => Number(host.querySelector('[data-read-source-count]')?.getAttribute('data-read-source-count'))
  const reading = (id: string) => projectionWork.accepted.filter(row => row.active && row.snapshot.agentSessionId === id).at(-1)?.inspect()
  const settled = (id: string) => flush(() => {
    const frame = reading(id)
    expect(frame).toMatchObject({ loading: false, inFlight: false, dirty: false, error: null,
      watch: { binding: false, bound: true, closed: false, windowId: frame?.snapshot?.window.id } })
  })
  await act(async () => render(session.id))
  await settled(session.id)
  expect(count()).toBe(1)
  const resume = async () => {
    const prior = reading(session.id)!.snapshot!
    const heads = inspect.mock.calls.length, issued = changes.mock.calls.length, bound = watches.mock.calls.length
    await act(async () => render(session.id))
    await settled(session.id)
    const request = changes.mock.calls[issued]![0]
    expect(request).toMatchObject({ hostId: 'local', agentSessionId: session.id })
    expect(originalRelativeConversationView(request.view) ?? request.view).toBe(prior.window.view)
    expect(watches.mock.calls.slice(bound).map(([input]) => input)).toEqual([
      { hostId: 'local', agentSessionId: session.id, view: prior.window.view }
    ])
    expect(reading(session.id)!.snapshot!.window.id).toBe(prior.window.id)
    expect(inspect.mock.calls).toHaveLength(heads)
  }
  await act(async () => render(another.id))
  await settled(another.id)
  expect(count()).toBe(2)
  await resume()
  const before = inspect.mock.calls.length + changes.mock.calls.length
  await act(async () => render(session.id, false))
  expect(reading(session.id)?.watch.bound).toBe(false)
  expect(inspect.mock.calls.length + changes.mock.calls.length).toBe(before)
  await resume()
  expect(selectContext).not.toHaveBeenCalled()
  const marker = host.querySelector<HTMLButtonElement>('[data-message-raw-id="focus-original"]')!
  await act(async () => marker.click())
  await flush(() => expect(document.querySelector('[role="dialog"].recent-focus__message-preview')?.textContent).toContain('Focus original input'))
  expect(selectContext).toHaveBeenCalledExactlyOnceWith(contexts.find(context => context.id === session.id && context.hostId === 'local'))
  const body = document.querySelector('.recent-focus__message-preview .log-turn__body')!
  const selection = window.getSelection()!, range = document.createRange()
  range.selectNodeContents(body)
  selection.removeAllRanges(); selection.addRange(range)
  const selected = selection.toString()
  expect(selected).toContain('Focus original input')
  const later = 'Exact later version of the same original focus input'
  const bytes = host.querySelector('[data-read-bytes]')!.getAttribute('data-read-bytes'), changed = changes.mock.calls.length
  await act(async () => { await appendFile(f.path, jsonl([row('focus-original', later)])) })
  await flush(() => {
    expect(changes.mock.calls.length).toBeGreaterThan(changed)
    expect(reading(session.id)?.pending).toBeTruthy()
  })
  expect(body.isConnected).toBe(true)
  expect(selection.getRangeAt(0)).toBe(range)
  expect(selection.toString()).toBe(selected)
  expect(host.querySelector('[data-read-bytes]')!.getAttribute('data-read-bytes')).toBe(bytes)
  expect(document.querySelector('[role="dialog"].recent-focus__message-preview')?.textContent).toContain('Focus original input')
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close message"]')!.click())
  await flush(() => {
    expect(host.querySelector('[data-read-bytes]')!.getAttribute('data-read-bytes')).not.toBe(bytes)
    expect(reading(session.id)?.pending).toBeNull()
    const frame = projectionWork.accepted.filter(row => row.active && row.snapshot.agentSessionId === session.id).at(-1)!
    expect(frame.reading.historyPage?.items.find(item => item.id === 'focus-original')?.contentParts)
      .toContainEqual(expect.objectContaining({ kind: 'text', text: later }))
  })
  for (const request of [inspect, changes, watches]) {
    expect(request.mock.calls.map(([input]) => input.agentSessionId)).not.toContain(unread.id)
  }
  expect(count()).toBe(2)
  expect(host.querySelector('[data-mounted-reader-count]')!.getAttribute('data-mounted-reader-count')).toBe('2')
  expect(nativeRaw).not.toHaveBeenCalled(); expect(capturedRaw).not.toHaveBeenCalled()
  expect(select).not.toHaveBeenCalled()
  expect(selectContext).toHaveBeenCalledOnce()
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
  expect(useAppStore.getState().agentComposerDrafts[session.id]).toBe('Original Focus draft')
})
it('a replaced same-SID source epoch cannot revive a parked view by equal revision, and explicit refresh opens the new exact scope', async () => {
  const f = await nativeHistoryFixture('claude', jsonl([{ type: 'user', uuid: 'old-original', sessionId: 'native-main', message: { role: 'user', content: 'Old exact source body' } }])); closes.push(f.close)
  const other = await nativeHistoryFixture('claude', jsonl([{ type: 'user', uuid: 'new-original', sessionId: 'native-main', message: { role: 'user', content: 'New exact source body' } }])); closes.push(other.close)
  for (const value of [f, other]) await value.store.applyTimelineMutation({ type: 'append', agentSessionId: value.session.agentSessionId,
    item: { id: 'same-record', agentSessionId: value.session.agentSessionId, kind: 'user_message', source: 'user', status: 'complete', title: 'Original input', content: value === f ? 'Old captured body' : 'New captured body', createdAt: _historyFixtureEpoch(0, 0, 1), updatedAt: _historyFixtureEpoch(0, 0, 1) } })
  let owner = f.client
  await desktopBridge(f, () => [{ hostId: 'local', client: owner }])
  const { host, root } = mount(), control: AgentSessionControl = { kind: 'agent', hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.session.run }
  await act(async () => root.render(<Consumer control={control} />))
  await flush(() => {
    expect(host.textContent).toContain('Old exact source body')
    expect(host.textContent).toContain('Old captured body')
    expect(current.conversation.inspect()).toMatchObject({ loading: false, inFlight: false, dirty: false,
      watch: { binding: false, bound: true, closed: false } })
    expect(current.conversation.snapshot!.scope.sources.some(source => source.kind === 'captured' && source.epoch)).toBe(true)
  })
  const replacement = vi.spyOn(other.client, 'readAgentConversation')
  const original = current.conversation.snapshot!
  await act(async () => root.render(<Consumer control={control} active={false} />))
  owner = other.client
  await act(async () => root.render(<Consumer control={control} />))
  await flush(() => expect(current.error).toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' }))
  expect(current.conversation.snapshot!.window.id).toBe(original.window.id)
  expect(current.conversation.snapshot!.scope).toEqual(original.scope)
  expect(current.conversation.snapshot!.sourceHostId).toBe(original.sourceHostId)
  expect(host.textContent).toContain('Old exact source body'); expect(host.textContent).not.toContain('New exact source body')
  await act(async () => { await current.refresh() })
  await flush(() => {
    expect(host.textContent).toContain('New exact source body')
    expect(host.textContent).toContain('New captured body')
    expect(current.error).toBeNull()
  })
  expect(current.conversation.snapshot!.scope).not.toEqual(original.scope)
  const heads = await Promise.all(replacement.mock.calls.flatMap(([input], index) =>
    input.cursor || input.view ? [] : [replacement.mock.results[index]!.value]))
  expect(heads.map(page => page.window.revision)).toEqual([1, 1])
  expect(heads[0]!.window.id).not.toBe(heads[1]!.window.id)
  expect(heads[1]!.window.id).toBe(current.conversation.snapshot!.window.id)
})

it('the actual Desktop consumer rejects a different valid view before comparing equal numeric revisions', async () => {
  const f = await nativeHistoryFixture('claude', jsonl([{ type: 'user', uuid: 'exact-original', sessionId: 'native-main', message: { role: 'user', content: 'The accepted original frame' } }])); closes.push(f.close)
  await desktopBridge(f)
  const changes = vi.spyOn(f.client, 'readConversationChanges'), { host, root } = mount()
  const control: AgentSessionControl = { kind: 'agent', hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.session.run }
  await act(async () => root.render(<Consumer control={control} />))
  await flush(() => { expect(host.textContent).toContain('The accepted original frame'); expect(changes).toHaveBeenCalled() })
  await act(async () => { await current.conversation.settle() })
  await appendFile(f.path, jsonl([{ type: 'user', uuid: 'advance-original', sessionId: 'native-main', message: { role: 'user', content: 'Later accepted record' } }]))
  await flush(() => {
    expect(host.textContent).toContain('Later accepted record')
    expect(current.conversation.inspect()).toMatchObject({ inFlight: false, dirty: false, error: null })
  })
  const original = current.conversation.snapshot!, ref = { hostId: 'local', agentSessionId: f.session.agentSessionId, processDetails: original.processDetails! }
  const other = await f.client.readAgentConversation({ ...ref, limit: 100 })
  let wrong = await f.client.readConversationChanges({ ...ref, view: other.window.view!, checkpoint: other.window.checkpoint, limit: 100 })
  while (wrong.window.revision < original.window.revision) {
    const prior = wrong
    wrong = await f.client.readConversationChanges({ ...ref, view: prior.window.view!, checkpoint: prior.window.checkpoint, limit: 100 })
    expect(wrong.window.revision).toBeGreaterThan(prior.window.revision)
  }
  expect(wrong.processDetails).toBe(original.processDetails)
  expect(wrong.scope).toEqual(original.scope); expect(wrong.window.revision).toBe(original.window.revision); expect(wrong.window.id).not.toBe(original.window.id)
  // Inject a misrouted, otherwise real and codec-valid response at the Core RPC
  // service boundary. The Renderer must fence exact view identity, even at rev N.
  changes.mockResolvedValueOnce(wrong)
  await act(async () => { await current.conversation.changes() })
  expect(current.conversation.snapshot).toBe(original)
  expect(current.error).toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR', message: expect.stringContaining('original conversation scope changed') })
  expect(host.textContent).toContain('The accepted original frame')
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

it('actual Focus consumes the same five-original unified inventory as Desktop and Mobile', async () => {
  const { f, original } = await inventory(); await desktopBridge(f)
  vi.spyOn(Date, 'now').mockReturnValue(original.captured.createdAt + 1000)
  const baseline = useAppStore.getState(); closes.push(() => useAppStore.setState(baseline, true))
  const session = { ...composerSession(f.session.agentSessionId, 'claude'), control: { kind: 'agent' as const, hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.session.run } }
  vi.spyOn(api.sessions, 'historySources').mockResolvedValue({ sources: [], warnings: [] })
  const raw = [vi.spyOn(api.sessions, 'historyPage'), vi.spyOn(api.sessions, 'timeline')]
  const contexts = await focusWorkTracks(f.client, [session]), { host, root } = mount()
  const select = vi.fn(), selectContext = vi.fn()
  await act(async () => root.render(<RecentFocusTimeline contexts={contexts} entries={[]} currentSessionId={session.id} onSelect={select} onSelectContext={selectContext} />))
  await flush(() => {
    expect(host.querySelector('[data-native-record-count]')?.getAttribute('data-native-record-count')).toBe('2')
    expect(host.querySelector('[data-captured-record-count]')?.getAttribute('data-captured-record-count')).toBe('3')
  })
  const marker = host.querySelector<HTMLButtonElement>('[data-message-raw-id="' + original.native.id + '"]')!
  expect(marker).not.toBeNull(); await act(async () => marker.click())
  await flush(() => expect(document.querySelector('[role="dialog"].recent-focus__message-preview')?.textContent).toContain('ac700ed633'))
  expect(select).not.toHaveBeenCalled()
  expect(selectContext).toHaveBeenCalledExactlyOnceWith(contexts.find(context => context.id === session.id && context.hostId === 'local'))
  expect(raw.map(spy => spy.mock.calls.length)).toEqual([0, 0])
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
  expectAcceptedProjectionWork(f.session.agentSessionId, original)
})

it('the original Codex question and late recorded answer reach actual Activity through the public Reader without dispatching a reply', async () => {
  const originals = unifiedConversationOriginals(), f = await savedQuestionFixture(originals.codexRows.slice(0, 3), { unifiedCapturedRead: true }); closes.push(f.close)
  await desktopBridge(f)
  const { host, root } = mount(), control = { hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.session.run }
  const draft = vi.fn(), terminal = vi.fn(), changes = vi.spyOn(f.client, 'readConversationChanges')
  await act(async () => root.render(<ActivityView {...activityReadingProps({ control, workspaceRoot: f.root })}
    questionReplyTarget={{ source: savedQuestionSource, run: f.session.run }} onQuestionDraftChange={draft} onOpenQuestionTerminal={terminal} />))
  await flush(() => expect(host.querySelector('[aria-label="Native asynchronous question"] fieldset')?.getAttribute('data-question-id')).toBe(savedQuestionId))
  expect(host.querySelector('[aria-label="Native asynchronous question"] legend')?.textContent).toBe(savedQuestionPrompt)
  await flush(() => expect(changes).toHaveBeenCalled())
  await act(async () => { await appendFile(f.transcriptPath, jsonl([originals.codexRows[3]])) })
  await flush(() => expect(host.querySelector('[data-question-state="answered"] .agent-question__answer')?.textContent).toContain(savedQuestionAnswer))
  expect(draft).not.toHaveBeenCalled(); expect(terminal).not.toHaveBeenCalled()
  const groups = host.querySelectorAll<HTMLButtonElement>('[data-conversation-process-group] .wf-head')
  expect(groups).toHaveLength(2)
  for (const group of groups) await act(async () => group.click())
  await flush(() => expect(host.querySelectorAll('[data-deferred-process-id]')).toHaveLength(2))
  for (const step of host.querySelectorAll<HTMLButtonElement>('[data-deferred-process-id] > button[aria-expanded="false"]')) {
    if (!step.hidden) await act(async () => step.click())
  }
  await flush(() => {
    expect(host.querySelectorAll('[data-native-step-id="original-tool-record"]')).toHaveLength(1)
    expect(host.querySelectorAll('[data-native-step-id="original-tool-result"]')).toHaveLength(1)
  })
  expect(draft).not.toHaveBeenCalled(); expect(terminal).not.toHaveBeenCalled()
})

it('actual Activity retains a selected original native body through changes and reads its exact resource via the original Core capability', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0K8AAAAASUVORK5CYII='
  const original = { type: 'user', uuid: 'original-image-input', sessionId: 'native-main', user_message_uuid: 'original-image-turn',
    message: { role: 'user', content: [{ type: 'text', text: 'Original **selected words** body' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } }] } }
  const f = await nativeHistoryFixture('claude', jsonl([original])); closes.push(f.close); await desktopBridge(f)
  const { host, root } = mount(), control = { hostId: 'local', agentSessionId: f.session.agentSessionId, run: f.session.run }
  const resources = vi.spyOn(f.client, 'sessionHistoryResource'), changes = vi.spyOn(f.client, 'readConversationChanges')
  await act(async () => root.render(<ActivityView {...activityReadingProps({ control, workspaceRoot: f.root })}
    readHistoryResource={input => f.client.sessionHistoryResource(control.agentSessionId, input)} />))
  await flush(() => expect(host.querySelector('[data-native-record-id="original-image-input"]')).not.toBeNull())
  const deferred = host.querySelector<HTMLButtonElement>('[data-native-record-id="original-image-input"] .conversation-progressive-body__placeholder button')
  if (deferred) await act(async () => deferred.click())
  await flush(() => expect(host.querySelector('.md-conversation-image__thumb')?.getAttribute('src')).toBe('data:image/png;base64,' + png))
  expect(resources).toHaveBeenCalledWith(control.agentSessionId, expect.objectContaining({ source: { providerId: 'claude', nativeSessionId: 'native-main' },
    recordId: original.uuid, turnId: original.user_message_uuid, partIndex: 1, expectedReference: 'data:image/png;base64,' + png }))
  await flush(() => expect(changes).toHaveBeenCalled())
  await act(async () => { await Promise.allSettled([changes.mock.results.at(-1)?.value]); await new Promise(resolve => setTimeout(resolve, 80)) })
  const body = host.querySelector('[data-native-record-id="original-image-input"] strong')!, range = document.createRange()
  range.selectNodeContents(body); getSelection()!.addRange(range)
  const count = changes.mock.calls.length
  await act(async () => { await appendFile(f.path, jsonl([{ ...original, message: { ...original.message, content: [{ type: 'text', text: 'Later **different selected words** body' }, original.message.content[1]] } }])) })
  await flush(() => expect(changes.mock.calls.length).toBeGreaterThan(count))
  expect(body.isConnected).toBe(true); expect(getSelection()!.toString()).toBe('selected words')
  expect(host.querySelector('[data-native-record-id="original-image-input"] strong')).toBe(body)
  await act(async () => { getSelection()!.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')) })
  await flush(() => expect(host.textContent).toContain('Later different selected words body'))
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

it('a hidden shared reader retains its exact anchored frame across more than twenty unrelated parked windows', async () => {
  const f = await nativeHistoryFixture('claude', jsonl([{ type: 'user', uuid: 'parked-original', sessionId: 'native-main',
    message: { role: 'user', content: 'Keep this original reading position' } }]))
  closes.push(f.close); await desktopBridge(f)
  const reference = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  let view: ReturnType<typeof useConversationView>
  function ParkedConsumer({ active }: { active: boolean }) {
    view = useConversationView(api.conversation, reference, active)
    return <output>{view.snapshot?.window.id}</output>
  }
  const { root, host } = mount()
  await act(async () => root.render(<ParkedConsumer active />))
  await flush(() => expect(view!.inspect()).toMatchObject({ loading: false, inFlight: false, error: null }))
  const original = view!.snapshot!.units[0]!.records[0]!
  await act(async () => { await view!.reveal({ record: original.reference!, revision: original.revision, frontier: view!.snapshot!.window.checkpoint }) })
  const retained = view!.snapshot!
  await act(async () => root.render(<ParkedConsumer active={false} />))
  const temporary = []
  for (let index = 0; index < 24; index++) temporary.push(await f.client.readAgentConversation(reference))
  for (const page of temporary) await f.client.releaseConversationView({ ...reference, view: page.window.view! })
  await act(async () => root.render(<ParkedConsumer active />))
  await flush(() => {
    expect(view!.inspect()).toMatchObject({ loading: false, inFlight: false, error: null })
    expect(view!.snapshot!.window.id).toBe(retained.window.id)
    expect(view!.snapshot!.units).toEqual(retained.units)
    expect(host.textContent).toBe(retained.window.id)
  })
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})

it('a shared reader releases an incomplete replacement when its next wire page fails', async () => {
  // Either source may open first. Both need a second wire page.
  const content = 'Original fragment body. '.repeat(2400)
  const f = await nativeHistoryFixture('claude', jsonl([{ type: 'user', uuid: 'fragmented-original', sessionId: 'native-main',
    message: { role: 'user', content } }]))
  closes.push(f.close)
  const reference = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const at = _historyFixtureEpoch(0, 0, 1)
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId: reference.agentSessionId, item: {
    id: 'fragmented-answer', agentSessionId: reference.agentSessionId, kind: 'assistant_message', source: 'native-hook',
    status: 'complete', title: 'Captured answer', content, createdAt: at, updatedAt: at
  } })
  await desktopBridge(f)
  const read = f.client.readAgentConversation.bind(f.client)
  const coreRelease = vi.spyOn(f.client, 'releaseConversationView')
  const rendererRelease = vi.mocked(api.conversation.releaseConversationView)
  const reads = vi.spyOn(f.client, 'readAgentConversation')
    .mockImplementationOnce((input, options) => read({ ...input, maxBytes: 16 * 1024 }, options))
    .mockRejectedValueOnce(new Error('Original next wire page failed'))
  let view: ReturnType<typeof useConversationView>
  function IncompleteConsumer() { view = useConversationView(api.conversation, reference, true); return <output>{view.error?.message}</output> }
  const { root } = mount(); await act(async () => root.render(<IncompleteConsumer />))
  await flush(() => {
    expect(view!.loading).toBe(false); expect(view!.error?.message).toContain('Original next wire page failed')
    expect(rendererRelease).toHaveBeenCalledTimes(1)
  })
  expect(reads).toHaveBeenCalledTimes(2)
  const first = await reads.mock.results[0]!.value
  expect(first.window.complete).toBe(false)
  expect(first.nextCursor).toBeTruthy()
  expect(reads.mock.calls[1]![0].cursor).toBe(first.nextCursor)
  // The read can fail before Core finishes discarding the incomplete window.
  await expect(rendererRelease.mock.results[0]!.value).resolves.toEqual({
    ...reference, sourceHostId: first.sourceHostId, viewId: first.window.id, released: true
  })
  expect(coreRelease).toHaveBeenCalledExactlyOnceWith({ ...reference, view: first.window.replay })
  await expect(read({ ...reference, ...(first.processDetails ? { processDetails: first.processDetails } : {}), cursor: first.window.replay })).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VIEW_EXPIRED' })
  expect(view!.snapshot).toBeNull()
  expect(f.controls.map(control => control.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
})
