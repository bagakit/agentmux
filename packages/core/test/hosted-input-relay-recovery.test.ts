import { once } from 'node:events'
import { WebSocketServer } from 'ws'
import { createDaemonChannel, exportPublicKey, generateKeyPair, type Transport } from '@agentmux/relay/e2ee'
import { afterEach, expect, it, vi } from 'vitest'
import { connectHostedAgentMux } from '../src/hosted-client.js'
import { AgentMuxHostedRuntimeService } from '../src/hosted-runtime-service.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { HostedRelayRpcPort } from '../src/relay-hosted.js'
import { hostedTestOwner } from './helpers/hosted-runtime-port.js'
import { questionReplyOwner } from './helpers/question-reply-owner.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  vi.useRealTimers()
  for (const close of cleanup.splice(0).reverse()) await close()
  vi.restoreAllMocks()
})

async function listen() {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  cleanup.push(async () => {
    for (const socket of server.clients) socket.terminate()
    await new Promise<void>(resolve => server.close(() => resolve()))
  })
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected private server')
  return { server, relay: { endpoint: '127.0.0.1:' + address.port, useTls: false } }
}

// An isolated encrypted peer, with deterministic connection cuts before the
// handshake and after a real Core admission. No device pairing or saved keys.
async function fixture(kind: 'mobile' | 'rpc', fault: 'close' | 'silence' | 'outage' | 'routes',
  options: { question?: Awaited<ReturnType<typeof questionReplyOwner>>; loseReplyAt?: number } = {}) {
  const f = options.question ?? await rpcOwnerFixture()
  cleanup.push(() => f.close())
  const service = new AgentMuxHostedRuntimeService(f.client, null, () => hostedTestOwner(f.client))
  cleanup.push(() => service.dispose())
  const { server, relay } = await listen()
  const standby = fault === 'routes' ? await listen() : undefined
  const standbyOpened = vi.fn()
  standby?.server.on('connection', socket => { standbyOpened(); socket.close(4001, 'Standby unavailable') })
  const daemon = generateKeyPair(), keyPair = generateKeyPair()
  const offer = { v: 2 as const, serverId: 'private-peer', daemonPublicKeyB64: exportPublicKey(daemon.publicKey),
    relay, ...(standby ? { alternateRelays: [standby.relay] } : {}) }
  let attempts = 0, offline = fault === 'outage'
  const peers: string[] = []
  let receivedHello!: () => void
  const hello = new Promise<void>(resolve => { receivedHello = resolve })
  server.on('connection', socket => {
    attempts++
    const cutOnce = attempts === 2 && (fault === 'close' || fault === 'silence')
    if (cutOnce || attempts > 1 && offline) {
      if (fault !== 'silence') socket.close(4001, 'Handshake lost')
      else socket.once('message', receivedHello)
      return
    }
    const transport: Transport = {
      send: data => socket.send(data), close: () => socket.close(),
      onmessage: null, onclose: null, onerror: null
    }
    const opening = createDaemonChannel(transport, daemon, { onmessage: async data => {
      const channel = await opening
      const { id, method, params } = JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data))
      const result = await service.call(method, params)
      if (method === 'runtime.invoke') {
        peers.push(channel.peerPublicKeyB64!)
        // Simulate a slow ACK beyond the handshake limit, after Core admission.
        if (fault === 'silence') vi.advanceTimersByTime(6_000)
        if (fault === 'routes') offline = true
        if (offline || peers.length === (options.loseReplyAt ?? 2)) { socket.close(4001, 'Reply lost'); return }
      }
      await channel.send(JSON.stringify({ jsonrpc: '2.0', id, result }))
    } })
    socket.on('message', (data, isBinary) => transport.onmessage?.({ data: data.toString(), isBinary }))
  })
  const rpc = kind === 'mobile' ? new HostedRelayRpcPort({ offer, keyPair })
    : await connectAgentMuxRpc({ endpoint: { transport: 'relay', offer }, relayKeyPair: keyPair })
  cleanup.push(() => rpc.dispose())
  const client = await connectHostedAgentMux({ rpc, connectOnDemand: true })
  cleanup.push(() => client.dispose())
  const owner = await client.readRuntimeOwnerIdentity()
  if (rpc instanceof HostedRelayRpcPort) rpc.pinRuntime(owner.runtimeId)
  // Force the next prompt to establish a new connection.
  for (const socket of server.clients) socket.close(4001, 'End idle socket')
  await expect.poll(() => server.clients.size).toBe(0)
  const input = { agentSessionId: 'caller', expectedRun: { runId: 'run-caller' }, operationId: 'relay-original',
    prompt: 'Original body', execution: 'immediate' as const, admissionIntent: { kind: 'manual-actor' as const }, authorHuman: true }
  return { client, input, keyPair, peers, run: f.run, attempts: () => attempts, hello, standbyOpened, reconnect: () => { offline = false } }
}

it('repairs an ordinary Enter opening with its exact predecessor and never repeats a dispatched payload', async () => {
  const { client, peers, attempts, run } = await fixture('mobile', 'close', { loseReplyAt: 1 })
  const input = { agentSessionId: 'caller', expectedRun: { runId: 'run-caller' }, afterSubmissionId: null,
    operationId: 'ordinary-enter', authorHuman: true, execution: 'default' as const, prompt: 'Original Enter' }
  await expect(client.submitAgentPrompt(input)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect(attempts()).toBe(3)
  expect(peers).toHaveLength(1)
  const written = run(input.expectedRun.runId).acceptedInputBytes
  expect(written).toBeGreaterThan(0)
  await expect(client.submitAgentPrompt(input)).resolves.toBeUndefined()
  expect(peers).toHaveLength(2)
  expect(run(input.expectedRun.runId).acceptedInputBytes).toBe(written)
})

it('keeps the original human question across a lost handshake and a lost ACK', async () => {
  const owner = await questionReplyOwner()
  const { client, peers, attempts } = await fixture('mobile', 'close', { question: owner, loseReplyAt: 1 })
  const input = { ...owner.input, authorHuman: true, sourceChannel: 'question-reply' as const }
  const submitting = client.replySessionQuestion(input)
  input.answers = []
  await expect(submitting).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect(attempts()).toBe(3)
  expect(peers).toHaveLength(1)
  expect(owner.send).toHaveBeenCalledOnce()
  await expect(client.replySessionQuestion({ ...input, answers: owner.input.answers }))
    .resolves.toMatchObject({ outcome: 'submitted', operationId: input.operationId })
  expect(owner.send).toHaveBeenCalledOnce()
})

it.each(['automated', 'conditional'] as const)('never retries a lost %s opening as a human message', async kind => {
  const { client, peers, attempts } = await fixture('mobile', 'close')
  await expect(client.submitAgentPrompt({ agentSessionId: 'caller', expectedRun: { runId: 'run-caller' },
    afterSubmissionId: null, operationId: 'conditional', authorHuman: kind === 'conditional', prompt: 'Conditional input',
    ...(kind === 'conditional' ? { expectedCompletionId: 'original-completion' } : {}) })).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect(peers).toHaveLength(0)
  expect(attempts()).toBe(2)
})

it.each(['mobile', 'rpc'] as const)('%s repairs only the lost handshake on the same peer', async kind => {
  const { client, input, keyPair, peers, attempts } = await fixture(kind, 'close')
  await expect(client.submitAgentPrompt(input)).resolves.toMatchObject({ persistence: 'confirmed', key: { submissionId: input.operationId } })
  expect(attempts()).toBe(3)
  await expect(client.submitAgentPrompt({ ...input, operationId: 'relay-lost-receipt' })).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect(attempts()).toBe(3)
  expect(peers).toEqual([exportPublicKey(keyPair.publicKey), exportPublicKey(keyPair.publicKey)])
})

it.each(['mobile', 'rpc'] as const)('%s bounds a silent handshake without timing out the dispatched prompt', async kind => {
  const { client, input, keyPair, peers, attempts, hello } = await fixture(kind, 'silence')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const receipt = client.submitAgentPrompt(input)
  await hello
  await vi.advanceTimersByTimeAsync(4_999)
  expect(attempts()).toBe(2)
  await vi.advanceTimersByTimeAsync(101)
  await expect(receipt).resolves.toMatchObject({ persistence: 'confirmed', key: { submissionId: input.operationId } })
  expect(attempts()).toBe(3)
  expect(peers).toEqual([exportPublicKey(keyPair.publicKey)])
})

it('cancels a silent handshake without opening another carrier', async () => {
  const { client, input, peers, attempts, hello } = await fixture('rpc', 'silence')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const controller = new AbortController()
  const receipt = client.submitAgentPrompt({ ...input, signal: controller.signal })
  await hello
  controller.abort()
  await expect(receipt).rejects.toMatchObject({ code: 'CONTROL_CANCELLED' })
  await vi.advanceTimersByTimeAsync(30_000)
  expect(attempts()).toBe(2)
  expect(peers).toEqual([])
})

it.each(['mobile', 'rpc'] as const)('%s distinguishes an exhausted opening from a lost prompt receipt', async kind => {
  const { client, input, attempts, peers, reconnect } = await fixture(kind, 'outage')
  await expect(client.submitAgentPrompt(input)).rejects.toMatchObject({
    code: 'AGENT_PROMPT_PREPARATION_FAILED', controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 }
  })
  expect(attempts()).toBe(5)
  expect(peers).toHaveLength(0)
  reconnect()
  await expect(client.submitAgentPrompt(input)).resolves.toMatchObject({
    persistence: 'confirmed', key: { submissionId: input.operationId, expectedRun: input.expectedRun }
  })
  expect(peers).toHaveLength(1)
  await expect(client.submitAgentPrompt({ ...input, operationId: 'lost-after-admission' })).rejects.toMatchObject({
    code: 'CONTROL_UNAVAILABLE'
  })
  expect(peers).toHaveLength(2)
  expect(attempts()).toBe(6)
})

it('distinguishes a lost receipt from a later prompt blocked on both approved routes', async () => {
  const { client, input, peers, standbyOpened } = await fixture('mobile', 'routes')
  await expect(client.submitAgentPrompt(input)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect(peers).toHaveLength(1)
  await expect(client.submitAgentPrompt({ ...input, operationId: 'blocked-before-routing' })).rejects.toMatchObject({
    code: 'AGENT_PROMPT_PREPARATION_FAILED', controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 }
  })
  expect(standbyOpened).toHaveBeenCalledOnce()
  expect(peers).toHaveLength(1)
})
