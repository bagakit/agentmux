import { defineConfig } from 'vitest/config'
import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { relative, resolve } from 'node:path'
import base from './a2a-resumed-inbox.config.mts'
import mailbox from './vitest.input-mailbox.config.mts'

const root = resolve(import.meta.dirname, '../../..')
const mutation = process.env.AGENTMUX_SESSION_INPUT_MUTATION
const edits: Record<string, Array<{ path: string; before: string; after: string }>> = {
  'forget-committed-wait': [{ path: 'packages/core/src/client.ts',
    before: 'if (!savedInput) throw error', after: 'throw error' }],
  'dispatch-without-durability': [{ path: 'packages/core/src/client.ts',
    before: 'const saved = context.confirmPersistence\n      ? (await this.messageQueue.observeInput({ key }, true))?.entry\n      : await this.messageQueue.inspectInput({ key })',
    after: 'const saved = await this.messageQueue.inspectInput({ key })' }],
  'discard-submit-receipt': [{ path: 'packages/core/src/public-rpc-service.ts',
    before: "const observed = receipt && 'key' in receipt ? receipt : await scope.client.inspectAgentInput({key})",
    after: "const observed = await scope.client.inspectAgentInput({key}) ?? (receipt && 'key' in receipt ? receipt : undefined)" }],
  'retry-mutable-native-target': [{ path: 'packages/core/src/client.ts',
    before: 'admissionIntent: validateAgentDirectedPromptTarget(input.admissionIntent)',
    after: 'admissionIntent: { ...input.admissionIntent }' }],
  'duplicate-direct-message-append': [{ path: 'packages/core/src/public-rpc-service.ts',
    before: 'return { ...saved, inputReceipt }',
    after: `await appendGlobalMessage({ ...envelope, messageId, execution, sourceChannel,
      ...(sourceDevice ? { sourceDevice } : {}) }, queuePath, { admissionIntent: directIntent }); return { ...saved, inputReceipt }` }],
  'wrap-native-preclaim-yield': [{ path: 'packages/core/src/prompt-submission.ts',
    before: 'if (nativeClaimAttempted || (preclaim && error === preclaim.interruption)) return error',
    after: 'if (nativeClaimAttempted) return error' }],
  'reject-uncaptured-resume': [{ path: 'packages/core/src/client.ts',
    before: 'if (!saved && changedRun && !recovered) throw new AgentMuxError(',
    after: 'if (!saved && changedRun) throw new AgentMuxError(' }],
  'compare-receipt-with-old-run': [{ path: 'packages/core/src/rpc-native-codec.ts',
    before: 'original.agentSessionId !== key.agentSessionId || !isDeepStrictEqual(original.run, deliveryKey.expectedRun)',
    after: 'original.agentSessionId !== key.agentSessionId || !isDeepStrictEqual(original.run, key.expectedRun)' }],
  'storage-recheck-disabled': [{ path: 'packages/core/src/client.ts',
    before: 'if (delay !== undefined) {',
    after: 'if (false) {' }],
  'first-save-recheck-disabled': [{ path: 'packages/core/src/agent-input-storage.ts',
    before: 'const wait = INPUT_INTAKE_RETRY_DELAYS[retries]',
    after: 'const wait = undefined' }],
  'write-on-exact-read': [{ path: 'packages/core/src/agent-global-message-queue.ts',
    before: 'return this.readInputSnapshot(async () => this.selectedInput(selector))',
    after: 'return this.withLock(async () => this.selectedInput(selector), true)' }],
  'skip-successor-after-stop': [{ path: 'packages/core/src/client.ts',
    before: 'else if (interruptedRecheck && !this.inputWaitingDisposed) void this.scheduleInputWaiting(ref.key.agentSessionId)',
    after: 'else if (false) void this.scheduleInputWaiting(ref.key.agentSessionId)' }],
  'original-run': [{ path: 'packages/core/src/client.ts',
    before: 'const deliveryKey = { ...agentInputDeliveryKey(saved.control), expectedRun: { ...selected.run } } as AgentPromptInputKey',
    after: 'const deliveryKey = { ...agentInputDeliveryKey(saved.control), expectedRun: { ...key.expectedRun } } as AgentPromptInputKey' }],
  'unverified-target': [{ path: 'packages/core/src/client.ts',
    before: 'matchesProviderNativeSessionTarget(expected.nativeHandle, session.nativeHandle) &&\n      sessionSemanticResumeSourceRuns(session).includes(intent.key.expectedRun.runId)',
    after: 'true' }],
  'cold-authority': [
    { path: 'packages/core/src/agent-input-wait.ts',
      before: "intent.source.recoveryAuthorization === 'local-human' && intent.source.inputContext === undefined &&",
      after: 'intent.source.inputContext === undefined &&' }
  ],
  'missing-delivery-binding': [{ path: 'packages/core/src/agent-global-message-queue.ts',
    before: "control: { ref, state: 'dispatch-authorized', gateId, ...(deliveryKey ? { deliveryKey } : {}), ...(current.control.retry ? { retry: current.control.retry } : {}), at: Date.now() }",
    after: "control: { ref, state: 'dispatch-authorized', gateId, ...(current.control.retry ? { retry: current.control.retry } : {}), at: Date.now() }" }],
  'event-only-target-recovery': [{ path: 'packages/core/src/client.ts',
    before: "recheckTarget = recorded && transientTarget && reason.wake === 'session-restored'", after: 'recheckTarget = false' }],
  'late-target-release': [{ path: 'packages/core/src/client.ts',
    before: 'targetChanged ||= !sameRun(current.run, attemptRun)', after: 'targetChanged ||= false' }]
}
if (mutation && !edits[mutation]) throw new Error('Unknown Session input recovery source mutation: ' + mutation)
export default defineConfig({ ...base, plugins: [...(base.plugins ?? []), ...(mailbox.plugins ?? []), {
  name: 'session-input-recovery-source', enforce: 'pre', transform(source, id) {
    const path = relative(root, id.split('?')[0]!)
    let code = source
    for (const edit of mutation ? edits[mutation]! : []) {
      if (edit.path !== path) continue
      if (code.split(edit.before).length !== 2) throw new Error('Session input recovery mutation needs one exact source anchor: ' + path)
      code = code.replace(edit.before, edit.after)
    }
    const hash = (value: string) => createHash('sha256').update(value).digest('hex')
    if (process.env.AGENTMUX_SESSION_INPUT_LOADED && path.startsWith('packages/') && !path.includes('/node_modules/'))
      appendFileSync(process.env.AGENTMUX_SESSION_INPUT_LOADED, JSON.stringify({ path,
        originalSHA256: hash(source), sha256: hash(code), ...(code === source ? {} : { mutation }) }) + '\n')
    if (code !== source) return { code, map: null }
  }
}], test: { ...base.test, include: ['packages/core/test/session-input-recovery.test.ts',
  ...(process.env.AGENTMUX_SESSION_INPUT_REGRESSION === '1' ? ['packages/core/test/current-terminal-input.test.ts',
    'packages/core/test/agent-input-mailbox.test.ts', 'packages/core/test/a2a-resumed-inbox.test.ts',
    'packages/core/test/agent-global-message-queue-pressure.test.ts', 'packages/core/test/message-journal-namespace.test.ts'] : [])],
  testTimeout: 10_000 } })
