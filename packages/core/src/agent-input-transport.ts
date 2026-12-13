import { canClaim, TransportAttempt, type InputKey, type WaitRef } from '@agentmux/message-engine'
import type { DurableAgentMuxMessageQueue } from './agent-global-message-queue.js'
import { agentPromptNotApplied } from './agent-prompt-condition.js'
import type { AgentPromptInputControl } from './prompt-submission.js'
import type { AgentPromptSubmissionRecord } from './types.js'

type Gate = NonNullable<AgentPromptInputControl['authorizeDispatch']>

/** PTY, Native and launch writers all enter through the same durable claim boundary.
 * The caller keeps the real Store lease until its exact Session claim settles. */
export function agentInputTransport(options: {
  queue: DurableAgentMuxMessageQueue
  ref: WaitRef
  key: InputKey
  signal: AbortSignal
  retainedGate?: string
  assertTarget(): Promise<void>
  inspect(key: InputKey): Promise<AgentPromptSubmissionRecord | null>
}) {
  const { queue, ref, key, signal, retainedGate, assertTarget, inspect } = options
  const attempt = new TransportAttempt(ref, key, retainedGate)
  return {
    get authorized() { return attempt.authorized },
    get declined() { return attempt.declined },
    run<T>(submit: (authorize: Gate) => Promise<T>): Promise<T> {
      return attempt.run<Parameters<Gate>, T>({
        authorize: ([lease, carrier]) => queue.authorizeInputDispatch(ref, signal, {
          key, assertTarget,
          claimsAbsent: control => canClaim<AgentPromptSubmissionRecord>(control, key, {
            inspect, claim: record => record.admission,
            whollyRefused: prior => Boolean(prior.admission && agentPromptNotApplied({
              run: prior.run, promptCompletionAdmission: prior.admission,
              ...(prior.terminalPromptSubmission ? { terminalPromptSubmission: prior.terminalPromptSubmission } : {})
            }))
          })
        }, { lease, carrier, ...(retainedGate ? { continueOriginalGate: true as const } : {}) }),
        submit: authorize => submit((lease, carrier) => authorize([lease, carrier]))
      })
    }
  }
}
