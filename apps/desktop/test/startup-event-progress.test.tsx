import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { conversationRevision } from '@agentmux/core/conversation'
import { createWorkspaceLayout } from '@agentmux/layout'
import { directoryIdentity, workspaceZoneId } from '../src/shared/space-addresses'
import type { AgentTimelineItem, AgentTimelineSnapshot, AgentSessionHistoryDescriptor } from '@agentmux/core'
import type { RuntimeEvent, RuntimeSnapshot, SessionHistorySourcesObservation } from '../src/shared/contracts'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { hydratePersistedTab } from '../src/renderer/src/lib/workbench-persistence'
import { composerConfig, composerSession } from './helpers/composer-dom-fixture'
import { providerCatalogReader } from './helpers/startup-observation-api-fixture'

const initial = useAppStore.getState()
const ids = ['quiet-a', 'busy-b']
const empty = (): RuntimeSnapshot => ({ sessions: [], recoveryCandidates: [] })
const complete = (): RuntimeSnapshot => ({ ...empty(), sessions: ids.map(id => composerSession(id)) })
const status = (id: string, observedAt: number, state: 'working' | 'done' = 'working'): RuntimeEvent => ({
  type: 'core', hostId: 'local', event: { type: 'agent-status', agentSessionId: id, state,
    evidence: { source: 'native-hook', observedAt, run: composerSession(id).control.run } }
})
const reconnect = (): RuntimeEvent => ({ type: 'core', hostId: 'local', event: {
  type: 'connection-state', state: 'restored', evidence: { source: 'run-process', observedAt: 2 }
} })
const item = (id: string, revision: number): AgentTimelineItem => ({ id: `fact-${revision}`, agentSessionId: id,
  kind: 'assistant_message', status: 'complete', source: 'native-hook', createdAt: revision, updatedAt: revision,
  title: `Original fact ${revision}`, content: `Kept history ${revision}` })
function timelineEvent(revision: number): RuntimeEvent {
  const agentSessionId = ids[0]!, captured = item(agentSessionId, revision)
  return { type: 'core', hostId: 'local', event: {
    type: 'agent-timeline', agentSessionId, sourceHostId: 'local', revision,
    stream: { epoch: 'original-timeline', sequence: revision, revision, origin: 'beginning', gaps: [] },
    position: { id: captured.id, firstSequence: revision, sequence: revision, revision: conversationRevision(captured) },
    mutation: { type: 'append', agentSessionId, item: captured },
    evidence: { source: 'native-hook', observedAt: revision, run: composerSession(agentSessionId).control.run }
  } }
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
async function ticks() { for (let count = 0; count < 24; count++) await Promise.resolve() }
let directory: string, dispose: (() => void) | undefined, listener: (event: RuntimeEvent) => void
let releases: Array<() => void>, initializing: Promise<(() => void)> | undefined
let original: Pick<ReturnType<typeof useAppStore.getState>, 'tabs' | 'layouts' | 'agentFocus' | 'agentComposerDrafts'>
let recover: MockInstance<typeof api.sessions.recover>, stop: MockInstance<typeof api.sessions.stop>, send: MockInstance<typeof api.sessions.submitPrompt>
let input: HTMLTextAreaElement
let historyObservation: Promise<SessionHistorySourcesObservation>
async function readHistory(options: { observation: true }): Promise<SessionHistorySourcesObservation>
async function readHistory(): Promise<AgentSessionHistoryDescriptor[]>
async function readHistory(options?: { observation: true }): Promise<SessionHistorySourcesObservation | AgentSessionHistoryDescriptor[]> { return options ? historyObservation : [] }
beforeEach(async () => {
  releases = []; initializing = undefined; dispose = undefined
  useAppStore.setState(initial, true)
  vi.spyOn(useAppStore.persist, 'hasHydrated').mockReturnValue(true)
  vi.spyOn(api.config, 'get').mockResolvedValue(composerConfig)
  vi.spyOn(api.providers, 'list').mockImplementation(providerCatalogReader())
  vi.spyOn(api.demands, 'list').mockResolvedValue([])
  historyObservation = Promise.resolve({ sources: [], warnings: [] })
  vi.spyOn(api.sessions, 'historySources').mockImplementation(readHistory)
  vi.spyOn(api.sessions, 'onEvent').mockImplementation(callback => { listener = callback; return () => {} })
  vi.spyOn(api.sessions, 'timelineObservations').mockImplementation(async sources => sources.map(source => ({
    source, timeline: { agentSessionId: source.agentSessionId, sourceHostId: source.hostId, revision: 0, items: [] }
  })))
  recover = vi.spyOn(api.sessions, 'recover').mockImplementation(async control => {
    const original = useAppStore.getState().sessions.find(session => session.kind === 'agent' && control.kind === 'agent' &&
      session.control.agentSessionId === control.agentSessionId && session.control.hostId === control.hostId &&
      session.control.run.runId === control.run.runId)
    if (original?.processState === 'running') return { kind: 'reattachable', session: original }
    throw new Error('Unexpected startup recovery target')
  })
  stop = vi.spyOn(api.sessions, 'stop'); send = vi.spyOn(api.sessions, 'submitPrompt')
  directory = await mkdtemp(join(tmpdir(), 'agentmux-startup-progress-'))
  const spatial = new AgentMuxSpatialStateStore(join(directory, 'spatial.json'))
  vi.spyOn(api.spatial, 'read').mockImplementation(() => spatial.read())
  vi.spyOn(api.spatial, 'commit').mockImplementation(value => spatial.commit(value))
  vi.spyOn(api.spatial, 'onChange').mockImplementation(callback => spatial.subscribe(callback))
  const tabs = Object.fromEntries(ids.map(id => [`tab-${id}`, createWorkbenchTab(`tab-${id}`, {
    kind: 'agent', regionId: `region-${id}`, workspaceId: 'workspace', sessionId: id, phase: 'attached'
  })]))
  const spaceId = directoryIdentity('local', _hygiene_fixturePath("repo"))
  for (const tab of Object.values(tabs)) tab.space = { spaceId, zoneId: workspaceZoneId(spaceId, 'workspace') }
  original = { tabs, layouts: { workspace: createWorkspaceLayout('original-group', Object.keys(tabs)) },
    agentFocus: { execution: { sessionId: ids[0]!, history: [{ sessionId: ids[0]!, focusedAt: 1 }] }, pmo: { sessionId: null } },
    agentComposerDrafts: { 'quiet-a': '原来的未发送草稿', 'busy-b': 'Original neighbor draft' } }
  useAppStore.setState({ restoredWorkbench: { tabs, layouts: original.layouts }, loading: true,
    agentFocus: original.agentFocus, agentComposerDrafts: original.agentComposerDrafts, activeWorkspaceId: 'workspace' })
  const state = useAppStore.getState()
  await spatial.commit({ expectedRevision: 0, graph: desktopSpatialGraph({ ...state, config: composerConfig,
    tabs: Object.fromEntries(Object.values(tabs).map(tab => [tab.id, hydratePersistedTab(tab)])), layouts: original.layouts,
    sessions: ids.map(id => composerSession(id)) }, []) })
  input = document.createElement('textarea'); document.body.append(input)
  input.value = 'Original input under observation'; input.focus(); input.setSelectionRange(3, 12)
})
afterEach(async () => {
  // Restore ownership even when a deliberately loaded mutant fails an assertion.
  dispose?.()
  for (const release of releases) release()
  if (initializing) (await initializing)()
  await ticks()
  vi.useRealTimers(); input?.remove(); useAppStore.setState(initial, true); vi.restoreAllMocks()
  await rm(directory, { recursive: true, force: true })
})
function retained(recoveryTargets: readonly string[] = ids) {
  const state = useAppStore.getState()
  expect({ tabs: state.tabs, layouts: state.layouts, agentFocus: state.agentFocus, agentComposerDrafts: state.agentComposerDrafts }).toEqual(original)
  expect(input.value).toBe('Original input under observation')
  expect([input.selectionStart, input.selectionEnd, document.activeElement === input]).toEqual([3, 12, true])
  expect(recover.mock.calls.map(([control, workspacePath, operationId, options]) => [control, workspacePath, operationId, options])).toEqual(
    recoveryTargets.map((id, index) => [composerSession(id).control, composerSession(id).workspacePath, expect.any(String),
      { trigger: index === recoveryTargets.indexOf(id) ? 'startup' : 'reconnect' }]))
  expect(stop).not.toHaveBeenCalled(); expect(send).not.toHaveBeenCalled()
}
function storm(start = 100) { for (let index = 0; index < 257; index++) listener(status(ids[1]!, start + index)) }
async function boot(snapshot: RuntimeSnapshot = complete()) {
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue(snapshot)
  dispose = await useAppStore.getState().initialize()
  expect(useAppStore.getState().loading).toBe(false)
  await ticks()
  retained()
}

it('publishes original membership before the requested history and defers the hidden Session until opened', async () => {
  const history = deferred<Awaited<ReturnType<typeof api.sessions.timelineObservations>>>()
  releases.push(() => history.resolve([]))
  const visible = composerSession(ids[0]!), hidden = composerSession(ids[1]!)
  releases.push(useAppStore.getState().observeTimeline(visible.id, visible.control))
  const read = vi.spyOn(api.sessions, 'timelineObservations').mockReturnValue(history.promise)
  const openHistory = vi.spyOn(api.sessions, 'timeline').mockResolvedValue({ agentSessionId: hidden.id, revision: 3, items: [] })
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue(complete())
  dispose = await useAppStore.getState().initialize()
  expect(useAppStore.getState().loading).toBe(false)
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce())
  expect(read).toHaveBeenCalledExactlyOnceWith([{ hostId: 'local', agentSessionId: visible.id }])
  expect(useAppStore.getState().sessions.map(({ id, processState }) => ({ id, processState }))).toEqual(
    ids.map(id => ({ id, processState: 'running' })))
  expect(useAppStore.getState().timelines).toEqual({})
  expect(openHistory).not.toHaveBeenCalled()
  retained()

  history.resolve([{ source: { hostId: 'local', agentSessionId: visible.id },
    issue: { code: 'HISTORY_READ_FAILED', message: 'Original history unavailable' } }])
  await vi.waitFor(() => expect(useAppStore.getState().sessions[0]).toMatchObject({ id: visible.id, processState: 'running',
    timelineObservation: { code: 'HISTORY_READ_FAILED', run: visible.control.run } }))
  expect(useAppStore.getState().timelines[hidden.id]).toBeUndefined()
  releases.push(useAppStore.getState().observeTimeline(hidden.id, hidden.control))
  await vi.waitFor(() => expect(useAppStore.getState().timelines[hidden.id]?.revision).toBe(3))
  expect(openHistory).toHaveBeenCalledExactlyOnceWith(hidden.control)
  retained()
})

it('publishes the durable workface before startup membership and keeps it through two overflowing cuts', async () => {
  vi.useFakeTimers()
  const first = deferred<RuntimeSnapshot>(), second = deferred<RuntimeSnapshot>(), background = deferred<RuntimeSnapshot>()
  releases.push(() => first.resolve(complete()), () => second.resolve(complete()), () => background.resolve(complete()))
  const snapshot = vi.spyOn(api.sessions, 'snapshot').mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    .mockReturnValue(background.promise)
  initializing = useAppStore.getState().initialize()
  dispose = await initializing
  initializing = undefined
  expect(useAppStore.getState().loading).toBe(false)
  expect(snapshot).toHaveBeenCalledTimes(1)
  retained([])

  storm(); first.resolve(complete()); await ticks()
  expect(useAppStore.getState().sessions.find(session => session.id === ids[1])?.status.observedAt).toBe(356)
  expect(useAppStore.getState().errorNoticeContext?.startupSessionSnapshot?.sessionIds).toEqual(ids)
  retained()
  await vi.advanceTimersByTimeAsync(50)
  expect(snapshot).toHaveBeenCalledTimes(2)
  storm(500); second.resolve(complete()); await ticks()
  expect(useAppStore.getState().sessions.find(session => session.id === ids[1])?.status.observedAt).toBe(756)
  expect(useAppStore.getState().loading).toBe(false)
  expect(useAppStore.getState().errorNoticeContext?.startupSessionSnapshot?.sessionIds).toEqual(ids)
  retained()
  await vi.advanceTimersByTimeAsync(100)
  expect(snapshot).toHaveBeenCalledTimes(3)

  // The latest membership facts may update the original status without repeating recovery.
  const now = Date.now()
  vi.mocked(api.sessions.recover).mockRejectedValue(new Error('Observation must not request execution'))
  background.resolve({ ...complete(), sessions: [
    { ...composerSession(ids[0]!), processState: 'exited',
      status: { state: 'done', source: 'native-hook', observedAt: now },
      semanticStatus: { state: 'done', source: 'native-hook', observedAt: now, stateEnteredAt: now } },
    composerSession(ids[1]!)
  ] })
  await ticks()
  expect(useAppStore.getState().sessions.find(session => session.id === ids[0])!.processState).toBe('exited')
  expect(useAppStore.getState().errorNoticeContext).toBeNull()
  retained()
})

it('adopts each overflowing background pass and compensates quiet history while a neighbor remains busy', async () => {
  await boot()
  vi.useFakeTimers()
  const read = deferred<RuntimeSnapshot>(), later = deferred<RuntimeSnapshot>()
  releases.push(() => read.resolve(complete()), () => later.resolve(complete()))
  const snapshot = vi.mocked(api.sessions.snapshot).mockReturnValueOnce(read.promise).mockReturnValue(later.promise)
  const history: AgentTimelineSnapshot = { agentSessionId: ids[0]!, revision: 3, items: [item(ids[0]!, 2), item(ids[0]!, 3)] }
  const timeline = vi.spyOn(api.sessions, 'timeline').mockResolvedValue(history)
  useAppStore.setState({ timelines: { [ids[0]!]: { agentSessionId: ids[0]!, revision: 0, items: [] } } })
  releases.push(useAppStore.getState().observeTimeline(ids[0]!, composerSession(ids[0]!).control))
  listener(reconnect())
  listener(status(ids[0]!, 50, 'done')); listener(timelineEvent(2)); listener(timelineEvent(3)); storm()
  read.resolve(complete()); await ticks()
  const quiet = useAppStore.getState().sessions.find(session => session.id === ids[0])!
  expect(quiet.status).toMatchObject({ state: 'done', observedAt: 50 })
  expect(useAppStore.getState().sessions.find(session => session.id === ids[1])!.status.observedAt).toBe(356)
  expect(timeline).toHaveBeenCalledWith(composerSession(ids[0]!).control)
  expect(useAppStore.getState().timelines[ids[0]!]).toEqual(history)
  expect(snapshot).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(49); expect(snapshot).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1); expect(snapshot).toHaveBeenCalledTimes(3)
  retained([...ids, ...ids])
})

it('publishes an overflowing membership cut while history metadata is pending and keeps the scoped notice until a clean cut', async () => {
  const canonical = deferred<RuntimeSnapshot>(), metadata = deferred<SessionHistorySourcesObservation>()
  const repair = deferred<RuntimeSnapshot>()
  releases.push(() => canonical.resolve(complete()), () => metadata.resolve({ sources: [], warnings: [] }), () => repair.resolve(complete()))
  const snapshot = vi.spyOn(api.sessions, 'snapshot').mockReturnValueOnce(canonical.promise).mockReturnValue(repair.promise)
  historyObservation = metadata.promise
  vi.useFakeTimers()
  dispose = await useAppStore.getState().initialize()
  const notice = useAppStore.getState().errorNoticeContext
  expect(notice?.startupSessionSnapshot?.sessionIds).toEqual(ids)
  listener(status(ids[0]!, 60, 'done')); storm()
  canonical.resolve(complete()); await ticks()
  expect(api.sessions.historySources).toHaveBeenCalledTimes(1)
  expect(useAppStore.getState().sessions.find(session => session.id === ids[0])!.status.state).toBe('done')
  expect(useAppStore.getState().errorNoticeContext, 'an overflowing membership cut cannot settle the startup notice').toBe(notice)
  expect(snapshot).toHaveBeenCalledTimes(1)
  metadata.resolve({ sources: [], warnings: [] }); await ticks()
  expect(useAppStore.getState().errorNoticeContext, 'empty history metadata cannot settle the startup notice').toBe(notice)
  await vi.advanceTimersByTimeAsync(49); expect(snapshot).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1); expect(snapshot).toHaveBeenCalledTimes(2)
  repair.resolve(complete()); await ticks()
  expect(useAppStore.getState().errorNoticeContext).toBeNull()
  retained()
})

it('uses a single in-flight read and capped backoff under successive pressured cuts, then cancels on disposal', async () => {
  await boot()
  vi.useFakeTimers()
  const delays = [50, 100, 200, 400, 800, 1000, 1000]
  const reads = Array.from({ length: delays.length + 1 }, () => deferred<RuntimeSnapshot>())
  releases.push(...reads.map(read => () => read.resolve(complete())))
  let index = 0, inFlight = 0, maximum = 0
  const snapshot = vi.mocked(api.sessions.snapshot).mockImplementation(() => {
    inFlight++; maximum = Math.max(maximum, inFlight)
    return reads[index++]!.promise.finally(() => { inFlight-- })
  })
  listener(reconnect())
  for (const [pass, delay] of delays.entries()) {
    for (let count = 0; count < 12; count++) listener(reconnect())
    storm(1000 + pass * 1000)
    expect(inFlight).toBe(1)
    reads[pass]!.resolve(complete()); await ticks()
    expect(useAppStore.getState().sessions.find(session => session.id === ids[1])!.status.observedAt).toBe(1256 + pass * 1000)
    await vi.advanceTimersByTimeAsync(delay - 1); expect(index).toBe(pass + 1)
    await vi.advanceTimersByTimeAsync(1); expect(index).toBe(pass + 2)
  }
  expect(maximum).toBe(1)
  const before = useAppStore.getState().sessions
  dispose!(); dispose = undefined
  reads[delays.length]!.resolve({ ...complete(), sessions: complete().sessions.map(session => ({ ...session, label: 'stale disposed read' })) })
  await ticks(); await vi.advanceTimersByTimeAsync(5000)
  expect(useAppStore.getState().sessions).toBe(before)
  expect(snapshot).toHaveBeenCalledTimes(delays.length + 2)
  retained()
})
