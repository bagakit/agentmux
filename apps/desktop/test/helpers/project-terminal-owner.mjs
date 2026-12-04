import { join } from 'node:path'
import { startHeadlessAgentMux } from '../../../../packages/core/src/index.ts'
import { AgentMuxSpatialStateStore } from '../../../../packages/core/src/spatial-state.ts'

// The private Headless fixture supplies a fresh durable owner, home and daemon.
const spatialState = new AgentMuxSpatialStateStore(join(process.env.AGENTMUX_STATE_DIRECTORY, 'project.json'))
await spatialState.registerFolder({ id: 'project', hostId: 'local', name: 'Project', path: process.env.HOME })
const owner = await startHeadlessAgentMux({ socketPath: join(process.env.AGENTMUX_RUNTIME_DIRECTORY, 'headless.sock'),
  service: { spatialState }, automaticBackups: false })
process.stdout.write(JSON.stringify({ owner: owner.ownerIdentity(), socketPath: owner.socketPath }) + '\n')
process.once('SIGTERM', () => { void owner.stop() })
process.once('SIGINT', () => { void owner.stop() })
