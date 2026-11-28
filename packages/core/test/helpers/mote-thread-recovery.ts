import { DEFAULT_AGENT_CONTINUITY_POLICY } from '../../src/agent-session-recovery/continuity-contract.js'
import type { MoteDialogueInputInspection, MoteDialogueInputRoute } from '../../src/mote/dialogue.js'

/** Match the two distinct RPC observations of a stopped Main. No synthetic waiting receipt. */
export function threadRecoveryFixture(source: Pick<MoteDialogueInputRoute, 'identity' | 'reference' | 'roleRevision' | 'operationId'>,
  previousRun: { runId: string }, prompt: string) {
  const { operationId, reference: { sessionId: agentSessionId } } = source
  const recoveryOperationId = 'mote-thread-resume-' + '1'.repeat(64)
  const key = { kind: 'prompt' as const, agentSessionId, expectedRun: previousRun, submissionId: operationId }
  const route = { ...source, key, recoveryOperationId, admittedAt: 1, runtimeId: 'original-runtime', intentDigest: 'a'.repeat(64) }
  const rejected: MoteDialogueInputInspection = { route, record: null, input: null, recovery: null, retryRecovery: true }
  const newRun = { runId: 'resumed-main' }, lifecycleOperationId = 'original-lifecycle'
  const launch = { input: { submissionId: operationId, prompt, authorHuman: true }, prompt, digest: 'original-digest',
    message: { userContent: prompt, authorHuman: true, sourceChannel: 'message-tool' }, delivery: 'launch',
    lifecycleOperationId, state: 'launch-carried', key: { ...key, expectedRun: newRun },
    receipt: { kind: 'runtime-launch', operationId: lifecycleOperationId, run: newRun, observedAt: 2 } } as const
  const carried: MoteDialogueInputInspection = { route, input: null, record: { agentSessionId, run: newRun, launch },
    recovery: { operationId: recoveryOperationId, agentSessionId, trigger: 'input', policy: { ...DEFAULT_AGENT_CONTINUITY_POLICY },
      previousRun, newRun, admittedAt: 1, observedAt: 2, rechecks: 0, kind: 'resumed', reason: 'explicit-request',
      evidence: { kind: 'run-ended', state: 'interrupted', observedAt: 1 }, launchInput: launch } }
  return { rejected, carried }
}
