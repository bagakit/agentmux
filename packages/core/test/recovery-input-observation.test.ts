import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { composeAgentPrompt } from '../src/agent-outbound-message.js'
import { DEFAULT_AGENT_CONTINUITY_POLICY, type AgentMuxContinuityOperation } from '../src/agent-session-recovery/continuity-contract.js'
import type { AgentSessionContinuityInputs } from '../src/agent-session-recovery/input.js'
import type { AgentMuxAgentSessionRegistry } from '../src/agent-session-registry.js'
import type { AgentMuxStoredAgentSession } from '../src/types.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'

const digest = (text: string) => createHash('sha256').update(text).digest('base64url')

it('reconciles the exact retained input without encoding its body or keeping a settled observer', async () => {
  const h = await rpcOwnerFixture(['recipient'])
  const core = h.client as unknown as {
    registry: AgentMuxAgentSessionRegistry
    recovery: { continuityInputs: AgentSessionContinuityInputs }
    publishSession(session: AgentMuxStoredAgentSession): void
  }
  const owner = core.recovery.continuityInputs
  const { agentSessionId, run } = core.registry.get('recipient')
  const key = { kind: 'prompt', agentSessionId, expectedRun: run, submissionId: 'original-input' } as const
  const body = '原来的输入正文。Original retained input. '.repeat(2048).trim()
  const prompt = composeAgentPrompt(body, undefined).text
  const nativeTarget = { kind: 'provider', providerId: 'codex', sessionId: 'original-native' } as const
  const previousRun = { runId: 'previous-run' }, observedAt = Date.now()
  const evidence = { kind: 'run-ended', state: 'exited', observedAt } as const
  const operation: AgentMuxContinuityOperation = {
    operationId: 'original-recovery', agentSessionId, trigger: 'startup', policy: DEFAULT_AGENT_CONTINUITY_POLICY,
    previousRun, newRun: run, nativeTarget, admittedAt: observedAt, observedAt, rechecks: 0,
    kind: 'resumed', reason: 'provider-native-resume', evidence, interruptedWorking: true,
    recoveryDelivery: {
      key, context: { agentSessionId, previousRun, newRun: run, nativeTarget, interruptedWorking: true,
        runEvidence: evidence, previousInput: { scope: 'typed-prompt', outcome: 'none' } },
      phase: 'dispatching', observedAt, reason: 'original-input-dispatching',
      reminder: { selected: false, status: 'not-selected', text: '', digest: digest('') },
      continuation: { selected: true, status: 'dispatching', text: body, digest: digest(body) }
    }
  }
  const admission = {
    operationId: 'original-pty-operation', submissionId: key.submissionId, inputKey: key, transport: 'pty' as const,
    startByte: 0, endByte: Buffer.byteLength(prompt), acknowledged: false,
    intent: { run, ownerInstanceId: 'original-core', prompt, plan: { kind: 'single-phase' as const, data: prompt }, message: { userContent: body } }
  }
  const delivery = () => core.registry.get(agentSessionId).continuityOperations?.[operation.operationId]?.recoveryDelivery
  const inspect = vi.spyOn(h.client, 'inspectAgentPromptSubmission')
  const stringify = vi.spyOn(JSON, 'stringify')
  try {
    const saved = await core.registry.update(agentSessionId, run, current => ({
      ...current, retiredRuns: [previousRun], nativeHandle: nativeTarget, updatedAt: current.updatedAt + 1,
      continuityOperations: { [operation.operationId]: operation }, promptCompletionAdmission: admission
    }))
    owner.restore([saved])
    core.publishSession(saved)
    await expect.poll(() => delivery()?.phase).toBe('unknown')
    const inspectionCount = inspect.mock.calls.length

    // The committed record is replaced on update, even if the eight input facts stay equal.
    const unchanged = await core.registry.update(agentSessionId, run, current => ({ ...current, updatedAt: current.updatedAt + 1 }))
    core.publishSession(unchanged)
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(inspect).toHaveBeenCalledTimes(inspectionCount)

    const acknowledged = await core.registry.update(agentSessionId, run, current => ({
      ...current, updatedAt: current.updatedAt + 1, promptCompletionAdmission: { ...admission, acknowledged: true }
    }))
    core.publishSession(acknowledged)
    await expect.poll(() => delivery()?.receipt).toMatchObject({ key, status: 'terminal-confirmed' })
    const readBack = await h.client.inspectAgentPromptSubmission(key)
    expect(readBack?.admission?.intent?.message?.userContent).toBe(body)
    expect(h.rawInput).not.toHaveBeenCalled()

    const factsEncoding = stringify.mock.results.some(result => result.type === 'return' &&
      typeof result.value === 'string' && result.value.startsWith('[{"runId":"run-recipient"}') && result.value.includes(body))
    expect(factsEncoding).toBe(false)
    expect(Reflect.get(owner, 'tracked').has(agentSessionId)).toBe(false)
  } finally {
    stringify.mockRestore()
    inspect.mockRestore()
    await h.close()
  }
})
