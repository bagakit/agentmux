import { join } from 'node:path'
import { Socket } from 'node:net'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxError } from '../src/errors.js'
import { connectHostedAgentMux } from '../src/hosted-client.js'
import { AgentMuxHostedRuntimeService } from '../src/hosted-runtime-service.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { hostedTestOwner } from './helpers/hosted-runtime-port.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
  vi.restoreAllMocks()
})
const unavailable = () => new AgentMuxError('Transient connection loss.', 'CONTROL_UNAVAILABLE', undefined,
  { disposition: 'not_applied', confirmedInputBytes: null })
const input = () => ({
  agentSessionId: 'recipient', expectedRun: { runId: 'run-recipient' }, operationId: 'original-input',
  prompt: 'Original body', execution: 'immediate' as const, admissionIntent: { kind: 'manual-actor' as const }, authorHuman: true
})

// The same separate owner / prompt lanes and prepareUnixConnection as Desktop.
// Only the native byte writer and the selected failure are test doubles.
async function fixture(prepare: (attempt: number) => void = () => {}) {
  const f = await rpcOwnerFixture()
  cleanup.push(() => f.close())
  const owner = hostedTestOwner(f.client), service = new AgentMuxHostedRuntimeService(f.client, null, () => owner)
  cleanup.push(() => service.dispose())
  const path = join(f.root, 'control.sock')
  const server = new AgentMuxControlServer({ socketPath: path, coreClients: f.coreClients, hostedRuntime: () => service })
  cleanup.push(() => server.stop())
  await server.start()
  let count = 0
  const connections = vi.spyOn(Socket.prototype, 'connect')
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path }, prepareUnixConnection: async () => prepare(++count) })
  cleanup.push(() => rpc.dispose())
  const client = await connectHostedAgentMux({ rpc, expectedRuntimeId: owner.runtimeId, connectOnDemand: true })
  cleanup.push(() => client.dispose())
  const sockets = () => connections.mock.contexts.filter((_, i) =>
    (connections.mock.calls[i]![0] as { path?: string })?.path === path) as Socket[]
  const submit = vi.spyOn(f.client, 'submitAgentPrompt')
  return { client, service, owner, submit, sockets, attempts: () => count }
}

it('recovers transient owner and prompt openings with one immutable intent and no extra hot-path reads', async () => {
  const f = await fixture(attempt => { if (attempt === 1 || attempt === 3) throw unavailable() })
  const calls = vi.spyOn(f.service, 'call')
  const original = input(), receipt = f.client.submitAgentPrompt(original)
  original.prompt = 'changed'
  original.expectedRun.runId = 'different-run'
  await expect(receipt).resolves.toMatchObject({ persistence: 'confirmed', key: { submissionId: input().operationId } })
  expect(f.submit).toHaveBeenCalledTimes(1)
  expect(f.submit.mock.calls[0]![0]).toMatchObject(input())
  expect(calls.mock.calls.map(([method]) => method)).toEqual(['runtime.owner.identity', 'runtime.invoke'])
  expect(f.attempts()).toBe(4)
})

it('never treats a server refusal as evidence of an unwritten request, even with the same code and disposition', async () => {
  const f = await fixture()
  f.submit.mockRejectedValueOnce(unavailable())
  await expect(f.client.submitAgentPrompt(input())).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect(f.submit).toHaveBeenCalledTimes(1)
  expect(f.attempts()).toBe(2)
})

it('preserves uncertainty if the connection drops after Core receives the request', async () => {
  const f = await fixture()
  const run = f.service.call.bind(f.service)
  vi.spyOn(f.service, 'call').mockImplementation(async (method, ...args) => {
    const result = await run(method, ...args)
    if (method === 'runtime.invoke') f.sockets()[1]!.destroy()
    return result
  })
  await expect(f.client.submitAgentPrompt(input())).rejects.toMatchObject({ code: 'CONTROL_CONNECTION_FAILED' })
  expect(f.submit).toHaveBeenCalledTimes(1)
  expect(f.attempts()).toBe(2)
})

it('does not let an unwritten retry escape to a new owner', async () => {
  const f = await fixture(attempt => {
    if (attempt === 2) { f.owner.ownerInstanceId = 'new-owner'; throw unavailable() }
  })
  await expect(f.client.submitAgentPrompt(input())).rejects.toMatchObject({ code: 'RUNTIME_OWNER_CHANGED' })
  expect(f.submit).not.toHaveBeenCalled()
  expect(f.attempts()).toBe(3)
})

it('shares the retry ceiling across discovery and the unwritten prompt', async () => {
  const f = await fixture(attempt => { if (attempt !== 2) throw unavailable() })
  await expect(f.client.submitAgentPrompt(input())).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect(f.attempts()).toBe(5)
  expect(f.submit).not.toHaveBeenCalled()
})

it('stops waiting on cancellation without reopening the prompt lane', async () => {
  const controller = new AbortController()
  const f = await fixture(attempt => {
    if (attempt === 2) {
      setTimeout(() => controller.abort(), 10)
      throw unavailable()
    }
  })
  await expect(f.client.submitAgentPrompt({ ...input(), signal: controller.signal })).rejects.toMatchObject({
    code: 'CONTROL_CANCELLED', controlFailure: { disposition: 'not_applied' }
  })
  expect(f.attempts()).toBe(2)
  expect(f.submit).not.toHaveBeenCalled()
})

it('does not wait out a permission failure or retry a different operation', async () => {
  const f = await fixture(attempt => {
    if (attempt === 2) throw new AgentMuxError('Denied.', 'CONTROL_PERMISSION_DENIED')
    if (attempt === 3) throw unavailable()
  })
  await expect(f.client.submitAgentPrompt(input())).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  await expect(f.client.writeAgent({ agentSessionId: 'recipient', expectedRun: input().expectedRun, data: 'x', source: 'user' }))
    .rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect(f.attempts()).toBe(3)
  expect(f.submit).not.toHaveBeenCalled()
})

it.each(['read', 'cancelled prompt'] as const)('does not inherit the failed discovery of a concurrent %s', async leader => {
  const controller = new AbortController()
  const f = await fixture(attempt => {
    if (attempt === 1) { controller.abort(); throw unavailable() }
  })
  const shared = leader === 'read' ? f.client.readRuntimeOwnerIdentity() :
    f.client.submitAgentPrompt({ ...input(), operationId: 'cancelled-first', signal: controller.signal })
  const failed = expect(shared).rejects.toMatchObject(leader === 'read' ? { code: 'CONTROL_UNAVAILABLE' } : { name: 'AbortError' })
  const next = f.client.submitAgentPrompt(input())
  await failed
  await expect(next).resolves.toMatchObject({ persistence: 'confirmed', key: { submissionId: input().operationId } })
  expect(f.attempts()).toBe(3)
  expect(f.submit).toHaveBeenCalledTimes(1)
  expect(f.submit.mock.calls[0]![0]).toMatchObject(input())
})

it('preserves a shared owner refusal even with a transient-looking code', async () => {
  const f = await fixture()
  const calls = vi.spyOn(f.service, 'call').mockRejectedValueOnce(unavailable())
  const origins = [f.client.readRuntimeOwnerIdentity(), f.client.submitAgentPrompt(input())]
  await Promise.all(origins.map(p => expect(p).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })))
  expect(calls).toHaveBeenCalledTimes(1)
  expect(f.submit).not.toHaveBeenCalled()
})

it('retains the original Runtime constraint when rediscovering after another reader fails', async () => {
  const f = await fixture(attempt => {
    if (attempt === 1) { f.owner.runtimeId = 'replacement-runtime'; throw unavailable() }
  })
  const shared = expect(f.client.readRuntimeOwnerIdentity()).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  const next = f.client.submitAgentPrompt(input())
  await shared
  await expect(next).rejects.toMatchObject({ code: 'RUNTIME_OWNER_MISMATCH' })
  expect(f.attempts()).toBe(2)
  expect(f.submit).not.toHaveBeenCalled()
})
