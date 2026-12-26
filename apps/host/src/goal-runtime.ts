import { checkEndedGoalWorker, type GoalWorkerCheck, type GoalWorkerTarget } from '@agentmux/core/goal-responsibility'
import { renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { optionalInputEpoch, agentPromptNotApplied } from '@agentmux/core/prompt-condition'
import { isDeepStrictEqual } from 'node:util'
import { awaitUntilCancelled } from './await-until-cancelled.js'
import { automationRestoredFrom } from './goal-loop-execution.js'
import type { DemandSpaceMemberReference } from '@agentmux/demand/relations'
import type { GoalQualifiedAccess, GoalInspectionAccess } from '@agentmux/core/control'
import type { DemandQualifiedDispatchIntent } from '@agentmux/demand'
import type { AgentInputSubmissionReceipt, AgentInputWaitRef } from '@agentmux/core'

import { AutomaticInputNotDispatchedError } from './automatic-input-not-dispatched.js'
import { sameAutomaticInputSource } from '@agentmux/core/automatic-input-source'
import { formatAmuxTriggerNote, readAmuxTriggerNote } from '@agentmux/core/agent-outbound-message'
import { AgentMuxError, decideContinuousProgress, validateAgentPromptInputBinding, type AgentMuxClient,
  type AgentMuxAgentSession, type AgentMuxAgentCreationInspection, type AgentMuxAgentRuntimeStatus, type AgentMuxClientEvent,
  type AgentMuxRunRef, type AgentMuxRun, type AgentMuxRpcCallContext, type AgentPromptInputBinding,
  type AgentPromptExecution, type AgentPromptPreparationRetryFence,
  type AgentMessageChannel, type AgentPromptClaimQuery, type AgentPromptSubmissionRecord, type AgentTimelineSnapshot,
  type ContinuousProgressObservation, type ContinuousProgressTarget, type ContinuousProgressLoop,
  type AgentScheduleCheckInPolicy } from '@agentmux/core'
import { AGENT_SCHEDULE_CHECK_IN_GUIDANCE } from '@agentmux/core/schedule'
import type { AgentInputContextCaptureReference } from '@agentmux/core/agent-input-context-capture'
import type { DemandDispatch } from '@agentmux/demand'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import type { CheckInObservation } from './agent-schedule-check-in.js'
import { scheduleIntentPrompt } from '@agentmux/core/schedule-rpc'
import { readOriginalScheduledHistory, readOriginalScheduledInput } from './scheduled-input-source.js'

/** One explicit Goal operation borrows this exact original input carrier. */
export type GoalFiniteInputPort = {
  readCurrent(): Promise<{ runId: string; inputEpoch?: string }>
  submit(input: DemandQualifiedDispatchIntent): Promise<AgentInputSubmissionReceipt>
  inspectOriginal(input: DemandQualifiedDispatchIntent): Promise<AgentInputSubmissionReceipt | null>
  rejoinOriginal(input: DemandQualifiedDispatchIntent, ref: AgentInputWaitRef): Promise<AgentInputSubmissionReceipt>
  dispose(): Promise<void>
}
export type GoalFiniteInspectionPort = Pick<GoalFiniteInputPort, 'inspectOriginal' | 'dispose'>
export type GoalFiniteInspectionInput = { reference: DemandSpaceMemberReference; access: GoalInspectionAccess; originalRunId: string }
export type GoalFiniteAccessInput = { reference: DemandSpaceMemberReference; access: GoalQualifiedAccess; originalRunId?: string }

export type GoalAgentControl = { kind: 'agent'; hostId: string; agentSessionId: string; run: AgentMuxRunRef; expectedRuntimeId?: string }
export type GoalDispatchReference = { goalId: string; operationId: string; inputEpoch?: string }
export type GoalExecutionClient = AgentMuxClient | AgentMuxHostedClient

function isLocalInputOwner(hostId: string, client: GoalExecutionClient): client is AgentMuxClient {
  return hostId === 'local' && !('runtimeOwnerIdentity' in client)
}

type Automation = { completionId?: string; restoredFrom?: string; futureIntent?: { intentId: string; occurrenceAt: number };
  inputByte?: number; isCurrent(): boolean; onDispatch?(): void; signal: AbortSignal }
type Attention = { inputEpoch?: string; hostId: string; supervisorAgentSessionId: string; supervisorRunId: string; operationId: string; producer?: 'message'; expectedRuntimeId?: string }

/** The existing Goal mechanisms borrow typed Core operations, never an editor controller. */
export interface GoalRuntimePort {
  openFinite(input: GoalFiniteAccessInput, context: AgentMuxRpcCallContext): Promise<GoalFiniteInputPort>
  openFiniteInspection(input: GoalFiniteInspectionInput, context: AgentMuxRpcCallContext): Promise<GoalFiniteInspectionPort>
  spatialCreationCandidates(tabId: string, regionId: string): Promise<AgentMuxAgentSession[]>
  readInputEpoch(hostId: string): Promise<string | undefined>
  agentCreation(hostId: string, agentSessionId: string): Promise<AgentMuxAgentCreationInspection>
  checkEndedWorker(target: GoalWorkerTarget): Promise<GoalWorkerCheck>
  recoverGoalRecipient(target: GoalAgentControl & { expectedRuntimeId: string; inputEpoch?: string }, operationId: string, context: AgentMuxRpcCallContext): Promise<AgentMuxAgentRuntimeStatus>
  observeGoalAgent(hostId: string, agentSessionId: string): Promise<AgentMuxAgentRuntimeStatus>
  goalHostRuntimeId(hostId: string): Promise<string>
  locateGoalAgentHost(agentSessionId: string, expectedHostId?: string, verifiedHostIds?: readonly string[]): string
  resolveGoalAgent(agentSessionId: string, expectedHostId?: string, options?: { inspectAssignmentOpportunity: true }): Promise<{ hostId: string; status: AgentMuxAgentRuntimeStatus }>
  observeOriginalRun(hostId: string, runId: string): Promise<Pick<AgentMuxRun, 'runId' | 'state'>>
  observeCoreEvents(types: readonly AgentMuxClientEvent['type'][], listener: (hostId: string, event: AgentMuxClientEvent) => void,
    selectedHost?: string, attached?: (hostId: string) => void): () => void
  readMessageReminderCoverage(hostId: string, target: import('@agentmux/core').AgentMuxMessageReminderTarget): Promise<import('@agentmux/core').AgentMuxMessageReminderCoverage>
  submitFutureMessageReminder(hostId: string, input: import('@agentmux/core').AgentMuxFutureMessageReminder,
    signal: AbortSignal, assertCurrent?: () => Promise<void>): Promise<'covered' | 'attempted' | 'independent'>
  observeInputOccupation(listener: (control: GoalAgentControl) => void): () => void
  observeContinuousProgress(target: ContinuousProgressTarget & Pick<ContinuousProgressLoop, 'futureIntentId' | 'taskSource' | 'initialDelivery' | 'inputEpoch'>, tickId: string, now: number, signal?: AbortSignal): Promise<ContinuousProgressObservation>
  submitPrompt(control: GoalAgentControl, prompt: string, operationId: string, condition: AgentPromptInputBinding,
    automation?: Automation, choice?: { allowUncertainTurn?: true; execution?: AgentPromptExecution; preparationRetry?: AgentPromptPreparationRetryFence },
    authorHuman?: boolean, agentMuxNote?: string, sourceChannel?: AgentMessageChannel,
    inputContextCapture?: AgentInputContextCaptureReference, authority?: AgentMuxRpcCallContext): ReturnType<AgentMuxClient['submitAgentPrompt']>
  sessionTimeline(target: { hostId: string; agentSessionId: string }): Promise<AgentTimelineSnapshot>
  saveGoalAttention(input: Attention & { intentId: string; agentMuxNote: string }): Promise<void>
  disableGoalAttention(input: Omit<Attention, 'supervisorRunId'> & { intentId: string; agentMuxNote: string }): Promise<void>
  hasGoalInputClaim(query: AgentPromptClaimQuery, signal?: AbortSignal): Promise<boolean>
  inspectGoalAttention(input: Attention): Promise<AgentPromptSubmissionRecord | null>
  inspectGoalStart(input: DemandDispatch): Promise<AgentPromptSubmissionRecord | null>
  authorizeFutureIntent(target: ContinuousProgressTarget, context?: AgentMuxRpcCallContext): Promise<void>
  saveFutureIntent(loop: ContinuousProgressTarget & Pick<ContinuousProgressLoop, 'loopId' | 'futureIntentId' | 'creationOperationId' | 'managedSource' | 'managedScheduleNote' | 'prompt' | 'checkIn' | 'currentDefinition' | 'guidanceAdoptions' | 'inputEpoch' | 'subscription'>, active: boolean, context?: AgentMuxRpcCallContext): Promise<void>
  inspectFutureIntent(loop: ContinuousProgressLoop): Promise<{ active: boolean }>
  inspectInput(loop: ContinuousProgressLoop): Promise<import('@agentmux/core').ContinuousProgressInputReading | undefined>
  supersededInputWasUnclaimed(loop: ContinuousProgressLoop, signal: AbortSignal): Promise<boolean>
  readHistory?(loop: ContinuousProgressLoop, query: import('@agentmux/core').ScheduleHistoryQuery, context?: AgentMuxRpcCallContext): ReturnType<typeof readOriginalScheduledHistory>
  observeCheckIn(target: ContinuousProgressTarget, now: number, signal: AbortSignal): Promise<CheckInObservation>
  inspectContinuousProgressInitial(loop: ContinuousProgressLoop): Promise<'confirmed' | 'pending' | 'unconfirmed'>
}

/** An explicit adoption keeps any original platform context; an earlier frozen input is never recomposed. */
function adoptedSystemContext(base: string | undefined, guidance: string): string {
  const trigger = readAmuxTriggerNote(guidance)
  if (!trigger) return (base ?? '') + '\n\n' + guidance
  const original = base && (readAmuxTriggerNote(base)?.note ?? base)
  return formatAmuxTriggerNote(trigger.kind, [original, trigger.note].filter(Boolean).join('\n\n'))
}

export function createGoalRuntime(options: {
  openFinite?(input: GoalFiniteAccessInput, context: AgentMuxRpcCallContext): Promise<GoalFiniteInputPort>
  openFiniteInspection?(input: GoalFiniteInspectionInput, context: AgentMuxRpcCallContext): Promise<GoalFiniteInspectionPort>
  clients(): readonly { hostId: string; client: GoalExecutionClient }[]
  subscribeClients?(listener: () => void): () => void
  inputOccupied?(control: GoalAgentControl, signal?: AbortSignal): Promise<boolean>
  subscribeInputOccupation?(listener: (control: GoalAgentControl) => void): () => void
  checkIn(target: ContinuousProgressTarget, now: number, signal: AbortSignal): Promise<CheckInObservation>
}): GoalRuntimePort {
  const exact = (hostId: string) => {
    const matches = options.clients().filter(entry => entry.hostId === hostId)
    if (matches.length !== 1) throw new AgentMuxError('The original Goal execution Host is unavailable or ambiguous. Original input and healthy Agents are retained.', 'CONTROL_UNAVAILABLE')
    return matches[0]!.client
  }
  const locateGoalAgentHost = (sessionId: string, expectedHostId?: string, verifiedHostIds?: readonly string[]) => {
    const aliases = verifiedHostIds && new Set(verifiedHostIds)
    const seen = new Set<GoalExecutionClient>()
    const matches = options.clients().filter(entry => {
      if (expectedHostId !== undefined && entry.hostId !== expectedHostId) return false
      if (aliases?.has(entry.hostId)) {
        if (seen.has(entry.client)) return false
        seen.add(entry.client)
      }
      try { return entry.client.agentSession(sessionId).agentSessionId === sessionId } catch { return false }
    })
    // Only a signed operation can collapse exact return aliases. A namesake
    // Session at any other owner still makes an unqualified role ambiguous.
    if (aliases && matches.length && matches.every(match => aliases.has(match.hostId)))
      return matches[0]!.hostId
    if (matches.length !== 1) throw new AgentMuxError('The exact Goal Agent has no unique retained Host binding. Reconnect its original owner; no unrelated Host was probed.', 'CONTROL_UNAVAILABLE')
    return matches[0]!.hostId
  }
  const status = async (hostId: string, sessionId: string, options?: { inspectAssignmentOpportunity: true }) => {
    const client = exact(hostId), value = await client.statusAgent(sessionId, options)
    if (exact(hostId) !== client || value.session.agentSessionId !== sessionId || value.session.hostId !== 'local' && value.session.hostId !== hostId)
      throw new AgentMuxError('The original Goal execution owner changed during observation. Retain its exact Session and operation.', 'STALE_AGENT_SESSION')
    return { ...value, session: { ...value.session, hostId } }
  }
  const runtimeIdentity = async (client: GoalExecutionClient) =>
    'runtimeOwnerIdentity' in client ? client.runtimeOwnerIdentity() : await client.agentCreationAuthority()
  const assertRuntime = async (client: GoalExecutionClient, hostId: string, expectedRuntimeId: string) => {
    const identity = await runtimeIdentity(client)
    if (identity?.runtimeId !== expectedRuntimeId || exact(hostId) !== client)
      throw new AgentMuxError('This Goal input belongs to its original Runtime. Reconnect the original Host.', 'STALE_AGENT_SESSION')
  }
  const inspect = async (input: Attention) => {
    const client = exact(input.hostId)
    if (input.expectedRuntimeId) await assertRuntime(client, input.hostId, input.expectedRuntimeId)
    return client.inspectAgentPromptSubmission(input.producer === 'message'
      ? { kind: 'message', agentSessionId: input.supervisorAgentSessionId, expectedRun: { runId: input.supervisorRunId }, messageId: input.operationId }
      : { kind: 'prompt', agentSessionId: input.supervisorAgentSessionId, expectedRun: { runId: input.supervisorRunId }, submissionId: input.operationId })
  }
  const runtime: GoalRuntimePort = {
    goalHostRuntimeId: async hostId => {
      const client = exact(hostId)
      const identity = await runtimeIdentity(client)
      if (!identity?.runtimeId || exact(hostId) !== client)
        throw new AgentMuxError('The original Ticket execution Runtime is unconfirmed. Keep the original Goal and request.', 'CONTROL_UNAVAILABLE')
      return identity.runtimeId
    },
    openFinite: async (input, context) => {
      if (!options.openFinite) throw new AgentMuxError('The current Source access for this finite Goal input is unavailable. Its original request and Agent remain retained.', 'CONTROL_UNAVAILABLE')
      return await options.openFinite(input, context)
    },
    openFiniteInspection: async (input, context) => {
      if (!options.openFiniteInspection) throw new AgentMuxError('The original qualified Goal input reader is unavailable. Its request and Agent remain retained.', 'CONTROL_UNAVAILABLE')
      return await options.openFiniteInspection(input, context)
    },
    spatialCreationCandidates: async (tabId, regionId) => {
      const clients = options.clients()
      if (!clients.length) throw new AgentMuxError('The original Core creation owners are unavailable. Keep the Launcher and request.', 'CONTROL_UNAVAILABLE')
      const candidates = await Promise.all(clients.map(async ({ hostId, client }) => {
        if (exact(hostId) !== client) throw new AgentMuxError('The original Core creation Host is ambiguous.', 'CONTROL_UNAVAILABLE')
        const sessions = await client.readAgentSessions()
        if (exact(hostId) !== client) throw new AgentMuxError('The original Core creation owner changed while reading.', 'CONTROL_UNAVAILABLE')
        const matched = sessions.filter(session => session.creation?.spatialIntent?.tabId === tabId && session.creation.spatialIntent.regionId === regionId)
        if (matched.some(session => session.hostId !== 'local' && session.hostId !== hostId)) throw new AgentMuxError('The original creation metadata names another Core owner.', 'CONTROL_UNAVAILABLE')
        return matched.map(session => ({ ...session, hostId }))
      }))
      return candidates.flat()
    },
    agentCreation: async (hostId, sessionId) => {
      const client = exact(hostId), value = await client.inspectAgentCreation(sessionId)
      if (exact(hostId) !== client) throw new AgentMuxError('The original Core creation owner changed during observation. Its Goal and Session remain retained.', 'STALE_AGENT_SESSION')
      if (value.agentSessionId !== sessionId || value.hostId !== 'local' && value.hostId !== hostId) throw new AgentMuxError('The original Goal Agent identity changed.', 'STALE_AGENT_SESSION')
      return { ...value, hostId }
    },
    checkEndedWorker: async target => {
      const client = exact(target.hostId)
      return checkEndedGoalWorker(client, target, () => {
        const matches = options.clients().filter(entry => entry.hostId === target.hostId)
        return matches.length === 1 && matches[0]!.client === client
      }, options.subscribeClients)
    },
    recoverGoalRecipient: async (target, operationId, context) => {
      const { hostId, agentSessionId, run, expectedRuntimeId } = target
      const client = exact(hostId)
      await assertRuntime(client, hostId, expectedRuntimeId)
      context.signal?.throwIfAborted()
      await context.assertCurrent?.()
      // Only restore the original conversation. Delivery stays with the original Goal input below.
      const restored = await client.ensureAgentContinuity({ agentSessionId, expectedRun: run, trigger: 'input', operationId,
        ...optionalInputEpoch(target.inputEpoch), policy: { reminderMode: 'off', continuationEnabled: false } })
      if (restored.kind !== 'resumed' && restored.kind !== 'reattachable') {
        const message = restored.kind === 'retired' || restored.kind === 'unavailable'
          ? 'The original conversation cannot be resumed. Open its history or choose a separate verifier.'
          : 'Recovery is unconfirmed. Open the original conversation or check this same handoff again.'
        throw new AgentMuxError(message + ' No handoff was sent by this check.', 'GOAL_DISCUSSION_UNCONFIRMED')
      }
      await assertRuntime(client, hostId, expectedRuntimeId)
      const observed = await status(hostId, agentSessionId)
      if (restored.session.agentSessionId !== agentSessionId || restored.session.run.runId !== observed.run.runId || observed.run.state !== 'running')
        throw new AgentMuxError('The recovered recipient is not confirmed running. Check this same handoff again.', 'GOAL_DISCUSSION_UNCONFIRMED')
      return observed
    },
    observeGoalAgent: status,
    readInputEpoch: hostId => exact(hostId).readAgentInputEpoch(),
    locateGoalAgentHost,
    resolveGoalAgent: async (sessionId, expectedHostId, options) => {
      const hostId = locateGoalAgentHost(sessionId, expectedHostId)
      return { hostId, status: await status(hostId, sessionId, options) }
    },
    observeOriginalRun: async (hostId, runId) => { const value = await exact(hostId).runtimeSubject({ kind: 'terminal-run', runId }); return { runId: value.run.runId, state: value.run.state } },
    observeCoreEvents: (types, listener, selectedHost, attached) => {
      const selected = new Set(types), observed = new Map<string, { client: GoalExecutionClient; dispose(): void }>()
      const reconcile = (notify: boolean) => {
        const entries = options.clients().filter(entry => selectedHost === undefined || entry.hostId === selectedHost)
        const unique = entries.filter(entry => entries.filter(value => value.hostId === entry.hostId).length === 1)
        const desired = new Map(unique.map(entry => [entry.hostId, entry.client]))
        for (const [hostId, entry] of observed) if (desired.get(hostId) !== entry.client) { observed.delete(hostId); entry.dispose() }
        for (const [hostId, client] of desired) if (!observed.has(hostId)) {
          let messageObservation: 'available' | 'unavailable' | undefined
          const dispose = client.onEvent(event => {
            if (observed.get(hostId)?.client !== client || !selected.has(event.type)) return
            if (event.type === 'agent-message-observation') {
              if (event.state === messageObservation) return
              messageObservation = event.state
            }
            listener(hostId, event)
          }, { observeMessages: selected.has('agent-message-changed') })
          observed.set(hostId, { client, dispose })
          // A newly attached Core may already be connected and have no state change left to publish.
          if (notify) attached?.(hostId)
        }
      }
      const release = options.subscribeClients?.(() => reconcile(true))
      reconcile(false)
      return () => { release?.(); for (const entry of observed.values()) entry.dispose(); observed.clear() }
    },
    readMessageReminderCoverage: (hostId, target) => exact(hostId).readMessageReminderCoverage(target),
    submitFutureMessageReminder: async (hostId, input, signal, assertCurrent) => {
      signal.throwIfAborted()
      await assertCurrent?.()
      const client = exact(hostId)
      if (isLocalInputOwner(hostId, client))
        return await client.submitFutureMessageReminder(input, { requestSignal: signal, ...(assertCurrent && { assertCurrent }) })
      return await awaitUntilCancelled(() => {
        signal.throwIfAborted()
        return client.submitFutureMessageReminder(input)
      }, signal)
    },
    observeInputOccupation: listener => options.subscribeInputOccupation?.(listener) ?? (() => {}),
    observeContinuousProgress: async (target, tickId, now, signal) => {
      signal?.throwIfAborted()
      const value = await status(target.hostId, target.agentSessionId)
      if (value.session.providerId !== target.providerId || value.session.workspacePath !== target.workspacePath)
        throw new AgentMuxError('The original Goal target resource changed. Original input remains available.', 'STALE_AGENT_SESSION')
      const inputOccupied = options.inputOccupied ? await options.inputOccupied({ kind: 'agent', hostId: target.hostId, agentSessionId: target.agentSessionId, run: value.session.run }, signal) : undefined
      const saved = target.futureIntentId ? await exact(target.hostId).readAgentFuturePromptIntent(target.agentSessionId, target.futureIntentId) : null
      const base: ContinuousProgressObservation = { session: value.session, observation: value.observation,
        inputByte: value.run.acceptedInputBytes, ...(inputOccupied === undefined ? {} : { inputOccupied }), tickId, now }
      const decision = decideContinuousProgress(base)
      const needsInitialObservation = decision.kind === 'skip' && decision.reason === 'unknown-status' &&
        base.inputByte !== null && base.observation.process === 'running' && base.observation.readiness !== 'unknown' &&
        (base.session.promptCompletionAdmission === undefined || agentPromptNotApplied(base.session)) &&
        (target.futureIntentId || automationRestoredFrom(target, value.session) !== undefined)
      const futureInputActivity = needsInitialObservation ? await exact(target.hostId).readAgentInputActivity({ kind: 'prompt',
        agentSessionId: target.agentSessionId, expectedRun: value.session.run, submissionId: tickId }) : undefined
      signal?.throwIfAborted()
      return { ...base, session: target.futureIntentId ? { ...value.session, futurePromptIntents: saved ? { [target.futureIntentId]: saved } : {} } : value.session,
        ...(futureInputActivity === undefined ? {} : { futureInputActivity }), tickId, now }
    },
    submitPrompt: async (control, prompt, operationId, condition, automation, choice, authorHuman, agentMuxNote, sourceChannel = 'message-tool', inputContextCapture, authority) => {
      let dispatchStarted = false
      try {
        authority?.signal?.throwIfAborted(); await authority?.assertCurrent?.()
        const binding = validateAgentPromptInputBinding(condition)
        if (binding.expectedRun.runId !== control.run.runId) throw new AgentMuxError('The original Goal input names another Run.', 'STALE_AGENT_SESSION')
        if (automation && !automation.isCurrent()) throw new AgentMuxError('The original automatic Goal input was cancelled. Manual input remains available.', 'AGENT_COMPLETION_CHANGED')
        automation?.signal.throwIfAborted()
        const signal = automation?.signal && authority?.signal ? AbortSignal.any([automation.signal, authority.signal]) : automation?.signal ?? authority?.signal
        const client = exact(control.hostId)
        if (control.expectedRuntimeId) await assertRuntime(client, control.hostId, control.expectedRuntimeId)
        const checkAuthority = authority && (async () => {
          if (!authority.caller || control.hostId !== 'local') return await authority.assertCurrent?.()
          const session = client.agentSession(control.agentSessionId)
          await runtime.authorizeFutureIntent({ ...control, providerId: session.providerId, workspacePath: session.workspacePath }, authority)
        })
        const originalAuthority = checkAuthority && isLocalInputOwner(control.hostId, client)
          ? { assertCurrent: checkAuthority } : undefined
        const submit = (input: import('@agentmux/core').AgentMuxAgentPromptInput) => {
          const dispatch = async () => {
            // A borrowed SDK accepts data only. Check the same authority before the actual invocation.
            if (!originalAuthority) await checkAuthority?.()
            automation?.signal.throwIfAborted()
            automation?.onDispatch?.()
            dispatchStarted = true
            return originalAuthority ? client.submitAgentPrompt(input, originalAuthority) : client.submitAgentPrompt(input)
          }
          // A cancelled Host wait cannot recall an entered Core operation. Its original receipt stays unknown.
          return automation ? awaitUntilCancelled(dispatch, automation.signal) : dispatch()
        }
        const content = { ...(signal ? { signal } : {}), agentSessionId: control.agentSessionId, prompt, operationId,
          ...(agentMuxNote === undefined ? {} : { agentMuxNote }), ...(authorHuman ? { authorHuman: true } : {}), sourceChannel,
          ...(inputContextCapture ? { inputContextCapture } : {}) }
        if ('admissionIntent' in binding) {
          if (automation || choice?.execution !== 'immediate' || choice.preparationRetry || choice.allowUncertainTurn) throw new AgentMuxError('The original automatic Goal input cannot become a new manual message.', 'INVALID_AGENT_PROMPT')
          return await submit({ ...content, ...binding, execution: 'immediate' })
        }
        return await submit({ ...content, ...binding,
          ...(automation ? { signal: automation.signal, ...(automation.futureIntent ? { expectedFutureIntent: automation.futureIntent } : automation.completionId === undefined ? {} : { expectedCompletionId: automation.completionId }), ...(automation.restoredFrom === undefined ? {} : { expectedRestoredFromRunId: automation.restoredFrom }), ...(automation.inputByte === undefined ? {} : { expectedInputByte: automation.inputByte }) } : {}),
          ...(!automation && choice?.execution ? { execution: choice.execution } : {}), ...(!automation && choice?.preparationRetry ? { preparationRetry: choice.preparationRetry } : {}),
          ...(!automation && choice?.allowUncertainTurn ? { allowUncertainTurn: true } : {}),
        })
      } catch (error) {
        if (automation && !dispatchStarted) throw new AutomaticInputNotDispatchedError(error)
        throw error
      }
    },
    sessionTimeline: async target => await exact(target.hostId).sessionTimeline(target.agentSessionId),
    saveGoalAttention: async input => {
      const client = exact(input.hostId)
      if (input.expectedRuntimeId) await assertRuntime(client, input.hostId, input.expectedRuntimeId)
      const observed = await status(input.hostId, input.supervisorAgentSessionId)
      if (observed.session.run.runId !== input.supervisorRunId || exact(input.hostId) !== client) throw new AgentMuxError('The original Goal reminder Run changed; inspect its saved intent.', 'STALE_AGENT_SESSION')
      await client.saveAgentFuturePromptIntent({ agentSessionId: input.supervisorAgentSessionId, intentId: input.intentId,
        operationId: input.operationId, ...optionalInputEpoch(input.inputEpoch), prompt: '', agentMuxNote: input.agentMuxNote, active: true, expectedRun: { runId: input.supervisorRunId } })
    },
    disableGoalAttention: async input => {
      const client = exact(input.hostId)
      if (input.expectedRuntimeId) await assertRuntime(client, input.hostId, input.expectedRuntimeId)
      const original = await client.readAgentFuturePromptIntent(input.supervisorAgentSessionId, input.intentId)
      if (original && (original.operationId !== input.operationId || original.message.systemContext !== input.agentMuxNote)) throw new AgentMuxError('The original Goal reminder intent differs from this request.', 'CONTROL_REQUEST_CONFLICT')
      if (original) await client.saveAgentFuturePromptIntent({ agentSessionId: input.supervisorAgentSessionId, intentId: input.intentId,
        operationId: input.operationId, prompt: '', agentMuxNote: input.agentMuxNote, active: false })
    },
    hasGoalInputClaim: async (query, signal) => {
      const { hostId } = query, client = exact(hostId)
      const current = client.captureControlConnection()
      const claimed = await client.hasAgentPromptClaim(query, signal ? { signal } : {})
      signal?.throwIfAborted()
      if (exact(hostId) !== client || !current() || typeof claimed !== 'boolean')
        throw new AgentMuxError('The original input owner could not confirm this operation.', 'CONTROL_UNAVAILABLE')
      return claimed
    },
    inspectGoalAttention: inspect,
    inspectGoalStart: async input => {
      if ('target' in input) throw new AgentMuxError('Read this original qualified Goal input through its current Source access.', 'CONTROL_UNAVAILABLE')
      return await inspect({ hostId: input.hostId, supervisorAgentSessionId: input.agentSessionId, supervisorRunId: input.runId, operationId: input.operationId })
    },
    authorizeFutureIntent: async (target, context) => {
      context?.signal?.throwIfAborted(); await context?.assertCurrent?.()
      if (!context?.caller) return
      const client = exact(target.hostId), recipient = await status(target.hostId, target.agentSessionId)
      const sender = await client.authorizeAgentCaller(context.caller.capability, context.caller.agentSessionId)
      await client.authorizeAgentMessage({ capability: context.caller.capability, callerAgentSessionId: sender.agentSessionId,
        senderAgentSessionId: sender.agentSessionId, senderSessionId: sender.agentSessionId, senderRunId: sender.run.runId,
        recipientSessionId: recipient.session.agentSessionId, recipientRunId: recipient.session.run.runId })
    },
    saveFutureIntent: async (loop, active, context) => {
      await runtime.authorizeFutureIntent(loop, context)
      const client = exact(loop.hostId), observed = await status(loop.hostId, loop.agentSessionId)
      if (observed.session.providerId !== loop.providerId || observed.session.workspacePath !== loop.workspacePath || !loop.futureIntentId || !loop.creationOperationId)
        throw new AgentMuxError('The original future-message target or intent is unconfirmed. Manual input remains available.', 'STALE_AGENT_SESSION')
      const original = await client.readAgentFuturePromptIntent(loop.agentSessionId, loop.futureIntentId)
      const operationId = loop.currentDefinition?.operationId ?? loop.creationOperationId
      const prompt = scheduleIntentPrompt(loop)
      if (loop.currentDefinition && loop.currentDefinition.intentId !== loop.futureIntentId || original && (original.operationId !== operationId || original.message.userContent !== prompt)) throw new AgentMuxError('The original future-message content changed. Inspect that saved arrangement.', 'AGENT_FUTURE_INTENT_CHANGED')
      await context?.assertCurrent?.()
      const reporting = loop.subscription ? '\n\n' + renderAmuxProtocol('schedule-input', 'report-result', { schedule: loop.loopId }) : ''
      let agentMuxNote = original ? original.message.systemContext : loop.managedScheduleNote ?? formatAmuxTriggerNote('calendar', renderAmuxProtocol('schedule-input', 'note', { schedule: loop.loopId }) + reporting + (loop.checkIn ? '\n\n' + AGENT_SCHEDULE_CHECK_IN_GUIDANCE : ''))
      if (loop.currentDefinition) {
        const definition = loop.currentDefinition, adoption = loop.guidanceAdoptions?.find(value => value.newDefinition.intentId === definition.intentId && value.newDefinition.operationId === definition.operationId)
        const base = await client.readAgentFuturePromptIntent(loop.agentSessionId, definition.baseIntentId)
        if (!adoption || adoption.newDefinition.guidanceRevision !== definition.guidanceRevision || !base || base.operationId !== loop.creationOperationId || base.message.userContent !== loop.prompt || !sameAutomaticInputSource(base.continuitySource, loop.managedSource)) throw new AgentMuxError('The original guidance base or frozen adoption is unconfirmed. Its original inputs remain retained.', 'AGENT_FUTURE_INTENT_CHANGED')
        agentMuxNote = adoption.guidance === undefined ? base.message.systemContext : adoptedSystemContext(base.message.systemContext, adoption.guidance)
      }
      await client.saveAgentFuturePromptIntent({ agentSessionId: loop.agentSessionId, intentId: loop.futureIntentId, operationId,
        expectedRun: observed.session.run, ...(loop.managedSource ? { continuitySource: loop.managedSource } : {}),
        prompt, ...(agentMuxNote === undefined ? {} : { agentMuxNote }),
        ...optionalInputEpoch(loop.inputEpoch),active, ...(context?.caller ? { caller: context.caller } : {}) })
    },
    inspectFutureIntent: async loop => {
      const client = exact(loop.hostId), session = client.agentSession(loop.agentSessionId)
      const original = loop.futureIntentId ? await client.readAgentFuturePromptIntent(loop.agentSessionId, loop.futureIntentId) : null
      const operationId = loop.currentDefinition?.operationId ?? loop.creationOperationId
      const prompt = scheduleIntentPrompt(loop)
      if (session.kind !== 'agent' || session.providerId !== loop.providerId || session.workspacePath !== loop.workspacePath || !original || original.operationId !== operationId || original.message.userContent !== prompt || !sameAutomaticInputSource(original.continuitySource, loop.managedSource))
        throw new AgentMuxError('The original future definition cannot be confirmed. Keep this operation for inspection.', 'AGENT_FUTURE_INTENT_CHANGED')
      if (loop.currentDefinition) {
        const definition = loop.currentDefinition, adoption = loop.guidanceAdoptions?.find(value => value.newDefinition.intentId === definition.intentId && value.newDefinition.operationId === definition.operationId)
        const base = await client.readAgentFuturePromptIntent(loop.agentSessionId, definition.baseIntentId)
        if (definition.intentId !== loop.futureIntentId || !adoption || !base || base.operationId !== loop.creationOperationId || base.message.userContent !== loop.prompt || !sameAutomaticInputSource(base.continuitySource, loop.managedSource) || original.message.systemContext !== (adoption.guidance === undefined ? base.message.systemContext : adoptedSystemContext(base.message.systemContext, adoption.guidance)))
          throw new AgentMuxError('The exact original guidance content is unconfirmed. Its saved intent is retained.', 'AGENT_FUTURE_INTENT_CHANGED')
      }
      return { active: original.active }
    },
    inspectInput: async loop => readOriginalScheduledInput(loop, exact(loop.hostId)),
    supersededInputWasUnclaimed: async (loop, signal) => {
      const { lastInputRef: reference, providerId, workspacePath, pendingCompletion } = loop
      if (!reference || !pendingCompletion?.condition) return false
      return await exact(loop.hostId).supersededScheduledInputWasUnclaimed({ reference, providerId, workspacePath,
        ...optionalInputEpoch(pendingCompletion.condition.inputEpoch) }, { signal })
    },
    readHistory: async (loop, query, context) => {
      const client = exact(loop.hostId)
      const page = await readOriginalScheduledHistory(loop, query, client, context?.signal)
      if (exact(loop.hostId) !== client) throw new AgentMuxError('The original schedule execution owner changed during observation.', 'CONTROL_UNAVAILABLE')
      return page
    },
    observeCheckIn: options.checkIn,
    inspectContinuousProgressInitial: async loop => {
      const initial = loop.initialDelivery
      if (!initial) return 'unconfirmed'
      // The loop's frozen target must still be the same Agent at the same place: a different
      // provider or workspace is another execution, whatever its input receipt says.
      const session = exact(loop.hostId).agentSession(loop.agentSessionId)
      if (session.kind !== 'agent' || session.agentSessionId !== loop.agentSessionId || session.providerId !== loop.providerId || session.workspacePath !== loop.workspacePath) return 'unconfirmed'
      const original = await inspect({ hostId: loop.hostId, supervisorAgentSessionId: loop.agentSessionId, supervisorRunId: initial.condition.expectedRun.runId, operationId: initial.operationId })
      const admission = original?.admission, key = admission?.inputKey, intent = admission?.intent
      if (original?.agentSessionId !== loop.agentSessionId || original.run.runId !== initial.condition.expectedRun.runId || key?.kind !== 'prompt' || key.agentSessionId !== loop.agentSessionId || key.expectedRun.runId !== initial.condition.expectedRun.runId || key.submissionId !== initial.operationId || key.attemptId !== undefined || admission?.submissionId !== initial.operationId || intent?.message?.userContent !== initial.prompt ||
          intent.message.sourceChannel !== 'message-tool' || intent.message.authorHuman || intent.message.authorAgentSessionId || intent.message.authorExternal ||
          intent.admissionIntent?.kind !== 'exact-condition' || !isDeepStrictEqual(intent.admissionIntent.condition, initial.condition)) return 'unconfirmed'
      return admission.acknowledged === true || original.terminalPromptSubmission?.submissionId === initial.operationId && original.terminalPromptSubmission.submit.acknowledged === true ? 'confirmed' : 'pending'
    }
  }
  return runtime
}
