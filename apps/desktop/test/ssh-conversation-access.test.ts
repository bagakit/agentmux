import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxError, connectAgentMuxRpc } from '@agentmux/core'
import { connectionOfferUrl } from '@agentmux/relay/offer'
import { createSpaceSessionsFixture } from '../../../packages/core/test/helpers/space-session-fixture'
import { registerConversationReadIpc } from '../src/main/conversation-read-ipc'
import { MeshSpaceConnections } from '../src/main/mesh-space-connections'
import { createPreloadConversationRead } from '../src/preload/conversation-read'
import { createConversationReadApi } from '../src/renderer/src/lib/conversation-read-api'
import { readMeshDeviceLink } from '../src/shared/mesh-device-link'
import { spaceMountTransport } from './helpers/space-mount-fixture'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
const cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
  vi.restoreAllMocks()
})

// The SSH failure and saved-link dial are the transport leaves. Both original
// Cores have the same SID. Only the correct Core may own this reader's view.
async function fixture() {
  const { b, d } = await createSpaceSessionsFixture(cleanup)
  const hostId = 'configured', agentSessionId = 'same-session', ref = { hostId, agentSessionId }
  await b.put(agentSessionId)
  await d.put(agentSessionId)
  const primary = vi.fn(async () => { throw new AgentMuxError('SSH unavailable', 'CONTROL_CONNECTION_FAILED') })
  const desktop = spaceMountTransport(cleanup, [{ id: hostId, carrier: { forwardRpc: primary, subscribeRpc: primary } }])
  const { runtime, routes, ipc, handlers } = desktop
  const host = routes.get(hostId)!
  Object.assign(host, { config: { kind: 'ssh', id: hostId, runtimeId: b.owner.runtimeId } })
  const link = readMeshDeviceLink(connectionOfferUrl('https://gateway.invalid/', {
    v: 2, serverId: 'test-peer', daemonPublicKeyB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    relay: { endpoint: 'gateway.invalid', useTls: true }
  }))
  const saved = vi.fn(async (runtimeId: string) => runtimeId === b.owner.runtimeId ? [link] : [])
  const open = vi.fn(async () => connectAgentMuxRpc({ endpoint: { transport: 'unix', path: b.server.path } }))
  const mesh = new MeshSpaceConnections(async () => { throw Error('No group connection') }, open)
  cleanup.push(() => mesh.dispose())
  Object.assign(runtime, { meshSpace: mesh, savedDeviceRoutes: saved })
  const connect = vi.fn(async () => connectAgentMuxRpc({ endpoint: { transport: 'unix', path: d.server.path } }))
  const configured = vi.fn((id: string, signal: AbortSignal) => runtime.connectConfiguredConversation(id, signal))
  const bridge = registerConversationReadIpc({
    handle: (channel, fn) => { handlers.set(channel, (event, ...args) => fn(event, ...args as never)) },
    connect, connectConfigured: configured
  })
  cleanup.push(() => bridge.dispose())
  const api = createConversationReadApi(createPreloadConversationRead(ipc))
  const original = vi.spyOn(b.core, 'readAgentConversation'), other = vi.spyOn(d.core, 'readAgentConversation')
  const changes = vi.spyOn(b.core, 'readConversationChanges'), release = vi.spyOn(b.core, 'releaseConversationView')
  const watch = vi.spyOn(b.core, 'observeConversation')
  return { b, d, desktop, ref, primary, configured, saved, open, connect, api, original, other, changes, watch, release }
}

it('keeps inspect, changes, watch and release on the original device after SSH transport loss', async () => {
  const f = await fixture()
  const first = await f.api.readAgentConversation(f.ref)
  expect(first).toMatchObject({ ...f.ref, sourceHostId: 'local' })
  expect(first.window.view).toBeTruthy()
  const pinned = { ...f.ref, view: first.window.view! }
  const original = { ...f.ref, hostId: 'local', view: expect.any(String) }
  expect(f.original).toHaveBeenCalledWith(expect.objectContaining({ hostId: 'local', agentSessionId: f.ref.agentSessionId }), expect.anything())
  f.primary.mockClear()
  const reader = await f.api.observeConversation(pinned, () => {})
  try {
    expect(reader).toMatchObject({ ...f.ref, sourceHostId: 'local' })
    const page = await f.api.readConversationChanges({ ...pinned, checkpoint: first.window.checkpoint })
    expect(page).toMatchObject({ ...f.ref, sourceHostId: 'local' })
    expect(f.changes).toHaveBeenCalledWith(expect.objectContaining(original), expect.anything())
    expect(f.watch).toHaveBeenCalledWith(expect.objectContaining(original), expect.anything(), expect.anything())
  } finally { reader.dispose() }
  await expect(f.api.releaseConversationView(pinned)).resolves.toMatchObject({ ...f.ref, released: true })
  expect(f.release).toHaveBeenCalledWith(expect.objectContaining(original))
  const coreView = f.watch.mock.calls[0]![0].view
  expect(f.changes.mock.calls[0]![0].view).toBe(coreView)
  expect(f.release.mock.calls[0]![0].view).toBe(coreView)
  expect(f.primary).not.toHaveBeenCalled()
  expect(f.other).not.toHaveBeenCalled()
  expect(f.connect).not.toHaveBeenCalled()
  expect(f.b.inventory).not.toHaveBeenCalled()
  expect(f.b.runs).not.toHaveBeenCalled()
})

it('keeps local Sessions on the local transport and never adopts an unrelated view or cursor', async () => {
  const f = await fixture()
  const local = { ...f.ref, hostId: 'local' }
  const first = await f.api.readAgentConversation(local)
  try {
    expect(first).toMatchObject(local)
    await expect(f.api.readAgentConversation({ ...f.ref, view: first.window.view! })).rejects.toThrow()
    await expect(f.api.readAgentConversation({ ...f.ref, cursor: 'unknown-reader' })).rejects.toThrow()
  } finally { await f.api.releaseConversationView({ ...local, view: first.window.view! }) }
  expect(f.saved).not.toHaveBeenCalled()
  expect(f.open).not.toHaveBeenCalled()
  expect(f.original).not.toHaveBeenCalled()
})

it.each(['CONTROL_PERMISSION_DENIED', 'RUNTIME_OWNER_MISMATCH'])('does not open a saved device after %s', async code => {
  const f = await fixture()
  f.primary.mockRejectedValue(new AgentMuxError('Original refusal', code))
  await expect(f.api.readAgentConversation(f.ref)).rejects.toThrow()
  expect(f.primary).toHaveBeenCalled()
  expect(f.saved).not.toHaveBeenCalled()
  expect(f.open).not.toHaveBeenCalled()
  expect(f.other).not.toHaveBeenCalled()
})

it('rejects a different Runtime with the same SID before any business read', async () => {
  const f = await fixture()
  f.open.mockImplementation(() => connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.d.server.path } }))
  await expect(f.api.readAgentConversation(f.ref)).rejects.toThrow()
  expect(f.open).toHaveBeenCalled()
  expect(f.other).not.toHaveBeenCalled()
  expect(f.original).not.toHaveBeenCalled()
})

it.each(['cancel', 'replace'])('does not read the original Session when the saved candidate arrives after %s', async action => {
  const f = await fixture()
  const held = Promise.withResolvers<Awaited<ReturnType<typeof f.saved>>>()
  f.saved.mockReturnValueOnce(held.promise)
  const controller = new AbortController()
  const pending = f.api.readAgentConversation(f.ref, { signal: controller.signal })
  const rejected = expect(pending).rejects.toThrow()
  try {
    await vi.waitFor(() => expect(f.saved).toHaveBeenCalled())
    if (action === 'cancel') controller.abort()
    else f.desktop.routes.delete(f.ref.hostId)
  } finally { held.resolve(await f.saved(f.b.owner.runtimeId)) }
  await rejected
  expect(f.open).not.toHaveBeenCalled()
  expect(f.original).not.toHaveBeenCalled()
  expect(f.other).not.toHaveBeenCalled()
})

it('returns the admitted device view once when the owning document is replaced', async () => {
  const f = await fixture()
  const first = await f.api.readAgentConversation(f.ref)
  expect(first.window.view).toBeTruthy()
  f.desktop.sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
  expect(f.release).not.toHaveBeenCalled()
  f.desktop.sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  await vi.waitFor(() => expect(f.release).toHaveBeenCalledTimes(1))
  expect(f.release).toHaveBeenCalledWith(expect.objectContaining({ hostId: 'local', agentSessionId: f.ref.agentSessionId }))
  expect(f.other).not.toHaveBeenCalled()
  expect(f.connect).not.toHaveBeenCalled()
})

it('does not lend another Session the device view or return it for that Session', async () => {
  const f = await fixture()
  const first = await f.api.readAgentConversation(f.ref)
  const pinned = { ...f.ref, view: first.window.view! }
  const foreign = { ...pinned, agentSessionId: 'different-session' }
  try {
    await expect(f.api.readConversationChanges({ ...foreign, checkpoint: first.window.checkpoint })).rejects.toThrow()
    await expect(f.api.releaseConversationView(foreign)).rejects.toThrow()
    expect(f.changes).not.toHaveBeenCalled()
    expect(f.release).not.toHaveBeenCalled()
    expect(f.open).toHaveBeenCalledTimes(1)
  } finally { await expect(f.api.releaseConversationView(pinned)).resolves.toMatchObject({ released: true }) }
})

it('never migrates an admitted view to a replaced configured Host', async () => {
  const f = await fixture()
  const first = await f.api.readAgentConversation(f.ref)
  const original = f.desktop.routes.get(f.ref.hostId)!
  const replaced = vi.fn(async () => { throw new Error('Should never reach a replacement') })
  f.desktop.routes.set(f.ref.hostId, { ...original, client: { forwardRpc: replaced, subscribeRpc: replaced } })
  const pinned = { ...f.ref, view: first.window.view! }
  await expect(f.api.readConversationChanges({ ...pinned, checkpoint: first.window.checkpoint })).rejects.toThrow()
  expect(f.changes).not.toHaveBeenCalled()
  expect(replaced).not.toHaveBeenCalled()
  expect(f.open).toHaveBeenCalledTimes(1)
  expect(f.other).not.toHaveBeenCalled()
  // Retiring the original Host clears only its loans. A new opening in the
  // same document must not inherit a dead reader or the previous view.
  await Promise.all(Array.from(original.historyObservationDisposers!, close => close()))
  replaced.mockRejectedValue(new AgentMuxError('Unavailable', 'CONTROL_CONNECTION_FAILED'))
  const next = await f.api.readAgentConversation(f.ref)
  try {
    expect(next.window.id).not.toBe(first.window.id)
    expect(f.open).toHaveBeenCalledTimes(2)
    await expect(f.api.releaseConversationView(pinned)).rejects.toThrow()
    expect(f.release).not.toHaveBeenCalled()
  } finally { await f.api.releaseConversationView({ ...f.ref, view: next.window.view! }) }
})

it('returns a late original view once after a document leaves during the read', async () => {
  const f = await fixture()
  const connect = f.open.getMockImplementation()!
  const seen = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>()
  f.open.mockImplementation(async () => {
    const device = await connect(), call = device.call.bind(device)
    device.call = async (method, params, context) => {
      const result = await call(method, params, context)
      if (method === 'agent.conversation.inspect') { seen.resolve(); await resume.promise }
      return result
    }
    return device
  })
  const read = expect(f.api.readAgentConversation(f.ref)).rejects.toThrow()
  try {
    await seen.promise
    f.desktop.sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  } finally { resume.resolve() }
  await read
  await vi.waitFor(() => expect(f.release).toHaveBeenCalledTimes(1))
  expect(f.open).toHaveBeenCalledTimes(1)
  expect(f.other).not.toHaveBeenCalled()
})
