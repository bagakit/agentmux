import { join } from 'node:path'
import { mock } from 'node:test'
import type { ContextSignal, ContextSource } from '@agentmux/core'
import { type MoteWorkOccurrence, unconfirmedScheduleHistory } from '@agentmux/core/schedule-rpc'
import { AgentMuxControlServer } from '../../../../packages/core/src/public-rpc-server.js'
import { createHostContext } from '../../../host/src/context/index.js'

type Submission = MoteWorkOccurrence & { threadId: string; agentSessionId: string }
export type ContextPoll = { now: number; message?: ContextSignal; accepted?: Submission }
export type ContextObservations = {
  pid: number
  collections: { source: ContextSource; cursor: string | null }[]
  dispatches: Submission[]
  inspections: { scheduleId: string; occurrenceAt: number; threadId: string | null; agentSessionId: string }[]
  sends: number
}

const [directory, start] = process.argv.slice(2)
if (!directory || !start || !process.send) throw new Error('Expected a private Settings Host and a parent channel')
const observations: ContextObservations = { pid: process.pid, collections: [], dispatches: [], inspections: [], sends: 0 }
let incoming: ContextSignal | undefined, accepted: Submission | undefined
mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Number(start) })
const host = createHostContext({
  path: join(directory, 'user-context.sqlite'), configurationPath: join(directory, 'config.json'),
  main: {
    async readCurrentMoteMain(target) {
      return { target, identity: { hostId: 'local', moteId: 'settings-mote' }, status: 'ready',
        current: null, roleRevision: 'original', documentRevision: null, resource: null, issue: null }
    },
    async assertCurrent() {}
  },
  agentAudience: async () => ({ async assertOwnAgent(_target, caller) { await caller.assertCurrent?.() } }),
  channels: [{
    adapterId: 'fixture', capabilities: ['account', 'history', 'automation'],
    account: async () => 'original-account',
    async collect(source, cursor, check) {
      observations.collections.push({ source, cursor })
      await check()
      return { cursor: String(Number(cursor) + 1), more: false, events: incoming ? [incoming] : [] }
    },
    async send() {
      observations.sends++
      throw new Error('No external delivery in Settings')
    }
  }]
})
host.runner.start({
  resource: async work => ({ path: work.mote.expectedResource.workspacePath }),
  threads: {
    isDispatching: () => false,
    inspectOccurrence: () => undefined,
    async dispatch(_work, _body, tick, check, _report, _path, _authorize, _original, _agent, verify, beforeSubmit) {
      const destination = { threadId: 'private-thread', agentSessionId: 'private-worker' }
      observations.dispatches.push({ ...tick, ...destination })
      await check()
      await verify!(destination.agentSessionId)
      await beforeSubmit!({ threadId: destination.threadId, inputKey: { kind: 'prompt', agentSessionId: destination.agentSessionId,
        expectedRun: { runId: 'private-run' }, submissionId: tick.operationId } })
      throw new Error('Lost acknowledgement after submission')
    },
    async resumeWaiting(_work, scheduleId, occurrenceAt, expected, check, verify) {
      await check()
      await verify(expected.agentSessionId)
      observations.inspections.push({ scheduleId, occurrenceAt, threadId: expected.threadId, agentSessionId: expected.agentSessionId })
      return { agentSessionId: expected.agentSessionId, ...(expected.threadId && { threadId: expected.threadId }), accepted: false }
    },
    async reconcileOccurrence(scheduleId, occurrenceAt) {
      if (accepted?.scheduleId === scheduleId && accepted.occurrenceAt === occurrenceAt)
        return { threadId: accepted.threadId, agentSessionId: accepted.agentSessionId, accepted: true }
    },
    readHistory: async query => unconfirmedScheduleHistory(query)
  }
})
const server = new AgentMuxControlServer({
  socketPath: join(directory, 'rpc'), userContext: host.owner, automationHooks: host.automationHooks
})
try {
  await server.start()
  process.on('message', async (poll: ContextPoll) => {
    mock.timers.setTime(poll.now)
    incoming = poll.message
    accepted = poll.accepted
    await host.runner.poll()
    process.send!(observations)
  })
  await new Promise<void>(resolve => {
    process.once('disconnect', resolve)
    process.send!(observations)
  })
} finally {
  try { await server.stop() }
  finally { host.close(); mock.timers.reset() }
}
