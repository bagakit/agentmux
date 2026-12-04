import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxError, connectAgentMuxRpc } from '@agentmux/core'
import { selectRuntimeRead } from '@agentmux/core/observation-read'
import { connectionOfferUrl } from '@agentmux/relay/offer'
import { createSpaceSessionsFixture } from '../../../packages/core/test/helpers/space-session-fixture.js'
import { MeshSpaceConnections, type SavedDeviceRoute } from '../src/main/mesh-space-connections.js'
import { WorkbenchUserStateStore } from '../src/main/workbench-user-state.js'
import { meshDeviceMapId } from '../src/shared/mesh-device-link.js'
import { DEFAULT_CONFIG } from '../src/main/config-store.js'
import { spaceMountTransport } from './helpers/space-mount-fixture.js'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
const cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => {
  vi.useRealTimers()
  for (const close of cleanup.splice(0).reverse()) await close()
  vi.restoreAllMocks()
})

async function fixture() {
  const f = await createSpaceSessionsFixture(cleanup), sid = 'source-member', hostId = 'original-host'
  const { runtimeId } = f.reference
  const session = await f.b.put(sid)
  const admission = await f.admit('local', runtimeId, sid, 'space-access-original')
  const root = await mkdtemp(join(tmpdir(), 'runtime-access-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const saved = new WorkbenchUserStateStore(join(root, 'state.json'))
  const offer = { v: 2 as const, serverId: 'saved-device', daemonPublicKeyB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    relay: { endpoint: 'gateway.invalid', useTls: true } }
  const url = connectionOfferUrl('https://gateway.invalid/', offer)
  const other = connectionOfferUrl('https://gateway.invalid/', { ...offer, serverId: 'other-device' })
  const save = (binding: string | null) => saved.write(JSON.stringify({ version: 1, state: { meshDeviceLinks: {
    draft: other, saved: [other, url, url], bindings: binding ? { [meshDeviceMapId(offer)]: { runtimeId: binding } } : {}
  } } }))
  await save(runtimeId)
  const routes = vi.fn((id: string) => saved.savedDeviceRoutes(id))
  const open = vi.fn(async (selected: SavedDeviceRoute['offer']) => {
    expect(selected.serverId).toBe(offer.serverId)
    return connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.b.server.path } })
  })
  const mesh = new MeshSpaceConnections(async () => { throw Error('No signed group') }, open)
  cleanup.push(() => mesh.dispose())
  const unavailable = vi.fn(async () => { throw new AgentMuxError('unreachable', 'CONTROL_TIMEOUT') })
  const desktop = spaceMountTransport(cleanup, [{ id: hostId, carrier: { forwardRpc: unavailable, subscribeRpc: unavailable } }], structuredClone(DEFAULT_CONFIG))
  Object.assign(desktop.routes.get(hostId)!, { config: { kind: 'ssh', id: hostId, runtimeId } })
  Object.assign(desktop.runtime, { meshSpace: mesh, savedDeviceRoutes: routes })
  return { ...f, session, desktop, sid, admission, open, save, unavailable, routes, target: { hostId, reference: f.reference } }
}

it('opens the original Space through its bound device after the saved Host fails', async () => {
  const { desktop, target, sid, admission, open } = await fixture()
  const request = { hostId: target.hostId, expectedRuntimeId: target.reference.runtimeId, agentSessionIds: [sid] }
  const { locations } = await desktop.api.call('agentLocations', request)
  expect(locations).toHaveLength(1)
  const position = locations[0]!.position!
  expect(position.regionId).toBe(admission.address.regionId)
  expect((await desktop.api.call('agentLocations', { ...request, position })).locations).toHaveLength(1)
  const snapshot = await desktop.api.call('snapshot', target)
  expect(snapshot.scope.regions.find(r => r.regionId === position.regionId)?.agentSessionId).toBe(sid)
  expect(open).toHaveBeenCalledTimes(3)
})
it('never resolves an original Space via a draft, an unbound link, a stale binding or a different Runtime', async () => {
  const { desktop, target, open, save, d } = await fixture()
  for (const binding of [null, d.owner.runtimeId]) {
    await save(binding)
    await expect(desktop.api.call('snapshot', target)).rejects.toThrow('unreachable')
  }
  expect(open).not.toHaveBeenCalled()
  await save(target.reference.runtimeId)
  open.mockImplementation(async () => connectAgentMuxRpc({ endpoint: { transport: 'unix', path: d.server.path } }))
  await expect(desktop.api.call('snapshot', target)).rejects.toThrow('unreachable')
  expect(open).toHaveBeenCalledTimes(1)
})
it('does no backup discovery for a healthy original Space and cancels losing reader attempts', async () => {
  const alternatives = vi.fn(async () => ['saved'])
  expect(await selectRuntimeRead('primary', alternatives, async id => id)).toBe('primary')
  expect(alternatives).not.toHaveBeenCalled()
  vi.useFakeTimers()
  const trials = new Map<string, AbortSignal>()
  const parent = new AbortController()
  const winner = selectRuntimeRead('primary', alternatives, async (id, signal) => {
    trials.set(id, signal)
    return id === 'saved' ? id : new Promise<string>(() => {})
  }, parent.signal)
  await vi.advanceTimersByTimeAsync(1000)
  expect(await winner).toBe('saved')
  expect(trials.get('primary')?.aborted).toBe(true)
  expect(trials.get('saved')?.aborted).toBe(false)
  parent.abort()
  expect(trials.get('saved')?.aborted).toBe(true)
})

it('shares the adopted reader connection through initial membership and the exact original Run', async () => {
  const { desktop, target, sid, session, admission, open } = await fixture()
  const observations: unknown[] = []
  const watch = await desktop.api.watch(target, e => observations.push(e))
  cleanup.push(() => watch.dispose())
  expect(watch.initial.reference).toEqual(target.reference)
  const sessions = await desktop.api.sessions(target, e => observations.push(e))
  cleanup.push(() => sessions.dispose())
  expect(sessions.initial.source.runtimeId).toBe(target.reference.runtimeId)
  const member = await desktop.api.member({ hostId: target.hostId, target: {
    reference: target.reference, regionId: admission.address.regionId, runtimeId: target.reference.runtimeId,
    agentSessionId: sid, expectedRun: session.run
  } }, () => {})
  cleanup.push(() => member.dispose())
  expect((await member.call('read', {})).control).toMatchObject({ agentSessionId: sid, run: session.run })
  expect(open).toHaveBeenCalledTimes(1)
  expect(observations.some(e => (e as { type: string }).type === 'error')).toBe(false)
  const client = await open.mock.results[0]!.value
  const disposed = vi.spyOn(client, 'dispose')
  member.dispose()
  sessions.dispose()
  expect((await desktop.api.call('snapshot', target)).reference).toEqual(target.reference)
  expect(disposed).not.toHaveBeenCalled()
  watch.dispose()
  await vi.waitFor(() => expect(disposed).toHaveBeenCalledTimes(1))
})

it('submits an operation once, even when the acknowledgement is lost after durable apply', async () => {
  const { desktop, target, open, b } = await fixture()
  let writes = 0
  const connect = open.getMockImplementation()!
  open.mockImplementation(async offer => {
    const client = await connect(offer), call = client.call.bind(client)
    client.call = async (method, params, context) => {
      if (method === 'space.apply') writes++
      const result = await call(method, params, context)
      if (method === 'space.apply') {
        throw new AgentMuxError('missing acknowledgement', 'CONTROL_TIMEOUT')
      }
      return result
    }
    return client
  })
  const snapshot = await desktop.api.call('snapshot', target)
  const edit = { reference: target.reference, expectedRevision: snapshot.revision,
    changes: { zones: [{ ...snapshot.scope.zones[0]!, branch: 'original-only' }] } }
  await expect(desktop.api.call('apply', { ...target, edit })).rejects.toThrow('missing acknowledgement')
  expect((await b.spatial.read())!.graph.zones[0]!.branch).toBe('original-only')
  expect(writes).toBe(1)
})

it('cancels a reader during discovery without waiting for storage or adopting a late result', async () => {
  const { desktop, routes, target, open } = await fixture()
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const load = routes.getMockImplementation()!
  routes.mockImplementation(async id => { await pending; return load(id) })
  const abort = new AbortController()
  const attempt = desktop.runtime.watchMountedSpace(target, () => { throw Error('late reader') }, abort.signal)
  await vi.waitFor(() => expect(routes).toHaveBeenCalledTimes(1))
  abort.abort(new Error('moved away'))
  try { await expect(attempt).rejects.toThrow('moved away') } finally { release() }
  expect(open).not.toHaveBeenCalled()
})
