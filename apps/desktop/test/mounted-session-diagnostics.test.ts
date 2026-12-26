// @vitest-environment happy-dom
import { createElement } from 'react'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createSpaceSessionsFixture } from '../../../packages/core/test/helpers/space-session-fixture'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client'
import { parseAgentMuxCliInvocation } from '../../../packages/core/src/agentmux-cli-commands'
import { inspectDesktopClient } from '../src/main/client-observation'
import { parseDesktopClientObservation, parseDesktopClientObservationForInstall } from '../src/shared/client-observation'
import { useAppStore } from '../src/renderer/src/store'
import { useSpaceSourceReader } from '../src/renderer/src/components/SpaceSourceReaders'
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
import { createSourceBindingLifecycle } from '../src/renderer/src/lib/source-binding-lifecycle'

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
  await admit('pending', false)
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
})
