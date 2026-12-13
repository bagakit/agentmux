import { inputKeys } from './agent-input-engine.js'
import type { AgentPromptInputKey as InputKey } from './agent-prompt-condition.js'
import type { AgentInputWaitRef as WaitRef } from './agent-input-wait.js'
import { canClaim, TransportAttempt } from '@agentmux/message-engine'
import type { DurableAgentMuxMessageQueue } from './agent-global-message-queue.js'
import { agentPromptNotApplied } from './agent-prompt-condition.js'
import type { AgentPromptInputControl } from './prompt-submission.js'
import type { AgentPromptSubmissionRecord } from './types.js'

type Gate = NonNullable<AgentPromptInputControl['authorizeDispatch']>

export type RetainedInputGate = { gateId: string; through: import('./agent-input-conversation.js').AgentInputJournalCut }

/** PTY, Native and launch writers all enter through the same durable claim boundary.
 * The caller keeps the real Store lease until its exact Session claim settles. */
export function agentInputTransport(options: {
  queue: DurableAgentMuxMessageQueue
  ref: WaitRef
  key: InputKey
  signal: AbortSignal
  handoff?: RetainedInputGate
  assertTarget(): Promise<void>
  inspect(key: InputKey): Promise<AgentPromptSubmissionRecord | null>
}) {
  const { queue, ref, key, signal, handoff, assertTarget, inspect } = options
  let requestedCarrier: Parameters<Gate>[1] | undefined
  const attempt = new TransportAttempt(inputKeys, ref, key, handoff?.gateId)
  return {
    get requestedCarrier() { return requestedCarrier },
    get authorized() { return attempt.authorized },
    get declined() { return attempt.declined },
    run<T>(submit: (authorize: Gate) => Promise<T>): Promise<T> {
      return attempt.run<Parameters<Gate>, T>({
        authorize: ([lease, carrier]) => {
          requestedCarrier = carrier
          return queue.authorizeInputDispatch(ref, signal, {
            key, assertTarget,
            claimsAbsent: control => canClaim<InputKey, AgentPromptSubmissionRecord>(inputKeys, control, key, {
              inspect, claim: record => record.admission,
              whollyRefused: prior => Boolean(prior.admission && agentPromptNotApplied({
                run: prior.run, promptCompletionAdmission: prior.admission,
                ...(prior.terminalPromptSubmission ? { terminalPromptSubmission: prior.terminalPromptSubmission } : {})
              }))
            })
          }, { lease, carrier, ...(handoff && { continueOriginalGate: handoff.gateId, handoffThrough: handoff.through }) })
        },
        submit: authorize => submit((lease, carrier) => authorize([lease, carrier]))
      })
    }
  }
}
