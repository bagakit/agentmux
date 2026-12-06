import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { moteScheduleInputOperationId } from '@agentmux/core/schedule-rpc'
import { createMoteScheduleThreads } from '../../src/mote-schedule-threads.js'

const [root, releaseLaunch, releaseSubmit, eventsPath, mode] = process.argv.slice(2)
const path = join(root!, 'threads.sqlite')
const sessionId = 'session-original'
const run = { runId: 'run-original' }
const operationId = moteScheduleInputOperationId('clock', 10)

const event = (kind: string, details: Record<string, unknown> = {}) => {
  appendFileSync(eventsPath!, JSON.stringify({ pid: process.pid, kind, ...details }) + '\n')
}
const waitFor = async (file: string) => {
  while (!existsSync(file)) await delay(10)
}

const key = { kind: 'prompt' as const, agentSessionId: sessionId, expectedRun: run, submissionId: operationId }
const receipt = () => {
  const ref = { key, waitGeneration: 1 }
  return { key, ref, persistence: 'confirmed' as const, control: { ref, state: 'enabled' as const, at: 1 },
    admission: null, status: 'admitted' as const }
}
const client = {
  listHostExecutors: async () => ({ runtimeId: 'runtime', executors: [{ executorId: 'fixture', availability: 'available' }] }),
  readAgentInputEpoch: async () => 'epoch-original',
  readAgentIdentity: async () => null,
  adoptAgentIdentitySession: async () => ({ currentSessionId: sessionId }),
  ensureAgentContinuity: async () => ({ kind: 'resumed' as const, session: { agentSessionId: sessionId, run, workspacePath: root, inputEpoch: 'epoch-original' } }),
  inspectAgentCreation: async (id: string) => ({ kind: 'agent' as const, agentSessionId: id, executorId: 'fixture',
    workspacePath: root, run, inputEpoch: 'epoch-original' }),
  inspectAgentInput: async () => {
    try { return JSON.parse(readFileSync(join(root!, 'receipt.json'), 'utf8')) }
    catch { return undefined }
  },
  submitAgentPrompt: async () => {
    event('submit-start')
    if (mode === 'crash-after-submit-marker') process.exit(0)
    await waitFor(releaseSubmit!)
    writeFileSync(join(root!, 'receipt.json'), JSON.stringify(receipt()), { flag: 'wx' })
    return undefined
  },
  rejoinAgentInputWaiting: async () => receipt()
}

const launch = async (_work: unknown, creationOperationId: string) => {
  event('launch-start', { creationOperationId })
  await waitFor(releaseLaunch!)
  event('launch-complete')
  return sessionId
}

const work = {
  kind: 'internal' as const,
  thread: 'shared' as const,
  mote: { spaceId: 'mote', zoneId: 'zone', expectedResource: { hostId: 'local', workspaceId: 'work', workspacePath: root } }
}

try {
  const owner = createMoteScheduleThreads({ path, client: () => client as never,
    resource: async () => ({ path: root!, moteId: 'mote-id', executors: () => ['fixture'] }), launch })
  if (mode === 'reconcile') {
    process.stdout.write(JSON.stringify(await owner.reconcileOccurrence('clock', 10)))
  } else {
    const beforeSubmit = mode === 'crash-before-submit-marker' ? () => {
      event('before-submit')
      process.exit(0)
    } : undefined
    const result = await owner.dispatch(work, 'Concurrent dispatch', { scheduleId: 'clock', occurrenceAt: 10, operationId },
      async () => {}, false, root!, undefined, undefined, undefined, undefined, beforeSubmit)
    process.stdout.write(JSON.stringify(result))
  }
} catch (error) {
  process.stderr.write(JSON.stringify({ name: (error as Error).name, message: (error as Error).message, code: (error as { code?: string }).code }))
  process.exitCode = 1
}
