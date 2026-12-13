import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { DurableAgentMuxMessageQueue } from '../../src/agent-global-message-queue.ts'

const [path, side, payload] = process.argv.slice(2)

// Both owners reach the same boundary before competing. The parent bounds
// the worker lifetime, including a peer that failed during startup.
async function meet(stage) {
  writeFileSync(path + '.' + stage + side, '')
  while (!existsSync(path + '.' + stage + (1 - Number(side)))) await delay(5)
}

async function compete({ collision, first, second }) {
  const queue = new DurableAgentMuxMessageQueue(path)
  let checks = 0
  const dispatch = ({ ref, retry }) => queue.authorizeInputDispatch(ref, undefined, {
    key: { ...ref.key, attemptId: retry.attemptId },
    assertTarget: async () => {}, claimsAbsent: async () => { checks++; return true }
  })
  await meet('open')
  await assert.rejects(queue.savePromptInput(collision), { code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
  const waiting = await queue.readRestorablePromptInputs()
  await meet('dispatch')
  const gate = await dispatch(first)
  await meet('cancel')
  const race = side === '0' ? await queue.stopInputWaiting(second.ref, 'stop-once', false) : await dispatch(second)
  return { refs: waiting.map(entry => entry.control.ref), gate, race, checks }
}

async function recoverNative() {
  const { AgentMuxClient } = await import('../../src/client.ts')
  const { AgentMuxFileAgentSessionStore } = await import('../../src/agent-session-store.ts')
  const root = dirname(path), run = { runId: 'original-run' }
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const key = { kind: 'prompt', agentSessionId: 'recipient', expectedRun: run, submissionId: 'original-input' }
  const store = new AgentMuxFileAgentSessionStore(path + '.sessions')
  if (side === 'seed') await store.compareAndSwap(null, {
    kind: 'agent', agentSessionId: key.agentSessionId, providerId: 'grok', executorId: 'grok', hostId: 'local',
    workspacePath: root, run, retiredRuns: [], nativeHandle: { kind: 'provider', providerId: 'grok', sessionId: 'original-native' },
    hookBindingId: 'fixture-hook', hookToken: 'fixture-token', createdAt: 1, updatedAt: 1
  })
  const client = new AgentMuxClient({ store })
  await client.registry.load('local')
  client.connected = true
  client.kernel.isConnected = () => true
  client.kernel.identity = () => ({ daemonInstanceId: 'fixture-runtime', protocolVersion: 1, buildIdentity: 'fixture' })
  client.kernel.status = async runId => ({ runId, lifecycleOperationId: null, program: 'grok', args: [], workspacePath: root,
    pid: 1234, state: { type: 'running' }, cols: 80, rows: 24, acceptedInputBytes: 0, latestOutputBytes: 0, firstAvailableByte: 0, nativeService: null })
  client.kernel.connect = client.kernel.input = async () => { throw Error('Unexpected Runtime I/O') }
  client.providers.get('grok').prepareNativeInput = async (_, target) => ({
    plan: { kind: 'native-rpc', protocolId: 'fixture-native', sourceId: JSON.stringify([target.providerId, target.nativeSessionId]),
      actorId: 'original-actor', threadId: target.nativeSessionId, operation: 'start-or-steer' },
    assertCurrent: async () => {}, dispose: async () => {},
    send: async (prompt, plan) => {
      // This sink deliberately has no deduplication. Count every physical call.
      appendFileSync(path + '.effects', JSON.stringify({ pid: process.pid, prompt, plan }) + '\n')
      return { outcome: 'admitted', turnId: 'original-turn' }
    }
  })
  if (side === 'seed') {
    const queue = client.messageQueue, authorize = queue.authorizeInputDispatch.bind(queue)
    queue.authorizeInputDispatch = async (...args) => {
      const link = await authorize(...args)
      assert.ok(link)
      writeFileSync(path + '.gate', JSON.stringify(link))
      process.exit(0) // Interrupt this private owner before it can claim or send.
    }
    await client.submitAgentPrompt({ agentSessionId: key.agentSessionId, expectedRun: run, operationId: key.submissionId,
      prompt: 'Original claim once', authorHuman: true, execution: 'immediate', admissionIntent: { kind: 'session-conversation' } })
    await client.inputWaitingRecipients.waitForIdle()
    throw Error('Original owner never reached its gate')
  }

  const before = await client.inspectAgentInput({ key })
  const claim = store.withPromptSubmission.bind(store)
  let lease
  store.withPromptSubmission = async (id, operation) => {
    await meet('claim')
    try {
      return await claim(id, async () => {
        lease = 'acquired'
        await meet('lease') // Hold the real Store lease until the other owner tried it.
        return operation()
      })
    } catch (error) {
      if (error.code === 'AGENT_PROMPT_SUBMISSION_BUSY') { lease = 'busy'; await meet('lease') }
      throw error
    }
  }
  const rejoin = async () => {
    await client.rejoinAgentInputWaiting({ ref: before.ref, scope: 'wake-only' })
    await client.inputWaitingRecipients.waitForIdle()
  }
  await rejoin()
  await meet('settled')
  await rejoin()
  const after = await client.inspectAgentInput({ key })
  await client.dispose()
  return { lease, before, after }
}

const result = payload ? await compete(JSON.parse(payload)) : await recoverNative()
console.log(JSON.stringify({ pid: process.pid, ...result }))
