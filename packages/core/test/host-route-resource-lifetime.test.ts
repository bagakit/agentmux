import { afterEach, expect, test, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMuxCreationAuthority } from '../src/agent-creation-authority.js'
import { HostRouteGateway } from '../src/host-route-gateway.js'
import type { AgentMuxRpcClient } from '../src/public-rpc-client.js'
import type { AgentMuxRpcCallContext } from '../src/public-rpc-service.js'

const fault = vi.hoisted(() => ({ afterWritePath: undefined as string | undefined, relayClient: undefined as AgentMuxRpcClient | undefined }))
vi.mock('../src/public-rpc-client.js', async originalModule => {
  const original = await originalModule<typeof import('../src/public-rpc-client.js')>()
  return { ...original, connectAgentMuxRpc: (options?: Parameters<typeof original.connectAgentMuxRpc>[0]) =>
    options?.endpoint?.transport === 'relay' && fault.relayClient ? Promise.resolve(fault.relayClient) : original.connectAgentMuxRpc(options) }
})
vi.mock('../src/durable-write.js', async originalModule => {
  const original = await originalModule<typeof import('../src/durable-write.js')>()
  return { ...original, durableWriteFile: async (...args: Parameters<typeof original.durableWriteFile>) => {
    const result = await original.durableWriteFile(...args)
    if (String(args[0]) === fault.afterWritePath) {
      fault.afterWritePath = undefined
      throw Object.assign(new Error('Private post-write durability confirmation failed'), { code: 'EIO' })
    }
    return result
  } }
})
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { fault.afterWritePath = undefined; fault.relayClient = undefined; for (const close of cleanups.splice(0).reverse()) await close(); vi.restoreAllMocks(); vi.unstubAllEnvs() })
function barrier() { let resolve!: () => void; const pending = new Promise<void>(done => { resolve = done }); return { pending, resolve } }

test('an unconfirmed Relay edge removal cancels an in-flight resource read before it can publish', async () => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'amux-relay-resource-'))
  cleanups.push(() => rm(stateDirectory, { recursive: true, force: true }))
  const authority = new AgentMuxCreationAuthority({ stateDirectory, runtimeId: 'local-resource-reader' })
  const remote = await new AgentMuxCreationAuthority({ stateDirectory: join(stateDirectory, 'remote'), runtimeId: 'original-resource-owner' }).identity()
  const gateway = new HostRouteGateway({ stateDirectory, authority,
    edge: () => { throw Error('Unexpected SSH edge') },
    call: () => { throw Error('Unexpected delegated call') },
    subscribe: () => { throw Error('Unexpected delegated stream') } })
  cleanups.push(() => gateway.dispose())
  const entered = barrier(), release = barrier()
  let readSignal: AbortSignal | undefined
  fault.relayClient = {
    call: async (method, _params, options) => {
      if (method === 'route.identity') return remote
      expect(method).toBe('node.resources')
      readSignal = options?.signal
      entered.resolve()
      await release.pending
      return { status: 'withheld', node: { runtimeId: remote.runtimeId, ownerInstanceId: 'remote-owner', alias: '' }, policyRevision: 'remote-policy' }
    },
    dispose: async () => {},
  } as AgentMuxRpcClient
  const context: AgentMuxRpcCallContext = { transport: 'unix', principal: { kind: 'user', id: 'original-local-user' } }
  const original = await gateway.inspect()
  const { settings } = await gateway.configure({ expectedRevision: original.revision, operationId: 'save-original-resource-route',
    configuration: { routes: [], grants: [], relayEdges: [{
      edgeId: 'resource-route', label: 'Original resources', target: remote,
      offer: { v: 2, serverId: 'original-endpoint', daemonPublicKeyB64: Buffer.alloc(32, 1).toString('base64'), relay: { endpoint: '127.0.0.1:8444', useTls: false } },
    }] } }, context)
  const read = gateway.relayNodeResources({ relayEdgeId: 'resource-route', expectedRuntimeId: remote.runtimeId }, context)
  try {
    await entered.pending
    fault.afterWritePath = join(stateDirectory, 'host-route-settings.json')
    await expect(gateway.configure({ expectedRevision: settings.revision, operationId: 'remove-original-resource-route',
      configuration: { routes: [], grants: [], relayEdges: [] } }, context)).rejects.toMatchObject({ code: 'HOST_ROUTE_POLICY_SAVE_UNCONFIRMED' })
    expect(readSignal?.aborted, 'The changed edge may already be on disk').toBe(true)
  } finally {
    release.resolve()
  }
  await expect(read).rejects.toMatchObject({ code: 'HOST_ROUTE_POLICY_SAVE_UNCONFIRMED' })
})

