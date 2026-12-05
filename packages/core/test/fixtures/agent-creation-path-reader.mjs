import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { AgentMuxClient, AgentMuxControlServer, AgentMuxFileAgentSessionStore, connectAgentMuxRpc } from '@agentmux/core'
import { AgentMuxCreationAuthority } from '../../src/agent-creation-authority.js'

const [root, request] = process.argv.slice(2)
const query = JSON.parse(request)
const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.json'))
const client = new AgentMuxClient({ store, creationAuthority: new AgentMuxCreationAuthority({
  stateDirectory: join(root, 'target-authority'), runtimeId: query.expectedRuntimeId
}) })
const graph = () => readFile(join(root, 'spatial.json'), 'utf8')
const before = await graph()
let controls = 0
const forbid = async () => { controls++; throw new Error('A creation reader cannot control a Run.') }
Object.assign(client.kernel, { connect: forbid, start: forbid, input: forbid, stop: forbid })
const server = new AgentMuxControlServer({ socketPath: join(root, 'reopened.sock'), coreClients: () => [{ hostId: 'local', client }] })
let rpc
try {
  await server.start()
  rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  const result = await rpc.call('agent.creation.path', query)
  console.log(JSON.stringify({ pid: process.pid, controls, result, graphUnchanged: before === await graph() }))
} finally { await rpc?.dispose(); await server.stop(); await client.dispose() }
