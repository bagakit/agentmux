import { createCrashSession } from './packed-crash-session.mjs'
import assert from 'node:assert/strict'
import {
  AgentMuxFileAgentSessionStore,
  connectLocalAgentMux
} from '@agentmux/core'

const operationId = 'crash-response'
// Only interrupt the durable acknowledgement. The original callback must actually
// reach the CLI, which validates its decision and exits before this owner crashes.
class CrashBeforeDecisionAck extends AgentMuxFileAgentSessionStore {
  async compareAndSwapMetadata(expected, next, ...args) {
    const before = expected?.interactionOperations?.[operationId]
    const after = next?.interactionOperations?.[operationId]
    if (before?.delivery !== 'unknown' || after?.delivery !== 'hook-written') {
      return super.compareAndSwapMetadata(expected, next, ...args)
    }
    assert.deepEqual(before.run, session.run)
    assert.equal(before.expectedRequest.id, request.id)
    assert.equal(before.inputByteRange, undefined)
    assert.deepEqual((await this.readMetadata(session.agentSessionId)).interactionOperations[operationId], before)
    for (;;) {
      const run = (await client.listRuns()).find(item => item.runId === session.run.runId)
      assert.ok(run)
      if (run.state === 'exited') {
        assert.equal(run.exitCode, 0)
        assert.equal(run.acceptedInputBytes, inputCursor)
        process.stdout.write(JSON.stringify({
          type: 'interaction-callback-written-before-store-ack', receipt: before, inputCursor
        }) + '\n', () => process.exit(94))
        await new Promise(() => {})
      }
      await new Promise(resolve => setTimeout(resolve, 10))
    }
  }
}

const client = await connectLocalAgentMux({ store: new CrashBeforeDecisionAck() })
const session = await createCrashSession(client, {
  agentSessionId: 'codex-interaction-response-crash',
  createOperationId: 'packed-interaction-response-crash-create',
  prompt: 'request permission',
  env: {
    AGENTMUX_FAKE_PERMISSION_REQUEST: 'callback',
    AGENTMUX_FAKE_EXIT_AFTER_PERMISSION: '1'
  }
})

let request
for (let attempt = 0; attempt < 400; attempt += 1) {
  request = client.agentSession(session.agentSessionId).pendingInteraction?.request
  if (request) break
  await new Promise((resolve) => setTimeout(resolve, 10))
}
if (!request || request.kind !== 'permission') {
  throw new Error('Timed out waiting for the typed permission request')
}

assert.equal(request.permissionHook.receiptId, request.id)
const inputCursor = (await client.statusAgent(session.agentSessionId)).run.acceptedInputBytes
assert.equal(inputCursor, session.terminalHandshake.inputByteRange.endByte)
await client.respondAgentInteraction({
  agentSessionId: session.agentSessionId,
  expectedRun: session.run, operationId, expectedRequest: request,
  response: {
    kind: 'permission',
    requestId: request.id,
    decision: { outcome: 'selected', optionId: 'allow-once' }
  }
})
throw new Error('Interaction response unexpectedly survived the crash checkpoint')
