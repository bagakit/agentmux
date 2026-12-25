// @vitest-environment happy-dom
import { createElement } from 'react'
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
  expect(Object.values(useAppStore.getState().mountedSpaceSessions[key]!.lastConfirmed)).toHaveLength(1)
  expect(f.b.inventory).not.toHaveBeenCalled()
})
