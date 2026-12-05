import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AgentMuxClient, AgentMuxFileAgentSessionStore, AgentMuxSpatialStateStore, AgentMuxControlServer, connectAgentMuxRpc } from '@agentmux/core'
import { AgentMuxHostedRuntimeService } from '../../src/hosted-runtime-service.js'
import { AgentMuxCreationAuthority } from '../../src/agent-creation-authority.js'
import { connectHostedAgentMux } from '../../src/hosted-client.js'
import { createHostSpatialAgentControl } from '../../../../apps/host/src/spatial-agent-control.js'
const [root, runtimeId, sid, operationId, delivery] = process.argv.slice(2)
const original = await readFile(join(root, 'spatial.json'), 'utf8')
const client = new AgentMuxClient({ store: new AgentMuxFileAgentSessionStore(join(root, 'sessions.json')) })
client.creationAuthority = new AgentMuxCreationAuthority({ stateDirectory: join(root, 'creation-authority'), runtimeId })
let controls = 0
const forbidden = async () => { controls++; throw new Error('A Takeover reader cannot launch, send input or stop.') }
Object.assign(client.kernel, { start: forbidden, input: forbidden, stop: forbidden, connect: forbidden })
const owner = { runtimeId, ownerInstanceId: 'private-restarted-reader', protocolVersion: 2, processId: process.pid, ctxmux: null, availability: 'connected' }
const spatial = new AgentMuxSpatialStateStore(join(root, 'spatial.json')), hosted = new AgentMuxHostedRuntimeService(client, null, () => owner)
let server, connection, remote
const runtime = { client, ownerIdentity: () => owner, get server() { return server } }
const scopes = [{ hostId: 'local', client }]
server = new AgentMuxControlServer({ socketPath: join(root, 'reader.sock'), spatialState: spatial, coreClients: () => scopes, hostedRuntime: () => hosted,
  spatialAgentControl: createHostSpatialAgentControl({ configurationPath: join(root, 'config.json'), spatial, runtime: () => runtime }) })
let rpc
try {
  const remoteEndpoint = process.argv[7]
  if (remoteEndpoint) {
    const { recipient } = JSON.parse(delivery)
    connection = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: remoteEndpoint } })
    remote = await connectHostedAgentMux({ rpc: connection, expectedRuntimeId: recipient.expectedRuntimeId, connectOnDemand: true,
      forwardRpc: (method, params, context) => connection.call(method, params, { runtimeFence: context.runtimeFence, signal: context.signal }) })
    await remote.agentCreationAuthority()
    scopes.push({ hostId: recipient.hostId, client: remote })
  }
  await server.start(); rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  const receipt = delivery
    ? { result: await rpc.call(remoteEndpoint ? 'agent.takeover.deliver' : 'agent.takeover.deliver.inspect', JSON.parse(delivery)) }
    : await readCreation()
  if (delivery && !remoteEndpoint) {
    const { source, recipient } = JSON.parse(delivery)
    for (const [direction, participant] of [['incoming', recipient], ['outgoing', source]]) {
      if (!participant.agentSessionId) continue
      receipt[direction] = await rpc.call('agent.takeover.deliver.ls', { expectedRuntimeId: runtimeId, direction,
        subject: { runtimeId: participant.expectedRuntimeId, agentSessionId: participant.agentSessionId } })
    }
  }
  const draft = (await spatial.read()).graph.resources['region:original-region']?.draft
  console.log(JSON.stringify({ ...receipt, draft, pid: process.pid, controls,
    graphUnchanged: original === await readFile(join(root, 'spatial.json'), 'utf8') }))
} finally { await rpc?.dispose(); await server.stop(); await remote?.dispose(); await connection?.dispose(); await hosted.dispose(); await client.dispose() }

async function readCreation() {
  const creation = (await client.readAgentSession(sid))?.creation
  assert.ok(creation?.takeover?.source, 'The restarted Core must restore the original Takeover source.')
  const incoming = await rpc.call('agent.takeover.ls', { expectedRuntimeId: runtimeId, direction: 'incoming', subject: { runtimeId, agentSessionId: sid } })
  const outgoing = await rpc.call('agent.takeover.ls', { expectedRuntimeId: runtimeId, direction: 'outgoing', subject: { runtimeId: creation.takeover.source.runtimeId, agentSessionId: creation.takeover.source.agentSessionId } })
  const known = await rpc.call('space.inspect', { target: { operationId } })
  const unknown = await rpc.call('space.inspect', { target: { operationId: 'unknown-takeover-operation' } })
  const source = await rpc.call('agent.context', { hostId: creation.takeover.source.hostId, agentSessionId: creation.takeover.source.agentSessionId })
  return { sourceState: source.descriptor.state, creation, incoming, outgoing, known: known.request, unknown: unknown.request }
}
