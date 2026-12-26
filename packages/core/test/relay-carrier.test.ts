import { expect, it, vi } from 'vitest'
import { createServer } from 'node:net'
import { readFile } from 'node:fs/promises'
import { FileUploadOwner } from '../../../apps/host/src/file-upload-owner.js'
import { fileUploadRevision } from '../src/public-rpc-files.js'
import { rpcEncode } from '../src/public-rpc-frame.js'
import { exportPublicKey, generateKeyPair } from '@agentmux/relay/e2ee'
import { hashPublisherToken, startRelayGateway } from '@agentmux/relay/gateway'
import * as relayLeaf from '../src/public-rpc-relay.js'
import { HostedRelayRpcPort, openRelayHostedWorkface } from '../src/relay-hosted.js'
import { createMobileTerminalControl } from '../../../apps/mobile/src/terminal/control.js'
import { actualRelayOwner, carrierFact, held } from './helpers/relay-carrier-owner.js'

const settle = <T>(promise: Promise<T>) => promise.then(value => ({ value }), error => ({ error }))

it('sends one authenticated binary upload and keeps its inspection request textual', async () => {
  const f = await actualRelayOwner()
  const wire: { binary: boolean; bytes: number }[] = []
  const client = await f.hosted(url => {
    const socket = new WebSocket(url)
    const send = socket.send.bind(socket)
    socket.send = data => {
      wire.push({ binary: typeof data !== 'string', bytes: typeof data === 'string' ? Buffer.byteLength(data) : (data as ArrayBuffer).byteLength })
      send(data)
    }
    return socket
  })
  const store = vi.spyOn(FileUploadOwner.prototype, 'upload')
  const body = Buffer.alloc(512 * 1024, 0xbf)
  const identity = { hostId: 'local', agentSessionId: 'caller', expectedRun: { runId: 'run-caller' }, operationId: 'binary-upload',
    name: '附件.bin', mimeType: 'application/octet-stream', byteLength: body.length, revision: fileUploadRevision(body) }
  const params = { ...identity, dataBase64: body.toString('base64') }
  wire.length = 0
  const result = await client.forwardRpc!('file.upload', params)
  expect(result.status).toBe('uploaded')
  if (result.status !== 'uploaded') throw Error('Expected an original upload receipt')
  expect((await readFile(result.path)).equals(body)).toBe(true)
  const requests = f.requests.filter(row => row.frame.method === 'file.upload')
  expect(requests).toHaveLength(1)
  const { runtimeId, ownerInstanceId } = (await f.local.call('runtime.owner.identity', {})).owner
  expect(requests[0]!.frame.params).toEqual({ ...params, runtimeFence: { runtimeId, ownerInstanceId } })
  expect(store).toHaveBeenCalledTimes(1)
  expect(wire.filter(frame => frame.binary)).toEqual([{ binary: true, bytes: Buffer.byteLength(rpcEncode(requests[0]!.frame)) + 40 }])
  wire.length = 0
  expect((await client.forwardRpc!('file.upload.inspect', identity)).status).toBe('uploaded')
  expect(wire).toHaveLength(1)
  expect(wire[0]!.binary).toBe(false)
  await expect(client.forwardRpc!('file.upload', { ...params, expectedRun: { runId: 'another-run' } }))
    .rejects.toMatchObject({ code: 'FILE_UPLOAD_TARGET_MISMATCH' })
  expect(store).toHaveBeenCalledTimes(1)
})

it('rejects a late workface admission from the previous carrier generation', async () => {
  const reservation = createServer()
  await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve))
  const { port } = reservation.address() as { port: number }
  await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()))
  const backup = { endpoint: '127.0.0.1:' + port, useTls: false }
  const keyPair = generateKeyPair(), publisherToken = 'private-workface-generation'
  const f = await actualRelayOwner({ outboundRelay: { relay: backup, publisherToken,
    allowedClientKeys: [exportPublicKey(keyPair.publicKey)] } })
  const gateway = await startRelayGateway({ host: '127.0.0.1', port,
    publishers: [{ serverId: f.authority.hostId, tokenHash: hashPublisherToken(publisherToken) }] })
  f.cleanup(() => gateway.stop())
  await expect.poll(async () => (await f.local.call('device.link', { via: 'gateway' })).mobileAccess.state, { timeout: 10_000 }).toBe('connected')
  const { owner } = await f.local.call('runtime.owner.identity', {})
  const fence = { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }
  const { offer } = f.options
  const controller = new AbortController()
  const primarySockets: WebSocket[] = []
  let primaryUnavailable = false
  const workface = await openRelayHostedWorkface({ offer: { ...offer, alternateRelays: [backup] }, keyPair,
    expectedRuntimeId: owner.runtimeId, signal: controller.signal,
    createWebSocket(url) {
      if (new URL(url).host !== offer.relay.endpoint) return new WebSocket(url)
      if (primaryUnavailable) throw new Error('The original carrier cannot open another reader')
      const socket = new WebSocket(url)
      primarySockets.push(socket)
      return socket
    },
  })
  f.cleanup(async () => { controller.abort(); await workface.client.dispose() })
  const originalReader = primarySockets.at(-1)!
  expect(workface.relay).toEqual(offer.relay)
  expect(await workface.readCurrentWorkface(fence, controller.signal)).toEqual({ relay: offer.relay, runtimeId: owner.runtimeId })

  const release = held(), response = held()
  f.cleanup(() => release.resolve())
  let delayed = false
  f.reply(async (frame, connection, send) => {
    if (!delayed && frame.result && f.requests.some(request => request.connection === connection &&
        request.frame.id === frame.id && request.frame.method === 'runtime.bootstrap')) {
      delayed = true
      response.resolve()
      await release.promise
    }
    await send(frame)
  })
  const oldRead = settle(workface.readCurrentWorkface(fence, controller.signal))
  await response.promise
  primaryUnavailable = true
  originalReader.close(4001, 'Original workface stream disconnected')
  await expect.poll(() => workface.readCurrentWorkface(fence, controller.signal), { timeout: 7_000 })
    .toEqual({ relay: backup, runtimeId: owner.runtimeId })
  release.resolve()
  expect(await oldRead, 'a result from the prior workface generation cannot qualify a window').toEqual({ value: null })
  expect((await workface.client.readAgentSessions()).map(session => session.agentSessionId)).toContain('caller')
  expect(f.host.client.agentSession('caller').run).toEqual({ runId: 'run-caller' })
  carrierFact({ kind: 'late-workface-admission', previousReplyDiscarded: true, newCarrierConfirmed: true,
    runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId, originalRun: 'run-caller' })
})

it('actual Host reuses sequential finite Hosted and public RPC calls with separate client identity', async () => {
  const f = await actualRelayOwner()
  await f.rpc.call('device.hello', { name: 'private public consumer' })
  const first = f.connections()
  await f.rpc.call('agent.ls', {})
  await f.rpc.call('agent.ls', {})
  expect(f.connections()).toBe(first)
  const client = await f.hosted()
  await expect.poll(() => f.replies.some(value => f.requests.some(request => request.frame.id === value.frame.id
    && (request.frame.params?.invocation as { method?: string })?.method === 'runtimeProjection'))).toBe(true)
  const before = f.connections()
  await client.writeAgent({ agentSessionId: 'caller', expectedRun: { runId: 'run-caller' }, data: 'a', source: 'user' })
  await client.writeAgent({ agentSessionId: 'caller', expectedRun: { runId: 'run-caller' }, data: 'b', source: 'user' })
  expect(f.connections()).toBe(before)
  expect(f.rawInput.mock.calls.map(call => call[1])).toEqual(['a', 'b'])
  const writes = f.requests.filter(value => value.frame.method === 'runtime.invoke')
  expect(writes.length).toBeGreaterThanOrEqual(2)
  expect(new Set(writes.map(value => value.connection)).size).toBe(1)
  expect(f.host.client.agentSession('caller').run).toEqual({ runId: 'run-caller' })
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  carrierFact({ kind: 'actual-host-sequential', publicConnections: first, hostedConnections: before - first,
    writeConnections: [...new Set(writes.map(value => value.connection))], hostId: f.authority.hostId,
    run: client.agentSession('caller').run, nativeWrites: f.rawInput.mock.calls.length })
})

it('actual Host streams keep their own notification reader while finite calls retain one idle carrier', async () => {
  const f = await actualRelayOwner()
  const observe = (f.inner.kernel.observeOutput as ReturnType<typeof vi.fn>).getMockImplementation()!
  ;(f.inner.kernel.observeOutput as ReturnType<typeof vi.fn>).mockImplementation(async (...args) => ({ ...await observe(...args), replay: [{ type: 'data', runId: 'run-caller', startByte: 0, endByte: 3, data: 'abc', dataBytes: Uint8Array.of(97, 98, 99) }] }))
  await f.rpc.call('device.hello', { name: 'private stream consumer' })
  const events: unknown[] = []
  const stream = await f.rpc.subscribe('agent.output', { agentSessionId: 'caller', follow: true }, {
    onInitial: initial => expect(initial.run.runId).toBe('run-caller'), onEvent: event => events.push(event)
  })
  const streamRequest = f.requests.find(value => value.frame.method === 'agent.output')!
  expect(streamRequest.connection).not.toBe(f.requests.find(value => value.frame.method === 'device.hello')!.connection)
  await f.rpc.call('agent.ls', {})
  expect(f.requests.at(-1)!.connection).not.toBe(streamRequest.connection)
  expect(f.activeSockets()).toHaveLength(2)
  for (const observer of f.observers) observer({ type: 'data', runId: 'run-caller', startByte: 3, endByte: 4, data: 'x', dataBytes: Uint8Array.of(120) })
  await expect.poll(() => events.some(event => (event as { data?: { endByte?: number } }).data?.endByte === 4)).toBe(true)
  expect(events).toContainEqual(expect.objectContaining({ type: 'output', data: expect.objectContaining({ runId: 'run-caller', startByte: 3, endByte: 4 }) }))
  await stream.dispose()
  await vi.waitFor(() => expect(f.activeSockets()).toHaveLength(1))
  await expect.poll(() => f.observers.size).toBe(0)
  await f.rpc.call('agent.ls', {})
  expect(f.activeSockets()).toHaveLength(1)
  await f.rpc.dispose()
  await vi.waitFor(() => expect(f.activeSockets()).toHaveLength(0))
  carrierFact({ kind: 'actual-stream-independent', notification: events, idleFinite: 1, afterDispose: 0 })
})

it('held native ACK does not hold another finite call and concurrent completion retains at most one idle', async () => {
  const f = await actualRelayOwner(), client = await f.hosted(), ack = held()
  f.cleanup(() => ack.resolve())
  await expect.poll(() => f.requests.some(value => (value.frame.params?.invocation as { method?: string })?.method === 'runtimeProjection')
    && f.inFlight() === 0).toBe(true)
  const raw = f.rawInput.getMockImplementation()!
  f.rawInput.mockImplementation((id, data) => {
    const applied = raw(id, data)
    return ack.promise.then(() => applied)
  })
  const writing = settle(client.writeAgent({ agentSessionId: 'caller', expectedRun: { runId: 'run-caller' }, data: 'held', source: 'user' }))
  await expect.poll(() => f.rawInput.mock.calls.length).toBe(1)
  let read: Awaited<ReturnType<typeof client.readAgentSessions>> | undefined
  const reading = settle(client.readAgentSessions().then(value => { read = value; return value }))
  await vi.waitFor(() => expect(read?.map(session => session.agentSessionId)).toEqual(['caller']))
  await reading
  expect(f.activeSockets()).toHaveLength(3) // original event stream, exclusive pending write, one idle finite read
  ack.resolve()
  expect(await writing).toHaveProperty('value')
  await vi.waitFor(() => expect(f.activeSockets()).toHaveLength(2))
  const handshakes = f.handshakes()
  await client.readAgentSessions()
  expect(f.handshakes()).toBe(handshakes)
  await client.dispose()
  await vi.waitFor(() => expect(f.activeSockets()).toHaveLength(0))
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  carrierFact({ kind: 'held-native-ack', independentReadCompletedBeforeAck: true, settledClientSockets: 2,
    continuingStreams: 1, idleFinite: 1, afterHostedDispose: 0 })
})

it('pending cancellation reaches the original Host input authority without cancelling peer or later intent', async () => {
  const f = await actualRelayOwner(), capacity = held(), entered = held<AbortSignal>()
  f.cleanup(() => capacity.resolve())
  const { owner } = await f.rpc.call('runtime.owner.identity', {})
  const fence = { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }
  const controller = new AbortController(), writable = f.waitWritable.getMockImplementation()!
  f.waitWritable.mockImplementationOnce(async (_bytes, signal) => {
    entered.resolve(signal!)
    await capacity.promise
    signal?.throwIfAborted()
  })
  const write = (data: string, signal?: AbortSignal) => f.rpc.call('runtime.invoke', { consumerId: 'exact-cancel', fence,
    invocation: { method: 'writeAgent', args: [{ agentSessionId: 'caller', expectedRun: { runId: 'run-caller' }, data, source: 'user' }] }
  }, { ...(signal ? { signal } : {}) })
  const pending = settle(write('cancelled-original', controller.signal))
  const originalSignal = await entered.promise
  const peerAck = held()
  f.cleanup(() => peerAck.resolve())
  f.reply(async (frame, _connection, send) => { await peerAck.promise; await send(frame) })
  const peer = settle(f.rpc.call('agent.ls', {}))
  await expect.poll(() => f.replies.some(value => f.requests.some(request => request.frame.id === value.frame.id && request.frame.method === 'agent.ls'))).toBe(true)
  controller.abort()
  expect(await pending).toMatchObject({ error: { code: 'CONTROL_CANCELLED' } })
  await expect.poll(() => originalSignal.aborted).toBe(true)
  await vi.waitFor(() => expect(f.activeSockets()).toHaveLength(1))
  peerAck.resolve()
  expect(await peer).toHaveProperty('value')
  f.reply(undefined)
  capacity.resolve()
  await expect.poll(() => f.inFlight()).toBe(0)
  expect(f.rawInput).not.toHaveBeenCalled()
  f.waitWritable.mockImplementation(writable)
  await write('new-explicit-intent')
  expect(f.rawInput.mock.calls.map(call => call[1])).toEqual(['new-explicit-intent'])
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  carrierFact({ kind: 'accurate-pending-cancel', hostSignalAborted: originalSignal.aborted, replayedBytes: 0,
    laterNativeBytes: f.rawInput.mock.calls.map(call => call[1]), originalFence: fence })
})

it('strict finite reply and actual reader release are both required before a carrier becomes idle', async () => {
  const f = await actualRelayOwner(), relay = relayLeaf.createAgentMuxRpcRelayClient(f.options)
  f.cleanup(() => relay.dispose())
  const firstReply = held(), secondReply = held()
  const first = await relay.open({ jsonrpc: '2.0', id: 'held-reader', method: 'agent.ls', params: {} }, () => firstReply.resolve(), error => { if (error) throw error }, new AbortController().signal, false)
  await firstReply.promise
  const second = await relay.open({ jsonrpc: '2.0', id: 'second-reader', method: 'agent.ls', params: {} }, () => secondReply.resolve(), error => { if (error) throw error }, new AbortController().signal, false)
  await secondReply.promise
  const requests = f.requests.filter(value => value.frame.id === 'held-reader' || value.frame.id === 'second-reader')
  expect(requests).toHaveLength(2)
  expect(requests[0]!.connection).not.toBe(requests[1]!.connection)
  await second.dispose()
  await first.dispose()
  await vi.waitFor(() => expect(f.activeSockets()).toHaveLength(1))
  relay.dispose()
  await vi.waitFor(() => expect(f.activeSockets()).toHaveLength(0))
  carrierFact({ kind: 'strict-reader-release', requests, settledIdle: 1, disposed: 0 })
})

it.each(['foreign-id', 'partial-envelope'])('rejects %s from the original Host before finite reuse', async kind => {
  const f = await actualRelayOwner(), relay = relayLeaf.createAgentMuxRpcRelayClient(f.options)
  f.cleanup(() => relay.dispose())
  let first = true
  f.reply(async (frame, _connection, send) => {
    if (!first) { await send(frame); return }
    first = false
    await send(kind === 'foreign-id' ? { ...frame, id: 'someone-else' } : { jsonrpc: '2.0', id: frame.id })
  })
  const ended = held<Error | undefined>(), frames: unknown[] = []
  const reader = await relay.open({ jsonrpc: '2.0', id: 'exact-original-id', method: 'agent.ls', params: {} }, frame => frames.push(frame), error => ended.resolve(error), new AbortController().signal, false)
  await expect.poll(() => frames.length || f.activeSockets().length === 0).toBeTruthy()
  expect(frames).toHaveLength(0)
  expect(await ended.promise).toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
  await reader.dispose()
  const connections = f.connections(), received = held()
  const next = await relay.open({ jsonrpc: '2.0', id: 'new-original-id', method: 'agent.ls', params: {} }, () => received.resolve(), () => {}, new AbortController().signal, false)
  await received.promise
  expect(f.connections()).toBe(connections + 1)
  await next.dispose()
  carrierFact({ kind: 'strict-reply', injected: kind, invalidDelivered: frames.length, freshConnections: 1 })
})

it.each(['idle-unobserved', 'active-applied'])('lost %s keeps original Mobile intent unknown without replay and leaves peer healthy', async mode => {
  const f = await actualRelayOwner(), own: WebSocket[] = [], delayedClose: Array<() => void> = []
  const createWebSocket = (url: string) => {
    const socket = new WebSocket(url)
    own.push(socket)
    if (mode === 'idle-unobserved' && own.length === 1) {
      const listen = socket.addEventListener.bind(socket)
      socket.addEventListener = ((type: string, listener: EventListener, options?: AddEventListenerOptions) => {
        if (type === 'close') listen(type, event => delayedClose.push(() => listener(event)), options)
        else listen(type, listener, options)
      }) as typeof socket.addEventListener
    }
    return socket
  }
  const client = await f.hosted(createWebSocket)
  await client.readAgentSessions()
  await f.rpc.call('device.hello', { name: 'independent healthy peer' })
  const { owner } = await f.local.call('runtime.owner.identity', {})
  const storage = new Map<string, string>()
  const control = createMobileTerminalControl({ client, agentSessionId: 'caller', targetRuntimeId: owner.runtimeId, report: () => {},
    storage: () => ({ getItem: key => storage.get(key) ?? null, setItem: (key, value) => { storage.set(key, value) }, removeItem: key => { storage.delete(key) } }) })
  f.cleanup(() => control.dispose())
  const ack = held(), raw = f.rawInput.getMockImplementation()!
  f.cleanup(() => ack.resolve())
  if (mode === 'active-applied') f.rawInput.mockImplementationOnce((id, data) => { const applied = raw(id, data); return ack.promise.then(() => applied) })
  if (mode === 'idle-unobserved') {
    own[0]!.close(4001, 'Private lost idle connection')
    await expect.poll(() => own[0]!.readyState).toBe(WebSocket.CLOSED)
    expect(delayedClose).toHaveLength(1)
  }
  expect(control.enable()).toBe(true)
  control.send('原始', 'user')
  control.send('tail', 'user')
  if (mode === 'active-applied') {
    await expect.poll(() => f.rawInput.mock.calls.length).toBe(1)
    own[0]!.close(4001, 'Private lost active reply')
  }
  const originalMarker = control.facts().pending
  await expect.poll(() => control.facts().phase).toBe('unknown')
  expect(control.facts().pending).toEqual(originalMarker)
  expect(JSON.parse([...storage.values()][0]!)).toMatchObject({ intentId: originalMarker!.intentId, runId: 'run-caller' })
  const before = f.rawInput.mock.calls.length, connections = own.length
  expect((await f.rpc.call('agent.ls', {})).sessions).toHaveLength(1)
  ack.resolve()
  for (const callback of delayedClose.splice(0)) callback()
  await expect.poll(() => f.inFlight()).toBe(0)
  expect(f.rawInput.mock.calls).toHaveLength(before)
  expect(own).toHaveLength(connections)
  expect(control.continueAfterReview()).toBe(true)
  expect(control.enable()).toBe(true)
  await expect.poll(() => control.facts().phase).toBe('idle')
  expect(f.rawInput.mock.calls.map(call => call[1])).toEqual(mode === 'active-applied' ? ['原始', 'tail'] : ['tail'])
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  carrierFact({ kind: 'lost-carrier-original-intent', mode, originalMarker, unknownReplayCount: 0,
    nativeBytes: f.rawInput.mock.calls.map(call => call[1]), healthyPeer: true, laterExplicitIntent: true })
})

it('original Hosted stream callback failure still releases every active and idle lease before reporting the same error', async () => {
  const f = await actualRelayOwner(), port = new HostedRelayRpcPort(f.options), release = held()
  f.cleanup(() => port.dispose())
  f.cleanup(() => release.resolve())
  const { owner } = await port.forward('runtime.owner.identity', {})
  const fence = { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }, originalError = Error('Original onEnd callback failed')
  let ended = 0
  await port.subscribe('runtime.events', { consumerId: 'throwing-consumer', fence }, {
    onInitial: () => {}, onEvent: () => {}, onEnd: () => { ended++; throw originalError }
  })
  let first = true
  f.reply(async (frame, _connection, send) => {
    if (first) { first = false; await release.promise }
    await send(frame)
  })
  const pending = settle(port.forward('agent.ls', {}))
  await expect.poll(() => f.replies.some(value => value.frame.id === f.requests.at(-1)?.frame.id && f.requests.at(-1)?.frame.method === 'agent.ls')).toBe(true)
  await port.forward('agent.ls', {})
  expect(f.activeSockets()).toHaveLength(3)
  expect(() => port.dispose()).toThrow(originalError)
  await vi.waitFor(() => expect(f.activeSockets()).toHaveLength(0))
  expect(await pending).toMatchObject({ error: { code: 'CONTROL_CANCELLED' } })
  expect(ended).toBe(1)
  release.resolve()
  await expect.poll(() => f.inFlight()).toBe(0)
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  carrierFact({ kind: 'throwing-hosted-callback-cleanup', originalError: originalError.message, callbackCount: ended,
    activeBeforeDispose: 3, afterDispose: 0 })
})

it.each([64, 193])('original topology actually attempts %i simultaneous finite calls under unchanged LocalRelay and device budgets', async size => {
  const f = await actualRelayOwner(), release = held()
  f.cleanup(() => release.resolve())
  await f.rpc.call('device.hello', { name: 'bounded topology baseline' })
  await expect.poll(() => f.inFlight()).toBe(0)
  let replies = 0, rejected = 0
  f.reply(async (frame, _connection, send) => { replies++; await release.promise; await send(frame) })
  const calls = Array.from({ length: size }, () => f.rpc.call('agent.ls', {}).then(value => ({ value }), error => { rejected++; return { error } }))
  await expect.poll(() => replies + rejected, { timeout: 15_000 }).toBe(size)
  expect(replies).toBe(Math.min(size, 128))
  expect(rejected).toBe(Math.max(size - 128, 0))
  expect(f.activeSockets()).toHaveLength(Math.min(size, 128))
  release.resolve()
  const results = await Promise.all(calls)
  expect(results.filter(value => 'value' in value)).toHaveLength(Math.min(size, 128))
  for (const result of results) if ('value' in result) expect(result.value!.sessions.map(observation => observation.session.agentSessionId)).toEqual(['caller'])
  const baseline = Boolean(process.env.HOST_RELAY_CARRIER_BASELINE)
  await vi.waitFor(() => expect(f.activeSockets()).toHaveLength(baseline ? 0 : 1))
  const idle = f.activeSockets().length
  await f.rpc.dispose()
  await vi.waitFor(() => expect(f.activeSockets()).toHaveLength(0))
  await expect.poll(() => f.authority.devices().every(device => !device.online)).toBe(true)
  carrierFact({ kind: 'actual-concurrent-topology', baseline, attempted: size, fulfilled: replies, rejected,
    errors: results.flatMap(value => 'error' in value ? [{ code: value.error.code, message: value.error.message }] : []),
    physicalConnections: f.sockets.length, authenticatedConnections: f.connections(), afterSettleIdle: idle,
    afterDispose: 0, originalLocalRelayPairsBudget: 128, originalDeviceReadersBudget: 128, hostPerSocketQueuedBudget: 128 })
})

it.each([0, 20])('actual Host Mobile combines first and suffix over a warm finite carrier with %i ms controlled reply delay', async delay => {
  const f = await actualRelayOwner(), client = await f.hosted()
  await client.readAgentSessions()
  const control = createMobileTerminalControl({ client, agentSessionId: 'caller', report: () => {} })
  f.cleanup(() => control.dispose())
  f.reply(async (frame, _connection, send) => {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay))
    await send(frame)
  })
  const started = performance.now(), native: number[] = [], raw = f.rawInput.getMockImplementation()!
  f.rawInput.mockImplementation((id, data) => { native.push(performance.now() - started); return raw(id, data) })
  const handshakes = f.handshakes()
  expect(control.enable()).toBe(true)
  for (const char of 'abcdefghijkl') control.send(char, 'user')
  await expect.poll(() => control.facts().phase).toBe('idle')
  expect(f.rawInput.mock.calls.map(call => typeof call[1] === 'string' ? call[1] : new TextDecoder().decode(call[1]))).toEqual(['a', 'bcdefghijkl'])
  expect(f.handshakes()).toBe(handshakes)
  carrierFact({ kind: 'actual-host-mobile-coalescing', controlledReplyDelayMs: delay, events: 12, nativeCalls: 2,
    additionalHandshakes: f.handshakes() - handshakes, inputToNativeMs: native, finalReceiptMs: performance.now() - started,
    scope: 'Actual Host/LocalRelay/E2EE/Hosted/Core, deterministic native I/O, no real-phone/IME claim' })
})

it('finite business refusal keeps the same warm connection while original authorization and runtime fence are checked again', async () => {
  const f = await actualRelayOwner()
  const authority = vi.spyOn(f.authority, 'assertCurrentKey')
  const { owner } = await f.rpc.call('runtime.owner.identity', {})
  const connections = f.connections(), checked = authority.mock.calls.length
  await expect(f.rpc.call('runtime.owner.identity', { expectedRuntimeId: 'different-original-owner' })).rejects.toMatchObject({ code: 'RUNTIME_OWNER_MISMATCH' })
  expect((await f.rpc.call('runtime.owner.identity', { expectedRuntimeId: owner.runtimeId })).owner).toEqual(owner)
  expect(f.connections()).toBe(connections)
  const fence = { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }
  for (const data of ['first-authorized', 'second-authorized']) await f.rpc.call('runtime.invoke', { consumerId: 'authority-reuse', fence,
    invocation: { method: 'writeAgent', args: [{ agentSessionId: 'caller', expectedRun: { runId: 'run-caller' }, data, source: 'user' }] } })
  expect(f.connections()).toBe(connections)
  expect(authority.mock.calls.length - checked).toBeGreaterThanOrEqual(2)
  expect(f.host.client.agentSession('caller').run.runId).toBe('run-caller')
  carrierFact({ kind: 'finite-refusal-reuse', sameConnections: true, perRequestAuthorityChecks: authority.mock.calls.length - checked,
    originalRuntimeId: owner.runtimeId, rejectedOtherRuntime: true })
})

function holdFirstRelayOpen() {
  const late: Array<() => void> = [], opened: WebSocket[] = []
  const createWebSocket = (url: string) => {
    const socket = new WebSocket(url)
    opened.push(socket)
    if (opened.length === 1) {
      const listen = socket.addEventListener.bind(socket)
      socket.addEventListener = ((type: string, listener: EventListener, options?: AddEventListenerOptions) => {
        if (type === 'open') listen(type, event => late.push(() => listener(event)), options)
        else listen(type, listener, options)
      }) as typeof socket.addEventListener
    }
    return socket
  }
  return { createWebSocket, opened, late }
}

it.each([true, false])('releases a stalled owner handshake before dispatch and allows the original reader to reconnect (prepared=%s)', async prepared => {
  const f = await actualRelayOwner(), { createWebSocket, opened, late } = holdFirstRelayOpen()
  const options = { ...f.options, createWebSocket }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let port: HostedRelayRpcPort
  try {
    const opening = prepared ? relayLeaf.prepareAgentMuxRpcRelay(options) : undefined
    port = new HostedRelayRpcPort({ ...options, ...(opening && { relayOpening: opening }) })
    f.cleanup(() => port.dispose())
    const result = port.forward('runtime.owner.identity', {}).catch(error => error)
    opening?.dispose()
    await vi.advanceTimersByTimeAsync(10_001)
    expect(opened[0]!.readyState).toBeGreaterThanOrEqual(WebSocket.CLOSING)
    expect(await result).toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  } finally { vi.useRealTimers() }
  for (const callback of late) callback()
  expect(f.requests).toHaveLength(0)
  const { owner } = await port.forward('runtime.owner.identity', {})
  expect(owner.runtimeId).toBe((await f.local.call('runtime.owner.identity', {})).owner.runtimeId)
  expect(f.requests.map(r => r.frame.method)).toEqual(['runtime.owner.identity'])
})

it('keeps a slow owner handshake and waits for its actual response after dispatch', async () => {
  const f = await actualRelayOwner(), { createWebSocket, late } = holdFirstRelayOpen()
  const port = new HostedRelayRpcPort({ ...f.options, createWebSocket })
  f.cleanup(() => port.dispose())
  const received = held(), release = held()
  f.reply(async (frame, _connection, send) => {
    received.resolve()
    await release.promise
    await send(frame)
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const result = port.forward('runtime.owner.identity', {})
    await vi.advanceTimersByTimeAsync(5_501)
    await vi.waitFor(() => expect(late).toHaveLength(1))
    late[0]!()
    await received.promise
    await vi.advanceTimersByTimeAsync(10_001)
    release.resolve()
    expect((await result).owner.runtimeId).toBeTruthy()
    expect(f.requests.map(r => r.frame.method)).toEqual(['runtime.owner.identity'])
  } finally {
    release.resolve()
    vi.useRealTimers()
  }
})

it.each(['runtime.owner.identity', 'runtime.bootstrap'])('bounds a silent %s during original workface admission', async method => {
  const f = await actualRelayOwner(), received = held(), release = held()
  const controller = new AbortController()
  f.reply(async (frame, connection, send) => {
    if (f.requests.some(r => r.connection === connection && r.frame.id === frame.id && r.frame.method === method)) {
      received.resolve()
      await release.promise
    }
    await send(frame)
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const outcome = settle(openRelayHostedWorkface({ ...f.options, signal: controller.signal }))
    await received.promise
    await vi.advanceTimersByTimeAsync(60_001)
    await expect(outcome).resolves.toMatchObject({ error: { code: 'CONTROL_UNAVAILABLE' } })
    expect(f.requests.filter(r => r.frame.method === method)).toHaveLength(1)
    expect(controller.signal.aborted).toBe(false)
  } finally {
    controller.abort()
    release.resolve()
    vi.useRealTimers()
  }
})

it('late ready after exact opening cancellation cannot send cancelled bytes or replace a healthy idle peer', async () => {
  const f = await actualRelayOwner(), { createWebSocket, opened, late } = holdFirstRelayOpen()
  const relay = relayLeaf.createAgentMuxRpcRelayClient({ ...f.options, createWebSocket })
  f.cleanup(() => relay.dispose())
  const controller = new AbortController(), ended = held<Error | undefined>()
  const first = await relay.open({ jsonrpc: '2.0', id: 'cancel-before-e2ee', method: 'agent.ls', params: {} }, () => {}, error => ended.resolve(error), controller.signal, false)
  await expect.poll(() => late.length).toBe(1)
  const received = held()
  const peer = await relay.open({ jsonrpc: '2.0', id: 'healthy-peer', method: 'agent.ls', params: {} }, () => received.resolve(), () => {}, new AbortController().signal, false)
  await received.promise
  await peer.dispose()
  controller.abort()
  expect(await ended.promise).toMatchObject({ code: 'CONTROL_CANCELLED' })
  for (const callback of late.splice(0)) callback()
  await first.dispose()
  const nextReply = held(), next = await relay.open({ jsonrpc: '2.0', id: 'next-original-intent', method: 'agent.ls', params: {} }, () => nextReply.resolve(), () => {}, new AbortController().signal, false)
  await nextReply.promise
  await next.dispose()
  expect(opened).toHaveLength(2)
  expect(f.handshakes()).toBe(1)
  expect(f.requests.map(value => value.frame.id)).toEqual(['healthy-peer', 'next-original-intent'])
  carrierFact({ kind: 'late-opening-cancel', cancelledSent: false, originalLateSocketClosed: opened[0]!.readyState >= WebSocket.CLOSING,
    peerRetained: true, subsequentHandshakeCount: f.handshakes() })
})

it('leaf callback failure reports its original error after releasing all independently owned carriers', async () => {
  const f = await actualRelayOwner(), relay = relayLeaf.createAgentMuxRpcRelayClient(f.options), release = held()
  f.cleanup(() => relay.dispose())
  f.cleanup(() => release.resolve())
  const originalError = Error('Original leaf reader end failed'), streamReady = held()
  await relay.open({ jsonrpc: '2.0', id: 'leaf-stream', method: 'agent.output', params: { agentSessionId: 'caller', follow: true } },
    () => streamReady.resolve(), () => { throw originalError }, new AbortController().signal, true)
  await streamReady.promise
  f.reply(async (frame, _connection, send) => { if (frame.id === 'leaf-pending') await release.promise; await send(frame) })
  const activeEnd = held<Error | undefined>()
  await relay.open({ jsonrpc: '2.0', id: 'leaf-pending', method: 'agent.ls', params: {} }, () => {}, error => activeEnd.resolve(error), new AbortController().signal, false)
  const idleReady = held()
  const idle = await relay.open({ jsonrpc: '2.0', id: 'leaf-idle', method: 'agent.ls', params: {} }, () => idleReady.resolve(), () => {}, new AbortController().signal, false)
  await idleReady.promise
  await idle.dispose()
  expect(f.activeSockets()).toHaveLength(3)
  expect(() => relay.dispose()).toThrow(originalError)
  await vi.waitFor(() => expect(f.activeSockets()).toHaveLength(0))
  expect(await activeEnd.promise).toMatchObject({ code: 'CONTROL_CANCELLED' })
  release.resolve()
  await expect.poll(() => f.inFlight()).toBe(0)
  carrierFact({ kind: 'leaf-throw-cleanup', originalError: originalError.message, beforeDispose: 3, afterDispose: 0 })
})

it('prepares a single authenticated Relay with no RPC until the original Hosted reader takes it', async () => {
  const f = await actualRelayOwner()
  const before = f.handshakes(), requests = f.requests.length
  const relayOpening = relayLeaf.prepareAgentMuxRpcRelay(f.options)
  f.cleanup(() => relayOpening.dispose())
  await expect.poll(f.handshakes).toBe(before + 1)
  expect(f.requests).toHaveLength(requests)
  const port = new HostedRelayRpcPort({ ...f.options, relayOpening })
  f.cleanup(() => port.dispose())
  const { owner } = await port.forward('runtime.owner.identity', {})
  relayOpening.dispose()
  expect((await port.forward('runtime.owner.identity', {})).owner).toEqual(owner)
  expect(f.handshakes()).toBe(before + 1)
  expect(f.requests.slice(requests).map(r => r.frame.method)).toEqual(['runtime.owner.identity', 'runtime.owner.identity'])
  const next = new HostedRelayRpcPort({ ...f.options, relayOpening })
  f.cleanup(() => next.dispose())
  await next.forward('runtime.owner.identity', {})
  expect(f.handshakes()).toBe(before + 2)
})

it('discards a prepared Relay on device replacement and on cancellation before dispatch', async () => {
  const f = await actualRelayOwner()
  const requests = f.requests.length
  const relayOpening = relayLeaf.prepareAgentMuxRpcRelay(f.options)
  f.cleanup(() => relayOpening.dispose())
  const pending = f.sockets.at(-1)!
  await expect.poll(() => pending.readyState).toBe(WebSocket.OPEN)
  const port = new HostedRelayRpcPort({ ...f.options, keyPair: generateKeyPair(), relayOpening })
  f.cleanup(() => port.dispose())
  await port.forward('runtime.owner.identity', {})
  await expect.poll(() => pending.readyState).toBe(WebSocket.CLOSED)
  const unused = new HostedRelayRpcPort({ ...f.options, relayOpening: relayLeaf.prepareAgentMuxRpcRelay(f.options) })
  const last = f.sockets.at(-1)!
  await expect.poll(() => last.readyState).toBe(WebSocket.OPEN)
  await unused.dispose()
  await expect.poll(() => last.readyState).toBe(WebSocket.CLOSED)
  expect(f.requests.slice(requests)).toHaveLength(1)
})

it('retires a stale speculative Relay before the first dispatch even if the page timer was suspended', async () => {
  const f = await actualRelayOwner(), before = f.handshakes()
  const relayOpening = relayLeaf.prepareAgentMuxRpcRelay(f.options)
  f.cleanup(() => relayOpening.dispose())
  await expect.poll(f.handshakes).toBe(before + 1)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6_000)
  const port = new HostedRelayRpcPort({ ...f.options, relayOpening })
  f.cleanup(() => port.dispose())
  try {
    await port.forward('runtime.owner.identity', {})
    expect(f.handshakes()).toBe(before + 2)
  } finally { clock.mockRestore() }
})
