// @vitest-environment happy-dom
import { createElement } from 'react'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createSpaceSessionsFixture } from '../../../packages/core/test/helpers/space-session-fixture'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server'
import { readSpaceSnapshot } from '@agentmux/core'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client'
import { parseAgentMuxCliInvocation } from '../../../packages/core/src/agentmux-cli-commands'
import { inspectDesktopClient } from '../src/main/client-observation'
import { parseDesktopClientObservation, parseDesktopClientObservationForInstall } from '../src/shared/client-observation'
import { useAppStore } from '../src/renderer/src/store'
import { useFocusSources } from '../src/renderer/src/lib/use-focus-sources'
import { useSpaceSourceReader } from '../src/renderer/src/lib/use-space-mount-reader'
import { originalSourceMember } from '../src/renderer/src/lib/original-space-navigation'
import { observeSourceTabProjections } from '../src/renderer/src/lib/mounted-space-observation'
import type { MountedSessionFact, MountedSessionObservation } from '../src/renderer/src/lib/space-mount-sessions'
import { api } from '../src/renderer/src/lib/api'
import { spaceMountKey, type SpaceMountRecord } from '../src/shared/space-mount'
import { unconfirmedRunRegions } from '../scripts/package-binding-diagnostics.mjs'
import { reportBindings } from '../scripts/report-package-bindings.mjs'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { spaceMountTransport } from './helpers/space-mount-fixture'

import { DEFAULT_CONFIG } from '../src/main/config-store.js'
import { meshSpaceSourceId } from '../src/shared/mesh-space-source.js'
import { MeshSpaceConnections } from '../src/main/mesh-space-connections.js'
import { openMountedSpaceReader } from '../src/renderer/src/lib/mounted-space-reader'
import { createSourceBindingLifecycle, createSourceReaders } from '../src/renderer/src/lib/source-binding-lifecycle'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
const cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })
const dom = composerDOM()
function Reader({ target }: { target: SpaceMountRecord }) {
  useSpaceSourceReader(target, true)
  return null
}

// The Core source, its scoped member stream, Desktop Main/Preload/Renderer,
// public CLI parser, Unix Control socket and package report are real consumers.
// No remote Host is configured in the viewer. The same local SID is unrelated.
it('diagnoses a mounted Session without another catalog, control claim or retained-reader fallback', async () => {
  const f = await createSpaceSessionsFixture(cleanup), sid = 'mounted-original'
  const session = await f.b.put(sid, 1, 'hidden-run')
  const admission = await f.admit('local', f.reference.runtimeId, sid, 'source-creation')
  const target = { hostId: 'original-B', reference: f.reference, zoneId: admission.address.zoneId!, workspaceId: admission.address.workspaceId! }
  const source = spaceMountTransport(cleanup, [{ id: target.hostId, carrier: {
    forwardRpc: f.b.rpc.call.bind(f.b.rpc), subscribeRpc: f.b.rpc.subscribe.bind(f.b.rpc)
  } }])
  const sessions = vi.spyOn(api.spaceMounts, 'sessions').mockImplementation(source.api.sessions)
  vi.spyOn(api.spaceMounts, 'watch').mockImplementation(source.api.watch)
  useAppStore.setState({ sessions: [composerSession(sid)], tabs: {}, layouts: {}, mountedSpaceInputs: {}, mountedSpaceObservations: {}, mountedSpaceSessions: {} })
  useAppStore.getState().openOriginalSpaceLocation({ target })
  await dom.render(createElement(Reader, { target }))
  const key = spaceMountKey(f.reference)
  await vi.waitFor(() => {
    const state = useAppStore.getState()
    expect(state.mountedSpaceObservations[key]?.snapshot).toBeDefined()
    expect(Object.values(state.mountedSpaceSessions[key]?.members ?? {})[0]?.state.status).toBe('observed')
  }, { timeout: 6000 })

  const renderer = { kind: 'bundled' as const, id: 'a'.repeat(64), identity: { shell: 'shell', ctxmux: 'ctxmux' } }
  const server = new AgentMuxControlServer({ socketPath: join(f.b.root, 'desk.sock'), coreClients: () => [],
    execute: request => inspectDesktopClient(request, { pid: 201, package: null, renderer: () => renderer, generation: () => 1,
      runtimes: () => [], execute: input => useAppStore.getState().executeControl(input) }) })
  await server.start(); cleanup.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  cleanup.push(() => rpc.dispose())
  const calls: string[] = []
  const read = async (...args: string[]) => {
    calls.push(args.join(' '))
    if (args[0] === 'app') {
      const invocation = await parseAgentMuxCliInvocation(args)
      expect(invocation.command.method).toBe('app.inspect')
      return rpc.call('app.inspect', invocation.params)
    }
    if (args[0] === 'space') return { state: { graph: { regions: [] } } }
    if (args[2] === 'ls') return { hosts: [] }
    if (args[3] === '--host=local') return { routeHostId: 'local', owner: { state: 'available', value: { runtimeId: 'viewer' } } }
    throw Error('No other route or Session reader was authorized')
  }
  // The Session exists, but the original Region has not received its Run yet.
  const pending = await reportBindings(read, { details: true })
  expect(pending).toHaveProperty('regions.0', expect.objectContaining({ sourceReceipt: 'position', outcome: 'unknown' }))
  calls.length = 0
  await f.b.spatial.settleAgentOpen(admission.requestId, session, { workspaceId: 'original-b-project', phase: 'attached' })
  await vi.waitFor(() => expect(observeSourceTabProjections(useAppStore.getState()).mountedRunMatches).toHaveLength(1))
  const report = await reportBindings(read, { details: true })
  expect(report.counts).toMatchObject({ mountedSession: 1, remoteSession: 0, unknown: 0 })
  expect(report).toHaveProperty('regions.0.outcome', 'mountedSession')
  expect(report).toHaveProperty('regions.0.sourceReceipt', 'mountedRun')
  expect(report).not.toHaveProperty('regions.0.state')
  expect(calls.sort()).toEqual(['app inspect', 'settings hosts inspect --host=local', 'settings hosts ls', 'space state'])
  const payload = (await rpc.call('app.inspect', {})).observation
  const shown = parseDesktopClientObservationForInstall(payload).workbench
  const projected = shown.sourceTabProjections![0]!.regions[0]!
  const position = { tabId: shown.tabs[0]!.id, regionId: shown.tabs[0]!.regions[0]!.regionId }
  expect(projected).toEqual({ regionId: position.regionId, sourceRegionId: admission.address.regionId })
  const observed = parseDesktopClientObservation(payload).workbench
  expect(observed.desktop.mountedRunMatches).toEqual([position])
  const readStatus = [{ tabId: position.tabId, phase: 'foreground', attempts: 1, foreground: {
    space: { phase: 'observed', attempts: 2, lastFailure: { stage: 'opening', code: 'MESH_LINK_UNAVAILABLE' } },
    sessions: { phase: 'retrying', attempts: 1, lastFailure: { stage: 'opening', code: 'CONTROL_TIMEOUT' } }
  } }]
  const withReads = { ...payload, workbench: { ...observed, desktop: { ...observed.desktop, mountedReads: readStatus } } }
  expect(parseDesktopClientObservation(withReads).workbench.desktop.mountedReads).toEqual(readStatus)
  expect(() => parseDesktopClientObservation({ ...payload, workbench: { ...observed, desktop: { ...observed.desktop,
    mountedReads: [{ ...readStatus[0], privateContent: 'secret' }] } } })).toThrow()
  expect(() => parseDesktopClientObservation({ ...payload, workbench: { ...observed, desktop: { ...observed.desktop,
    mountedRunMatches: [{ ...position, runId: 'private' }] } } })).toThrow()
  expect(unconfirmedRunRegions(shown)).toEqual([projected.regionId])
  expect(JSON.stringify(shown.sourceTabProjections)).not.toContain('hidden-run')
  const { tabs, mountedSpaceObservations, mountedSpaceSessions } = useAppStore.getState()
  const metadata = mountedSpaceSessions[key]!, memberKey = Object.keys(metadata.members)[0]!, fact = metadata.members[memberKey]!
  const current = fact.state
  if (current.status !== 'observed' || !fact.cut || !fact.occurrences?.length) throw Error('Missing exact Source receipt')
  const readPosition = (member: MountedSessionFact, patch: Partial<MountedSessionObservation> = {}) =>
    observeSourceTabProjections({ tabs, mountedSpaceObservations, mountedSpaceSessions: {
      [key]: { ...metadata, members: { [memberKey]: member }, ...patch }
    } }).mountedRunMatches[0]
  const resumed = { ...fact, state: { ...current, session: { ...current.session, retiredRuns: [current.session.run], run: { runId: 'successor' } } } }
  const lineage = observeSourceTabProjections({ tabs, mountedSpaceObservations, mountedSpaceSessions: {
    [key]: { ...metadata, members: { [memberKey]: resumed } }
  } })
  expect(lineage.mountedRunMatches).toEqual([])
  expect(lineage.mountedChecks).toEqual([{ ...position, check: 'priorRun' }])
  const location = fact.occurrences[0]!
  const rejected: Record<string, MountedSessionFact> = {
    'another owner': { ...fact, state: { ...current, authority: { ...current.authority, ownerInstanceId: 'other' } } },
    'another Session': { ...fact, state: { ...current, session: { ...current.session, agentSessionId: 'other' } } },
    'another Run': { ...fact, state: { ...current, session: { ...current.session, run: { runId: 'successor' } } } },
    'a prior cut': { ...fact, cut: { ...fact.cut, revision: fact.cut.revision - 1 } },
    'another execution': { ...fact, occurrences: [{ ...location, agentRuntimeId: 'other' }] },
    'a duplicate location': { ...fact, occurrences: [location, location] },
    'another creation': { ...fact, occurrences: [{ ...location, creationOperationId: 'other' }] },
    'a current refusal': { ...fact, state: { status: 'unavailable', issue: { code: 'CONTROL_PERMISSION_DENIED', message: 'private' } } }
  }
  for (const [reason, changed] of Object.entries(rejected)) expect(readPosition(changed), reason).toBeUndefined()
  expect(readPosition(fact, { error: 'connection unavailable' })).toBeUndefined()
  expect(readPosition(fact, { error: '' })).toBeUndefined()
  expect(readPosition(fact, { reading: true })).toBeUndefined()
  expect(readPosition(fact, { opening: { ...metadata.opening!, revision: metadata.opening!.revision + 1 } })).toBeUndefined()

  // Neither the unrelated roster nor any previous confirmation may qualify this identity.
  const members = { ...metadata.members }
  for (let i = 0; i < 1024; i++) members['unrelated-' + i] = rejected['another Session']!
  const reads: PropertyKey[] = []
  const guarded = new Proxy(members, {
    ownKeys() { throw Error('Unrelated roster enumerated') },
    get(target, property, receiver) { reads.push(property); return Reflect.get(target, property, receiver) }
  })
  expect(readPosition(fact, { members: guarded })).toEqual(position)
  expect(reads).toEqual([memberKey])
  expect(sessions).toHaveBeenCalledOnce()
  await dom.render(null)
  const released = await reportBindings(read, { details: true })
  expect(released.counts).toMatchObject({ mountedSession: 0, unknown: 1 })
  expect(released).toHaveProperty('regions.0.sourceReceipt', 'position')
  expect(released).toHaveProperty('regions.0.restoreCheck', 'lastMatched')
  expect(released).toHaveProperty('regions.0.action', 'openOriginalSpaceForLiveCheck')
  for (const check of ['accessDenied', 'sessionMissing', 'otherRun'] as const) {
    const original = useAppStore.getState().mountedSpaceObservations[key]!
    const handoff = { ...original, recovery: new Map([[admission.address.regionId!, check]]) }
    const after = observeSourceTabProjections({ tabs, mountedSpaceObservations: { [key]: handoff }, mountedSpaceSessions })
    expect(after.mountedChecks).toEqual([{ ...position, check }])
  }
  expect(Object.values(useAppStore.getState().mountedSpaceSessions[key]!.lastConfirmed)).toHaveLength(1)
  expect(f.b.inventory).not.toHaveBeenCalled()
})

it('checks three saved dormant Mesh agents through one original source and releases its reader without changing the view', async () => {
  const f = await createSpaceSessionsFixture(cleanup)
  const admit = async (id: string, settle: boolean) => {
    const session = await f.b.put(id, 1, 'saved-run-' + id)
    const entry = await f.admit('local', f.reference.runtimeId, id, 'create-' + id)
    if (settle) await f.b.spatial.settleAgentOpen(entry.requestId, session, { workspaceId: 'original-b-project', phase: 'attached' })
    return entry
  }
  const first = await admit('first', true)
  const pending = await admit('pending', false)
  await admit('third', true)
  const hostId = meshSpaceSourceId({ runtimeId: f.b.owner.runtimeId, domain: 'mesh-original', peerId: 'a'.repeat(64),
    serverId: 'mesh-endpoint', daemonPublicKeyB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' })
  const target = { hostId, reference: f.reference, zoneId: first.address.zoneId!, workspaceId: first.address.workspaceId! }
  const mesh = new MeshSpaceConnections(async () => connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.b.server.path } }))
  cleanup.push(() => mesh.dispose())
  const desktop = spaceMountTransport(cleanup, [], structuredClone(DEFAULT_CONFIG))
  Object.assign(desktop.runtime, { meshSpace: mesh })
  const calls = vi.spyOn(api.spaceMounts, 'call').mockImplementation(desktop.api.call)
  const sessions = vi.spyOn(api.spaceMounts, 'sessions').mockImplementation(desktop.api.sessions)
  useAppStore.setState({ sessions: [], tabs: {}, layouts: {}, mountedSpaceInputs: {}, mountedSpaceObservations: {}, mountedSpaceSessions: {} })
  useAppStore.getState().openOriginalSpaceLocation({ target })
  const snapshot = await desktop.api.call('snapshot', { hostId, reference: f.reference })
  useAppStore.getState().observeSpaceMount(target, { snapshot, reading: false })
  await f.b.disconnect()
  await f.b.reconnect()
  const saved = useAppStore.persist.getOptions().partialize!(useAppStore.getState())
  const state = JSON.parse(JSON.stringify(saved))
  useAppStore.setState({ ...state.restoredWorkbench, mountedSpaceInputs: state.mountedSpaceInputs, mountedSpaceObservations: {}, mountedSpaceSessions: {} })
  const before = useAppStore.getState()
  expect(observeSourceTabProjections(before).sourceTabProjections).toHaveLength(0)
  function start() {
    const lifecycle = createSourceBindingLifecycle(useAppStore.getState, useAppStore.setState)
    cleanup.push(() => lifecycle.dispose())
    return lifecycle
  }
  const controller = start()
  await controller.start()
  const after = useAppStore.getState()
  expect(after.tabs).toBe(before.tabs)
  expect(after.layouts).toBe(before.layouts)
  expect(after.mountedSpaceSessions).toEqual({})
  const { mountedRunMatches, mountedChecks, sourceTabProjections } = observeSourceTabProjections(after)
  expect(sourceTabProjections).toHaveLength(3)
  expect(sourceTabProjections.every(tab => tab.source.ownerInstanceId === f.b.owner.ownerInstanceId)).toBe(true)
  expect(snapshot.source.ownerInstanceId).not.toBe(f.b.owner.ownerInstanceId)
  expect(f.b.inventory).not.toHaveBeenCalled()
  expect(f.b.runs).not.toHaveBeenCalled()
  expect(mountedRunMatches).toEqual([])
  expect(mountedChecks.map(item => item.check).sort()).toEqual(['creationUnknown', 'matchedAtRestore', 'matchedAtRestore'])
  expect(calls.mock.calls.map(call => call[0])).toEqual(['snapshot', 'inspect'])
  expect(sessions).toHaveBeenCalledOnce()
  await controller.start()
  expect(sessions).toHaveBeenCalledOnce()
  const key = spaceMountKey(f.reference)
  const denied = Object.assign(Error('read denied'), { code: 'CONTROL_PERMISSION_DENIED' })
  calls.mockClear().mockImplementationOnce(desktop.api.call).mockRejectedValueOnce(denied)
  controller.connected()
  await vi.waitFor(() => expect(observeSourceTabProjections(useAppStore.getState()).mountedChecks.map(item => item.check).sort())
    .toEqual(['accessDenied', 'matchedAtRestore', 'matchedAtRestore']))
  expect(sessions).toHaveBeenCalledOnce()
  controller.connected()
  expect(calls.mock.calls.map(call => call[0])).toEqual(['snapshot', 'inspect'])
  useAppStore.setState({ mountedSpaceObservations: {} })
  sessions.mockRejectedValueOnce(denied)
  calls.mockClear().mockImplementationOnce(desktop.api.call).mockRejectedValueOnce(denied)
  const blocked = start()
  await blocked.start()
  blocked.connected()
  expect(observeSourceTabProjections(useAppStore.getState()).mountedChecks.map(item => item.check)).toEqual(Array(3).fill('accessDenied'))
  expect(calls.mock.calls.map(call => call[0])).toEqual(['snapshot', 'inspect'])
  useAppStore.setState({ mountedSpaceObservations: {} })
  calls.mockClear().mockRejectedValueOnce(Object.assign(Error('private failure'), { code: 'CONTROL_PERMISSION_DENIED' }))
  await start().start()
  expect(calls).toHaveBeenCalledOnce()
  const failed = observeSourceTabProjections(useAppStore.getState())
  expect(failed.sourceTabProjections).toEqual([])
  expect(failed.mountedChecks.map(item => item.check)).toEqual(Array(3).fill('accessDenied'))
  useAppStore.setState({ mountedSpaceObservations: {} })
  calls.mockClear().mockRejectedValueOnce(Object.assign(Error('publishing'), { code: 'MESH_LINK_UNAVAILABLE' }))
  await start().start()
  expect(calls.mock.calls.map(call => call[0])).toEqual(['snapshot', 'snapshot', 'inspect'])
  expect(calls.mock.calls[0]![1]).toEqual(calls.mock.calls[1]![1])
  expect(observeSourceTabProjections(useAppStore.getState()).sourceTabProjections).toHaveLength(3)
  useAppStore.setState({ mountedSpaceObservations: {} })
  const race = start().start()
  useAppStore.getState().observeSpaceMount(target, { reading: true })
  await race
  expect(useAppStore.getState().mountedSpaceObservations[key]).toEqual({ reading: true })

  // The pending occurrence settles on the original Core after this workbench
  // was saved. A verified creation may explain a position, never grant control.
  useAppStore.setState({ mountedSpaceObservations: {} })
  const legacy = structuredClone(before.tabs)
  for (const tab of Object.values(legacy)) for (const surface of Object.values(tab.regions)) {
    if (surface.kind === 'agent' && surface.source && 'reference' in surface.source) delete surface.source.creationOperationId
  }
  useAppStore.setState({ tabs: legacy })
  calls.mockClear()
  await start().start()
  expect(calls.mock.calls.map(call => call[0])).toEqual(['snapshot'])
  expect(observeSourceTabProjections(useAppStore.getState()).mountedChecks.map(item => item.check)).toContain('creationUnknown')
  useAppStore.setState({ tabs: before.tabs, mountedSpaceObservations: {} })
  const waiting = start()
  await waiting.start()
  const opened = await f.b.put('pending', 2, 'saved-run-pending')
  await f.b.spatial.settleAgentOpen(pending.requestId, opened, { workspaceId: 'original-b-project', phase: 'attached' })
  // A current matching Run alone, another operation and a successor of the
  // original creation must all remain unconfirmed, even at the same position.
  const pendingTab = Object.values(before.tabs).find(tab => tab.source?.tabId === pending.address.tabId)!
  const pendingSurface = Object.values(pendingTab.regions)[0]!
  if (pendingSurface.kind !== 'agent') throw Error('Expected an Agent projection')
  const reference = { tabId: pendingTab.id, regionId: pendingSurface.regionId, sessionId: pendingSurface.sessionId }
  async function unconfirmed() {
    const previous = useAppStore.getState().mountedSpaceObservations[key]
    waiting.refresh()
    await vi.waitFor(() => expect(useAppStore.getState().mountedSpaceObservations[key]).not.toBe(previous))
    const result = observeSourceTabProjections(useAppStore.getState())
    expect(result.mountedChecks.map(item => item.check)).toContain('creationUnknown')
    expect(result.sourceTabProjections).toHaveLength(2)
    expect(originalSourceMember(useAppStore.getState(), reference)).toMatchObject({ kind: 'unconfirmed', readSource: target })
    expect(result.mountedRunMatches).toEqual([])
  }
  await unconfirmed()
  await f.b.put('pending', 3, 'saved-run-pending', undefined, {
    createOperationId: 'other', createdRun: opened.run, initialPrompt: 'not-requested'
  })
  await unconfirmed()
  await f.b.put('pending', 4, 'saved-run-pending', undefined, {
    createOperationId: pending.requestId, createdRun: { runId: 'initial-run' }, initialPrompt: 'not-requested'
  })
  await unconfirmed()
  await f.b.put('pending', 5, 'saved-run-pending', undefined, {
    createOperationId: pending.requestId, createdRun: { runId: 'saved-run-pending' }, initialPrompt: 'not-requested'
  })
  waiting.refresh()
  await vi.waitFor(() => expect(observeSourceTabProjections(useAppStore.getState()).mountedChecks.map(item => item.check))
    .toContain('creationOpened'))
  const settled = observeSourceTabProjections(useAppStore.getState())
  expect(settled.sourceTabProjections).toHaveLength(3)
  expect(settled.mountedRunMatches).toEqual([])
  const currentState = useAppStore.getState()
  // Prime the cache from the foreground version of this very same snapshot.
  currentState.observeSpaceMount(target, { snapshot: currentState.mountedSpaceObservations[key]!.snapshot!, reading: false })
  expect(originalSourceMember(useAppStore.getState(), reference)?.kind).toBe('foreign')
  expect(originalSourceMember(currentState, reference)).toMatchObject({ kind: 'unconfirmed', readSource: target })
  useAppStore.setState({ tabs: currentState.tabs, layouts: currentState.layouts, mountedSpaceObservations: currentState.mountedSpaceObservations })
  expect(useAppStore.getState().tabs).toBe(before.tabs)
  expect(useAppStore.getState().layouts).toBe(before.layouts)
  expect(calls.mock.calls.every(([op]) => op === 'snapshot' || op === 'inspect')).toBe(true)

  // Real hook cleanup hands an interrupted foreground read back to the
  // existing workbench. Its last descriptor cannot keep the source busy.
  const readers = createSourceReaders(() => handoff, (source, signal, views) => openMountedSpaceReader(source, signal, useAppStore.getState(), views))
  const handoff: ReturnType<typeof createSourceBindingLifecycle> =
    createSourceBindingLifecycle(useAppStore.getState, useAppStore.setState, readers)
  cleanup.push(() => handoff.dispose())
  useAppStore.setState({ trackSpaceMountReader: readers.track, mountedSpaceObservations: {}, mountedSpaceSessions: {} })
  const hold = (signal?: AbortSignal) => new Promise<never>((_, reject) => {
    signal?.addEventListener('abort', () => reject(Error('released')), { once: true })
  })
  vi.spyOn(api.spaceMounts, 'watch').mockImplementationOnce((_source, _publish, signal) => hold(signal))
  sessions.mockImplementationOnce((_source, _publish, signal) => hold(signal))
  await dom.render(createElement(Reader, { target }))
  await handoff.start()
  expect(handoff.diagnostics()[0]).toMatchObject({ phase: 'foreground', attempts: 0 })
  await dom.render(null)
  await vi.waitFor(() => expect(handoff.diagnostics()[0]).toMatchObject({ phase: 'observed', attempts: 1 }), { timeout: 6000 })
  const resumed = observeSourceTabProjections(useAppStore.getState())
  expect(resumed.sourceTabProjections).toHaveLength(3)
  expect(resumed.mountedChecks.map(item => item.check).sort()).toEqual(['creationOpened', 'matchedAtRestore', 'matchedAtRestore'])
  expect(useAppStore.getState().mountedSpaceSessions[key]?.reading).toBe(false)
  expect(useAppStore.getState().tabs).toBe(before.tabs)

  // An explicit denial must survive handoff even if the sibling never opened.
  const watch = vi.mocked(api.spaceMounts.watch)
  watch.mockRejectedValueOnce(denied)
  sessions.mockImplementationOnce((_source, _publish, signal) => hold(signal))
  await dom.render(createElement(Reader, { target }))
  await vi.waitFor(() => expect(useAppStore.getState().mountedSpaceObservations[key]?.accessDenied).toBe(true))
  calls.mockClear()
  await dom.render(null)
  await vi.waitFor(() => expect(handoff.diagnostics()[0]?.phase).toBe('denied'))
  handoff.connected()
  expect(calls).not.toHaveBeenCalled()

  watch.mockImplementationOnce((_source, _publish, signal) => hold(signal))
  sessions.mockRejectedValueOnce(denied)
  await dom.render(createElement(Reader, { target }))
  await vi.waitFor(() => expect(useAppStore.getState().mountedSpaceSessions[key]?.accessDenied).toBe(true))
  sessions.mockClear()
  await dom.render(null)
  await vi.waitFor(() => expect(handoff.diagnostics()[0]?.phase).toBe('observed'), { timeout: 6000 })
  expect(sessions).not.toHaveBeenCalled()
  expect(observeSourceTabProjections(useAppStore.getState()).mountedChecks.map(item => item.check)).toEqual(Array(3).fill('accessDenied'))
})

function FocusSourceList() {
  return useFocusSources({ visible: true, contexts: [], onCloseOriginal: () => {} }).readers
}

it('recovers two cold Focus Spaces on one Mesh device without a Host event or a surface change', async () => {
  const f = await createSpaceSessionsFixture(cleanup)
  const { runtimeId } = f.reference
  const first = await f.admit('local', runtimeId, 'first', 'first-open')
  await f.admit('local', runtimeId, 'pending', 'pending-open')
  const second = await f.b.spatial.registerFolder({ id: 'second', hostId: 'local', name: 'Second', path: '/b/second' })
  await f.b.spatial.admitAgentOpen({ request: { schemaVersion: 5, requestId: 'third-open', operation: 'agent.open',
    content: { kind: 'new-agent', executorId: 'test-executor' },
    destination: { spaceId: second.spaceId, zoneId: second.zoneId, newTab: true }, focus: false }, agentSessionId: 'third',
    execution: { hostId: 'local', runtimeId, executorRevision: 'original-executor-revision', workspacePath: '/b/second', workspaceId: 'second' },
    regionResource: {} })
  const hostId = meshSpaceSourceId({ runtimeId, domain: 'mesh-original', peerId: 'a'.repeat(64),
    serverId: 'mesh-endpoint', daemonPublicKeyB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' })
  const targets = [
    { hostId, reference: f.reference, zoneId: first.address.zoneId!, workspaceId: first.address.workspaceId! },
    { hostId, reference: { runtimeId, spaceId: second.spaceId }, zoneId: second.zoneId, workspaceId: 'second' }
  ]
  // Hold the first device publication until both channels of both Spaces joined it.
  const unavailable = Promise.withResolvers<never>()
  const open = vi.fn(async () => connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.b.server.path } }))
    .mockImplementationOnce(() => unavailable.promise)
  const mesh = new MeshSpaceConnections(open)
  cleanup.push(() => mesh.dispose())
  const desktop = spaceMountTransport(cleanup, [], structuredClone(DEFAULT_CONFIG))
  Object.assign(desktop.runtime, { meshSpace: mesh })
  const watch = vi.spyOn(api.spaceMounts, 'watch').mockImplementation(desktop.api.watch)
  const sessions = vi.spyOn(api.spaceMounts, 'sessions').mockImplementation(desktop.api.sessions)
  const calls = vi.spyOn(api.spaceMounts, 'call').mockImplementation(desktop.api.call)
  const readers = createSourceReaders(() => owner, (source, signal, views) => openMountedSpaceReader(source, signal, useAppStore.getState(), views))
  const owner: ReturnType<typeof createSourceBindingLifecycle> =
    createSourceBindingLifecycle(useAppStore.getState, useAppStore.setState, readers)
  cleanup.push(() => owner.dispose())
  useAppStore.setState({ sessions: [], tabs: {}, layouts: {}, mountedSpaceInputs: {}, mountedSpaceObservations: {},
    mountedSpaceSessions: {}, trackSpaceMountReader: readers.track, agentComposerDrafts: { keep: 'Unsent' } })
  for (const target of targets) {
    useAppStore.getState().openOriginalSpaceLocation({ target })
    const snapshot = await readSpaceSnapshot(f.b.rpc, target.reference)
    useAppStore.getState().observeSpaceMount(target, { snapshot, reading: false })
  }
  const stored = useAppStore.persist.getOptions().partialize!(useAppStore.getState())
  const saved = JSON.parse(JSON.stringify(stored))
  useAppStore.setState({ ...saved.restoredWorkbench, mountedSpaceInputs: saved.mountedSpaceInputs,
    mountedSpaceObservations: {}, mountedSpaceSessions: {} })
  await dom.render(createElement(FocusSourceList))
  await owner.start()
  expect(watch).toHaveBeenCalledTimes(2)
  expect(sessions).toHaveBeenCalledTimes(2)
  expect(open).toHaveBeenCalledOnce()
  expect(owner.diagnostics()).toHaveLength(3)
  unavailable.reject(Object.assign(Error('Original path not published yet'), { code: 'MESH_LINK_UNAVAILABLE' }))
  await vi.waitFor(() => {
    for (const item of owner.diagnostics()) expect(item.foreground?.space.lastFailure?.code).toBe('MESH_LINK_UNAVAILABLE')
  })
  await vi.waitFor(() => {
    expect(observeSourceTabProjections(useAppStore.getState()).sourceTabProjections).toHaveLength(3)
    for (const item of owner.diagnostics()) expect(item).toMatchObject({ phase: 'foreground', attempts: 0, foreground: {
      space: { phase: 'observed', attempts: 2 }, sessions: { phase: 'observed', attempts: 2 }
    } })
  }, { timeout: 7000 })
  expect(open).toHaveBeenCalledTimes(2)
  expect(watch).toHaveBeenCalledTimes(4)
  expect(sessions).toHaveBeenCalledTimes(4)
  expect(calls.mock.calls.map(([method]) => method)).toEqual(Array(3).fill('memberNameInspect'))
  expect(useAppStore.getState().agentComposerDrafts.keep).toBe('Unsent')
  owner.dispose()
  await dom.render(null)
  expect(watch.mock.calls.every(call => call[2]?.aborted)).toBe(true)
  expect(sessions.mock.calls.every(call => call[2]?.aborted)).toBe(true)
})
