import { join } from 'node:path'
import { AgentMuxClient, AgentMuxFileAgentSessionStore } from '@agentmux/core'
import { createMoteScheduleThreads } from '../../src/mote-schedule-threads.js'

// Open the existing Host and Core journals in a cold process. No Runtime is started.
const [root, scheduleId, at] = process.argv.slice(2)
const client = new AgentMuxClient({ store: new AgentMuxFileAgentSessionStore(join(root!, 'sessions.json')) })
const noLaunch = async (): Promise<never> => { throw Error('Receipt reconciliation initiated work') }
try {
  const owner = createMoteScheduleThreads({ path: join(root!, 'threads.sqlite'), client: () => client, resource: noLaunch, launch: noLaunch })
  const before = owner.inspectOccurrence(scheduleId!, Number(at))
  const after = await owner.reconcileOccurrence(scheduleId!, Number(at))
  process.stdout.write(JSON.stringify({ pid: process.pid, before, after }))
} finally { await client.dispose() }
