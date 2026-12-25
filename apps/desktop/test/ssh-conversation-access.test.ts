import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxError, connectAgentMuxRpc, mintObjectId } from '@agentmux/core'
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
  const readOriginal = b.core.readAgentConversation.bind(b.core)
  const original = vi.spyOn(b.core, 'readAgentConversation'), other = vi.spyOn(d.core, 'readAgentConversation')
  const changes = vi.spyOn(b.core, 'readConversationChanges'), release = vi.spyOn(b.core, 'releaseConversationView')
  const watch = vi.spyOn(b.core, 'observeConversation')
  return { b, d, desktop, ref, primary, configured, saved, open, connect, api, readOriginal, original, other, changes, watch, release }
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

it('rejects malformed IPC requests before selecting a Host or reading saved devices', async () => {
  const f = await fixture()
  const invalid = { ...f.ref, agentSessionId: '' }
  await expect(f.api.readAgentConversation(invalid)).rejects.toThrow()
  await expect(f.api.readAgentConversation({ ...f.ref, limit: -1 })).rejects.toThrow()
  await expect(f.api.observeConversation(invalid, () => {})).rejects.toThrow()
  await expect(f.desktop.ipc.invoke('conversation:changes', mintObjectId(), f.ref)).resolves.toMatchObject({ ok: false })
  await expect(f.api.releaseConversationView({ ...f.ref, view: '' })).rejects.toThrow()
  expect(f.configured).not.toHaveBeenCalled()
  expect(f.primary).not.toHaveBeenCalled()
  expect(f.saved).not.toHaveBeenCalled()
  expect(f.connect).not.toHaveBeenCalled()
})

async function connectedFixture() {
  const f = await fixture()
  const { hostId } = f.ref
  // The public desktop service has a healthy configured route to the same
  // original Session. Opening on this route issues ordinary Core positions.
  f.d.coreClients.mockImplementation(id => [{ hostId, client: f.b.core }].filter(entry => !id || id === entry.hostId))
  const identity = vi.fn(async () => ({ owner: f.b.owner }))
  const client = f.desktop.routes.get(hostId)!.client
  Object.assign(client, {
    forwardRpc: identity,
    runtimeOwnerIdentity: () => f.b.owner,
    remoteTransportObservation: () => ({ state: 'connected' })
  })
  return { ...f, client, identity }
}

it('keeps overlapping SSH and device windows of one document on their respective original readers', async () => {
  const f = await connectedFixture()
  const ssh = await f.api.readAgentConversation(f.ref)
  const previous = { ...f.ref, view: ssh.window.view! }
  expect(f.connect).toHaveBeenCalledTimes(1)
  expect(f.saved).not.toHaveBeenCalled()
  f.client.forwardRpc = f.primary
  const device = await f.api.readAgentConversation(f.ref)
  const current = { ...f.ref, view: device.window.view! }
  expect(device.window.id).not.toBe(ssh.window.id)
  expect(f.open).toHaveBeenCalledTimes(1)
  Object.assign(f.client, { forwardRpc: f.identity })
  f.connect.mockClear()
  const sshWatch = await f.api.observeConversation(previous, () => {})
  try {
    const replay = await f.api.readAgentConversation({ ...f.ref, cursor: ssh.window.replay })
    expect(replay.window.id).toBe(ssh.window.id)
    const update = await f.api.readConversationChanges({ ...previous, checkpoint: ssh.window.checkpoint })
    expect(update.window.id).toBe(ssh.window.id)
  } finally { sshWatch.dispose() }
  await expect(f.api.releaseConversationView(previous)).resolves.toMatchObject({ viewId: ssh.window.id, released: true })
  expect(f.connect).toHaveBeenCalledTimes(4)
  f.connect.mockClear()
  const replay = await f.api.readAgentConversation({ ...f.ref, cursor: device.window.replay })
  expect(replay.window.id).toBe(device.window.id)
  const update = await f.api.readConversationChanges({ ...current, checkpoint: device.window.checkpoint })
  expect(update.window.id).toBe(device.window.id)
  await expect(f.api.releaseConversationView(current)).resolves.toMatchObject({ viewId: device.window.id, released: true })
  expect(f.connect).not.toHaveBeenCalled()
  expect(f.release).toHaveBeenCalledTimes(2)
  expect(f.open).toHaveBeenCalledTimes(1)
  expect(f.identity).toHaveBeenCalledTimes(1)
  expect(f.primary).toHaveBeenCalledTimes(1)
  expect(f.other).not.toHaveBeenCalled()
})

it('shares one fresh identity check between the opening watch and page despite a stale connected observation', async () => {
  const f = await connectedFixture()
  f.client.forwardRpc = f.primary
  const [watch, page] = await Promise.all([f.api.observeConversation(f.ref, () => {}), f.api.readAgentConversation(f.ref)])
  try {
    expect(f.primary).toHaveBeenCalledTimes(1)
    expect(f.primary).toHaveBeenCalledWith('runtime.owner.identity', { expectedRuntimeId: f.b.owner.runtimeId }, expect.anything(), undefined)
    expect(f.connect).not.toHaveBeenCalled()
    expect(f.open).toHaveBeenCalledTimes(1)
    expect(f.original).toHaveBeenCalledTimes(1)
  } finally {
    watch.dispose()
    await f.api.releaseConversationView({ ...f.ref, view: page.window.view! })
  }
})

it('preserves the original conversation on a Host without the optional identity method', async () => {
  const f = await connectedFixture()
  f.identity.mockRejectedValue(new AgentMuxError('Unsupported', 'RPC_METHOD_NOT_FOUND'))
  const page = await f.api.readAgentConversation(f.ref)
  await f.api.releaseConversationView({ ...f.ref, view: page.window.view! })
  expect(f.identity).toHaveBeenCalledTimes(1)
  expect(f.saved).not.toHaveBeenCalled()
  expect(f.open).not.toHaveBeenCalled()
  expect(f.connect).toHaveBeenCalledTimes(2)
})

it('preserves a healthy configured service when the owner probe is interrupted and no paired route exists', async () => {
  const f = await connectedFixture()
  f.client.forwardRpc = f.primary
  f.saved.mockResolvedValue([])
  const page = await f.api.readAgentConversation(f.ref)
  await f.api.releaseConversationView({ ...f.ref, view: page.window.view! })
  expect(f.primary).toHaveBeenCalledTimes(1)
  expect(f.saved).toHaveBeenCalledTimes(1)
  expect(f.open).not.toHaveBeenCalled()
  expect(f.original).toHaveBeenCalledTimes(1)
})

it('never replays an opening after dispatch when its reply is lost', async () => {
  const f = await connectedFixture()
  let returned: string | undefined
  f.original.mockImplementationOnce(async (input, options) => {
    const page = await f.readOriginal(input, options)
    returned = page.window.view!
    throw new AgentMuxError('Reply lost after opening', 'CONTROL_UNAVAILABLE')
  })
  try {
    await expect(f.api.readAgentConversation(f.ref)).rejects.toThrow('Reply lost after opening')
    expect(returned).toBeTruthy()
    expect(f.original).toHaveBeenCalledTimes(1)
    expect(f.saved).not.toHaveBeenCalled()
    expect(f.open).not.toHaveBeenCalled()
  } finally {
    if (returned) await f.b.core.releaseConversationView({ ...f.ref, hostId: 'local', view: returned })
  }
})

it('returns an admitted device window from an intermediate view after further updates, exactly once', async () => {
  const f = await fixture()
  const first = await f.api.readAgentConversation(f.ref)
  const middle = await f.api.readConversationChanges({ ...f.ref, view: first.window.view!, checkpoint: first.window.checkpoint })
  const latest = await f.api.readConversationChanges({ ...f.ref, view: middle.window.view!, checkpoint: middle.window.checkpoint })
  expect(new Set([first.window.view, middle.window.view, latest.window.view]).size).toBe(3)
  expect(latest.window.id).toBe(first.window.id)
  await expect(f.api.releaseConversationView({ ...f.ref, view: middle.window.view! })).resolves.toMatchObject({ viewId: first.window.id, released: true })
  await expect(f.api.releaseConversationView({ ...f.ref, view: latest.window.view! })).rejects.toThrow()
  expect(f.release).toHaveBeenCalledTimes(1)
  expect(f.connect).not.toHaveBeenCalled()
  expect(f.open).toHaveBeenCalledTimes(1)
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
