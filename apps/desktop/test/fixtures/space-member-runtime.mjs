import { join } from 'node:path'
import { AgentMuxSpatialStateStore, startHeadlessAgentMux } from '@agentmux/core'

const owner = await startHeadlessAgentMux({
  socketPath: join(process.env.AGENTMUX_RUNTIME_DIRECTORY, 'headless.sock'),
  service: { spatialState: new AgentMuxSpatialStateStore(join(process.env.AGENTMUX_STATE_DIRECTORY, 'spatial.json')) }
})
process.stdout.write(JSON.stringify({ owner: owner.ownerIdentity(), socketPath: owner.socketPath }) + '\n')
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void owner.stop() })
