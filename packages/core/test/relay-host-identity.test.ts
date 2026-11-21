import { expect, it, vi } from 'vitest'
import { createServer } from 'node:net'
import { networkInterfaces } from 'node:os'
import { exportPublicKey, generateKeyPair } from '@agentmux/relay/e2ee'
import { hashPublisherToken, startRelayGateway } from '@agentmux/relay/gateway'
import { CONNECTION_METADATA_PATH, parseConnectionLinkUrl, readPinnedConnectionOffer } from '@agentmux/relay/offer'
import { connectRelayHostedClient, openRelayHostedWorkface } from '../src/relay-hosted.js'
import { mobileLinkCandidates } from '../../../apps/host/src/mobile-link-candidates.js'
import { actualRelayOwner, carrierFact, held } from './helpers/relay-carrier-owner.js'

vi.mock('node:os', async importOriginal => {
  const original = await importOriginal<typeof import('node:os')>()
  return { ...original, networkInterfaces: vi.fn(original.networkInterfaces) }
})

it('the original encrypted hello confirms its Host before the Hosted bootstrap', async () => {
  const f = await actualRelayOwner(), client = await f.hosted()
  expect((await client.readAgentSessions()).map(session => session.agentSessionId)).toContain('caller')
  const hello = f.requests.filter(value => value.frame.method === 'device.hello')
  expect(hello).toHaveLength(1)
  const reply = f.replies.find(value => value.frame.id === hello[0]!.frame.id)?.frame.result
  expect(reply).toMatchObject({ hostId: f.authority.hostId })
  expect(f.requests.filter(value => ['runtime.events', 'runtime.bootstrap'].includes(value.frame.method ?? ''))).toHaveLength(1)
  expect(f.host.client.agentSession('caller').run).toEqual({ runId: 'run-caller' })
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  carrierFact({ kind: 'encrypted-original-host', hostId: f.authority.hostId, hello: 1, bootstrap: 1 })
})

it('a foreign encrypted hello Host refuses only that initialization and preserves the healthy peer', async () => {
  const f = await actualRelayOwner(), healthy = await f.hosted()
  await expect.poll(() => f.inFlight()).toBe(0)
  const bootstraps = f.requests.filter(value => ['runtime.events', 'runtime.bootstrap'].includes(value.frame.method ?? '')).length
  const devices = f.authority.devices().map(device => device.deviceId)
  f.reply(async (frame, connection, send) => {
    const request = f.requests.find(value => value.connection === connection && value.frame.id === frame.id)
    if (request?.frame.method === 'device.hello' && frame.result) {
      await send({ ...frame, result: { ...frame.result as object, hostId: 'foreign-encrypted-host' } })
    } else await send(frame)
  })
  const outcome = await f.hosted().then(() => ({ connected: true }), error => ({ error }))
  expect(outcome, 'encrypted hello must confirm the original Host before bootstrap').toMatchObject({ error: { code: 'CONTROL_PROTOCOL_ERROR' } })
  expect(f.requests.filter(value => ['runtime.events', 'runtime.bootstrap'].includes(value.frame.method ?? ''))).toHaveLength(bootstraps)
  f.reply(undefined)
  expect((await healthy.readAgentSessions()).map(session => session.agentSessionId)).toContain('caller')
  expect(f.authority.devices().map(device => device.deviceId)).toEqual(devices)
  expect(f.host.client.agentSession('caller').run).toEqual({ runId: 'run-caller' })
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  carrierFact({ kind: 'foreign-hello-refused', bootstrapsAdded: 0, originalRun: 'run-caller', healthyPeerReadable: true })
})

it('the raw RPC hello refuses a foreign Host and retains the original authenticated reader', async () => {
  const f = await actualRelayOwner()
  await expect(f.rpc.call('device.hello', { name: 'original raw reader' })).resolves.toMatchObject({ hostId: f.authority.hostId })
  const devices = f.authority.devices().map(device => device.deviceId)
  f.reply(async (frame, connection, send) => {
    const request = f.requests.find(value => value.connection === connection && value.frame.id === frame.id)
    if (request?.frame.method === 'device.hello' && frame.result) {
      await send({ ...frame, result: { ...frame.result as object, hostId: 'foreign-encrypted-host' } })
    } else await send(frame)
  })
  const outcome = await f.rpc.call('device.hello', { name: 'original raw reader' }).then(() => ({ accepted: true }), error => ({ error }))
  expect(outcome, 'raw encrypted hello must confirm its original endpoint Host').toMatchObject({ error: { code: 'CONTROL_PROTOCOL_ERROR' } })
  f.reply(undefined)
  await expect(f.rpc.call('agent.ls', {})).resolves.toMatchObject({ sessions: expect.arrayContaining([expect.objectContaining({ session: expect.objectContaining({ agentSessionId: 'caller' }) })]) })
  expect(f.authority.devices().map(device => device.deviceId)).toEqual(devices)
  expect(f.host.client.agentSession('caller').run).toEqual({ runId: 'run-caller' })
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  carrierFact({ kind: 'raw-foreign-hello-refused', originalRun: 'run-caller', originalReaderUsable: true })
})

it('initial workface admission passes a reachable carrier that refuses the workface read', async () => {
  const f = await actualRelayOwner()
  await f.rpc.call('device.hello', { name: 'original paired device' })
  const originalDevices = f.authority.devices().map(device => device.deviceId)
  const { owner } = await f.local.call('runtime.owner.identity', {})
  const { offer } = f.options
  const alternate = { endpoint: offer.relay.endpoint.replace('127.0.0.1:', '127.0.0.2:'), useTls: false }
  let refused = false
  f.reply(async (frame, connection, send) => {
    const request = f.requests.find(value => value.connection === connection && value.frame.id === frame.id)
    if (!refused && request?.frame.method === 'runtime.bootstrap') {
      refused = true
      await send({ jsonrpc: '2.0', id: frame.id,
        error: { code: -32000, message: 'Workface access was denied', data: { code: 'CONTROL_PERMISSION_DENIED' } } } as typeof frame)
    } else await send(frame)
  })
  const controller = new AbortController()
  const opened = await openRelayHostedWorkface({ ...f.options, offer: { ...offer, alternateRelays: [alternate] },
    expectedRuntimeId: owner.runtimeId, signal: controller.signal, createWebSocket: address => {
      const url = new URL(address)
      url.host = offer.relay.endpoint
      return new WebSocket(url)
    } })
  f.cleanup(async () => { await opened.client.dispose(); controller.abort() })

  expect(refused).toBe(true)
  expect(opened.relay).toEqual(alternate)
  expect((await opened.client.readAgentSessions()).map(session => session.agentSessionId)).toContain('caller')
  expect(f.requests.filter(request => request.frame.method === 'runtime.events')).toHaveLength(1)
  expect(f.requests.filter(request => request.frame.method === 'device.hello')).toHaveLength(1)
  expect(f.authority.devices().map(device => device.deviceId)).toEqual(originalDevices)
  expect(f.host.client.agentSession('caller').run).toEqual({ runId: 'run-caller' })
})

it.each(['mobile', 'workface'] as const)('the %s client skips the wrong Runtime and reconnects the original consumer without replaying input', async mode => {
  const interfaces = networkInterfaces(), local = mobileLinkCandidates(interfaces, null)[0]!
  const addresses = ['127.0.0.2', '127.0.0.3', '127.0.0.4']
  vi.mocked(networkInterfaces).mockReturnValue({
    [local.interface]: interfaces[local.interface]!.filter(value => value.address === local.address),
    testAlternates: addresses.map(address => ({
      address, family: 'IPv4', internal: false, netmask: '255.0.0.0', mac: '00:00:00:00:00:00', cidr: `${address}/8`
    }))
  })
  const f = await actualRelayOwner()
  const { offer } = f.options
  const port = new URL(`http://${offer.relay.endpoint}`).port
  const candidates = addresses.map(address => `${address}:${port}`)
  expect(offer.alternateRelays).toEqual(candidates.map(endpoint => ({ endpoint, useTls: false })))

  const primary = new Set<WebSocket>(), dialled: string[] = []
  let lost = false
  const controller = new AbortController()
  if (mode === 'workface') await f.rpc.call('device.hello', { name: 'private paired workface' })
  const options = { ...f.options, signal: controller.signal, sessions: 'summary' as const, createWebSocket: (address: string) => {
      const url = new URL(address), endpoint = url.host
      const isPrimary = endpoint === offer.relay.endpoint
      dialled.push(endpoint)
      // Exercise the real listener and encryption. A dropped interface refuses its upgrades.
      url.host = offer.relay.endpoint
      if (lost && (isPrimary || !candidates.includes(endpoint))) url.pathname = '/disabled-interface'
      const socket = new WebSocket(url)
      if (isPrimary) primary.add(socket)
      return socket
    } }
  const client = mode === 'workface'
    ? (await openRelayHostedWorkface(options)).client
    : await connectRelayHostedClient({ ...options, name: 'private mobile route', waitForReady: false })
  f.cleanup(async () => { await client.dispose(); controller.abort() })
  const originalOwner = await client.readRuntimeOwnerIdentity()
  expect((await client.readAgentSessions()).map(session => session.agentSessionId)).toContain('caller')
  await expect.poll(() => f.requests.some(request => request.frame.method === 'runtime.events')).toBe(true)
  const originalWatch = f.requests.find(request => request.frame.method === 'runtime.events')!
  const originalDevices = f.authority.devices().map(device => device.deviceId)
  expect([...new Set(dialled)]).toEqual([offer.relay.endpoint])

  const release = held(), input = f.rawInput.getMockImplementation()!
  f.cleanup(() => release.resolve())
  f.rawInput.mockImplementationOnce((id, data) => { const applied = input(id, data); return release.promise.then(() => applied) })
  const write = client.writeAgent({ agentSessionId: 'caller', expectedRun: { runId: 'run-caller' }, data: 'original', source: 'user' })
    .then(() => 'acknowledged', () => 'unconfirmed')
  await expect.poll(() => f.rawInput.mock.calls.length).toBe(1)

  let foreignConnection: number | undefined, deniedConnection: number | undefined
  f.reply(async (frame, connection, send) => {
    const request = f.requests.find(value => value.connection === connection && value.frame.id === frame.id)
    if (foreignConnection === undefined && request?.frame.method === 'runtime.owner.identity' &&
        request.frame.params?.expectedRuntimeId === originalOwner.runtimeId && frame.result) {
      foreignConnection = connection
      const { owner } = frame.result as { owner: typeof originalOwner }
      await send({ ...frame, result: { owner: { ...owner, runtimeId: 'foreign-runtime' } } })
    } else if (mode === 'workface' && deniedConnection === undefined && request?.frame.method === 'runtime.bootstrap' && frame.result) {
      deniedConnection = connection
      await send({ jsonrpc: '2.0', id: frame.id,
        error: { code: -32000, message: 'Workface access was denied', data: { code: 'CONTROL_PERMISSION_DENIED' } } } as typeof frame)
    } else await send(frame)
  })
  lost = true
  for (const socket of primary) socket.close(4001, 'Private primary route lost')
  expect(await write).toBe('unconfirmed')
  release.resolve()
  await expect.poll(() => f.requests.filter(request => request.frame.method === 'runtime.events').length, { timeout: 6000 }).toBeGreaterThan(1)
  const approved = mode === 'workface' ? candidates[2] : candidates[1]
  expect(dialled, 'the restored consumer must use the qualified candidate').toContain(approved)
  const restoredWatch = f.requests.filter(request => request.frame.method === 'runtime.events').at(-1)!
  expect(restoredWatch.frame.params?.consumerId).toBe(originalWatch.frame.params?.consumerId)
  expect(foreignConnection).toBeDefined()
  expect(f.requests.filter(request => request.connection === foreignConnection).map(request => request.frame.method)).toEqual(['runtime.owner.identity'])
  if (mode === 'workface') {
    expect(deniedConnection).toBeDefined()
    expect(f.requests.filter(request => request.connection === deniedConnection).map(request => request.frame.method)).toEqual(['runtime.owner.identity', 'runtime.bootstrap'])
  }
  expect(await client.readRuntimeOwnerIdentity()).toMatchObject({ runtimeId: originalOwner.runtimeId })
  expect((await client.readAgentSessions()).map(session => session.agentSessionId)).toContain('caller')
  expect(f.host.client.agentSession('caller').run).toEqual({ runId: 'run-caller' })
  expect(f.authority.devices().map(device => device.deviceId)).toEqual(originalDevices)
  expect(f.rawInput.mock.calls.map(call => call[1])).toEqual(['original'])
  expect(f.requests.filter(request => request.frame.method === 'device.hello')).toHaveLength(1)
  carrierFact({ kind: `original-${mode}-route-restored`, runtimeId: originalOwner.runtimeId,
    consumerId: restoredWatch.frame.params?.consumerId, originalRun: 'run-caller', unknownReplayCount: 0 })
})

const workfaceRefusal = { code: 'CONTROL_PERMISSION_DENIED', message: 'Workface event access was refused' }
type OpeningPhase = 'opening reply' | 'first event'
type OpeningFrame = { id?: unknown; method?: string; params?: Record<string, unknown>; result?: unknown }
function refuseWorkfaceReader(frame: OpeningFrame, phase: OpeningPhase) {
  return phase === 'first event'
    ? { ...frame, params: { ...frame.params, event: { type: 'error', error: workfaceRefusal } } }
    : { jsonrpc: '2.0', id: frame.id, error: { code: -32000, message: workfaceRefusal.message, data: { code: workfaceRefusal.code } } }
}
const refusesAt = (phase: OpeningPhase, frame: OpeningFrame, requestMethod?: string) =>
  phase === 'first event'
    ? frame.method === 'system.subscription.event' && frame.params?.method === 'runtime.events' && frame.params.sequence === 1
    : requestMethod === 'runtime.events' && Boolean(frame.result)

it.each(['opening reply', 'first event'] as const)('the workface opens on an approved carrier if the first refuses its original event reader (%s)', async phase => {
  const f = await actualRelayOwner()
  await f.rpc.call('device.hello', { name: 'paired workface observation' })
  const { owner } = await f.local.call('runtime.owner.identity', {})
  const { offer } = f.options
  const alternate = { endpoint: offer.relay.endpoint.replace('127.0.0.1:', '127.0.0.2:'), useTls: false }
  let denied = 0
  const allowRefusal = held()
  f.reply(async (frame, connection, send) => {
    const request = f.requests.find(value => value.connection === connection && value.frame.id === frame.id)
    if (!denied && refusesAt(phase, frame, request?.frame.method)) {
      denied++
      await allowRefusal.promise
      await send(refuseWorkfaceReader(frame, phase))
    } else await send(frame)
  })
  const controller = new AbortController()
  const opening = openRelayHostedWorkface({
    ...f.options, offer: { ...offer, alternateRelays: [alternate] }, expectedRuntimeId: owner.runtimeId,
    signal: controller.signal, createWebSocket: address => {
      const url = new URL(address)
      url.host = offer.relay.endpoint
      return new WebSocket(url)
    },
  })
  try { await expect.poll(() => denied).toBe(1) }
  finally { allowRefusal.resolve() }
  const opened = await opening
  f.cleanup(async () => { await opened.client.dispose(); controller.abort() })
  expect(denied).toBe(1)
  expect(opened.relay).toEqual(alternate)
  const watches = f.requests.filter(request => request.frame.method === 'runtime.events')
  expect(watches).toHaveLength(2)
  expect(watches[1]!.frame.params?.consumerId).toBe(watches[0]!.frame.params?.consumerId)
  expect((await opened.client.readAgentSessions()).map(session => session.agentSessionId)).toContain('caller')
  expect(f.host.client.agentSession('caller').run).toEqual({ runId: 'run-caller' })
  expect(f.requests.filter(request => request.frame.method === 'device.hello')).toHaveLength(1)
})

it.each(['opening reply', 'first event'] as const)('the workface reconnect skips a carrier that refuses its original event reader (%s)', async phase => {
  const f = await actualRelayOwner()
  await f.rpc.call('device.hello', { name: 'paired workface observation' })
  const { owner } = await f.local.call('runtime.owner.identity', {})
  const { offer } = f.options
  const alternateRelays = ['127.0.0.2:', '127.0.0.3:'].map(address => ({
    endpoint: offer.relay.endpoint.replace('127.0.0.1:', address), useTls: false,
  }))
  const [refusing, eligible] = alternateRelays
  const primary = new Set<WebSocket>(), dialled: string[] = []
  const controller = new AbortController()
  let lost = false, denied = 0
  const { client, readCurrentWorkface } = await openRelayHostedWorkface({ ...f.options, offer: { ...offer, alternateRelays },
    expectedRuntimeId: owner.runtimeId, signal: controller.signal, createWebSocket: address => {
      const url = new URL(address), route = url.host
      const isPrimary = route === offer.relay.endpoint
      dialled.push(route)
      url.host = offer.relay.endpoint
      if (lost && isPrimary) url.pathname = '/disabled-interface'
      const socket = new WebSocket(url)
      if (isPrimary) primary.add(socket)
      return socket
    } })
  f.cleanup(async () => { await client.dispose(); controller.abort() })
  const originalEvents = f.requests.find(request => request.frame.method === 'runtime.events')!
  const originalDevices = f.authority.devices().map(device => device.deviceId)
  const fence = { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }
  await expect(readCurrentWorkface(fence, controller.signal)).resolves.toEqual({ relay: offer.relay, runtimeId: owner.runtimeId })

  const allowRefusal = held()
  f.reply(async (frame, connection, send) => {
    const request = f.requests.find(value => value.connection === connection && value.frame.id === frame.id)
    if (refusesAt(phase, frame, request?.frame.method) && dialled.includes(refusing!.endpoint) && !dialled.includes(eligible!.endpoint)) {
      denied++
      await allowRefusal.promise
      await send(refuseWorkfaceReader(frame, phase))
    } else await send(frame)
  })
  lost = true
  for (const socket of primary) socket.close(4001, 'Private original carrier disconnected')

  try {
    await expect.poll(() => denied).toBeGreaterThan(0)
    expect(client.sessionObservation().state).toBe('unavailable')
    await expect(readCurrentWorkface(fence, controller.signal)).resolves.toBeNull()
  } finally { allowRefusal.resolve() }
  await expect.poll(() => dialled.includes(eligible!.endpoint), {
    timeout: 7000, message: 'A preflight success cannot keep a carrier whose actual workface reader was refused',
  }).toBe(true)
  await expect.poll(() => readCurrentWorkface(fence, controller.signal), { timeout: 7000 })
    .toEqual({ relay: eligible, runtimeId: owner.runtimeId })
  expect(f.requests.filter(request => request.frame.method === 'runtime.events').at(-1)!.frame.params?.consumerId).toBe(originalEvents.frame.params?.consumerId)
  expect((await client.readRuntimeOwnerIdentity()).runtimeId).toBe(owner.runtimeId)
  expect((await client.readAgentSessions()).map(session => session.agentSessionId)).toContain('caller')
  expect(f.host.client.agentSession('caller').run).toEqual({ runId: 'run-caller' })
  expect(f.authority.devices().map(device => device.deviceId)).toEqual(originalDevices)
})

it('a failed finite RPC cannot displace a workface reader awaiting its first state', async () => {
  const f = await actualRelayOwner()
  await f.rpc.call('device.hello', { name: 'paired workface observation' })
  const { owner } = await f.local.call('runtime.owner.identity', {})
  const { offer } = f.options
  const alternateRelays = ['127.0.0.2:', '127.0.0.3:'].map(address => ({
    endpoint: offer.relay.endpoint.replace('127.0.0.1:', address), useTls: false,
  }))
  const [backup, other] = alternateRelays
  const sockets = new Map<string, WebSocket[]>()
  const controller = new AbortController()
  const allowInitial = held()
  let lost = false, workfaceSocket: WebSocket | undefined
  const { client, readCurrentWorkface } = await openRelayHostedWorkface({ ...f.options, offer: { ...offer, alternateRelays },
    expectedRuntimeId: owner.runtimeId, signal: controller.signal, createWebSocket: address => {
      const url = new URL(address), route = url.host
      url.host = offer.relay.endpoint
      if (lost && route === offer.relay.endpoint) url.pathname = '/disabled-interface'
      const socket = new WebSocket(url)
      const readers = sockets.get(route) ?? []
      readers.push(socket)
      sockets.set(route, readers)
      return socket
    } })
  f.cleanup(async () => { await client.dispose(); controller.abort() })
  const fence = { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }
  f.reply(async (frame, connection, send) => {
    const request = f.requests.find(value => value.connection === connection && value.frame.id === frame.id)
    if (!workfaceSocket && frame.method === 'system.subscription.event' && frame.params?.method === 'runtime.events' && frame.params.sequence === 1) {
      workfaceSocket = sockets.get(backup!.endpoint)?.at(-1)
      await allowInitial.promise
    }
    if (request?.frame.method === 'runtime.bootstrap' && request.frame.params?.consumerId === 'separate-finite-reader') {
      for (const socket of sockets.get(backup!.endpoint) ?? []) {
        if (socket !== workfaceSocket) socket.close(4001, 'Independent finite reader disconnected')
      }
      return
    }
    await send(frame)
  })
  lost = true
  for (const socket of sockets.get(offer.relay.endpoint) ?? []) socket.close(4001, 'Original carrier disconnected')

  const read = (consumerId: string) => client.forwardRpc!('runtime.bootstrap', { consumerId, fence, agentSessionIds: [] }, { signal: controller.signal }, fence)
  try {
    await expect.poll(() => workfaceSocket?.readyState).toBe(WebSocket.OPEN)
    await expect(read('separate-finite-reader')).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
    await expect(read('next-finite-reader')).resolves.toMatchObject({ owner: { runtimeId: owner.runtimeId } })
    expect(sockets.has(other!.endpoint)).toBe(false)
  } finally { allowInitial.resolve() }
  await expect.poll(() => readCurrentWorkface(fence, controller.signal))
    .toEqual({ relay: backup, runtimeId: owner.runtimeId })
  expect(workfaceSocket?.readyState).toBe(WebSocket.OPEN)
  expect(f.requests.filter(request => request.frame.method === 'runtime.events')).toHaveLength(2)
  expect(f.host.client.agentSession('caller').run).toEqual({ runId: 'run-caller' })
})

it.each(['pin', 'saved single route', 'saved route with a foreign description', 'saved route with a legacy description'] as const)('the same mobile client reconnects from the direct listener to the configured gateway (%s)', async mode => {
  const reservation = createServer()
  await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve))
  const { port } = reservation.address() as { port: number }
  await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()))
  const relay = { endpoint: `127.0.0.1:${port}`, useTls: false }
  const keyPair = generateKeyPair(), token = 'original-test-gateway-publisher'
  const f = await actualRelayOwner({ outboundRelay: { relay, publisherToken: token, allowedClientKeys: [exportPublicKey(keyPair.publicKey)] } })
  const gateway = await startRelayGateway({ host: '127.0.0.1', port, publishers: [{ serverId: f.authority.hostId, tokenHash: hashPublisherToken(token) }] })
  f.cleanup(() => gateway.stop())
  await expect.poll(async () => (await f.local.call('device.link', { via: 'gateway' })).mobileAccess.state, { timeout: 10_000 }).toBe('connected')
  const link = await f.local.call('device.link', {})
  const input = parseConnectionLinkUrl(link.url)
  if (input?.kind !== 'pin') throw new Error('The original direct link requires its key pin')
  const described = await readPinnedConnectionOffer(link.url, input.pin)
  expect(described.alternateRelays).toContainEqual(relay)
  const legacy = await fetch(new URL(CONNECTION_METADATA_PATH, link.url))
  const saved = { v: 2 as const, serverId: described.serverId, relay: described.relay, daemonPublicKeyB64: described.daemonPublicKeyB64 }
  expect(await legacy.json()).toEqual(saved)
  const offer = mode === 'saved single route' ? saved : described
  const sockets = new Set<WebSocket>(), gatewaySockets = new Set<WebSocket>()
  let lost = false
  const releaseDescription = held(), readDescription = vi.fn(async (signal: AbortSignal) => {
    expect(f.requests.map(request => request.frame.method)).toEqual(expect.arrayContaining(['device.hello', 'runtime.owner.identity']))
    const value = await readPinnedConnectionOffer(link.url, input.pin, signal)
    await releaseDescription.promise
    if (mode === 'saved route with a foreign description') return { ...value, serverId: 'foreign-host', alternateRelays: [] }
    return mode === 'saved route with a legacy description' ? saved : value
  })
  f.cleanup(() => releaseDescription.resolve())
  const controller = new AbortController()
  const client = await connectRelayHostedClient({ offer, keyPair, name: 'private mobile gateway', signal: controller.signal,
    ...(mode === 'pin' ? {} : { readSameOriginDescription: readDescription }),
    sessions: 'summary', waitForReady: false, createWebSocket: address => {
      const url = new URL(address), throughGateway = url.host === relay.endpoint
      if (lost && !throughGateway) { url.host = offer.relay.endpoint; url.pathname = '/disabled-interface' }
      const socket = new WebSocket(url)
      const readers = throughGateway ? gatewaySockets : sockets
      readers.add(socket)
      return socket
    } })
  f.cleanup(async () => { await client.dispose(); controller.abort() })
  await expect.poll(() => f.requests.filter(request => request.frame.method === 'runtime.events').length).toBe(1)
  expect(gatewaySockets.size).toBe(0)
  const originalDevices = f.authority.devices().map(device => device.deviceId)
  const originalOwner = await client.readRuntimeOwnerIdentity()
  expect((await client.readAgentSessions()).map(session => session.agentSessionId)).toContain('caller')
  expect(readDescription).toHaveBeenCalledTimes(mode === 'pin' ? 0 : 1)
  lost = true
  for (const socket of sockets) socket.close(4001, 'Private direct listener disconnected')
  releaseDescription.resolve()
  await expect.poll(() => f.requests.filter(request => request.frame.method === 'runtime.events').length,
    { timeout: 5000, message: 'the original authorized gateway must still recover the same consumer' }).toBe(2)
  expect(gatewaySockets.size).toBeGreaterThan(0)
  const [original, restored] = f.requests.filter(request => request.frame.method === 'runtime.events')
  expect(restored!.frame.params?.consumerId).toBe(original!.frame.params?.consumerId)
  expect(await client.forwardRpc!('runtime.owner.identity', {})).toMatchObject({ owner: { runtimeId: originalOwner.runtimeId } })
  expect(f.authority.devices().map(device => device.deviceId)).toEqual(originalDevices)
  expect(f.host.client.agentSession('caller').run).toEqual({ runId: 'run-caller' })
  carrierFact({ kind: 'original-mobile-gateway-restored', hostId: f.authority.hostId, runtimeId: originalOwner.runtimeId,
    consumerId: restored!.frame.params?.consumerId, originalRun: 'run-caller' })
})
