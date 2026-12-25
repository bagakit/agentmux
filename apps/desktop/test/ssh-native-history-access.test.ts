// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxError, type AgentSessionHistoryObservationHandle } from '@agentmux/core'
import { connectionOfferUrl } from '@agentmux/relay/offer'
import { historyRelay } from '../../../packages/core/test/helpers/hosted-history-relay'
import { nativeHistoryFixture, jsonl } from '../../../packages/core/test/fixtures/native-history-session'
import { MeshSpaceConnections } from '../src/main/mesh-space-connections'
import { createRendererHistoryObservation } from '../src/renderer/src/lib/history-observation'
import { meshDeviceMapId } from '../src/shared/mesh-device-link'
import { bridge, owningBridge } from './helpers/first-execution-ipc-bridge'
import type { DesktopRuntimeClient } from '../src/main/desktop-host'

const cleanup: Array<() => unknown> = []
afterEach(async () => {
  try { for (const close of cleanup.splice(0).reverse()) await close() }
  finally { vi.unstubAllEnvs(); vi.restoreAllMocks(); bridge.invoke.mockClear() }
})

// One private gateway and approved device per test. The configured SSH
// failure is the transport leaf. All saved-link and history calls are real.
async function fixture() {
  const owner = await owningBridge()
  cleanup.push(owner.dispose)
  const f = await nativeHistoryFixture('claude', jsonl(['earlier', 'latest'].map(uuid => ({
    sessionId: 'native-main', uuid, type: 'user', message: { role: 'user', content: uuid }
  }))))
  cleanup.push(f.close)
  const relay = await historyRelay(f, cleanup)
  const { identity, offer, authority } = relay
  const hostId = 'original', { runtimeId } = identity
  const link = connectionOfferUrl((offer.relay.useTls ? 'https://' : 'http://') + offer.relay.endpoint + '/', offer)
  await owner.workbenchUserState.write(JSON.stringify({ version: 1, state: { meshDeviceLinks: {
    saved: [link], bindings: { [meshDeviceMapId(offer)]: { runtimeId } }
  } } }))
  const saved = vi.fn((id: string) => owner.workbenchUserState.savedDeviceRoutes(id))
  const open = vi.fn((selected: typeof offer) => {
    expect(selected).toEqual(offer)
    return relay.connect()
  })
  const mesh = new MeshSpaceConnections(async () => { throw Error('No group discovery') }, open)
  cleanup.push(() => mesh.dispose())
  const unavailable = async () => { throw new AgentMuxError('SSH unavailable', 'CONTROL_CONNECTION_FAILED') }
  const ssh = { runtimeOwnerIdentity: vi.fn(() => ({ ...identity, availability: 'unavailable' as string })),
    forwardRpc: vi.fn(unavailable), sessionHistorySources: vi.fn(unavailable), sessionHistoryPage: vi.fn(unavailable),
    sessionTimeline: vi.fn(unavailable), observeSessionHistory: vi.fn(unavailable),
    onEvent: () => () => {}, connect: vi.fn(async () => {}), connectRuntime: vi.fn(unavailable), dispose: async () => {} }
  const host = { id: hostId, client: ssh as unknown as DesktopRuntimeClient,
    config: { id: hostId, kind: 'ssh' as const, hostname: 'original.invalid', label: 'Original', runtimeId },
    executionHost: { kind: 'ssh', dispose: vi.fn() } as never }
  owner.runtime.commit({ hosts: [host], removedHostIds: ['local'], reservedHostIds: [], hostSignatures: new Map() })
  Object.assign(owner.runtime, { meshSpace: mesh, savedDeviceRoutes: saved })
  return { ...f, host, owner, identity, saved, open, ssh, api: bridge.api!.sessions, authority,
    ref: { hostId, agentSessionId: f.session.agentSessionId }, observe: createRendererHistoryObservation(bridge.api!.sessions.observeHistory) }
}

it('reads retired metadata by Host or Runtime, the original timeline and the next native page over a bound device', async () => {
  const f = await fixture()
  const { ref, api } = f
  const stop = { kind: 'stop' as const, reservationId: 'private-stop', ownerId: 'original-owner', ownerPid: process.pid,
    agentSessionId: ref.agentSessionId, expectedRun: f.session.run, operationId: 'retire-test', expiresAt: Date.now() + 60_000,
    stopOperation: { daemonInstance: 'test-native', operationKey: 'retire-test', runId: f.session.run.runId } }
  await f.store.reserveLifecycle(stop)
  await f.store.commitLifecycle(stop, null)
  const descriptor = { ...ref, state: 'retired', history: { nativeHandle: f.session.nativeHandle } }
  await expect(api.historySources()).resolves.toMatchObject([descriptor])
  await expect(api.historySources({ observation: true, hostId: ref.hostId, page: true })).resolves.toMatchObject({ sources: [descriptor], warnings: [] })
  await expect(api.historySource(ref)).resolves.toMatchObject({ source: descriptor, issue: null })
  await expect(api.historySource({ runtimeId: f.identity.runtimeId, agentSessionId: ref.agentSessionId })).resolves.toMatchObject({ source: descriptor, issue: null })
  await expect(api.timeline(ref)).resolves.toMatchObject({ agentSessionId: ref.agentSessionId, sourceHostId: 'local', routeHostId: ref.hostId })
  const page = vi.spyOn(f.client, 'sessionHistoryPage')
  const untrusted = { commandOverride: 'other-executor', args: ['untrusted'], env: { LOCAL_SECRET: 'never-forward' } }
  const head = await api.historyPage(ref, { ...untrusted, limit: 1 })
  expect(head.items.map(item => item.id)).toEqual(['latest'])
  expect(head.nextCursor).toBeTruthy()
  const previous = await api.historyPage(ref, { limit: 1, cursor: head.nextCursor! })
  expect(previous.items.map(item => item.id)).toEqual(['earlier'])
  expect(previous.source).toEqual(head.source)
  expect(page.mock.calls).toEqual([[ref.agentSessionId, { limit: 1, signal: expect.any(AbortSignal) }],
    [ref.agentSessionId, { limit: 1, cursor: head.nextCursor, signal: expect.any(AbortSignal) }]])
  expect(f.ssh.sessionHistoryPage).not.toHaveBeenCalled()
  expect(f.ssh.connectRuntime).not.toHaveBeenCalled()
  for (const control of f.controls) expect(control).not.toHaveBeenCalled()
})

it('borrows one saved-device carrier through the original watch and its independent page, then returns it on cancellation', async () => {
  const f = await fixture()
  const watch = vi.spyOn(f.client, 'observeSessionHistory')
  const controller = new AbortController(), receive = vi.fn()
  const handle = await f.observe(f.ref, receive, { signal: controller.signal })
  expect(handle.source).toEqual({ providerId: 'claude', nativeSessionId: 'native-main' })
  const original: AgentSessionHistoryObservationHandle = await watch.mock.results[0]!.value
  const disposed = vi.spyOn(original, 'dispose')
  const notice = { kind: 'invalidated' as const, source: handle.source, agentSessionId: f.ref.agentSessionId }
  watch.mock.calls[0]![1](notice)
  await vi.waitFor(() => expect(receive).toHaveBeenCalledWith(notice))
  await expect(f.api.historyPage(f.ref, { limit: 1 })).resolves.toMatchObject({ source: handle.source })
  expect(f.open).toHaveBeenCalledTimes(1)
  controller.abort()
  handle.dispose()
  await vi.waitFor(() => expect(disposed).toHaveBeenCalledTimes(1))
  expect(f.ssh.observeSessionHistory).not.toHaveBeenCalled()
  expect(f.ssh.connectRuntime).not.toHaveBeenCalled()
})

it('does not replay an explicit native refresh or retry an unknown page after the original Core receives it', async () => {
  const f = await fixture()
  const page = vi.spyOn(f.client, 'sessionHistoryPage').mockRejectedValue(new AgentMuxError('Reply lost', 'CONTROL_UNAVAILABLE'))
  await expect(f.api.historyPage(f.ref, { limit: 1, refreshNativeSource: true })).rejects.toThrow('Reply lost')
  expect(page).toHaveBeenCalledExactlyOnceWith(f.ref.agentSessionId,
    { limit: 1, refreshNativeSource: true, signal: expect.any(AbortSignal) })
  expect(f.ssh.sessionHistoryPage).not.toHaveBeenCalled()
  expect(f.open).toHaveBeenCalledTimes(1)
})

it('keeps a healthy SSH reader and does not retry an ambiguous native receipt or a permission refusal', async () => {
  const f = await fixture()
  const original = vi.fn(f.client.sessionHistoryPage.bind(f.client))
  const metadata = vi.fn(f.client.sessionHistorySources.bind(f.client))
  const identity = vi.fn(async () => ({ owner: f.identity }))
  Object.assign(f.ssh, { forwardRpc: identity, sessionHistoryPage: original, sessionHistorySources: metadata,
    runtimeOwnerIdentity: () => f.identity })
  await expect(f.api.historySource(f.ref)).resolves.toMatchObject({ source: f.ref, issue: null })
  await expect(f.api.historyPage(f.ref, { limit: 1 })).resolves.toMatchObject({ agentSessionId: f.ref.agentSessionId })
  original.mockRejectedValueOnce(new AgentMuxError('Reply unknown', 'CONTROL_UNAVAILABLE'))
  await expect(f.api.historyPage(f.ref, { refreshNativeSource: true })).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  const refused = new AgentMuxError('This identity cannot read history', 'CONTROL_PERMISSION_DENIED')
  identity.mockRejectedValueOnce(refused)
  metadata.mockRejectedValueOnce(refused)
  await expect(f.api.historyPage(f.ref)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  await expect(f.api.historySource(f.ref)).resolves.toMatchObject({ source: null, issue: { code: 'CONTROL_PERMISSION_DENIED' } })
  expect(original).toHaveBeenCalledTimes(2)
  expect(f.saved).not.toHaveBeenCalled()
  expect(f.open).not.toHaveBeenCalled()
})

async function unrelated(f: Awaited<ReturnType<typeof fixture>>, count: number) {
  for (let n = 0; n < count; n++) {
    const id = 'zz-' + String(n).padStart(2, '0')
    await f.store.compareAndSwap(null, { ...f.session, agentSessionId: id, run: { runId: 'run-' + id },
      hookBindingId: 'hook-' + id, nativeHandle: { ...f.session.nativeHandle!, sessionId: 'native-' + id } })
  }
}

it.each([1, 16])('uses only the requested metadata identity with %i unrelated records', async count => {
  const f = await fixture()
  await unrelated(f, count)
  const point = vi.spyOn(f.store, 'readHistorySource')
  const scans = [vi.spyOn(f.store, 'loadMetadata'), vi.spyOn(f.store, 'loadRetiredAgentSessions'),
    vi.spyOn(f.store, 'loadReopenCorrelations'), vi.spyOn(f.store, 'readHistorySourcesPage')]
  await expect(f.api.historySource({ ...f.ref, checkOriginalSession: true })).resolves.toMatchObject({ source: f.ref, issue: null })
  expect(point.mock.calls.map(([id]) => id)).toEqual([f.ref.agentSessionId, f.ref.agentSessionId])
  for (const scan of scans) expect(scan).not.toHaveBeenCalled()
  expect(f.open).toHaveBeenCalledTimes(1)
})

it('resumes a bounded Host catalogue after its last visible ID without expanding a full inventory', async () => {
  const f = await fixture()
  await unrelated(f, 64)
  const pages = vi.spyOn(f.store, 'readHistorySourcesPage'), scan = vi.spyOn(f.store, 'loadMetadata')
  const query = { observation: true, page: true, hostId: f.ref.hostId } as const
  const first = await f.api.historySources(query)
  expect(first.sources).toHaveLength(64)
  expect(first.next).toEqual([{ hostId: f.ref.hostId, agentSessionId: 'zz-62' }])
  const last = await f.api.historySources({ ...query, afterAgentSessionId: first.next![0]!.agentSessionId })
  expect(last.sources.map(item => item.agentSessionId)).toEqual(['zz-63'])
  expect(last.next).toBeUndefined()
  expect(pages.mock.calls.map(([after, limit]) => [after, limit])).toEqual([['', 65], ['zz-62', 65]])
  expect(scan).not.toHaveBeenCalled()
})

it.each(['watch', 'page'])('cancels pending device discovery when the original %s reader leaves', async kind => {
  const f = await fixture()
  const directory = Promise.withResolvers<Awaited<ReturnType<typeof f.saved>>>()
  f.saved.mockReturnValueOnce(directory.promise)
  const controller = new AbortController()
  const reading = kind === 'watch'
    ? f.observe(f.ref, () => {}, { signal: controller.signal }) : f.api.historyPage(f.ref, { refreshNativeSource: true })
  const rejected = expect(reading).rejects.toThrow()
  try {
    await vi.waitFor(() => expect(f.saved).toHaveBeenCalled())
    if (kind === 'watch') controller.abort()
    else f.owner.sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    await rejected
  } finally { directory.resolve(await f.saved(f.identity.runtimeId)) }
  expect(f.open).not.toHaveBeenCalled()
  expect(f.ssh.sessionHistoryPage).not.toHaveBeenCalled()
  expect(f.ssh.observeSessionHistory).not.toHaveBeenCalled()
})

it('ends the pending timeline when its Host retires while an independent watch keeps the same device connected', async () => {
  const f = await fixture()
  const alias = { ...f.host, id: 'alias', config: { ...f.host.config, id: 'alias' },
    client: { ...f.host.client } as DesktopRuntimeClient, executionHost: { kind: 'ssh', dispose: vi.fn() } as never }
  f.owner.runtime.commit({ hosts: [alias], removedHostIds: [], reservedHostIds: [], hostSignatures: new Map() })
  await expect(f.api.historySource({ runtimeId: f.identity.runtimeId, agentSessionId: f.ref.agentSessionId }))
    .resolves.toMatchObject({ source: null, issue: { code: 'AMBIGUOUS_AGENT_SESSION' } })
  expect(f.saved).not.toHaveBeenCalled()
  const other = { ...f.ref, hostId: alias.id }
  const receive = vi.fn(), watch = await f.observe(other, receive)
  const page = await f.client.sessionTimeline(f.ref.agentSessionId)
  const hold = Promise.withResolvers<typeof page>()
  const timeline = vi.spyOn(f.client, 'sessionTimeline').mockReturnValueOnce(hold.promise)
  const failed = vi.fn()
  const pending = f.api.timeline(f.ref).catch(failed)
  try {
    await vi.waitFor(() => expect(timeline).toHaveBeenCalledTimes(1))
    f.owner.runtime.commit({ hosts: [], removedHostIds: [f.ref.hostId], reservedHostIds: [], hostSignatures: new Map() })
    await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1))
    await expect(f.api.historyPage(other, { limit: 1 })).resolves.toMatchObject({ source: watch.source })
    expect(f.open).toHaveBeenCalledTimes(1)
    expect(receive).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'unavailable' }))
  } finally { hold.resolve(page); await pending; watch.dispose() }
})

it('reports device revocation to the owning window and refuses the next native page before Provider access', async () => {
  const f = await fixture()
  const receive = vi.fn(), watch = await f.observe(f.ref, receive)
  const page = vi.spyOn(f.client, 'sessionHistoryPage')
  try {
    await f.authority.revoke(f.authority.devices()[0]!.deviceId)
    await vi.waitFor(() => expect(receive).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      kind: 'unavailable', source: watch.source, agentSessionId: f.ref.agentSessionId
    })), { timeout: 5_000 })
    await expect(f.api.historyPage(f.ref, { limit: 1 })).rejects.toThrow()
    expect(page).not.toHaveBeenCalled()
    expect(f.ssh.sessionHistoryPage).not.toHaveBeenCalled()
  } finally { watch.dispose() }
})
