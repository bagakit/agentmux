import { dirname } from 'node:path'
import { AgentMuxError, sameContinuousProgressTarget, type AgentIdentityBinding, type AgentMuxClient,
  type AgentMuxHeadlessRuntime, type AutomationAgentScope, type ContinuousProgressTarget } from '@agentmux/core'
import { openGoalFiniteInput, openGoalFiniteInspection } from './goal-finite-runtime.js'
import { createGoalRuntime, type GoalExecutionClient } from './goal-runtime.js'
import { ContinuousProgressLoopManager } from './continuous-progress-loop-manager.js'
import { ContinuousProgressLoopStore } from './continuous-progress-loop-store.js'
import { deliverContinuousProgress } from './continuous-progress-delivery.js'
import { readSchedulePlugins } from './schedule-plugins.js'
import { checkInHumanObservation } from './agent-schedule-check-in.js'
import { createGoalAutomationPause } from './goal-automation-pause.js'

/** Map the Core binding to its exact execution address once for Automation callers. */
export function createAutomationAgentOwner(client: () => AgentMuxClient) {
  async function execution(owner: AgentMuxClient, binding: AgentIdentityBinding) {
    const selected = await owner.inspectAgentCreation(binding.currentSessionId)
    const scope = selected.kind === 'agent' ? selected : selected.kind === 'retired-agent' && !selected.recordDeletion ? selected.history : undefined
    if (!scope || selected.agentSessionId !== binding.currentSessionId || selected.hostId !== 'local')
      throw new AgentMuxError('The Agent’s current Automation execution is unconfirmed.', 'AGENT_IDENTITY_UNCONFIRMED')
    return { agentId: binding.agentId, target: {
      agentSessionId: selected.agentSessionId, hostId: selected.hostId, providerId: scope.providerId, workspacePath: scope.workspacePath
    }, ...(scope.inputEpoch === undefined ? {} : { inputEpoch: scope.inputEpoch }),
    ...(selected.kind === 'agent' ? { retired: false as const, run: selected.run } : { retired: true as const }) }
  }
  return {
    readIdentity(sessionId: string) { return client().readAgentIdentityForSession(sessionId) },
    async resolve(identity: { agentId: string } | { sessionId: string }) {
      const owner = client()
      const binding = 'agentId' in identity ? await owner.readAgentIdentity(identity.agentId) : await owner.retainAgentIdentity(identity.sessionId)
      if (!binding) throw new AgentMuxError('The original Automation Agent is unconfirmed.', 'AGENT_IDENTITY_UNCONFIRMED')
      return await execution(owner, binding)
    },
    async readScope(target: ContinuousProgressTarget, batchAgentId?: string): Promise<AutomationAgentScope | undefined> {
      if (target.hostId !== 'local') return undefined
      const binding = await client().readAgentIdentityForSession(target.agentSessionId)
      if (!binding) return undefined
      // A saved address can identify the original local user's rule across succession.
      // A caller using the predecessor Session itself never inherits that authority.
      const successor = binding.currentSessionId !== target.agentSessionId
      if (successor && batchAgentId !== binding.agentId) return undefined
      const current = binding.currentTarget
      if (!current) throw new AgentMuxError('The Agent’s current Automation execution is unconfirmed.', 'AGENT_IDENTITY_UNCONFIRMED')
      if (successor ? current.agentSessionId !== binding.currentSessionId || current.hostId !== target.hostId ||
        current.workspacePath !== target.workspacePath : !sameContinuousProgressTarget(current, target)) return undefined
      return { agentId: binding.agentId, target: current }
    }
  }
}

export type HostAutomationOptions = {
  configurationPath: string
  runtime(): AgentMuxHeadlessRuntime
  clients?(): readonly { hostId: string; client: GoalExecutionClient }[]
  subscribeClients?(listener: () => void): () => void
  inputOccupied?: Parameters<typeof createGoalRuntime>[0]['inputOccupied']
  subscribeInputOccupation?: Parameters<typeof createGoalRuntime>[0]['subscribeInputOccupation']
}

/** Host owns the durable arrangements. Product domains attach their own authority. */
export function createHostAutomation(options: HostAutomationOptions) {
  const root = dirname(options.configurationPath)
  const inputCancellations = new Set<(control: import('./goal-runtime.js').GoalAgentControl) => void>()
  const clients = () => [{ hostId: 'local', client: options.runtime().client }, ...(options.clients?.() ?? [])]
  const exact = (hostId: string) => {
    const values = clients().filter(value => value.hostId === hostId)
    if (values.length !== 1) throw new AgentMuxError('The original Goal Host is unavailable or ambiguous. Its identities and input are retained.', 'CONTROL_UNAVAILABLE')
    return values[0]!.client
  }
  const runtime = createGoalRuntime({ clients,
    openFinite: (input, context) => openGoalFiniteInput({ runtime: options.runtime, clients }, input, context),
    openFiniteInspection: (input, context) => openGoalFiniteInspection({ runtime: options.runtime, clients }, input, context),
    ...(options.subscribeClients ? { subscribeClients: options.subscribeClients } : {}),
    ...(options.inputOccupied ? { inputOccupied: options.inputOccupied } : {}),
    subscribeInputOccupation: listener => {
      inputCancellations.add(listener)
      const external = options.subscribeInputOccupation?.(listener)
      return () => { inputCancellations.delete(listener); external?.() }
    },
    checkIn: async (target, now, signal) => {
      const client = exact(target.hostId), before = await client.statusAgent(target.agentSessionId)
      signal.throwIfAborted()
      const timeline = await client.sessionTimeline(target.agentSessionId)
      const page = await client.sessionHistoryPage(target.agentSessionId, { limit: 100, refreshNativeSource: true, requireCurrentSource: true, signal })
      const after = await client.statusAgent(target.agentSessionId), handle = after.session.nativeHandle
      signal.throwIfAborted()
      if (before.session.run.runId !== after.session.run.runId || JSON.stringify(before.session.nativeHandle) !== JSON.stringify(handle) ||
          handle?.kind !== 'provider' || handle.providerId !== page.source.providerId || handle.sessionId !== page.source.nativeSessionId)
        return { known: false, reason: 'The original Run or current conversation source changed. No human silence or response was inferred.' }
      return checkInHumanObservation(target.agentSessionId, timeline, page, now)
    } })
  const store = ContinuousProgressLoopStore.forUserData(root)
  const progress = new ContinuousProgressLoopManager(store,
    (...args) => deliverContinuousProgress(runtime, ...args), undefined,
    (loop, tickId, now, signal) => runtime.observeContinuousProgress(loop, tickId, now, signal), runtime,
    undefined, () => readSchedulePlugins(root))
  const automaticInput = createGoalAutomationPause({ ownerInstanceId: () => options.runtime().ownerIdentity().ownerInstanceId,
    get client() { return options.runtime().client }, progress,
    cancel: control => { for (const listener of inputCancellations) listener(control) } })
  return { clients, exact, runtime, store, progress, automaticInput }
}
