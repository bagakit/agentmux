import { isDeepStrictEqual } from 'node:util'
import { getAmuxProtocolTemplate, renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { optionalInputEpoch } from '@agentmux/core/prompt-condition'
import { confirmSpatialGoalDiscussionLauncher } from './goal-discussion-launcher.js'
import { contributeGoalDiscussionBinding, readGoalDiscussionBinding, resolveGoalDiscussionBinding, type GoalDiscussionBinding } from './goal-discussion-bindings.js'
import { AgentMuxError, agentPromptCondition, spatialCatalog, type AgentMuxRpcCallContext, type AgentMuxRpcMethod, type AgentMuxRpcParams, type AgentMuxRpcResult, type AgentMuxSpatialStateStore } from '@agentmux/core'
import { originalAgentOpenRegion, spatialAgentOpenDigest, spatialAgentOpenRecord } from '@agentmux/core/spatial-state'
import { deriveObjectId, isObjectId } from '@agentmux/core/object-id'
import type { AgentMuxControlRequest, AgentMuxControlResult } from '@agentmux/core/control'
import type { Demand, DemandStore, DemandDiscussionInput, DemandDiscussionIntent, GoalVerificationTarget, GoalVerificationCreation } from '@agentmux/demand'
import { goalRoleGuidance } from '@agentmux/core/goal-role-guidance'
import { currentGoalCloseoutInput, goalCloseoutHandoff, currentGoalGrounding, discussionInputBinding, goalClosureBasis, isDemandStoreError, nextGoalCloseoutWorkRound, type GoalCloseoutGrant } from '@agentmux/demand'
import { goalPmoOperation } from './goal-pmo-origin.js'
import { goalProjectContext, goalProjectContextText } from './goal-project-context.js'
import type { ProjectWorkspace } from './workspace-projects.js'
import { globalGoalPatrolPrompt } from '@agentmux/core/goal-patrol'
import { readOriginalMoteConfiguration, ScratchTopics, configuredExecutor } from './mote-resources.js'
import { PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID } from './mote-topic-model.js'
import { projectHostGoal } from './goal-projection.js'
import type { GoalDelegationAuthority } from '@agentmux/core/goal-delegation'
import type { DemandPatrol } from '@agentmux/demand'
import type { GoalRuntimePort } from './goal-runtime.js'
import { deliverGroundingInput, groundingAuthor } from './goal-grounding-input.js'
import { readGoalMessageInput } from './goal-message-input.js'

type Request = Extract<AgentMuxControlRequest, { operation: 'demand.discuss' }>
type TaskMode = 'grill' | 'grounding'
type DiscussionRequest = Omit<Request, 'mode'> & { mode: 'open' | TaskMode }
type Refusal = 'target-unavailable' | 'executor-conflict'
const verificationOpenId = (request: Request) => 'goal_verify_' + deriveObjectId('goal-verification', JSON.stringify([request.demandId, request.requestId]))
const agentBinding = (tabId: string, regionId: string, hostId: string, agentSessionId: string): GoalDiscussionBinding =>
  ({ schema: 'agentmux.goal-discussion-binding.v1', tabId, regionId, recipient: { kind: 'agent', hostId, agentSessionId } })
const discussionOpen = (original: DemandDiscussionIntent) => ({
  content: { kind: 'new-agent' as const, executorId: original.executorId, ...optionalInputEpoch(original.inputEpoch),
    ...(original.inputRuntimeId === undefined ? {} : { inputRuntimeId: original.inputRuntimeId }), ...(original.prompt === undefined ? {} : { prompt: original.prompt }) },
  destination: { spaceId: original.spaceId, zoneId: original.zoneId, newTab: true as const }, focus: false as const
})
/** Only preflight can reject an unsent request. Errors after reservation must keep the exact operation. */
function refusal(error: unknown): Refusal {
  if (error instanceof AgentMuxError) {
    if (error.code === 'CONTROL_REQUEST_CONFLICT') return 'executor-conflict'
    if (['GOAL_DISCUSSION_UNCONFIRMED', 'EXECUTOR_CONFIGURATION_UNAVAILABLE', 'EXECUTOR_UNKNOWN'].includes(error.code)) return 'target-unavailable'
  }
  throw error
}
function retainedDiscussion(goal: Demand, request: Request, context: AgentMuxRpcCallContext) {
  const input = goal.discussionInputs?.find(item => item.operationId === request.requestId)
  const creation = goal.verificationCreations?.find(item => item.intent.requestOperationId === request.requestId)
  const verifier = input?.verification ?? creation
  const target = request.verificationTarget, actor = context.principal
  if (target && (request.mode !== 'grounding' || request.executorId !== undefined || goal.discussionIntent?.requestOperationId === request.requestId) ||
      input && (input.mode !== request.mode || input.callerAgentSessionId !== context.caller?.agentSessionId) ||
      (input || creation) && !isDeepStrictEqual(verifier?.target, target) ||
      verifier && (actor?.kind !== verifier.authorizedBy.kind || actor.id !== verifier.authorizedBy.id))
    throw new AgentMuxError('Keep the original verification request, author and selected recipient.', 'CONTROL_REQUEST_CONFLICT')
  // The spatial read below may race another author preparing this same operation.
  // Validate the grant on every read of the retained request.
  if (input && request.mode === 'closeout') {
    if (!input.closeout || input.closeout.basis !== request.expectedCloseoutBasis || input.closeout.authorizedBy.kind !== actor?.kind || input.closeout.authorizedBy.id !== actor.id)
      throw new AgentMuxError('The original Goal handoff belongs to another request or author.', 'CONTROL_REQUEST_CONFLICT')
    if (currentGoalCloseoutInput(goal)?.operationId !== input.operationId)
      throw new AgentMuxError('The original closeout no longer has current scope. Read this Goal and its saved result.', 'CONTROL_REQUEST_CONFLICT')
  }
  return { input, creation }
}
const discussionPrompt = (mode: TaskMode | 'closeout') => getAmuxProtocolTemplate('goal-task', mode === 'closeout' ? 'reconcile' : mode === 'grill' ? 'clarify' : 'inspect')
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
/** Original Goal request text, shared by every client through the domain owner. */
function discussionTask(goal: Demand, mode: TaskMode): string {
  return renderAmuxProtocol('goal-task', 'discussion', {
    goalId: goal.id,
    missing: !goal.alignment && !goal.description.trim() ? getAmuxProtocolTemplate('goal-task', 'undefined') + '\n\n' : '',
    task: getAmuxProtocolTemplate('goal-task', mode === 'grill' ? 'alignment' : 'grounding')
  })
}
export function createHostGoalDiscussions(options: {
  configurationPath: string
  demands: DemandStore
  spatial?: AgentMuxSpatialStateStore
  runtime: GoalRuntimePort
  requestPlan?(goalId: string, operationId: string, context: AgentMuxRpcCallContext, authority: GoalDelegationAuthority): Promise<DemandPatrol>
  confirmParticipation(input: import('@agentmux/core').GoalParticipationConfirm, context: AgentMuxRpcCallContext): Promise<unknown>
  call<M extends AgentMuxRpcMethod>(method: M, params: AgentMuxRpcParams<M>, context: AgentMuxRpcCallContext, hostId?: string): Promise<AgentMuxRpcResult<M>>
}) {
  const topics = new ScratchTopics()
  const current = async (context: AgentMuxRpcCallContext) => { context.signal?.throwIfAborted(); await context.assertCurrent?.() }
  const unavailable = (message: string): never => { throw new AgentMuxError(message + ' Original Goal, Tab, Session and manual input are retained.', 'GOAL_DISCUSSION_UNCONFIRMED') }
  const saved = async (id: string) => { const value = await options.demands.get(id); if (!value) throw new AgentMuxError('The original Goal is unavailable.', 'GOAL_NOT_FOUND'); return value }
  const discussionMote = async (choice?: string, selected?: Exclude<GoalVerificationTarget, { kind: 'agent' }>, initial?: string) => {
    const state = await options.spatial?.read()
    if (!state) return unavailable('The original spatial document is unavailable for this discussion.')
    const catalog = spatialCatalog(state.graph)
    const motes = catalog.spaces.filter(space => space.kind === 'mote' && space.hostId === 'local' &&
      (selected ? space.spaceId === selected.spaceId : space.topicId === PMO_TEAMS_TOPIC_ID))
    if (motes.length !== 1 || !motes[0]?.topicId) return unavailable('The requested Mote is unavailable or ambiguous.')
    const mote = motes[0]!, zones = catalog.zones.filter(zone => zone.kind === 'home' && zone.hostId === 'local' && zone.workspaceId === SCRATCH_WORKSPACE_ID && catalog.bindings.some(binding => binding.spaceId === mote.spaceId && binding.zoneId === zone.zoneId))
    if (zones.length !== 1 || selected && zones[0]?.zoneId !== selected.zoneId) return unavailable('The requested Mote home Zone is unconfirmed.')
    const raw = await readOriginalMoteConfiguration(options.configurationPath)
    const workspaces = object(raw) && Array.isArray(raw.workspaces) ? raw.workspaces.filter(value => object(value) && value.id === SCRATCH_WORKSPACE_ID && value.hostId === 'local' && typeof value.path === 'string') : []
    if (workspaces.length !== 1 || !object(workspaces[0])) return unavailable('The original primary Mote Workspace is unconfirmed.')
    const workspace = { id: SCRATCH_WORKSPACE_ID, hostId: 'local', path: workspaces[0].path as string }
    const topic = await topics.read(workspace, mote.topicId!)
    if (!topic || topic.kind !== 'mote' || !topic.identityDirectoryPath || topic.physicalDirectoryPath !== zones[0]!.directoryPath ||
        selected && topic.moteArchive && topic.moteArchive.state !== 'active') return unavailable('The requested Mote directory is unavailable in this Zone.')
    if (selected?.kind === 'new-agent') {
      configuredExecutor(raw, selected.executorId)
      return { executorId: selected.executorId, spaceId: selected.spaceId, zoneId: selected.zoneId }
    }
    if (topic.quickMode?.status === 'unconfirmed') return unavailable(topic.quickMode.message)
    const defaults = topic.quickMode?.status === 'saved' ? topic.quickMode.defaults : {}
    let executorId = defaults.executorId
    if (!executorId) {
      const reference = defaults.conversation
      const tabs = new Set(state.graph.tabs.filter(tab => tab.zoneId === zones[0]!.zoneId).map(tab => tab.tabId))
      const candidates = state.graph.regions.filter(region => region.kind === 'agent' && region.agentSessionId && tabs.has(region.tabId))
      // Only infer a bot when there is no explicit preference. A one-off check occupies a
      // real Region but does not contribute a default, even for a different Goal after restart.
      const exact = reference ? candidates.filter(region => reference.hostId === 'local' && region.tabId === reference.tabId && region.regionId === reference.regionId && region.agentSessionId === reference.sessionId &&
        state.graph.layouts[reference.displayWorkspaceId]?.groups.some(group => group.id === reference.groupId && group.tabOrder.includes(reference.tabId))) : candidates
      if (reference && exact.length !== 1) return unavailable('The original primary Mote bot is unconfirmed. Keep this request and choose its Agent in the original Mote launcher or preferences before sending.')
      const operations = reference ? [] : exact.flatMap(region => region.creationOperationId ? [region.creationOperationId] : [])
      const sources = operations.length ? await options.demands.discussionCreationSources(operations) : undefined
      const oneOff = (region: typeof exact[number], id: string, origins: NonNullable<typeof sources>, botExecutor?: string) => {
        const source = origins.get(id)
        if (source?.kind !== 'verification') return false
        const record = spatialAgentOpenRecord(state.graph, id)
        return record && record.agentSessionId === region.agentSessionId && record.execution.hostId === region.execution?.hostId &&
          (botExecutor === undefined ? record.address.tabId === region.tabId && record.address.regionId === region.regionId : record.executorId === botExecutor) &&
          record.executorId === source.intent.executorId && record.address.spaceId === source.intent.spaceId && record.address.zoneId === source.intent.zoneId
      }
      const bots = []
      for (const region of exact) {
        if (sources && region.creationOperationId && oneOff(region, region.creationOperationId, sources)) continue
        if (region.execution?.hostId !== 'local' || !region.runId) return unavailable('The original primary Mote bot execution Host or Run is unconfirmed here. Its foreign or retained context was not replaced.')
        const bot = await options.runtime.agentCreation('local', region.agentSessionId!)
        if (bot.kind !== 'agent') return unavailable('The exact original primary Mote bot configuration is unconfirmed.')
        bots.push({ region, bot })
      }
      const originalIds = reference ? [] : bots.flatMap(({ bot, region }) =>
        bot.creation && bot.creation.createOperationId !== region.creationOperationId ? [bot.creation.createOperationId] : [])
      const originalSources = originalIds.length ? await options.demands.discussionCreationSources(originalIds) : undefined
      const configurations = new Set<string>()
      for (const { region, bot } of bots) {
        const original = bot.creation?.createOperationId
        const origins = original === region.creationOperationId ? sources : originalSources
        if (original && origins && oneOff(region, original, origins, bot.executorId)) continue
        if (bot.run.runId !== region.runId || bot.workspacePath !== topic.physicalDirectoryPath) return unavailable('The exact original primary Mote bot configuration is unconfirmed.')
        const configured = configuredExecutor(raw, bot.executorId)
        if (configured.providerId !== bot.providerId) return unavailable('The original primary Mote bot Provider no longer matches its Executor.')
        configurations.add(bot.executorId)
      }
      if (!configurations.size && !reference && (choice || initial)) executorId = choice ?? initial!
      else {
        if (!configurations.size) return unavailable('The original primary Mote bot is unconfirmed. Keep this request and choose its Agent in the original Mote launcher or preferences before sending.')
        // Several dedicated discussions may retain the same known bot setup.
        // This proves one configuration; it does not select or merge a recipient.
        if (configurations.size !== 1) return unavailable('The original primary Mote bot configuration is ambiguous. Select the intended original conversation in its Mote preferences before sending.')
        executorId = configurations.values().next().value!
      }
    }
    if (choice && choice !== executorId) throw new AgentMuxError('The explicit Agent choice conflicts with the original primary Mote bot. Its retained context remains available.', 'CONTROL_REQUEST_CONFLICT')
    configuredExecutor(raw, executorId)
    return { executorId, spaceId: mote.spaceId, zoneId: zones[0]!.zoneId }
  }
  const projectContext = async (goal: Demand) => {
    if (!goal.projectId) return goalProjectContextText(null)
    const raw = await readOriginalMoteConfiguration(options.configurationPath)
    const workspaces = object(raw) && Array.isArray(raw.workspaces) ? raw.workspaces.filter((value): value is ProjectWorkspace => object(value) &&
      ['id','name','hostId','path'].every(key => typeof value[key] === 'string') && (value.repoPath === undefined || typeof value.repoPath === 'string')) : []
    const hosts = object(raw) && Array.isArray(raw.hosts) ? raw.hosts.filter((value): value is { id: string } => object(value) && typeof value.id === 'string') : []
    const original = goalProjectContext({ workspaces, hosts }, goal.projectId)
    return goalProjectContextText(original, goal.projectId)
  }
  const checkCreationBeforeReservation = async (goalId: string, operationId: string) => {
    const state = await options.spatial?.read()
    if (!state) return unavailable('The original spatial owner could not confirm this creation operation.')
    if (!spatialAgentOpenRecord(state.graph, operationId)) return
    const owner = await saved(goalId)
    if (owner.discussionOperationId === operationId && owner.discussionIntent ||
        owner.verificationCreations?.some(item => item.operationId === operationId)) return
    throw new AgentMuxError('This Agent was opened before the Goal reserved its discussion. Its original creation cannot confirm this request.', 'CONTROL_REQUEST_CONFLICT')
  }
  const intent = async (goal: Demand, request: DiscussionRequest, context: AgentMuxRpcCallContext): Promise<DemandDiscussionIntent | Refusal> => {
    if (goal.discussionIntent) {
      if (goal.discussionIntent.requestOperationId === request.requestId && (goal.discussionIntent.mode !== request.mode || request.executorId !== undefined && goal.discussionIntent.executorId !== request.executorId))
        throw new AgentMuxError('The original Goal discussion request belongs to another mode. Keep its same operation and original input.', 'CONTROL_REQUEST_CONFLICT')
      return goal.discussionIntent
    }
    const operationId = goal.discussionOperationId ?? await goalPmoOperation({ goalId: goal.id, creationOperationId: request.requestId }, 'discussion-create')
    const source = await discussionMote(request.executorId, undefined, request.initialExecutorId).catch(error => {
      if (request.mode !== 'grounding') throw error
      return refusal(error)
    })
    if (typeof source === 'string') return source
    const body = request.mode === 'open' ? undefined : discussionTask(goal, request.mode)
    const note = [goalRoleGuidance({ role: 'manager', goalId: goal.id, source: { kind: 'goal-pmo-launch', operationId } }),
      body, await projectContext(goal), renderAmuxProtocol('goal-task', 'facts', { facts: JSON.stringify({ id: goal.id, title: goal.title, description: goal.description, projectId: goal.projectId, assigneeSessionIds: goal.assigneeSessionIds, supervisorSessionId: goal.supervisorSessionId, alignment: goal.alignment, grounding: currentGoalGrounding(goal) }) })].filter(Boolean).join('\n\n')
    const birth = goal.discussionOperationId ? goal.creationOrigin : { ...optionalInputEpoch(await options.runtime.readInputEpoch('local')) }
    const value: DemandDiscussionIntent = { ...optionalInputEpoch(birth?.inputEpoch), ...(birth && 'inputRuntimeId' in birth && typeof birth.inputRuntimeId === 'string' ? { inputRuntimeId: birth.inputRuntimeId } : {}), requestOperationId: request.requestId, mode: request.mode, ...source, agentMuxNote: note,
      ...(context.caller ? { callerAgentSessionId: context.caller.agentSessionId } : {}),
      ...(request.mode === 'open' ? {} : { prompt: discussionPrompt(request.mode) }) }
    await checkCreationBeforeReservation(goal.id, operationId)
    await current(context)
    try { return (await options.demands.prepareDiscussion(goal.id, operationId, value, goal.updatedAt)).demand.discussionIntent! }
    catch (error) {
      if (!isDemandStoreError(error) || error.code !== 'INVALID_INPUT' || error.phase !== 'validate') throw error
      const winner = await saved(goal.id)
      if (winner.updatedAt === goal.updatedAt || !winner.discussionOperationId || !winner.discussionIntent) throw error
      // A concurrent first request owns the source. Read its frozen intent;
      // never overwrite it or create from this loser's proposed operation.
      return intent(winner, request, context)
    }
  }
  const taskContext = async (goal: Demand, mode: TaskMode) => [discussionTask(goal, mode), await projectContext(goal)].join('\n\n')
  const sendMessage = async (goalId: string, input: DemandDiscussionInput, context: AgentMuxRpcCallContext) => {
    await options.call('agent.send', { target: { kind: 'agent-session', agentSessionId: input.agentSessionId }, expectedRun: { runId: input.runId },
      operationId: input.operationId, messageId: deriveObjectId('goal-discussion-message', input.operationId),
      correlationId: deriveObjectId('goal-discussion-' + input.mode, goalId), text: input.agentMuxNote,
      ...(input.inputEpoch === undefined ? {} : { recipientInputEpoch: input.inputEpoch }), execution: 'immediate', sourceChannel: 'api' }, context, input.hostId)
  }
  const grounding = async (goalId: string, input: DemandDiscussionInput, context: AgentMuxRpcCallContext, authority?: GoalDelegationAuthority) => {
    const { hostId, agentSessionId, runId, operationId } = input
    const address = await deliverGroundingInput(options, goalId, input, context, authority, () => sendMessage(goalId, input, context))
    await options.confirmParticipation({ goalId, hostId, agentSessionId, expectedRun: { runId },
      evidence: context.caller ? 'message-input' : 'prompt-input', operationId }, context)
    return { operation: 'demand.discuss' as const, demand: projectHostGoal(await saved(goalId)), receipt: {
      demandId: goalId, requestId: operationId, mode: 'grounding' as const, route: 'discussion' as const, hostId, agentSessionId,
      tabId: address.tabId, regionId: address.regionId } }
  }
  /** The first check is the creation input itself. A separate prompt would race a cold Agent's first turn. */
  const prepareVerifier = async (goal: Demand, request: Request, target: GoalVerificationCreation['target'], context: AgentMuxRpcCallContext): Promise<GoalVerificationCreation | Refusal> => {
    const selected = await discussionMote(undefined, target).catch(refusal)
    if (typeof selected === 'string') return selected
    const actor = context.principal!
    const creation: GoalVerificationCreation = { operationId: verificationOpenId(request), target, authorizedBy: { kind: actor.kind, id: actor.id },
      intent: { ...selected, requestOperationId: request.requestId, mode: 'grounding', prompt: discussionPrompt('grounding'),
        agentMuxNote: await taskContext(goal, 'grounding'), ...optionalInputEpoch(await options.runtime.readInputEpoch('local')) } }
    await checkCreationBeforeReservation(goal.id, creation.operationId)
    await current(context)
    await options.demands.prepareVerificationCreation(goal.id, creation, goal.updatedAt)
    return creation
  }
  return {
    async ownsRecipient(goal: Demand, hostId: string, sessionId: string): Promise<boolean> {
      const state = await options.spatial?.read()
      if (!state) return false
      const binding = readGoalDiscussionBinding(state.graph, goal.id)
      if (!binding || binding.recipient.kind !== 'agent' || binding.recipient.hostId !== hostId || binding.recipient.agentSessionId !== sessionId) return false
      resolveGoalDiscussionBinding(state.graph, binding)
      return true
    },
    async patrol(request: Extract<AgentMuxControlRequest, { operation: 'demand.patrol-all' }>, context: AgentMuxRpcCallContext): Promise<Extract<AgentMuxControlResult, { operation: 'demand.patrol-all' }>> {
      await current(context)
      const state = await options.spatial?.read(), original = state && spatialAgentOpenRecord(state.graph, request.requestId)
      const source = original ? { executorId: original.executorId, spaceId: original.address.spaceId, zoneId: original.address.zoneId } : await discussionMote(request.executorId)
      if (!source.spaceId || !source.zoneId || request.executorId && request.executorId !== source.executorId) throw new AgentMuxError('The exact original patrol destination or Agent choice changed. Its request remains retained.', 'CONTROL_REQUEST_CONFLICT')
      // Scope is always read by the actual PMO through the original Goal owner.
      // Keeping the request independent of a transient list count also preserves
      // its exact Core creation digest across observation gaps and restarts.
      const result = await options.call('agent.open', { operationId: request.requestId, content: { kind: 'new-agent', executorId: source.executorId, prompt: globalGoalPatrolPrompt() },
        destination: { spaceId: source.spaceId, zoneId: source.zoneId, newTab: true }, focus: false, ...(request.caller ? { caller: request.caller } : {}) }, context)
      const { operationId, ...report } = result
      return { ...report, requestId: operationId, operation: 'demand.patrol-all' }
    },
    async contextForSpatialOpen(request: Extract<AgentMuxControlRequest, { operation: 'agent.open' }>): Promise<string | undefined> {
      // Only this Host's immutable business source can supply platform context;
      // public content fields cannot declare a Goal role or source.
      const check = request.requestId.startsWith('goal_verify_')
      if (!check && !request.requestId.startsWith('goal_pmo_create_')) return undefined
      const source = (await options.demands.discussionCreationSources([request.requestId])).get(request.requestId)
      if (source === null) return unavailable('The original discussion operation has ambiguous Goal provenance.')
      if (!source && !(check ? isObjectId(request.requestId.slice('goal_verify_'.length)) : /^goal_pmo_create_[a-f0-9]{64}$/u.test(request.requestId))) return undefined
      if (!source || 'retired' in source || source.kind !== (check ? 'verification' : 'discussion'))
        throw new AgentMuxError('This Goal creation requires its original frozen discussion request. Continue from the Goal or choose an independent creation ID.', 'CONTROL_REQUEST_CONFLICT')
      const original = source.intent
      const frozenRequestMatches = !(request.content.kind !== 'new-agent' || request.content.executorId !== original.executorId || request.content.prompt !== original.prompt ||
          request.content.inputEpoch !== original.inputEpoch || request.content.inputRuntimeId !== original.inputRuntimeId || Object.keys(request.content).some(key => !['kind','executorId','prompt','inputEpoch','inputRuntimeId'].includes(key)) || request.destination.spaceId !== original.spaceId || request.destination.zoneId !== original.zoneId ||
          request.destination.newTab !== true || Object.keys(request.destination).some(key => !['spaceId','zoneId','newTab'].includes(key)) || request.focus !== false || request.caller?.agentSessionId !== original.callerAgentSessionId)
      if (!frozenRequestMatches)
        throw new AgentMuxError('The original Goal discussion creation changed its frozen request.', 'CONTROL_REQUEST_CONFLICT')
      return original.agentMuxNote
    },
    async execute(request: Request, context: AgentMuxRpcCallContext, authority?: GoalDelegationAuthority): Promise<Extract<AgentMuxControlResult, { operation: 'demand.discuss' }>> {
      await current(context)
      let goal = await saved(request.demandId)
      const target = request.verificationTarget
      const actor = context.principal
      if (target && (context.caller || !actor || actor.kind !== 'user' && actor.kind !== 'device' || !actor.id.trim()))
        throw new AgentMuxError('An authenticated person or device must choose the verifier.', 'CONTROL_PERMISSION_DENIED')
      const { input: retainedInput, creation: retainedCreation } = retainedDiscussion(goal, request, context)
      if (retainedInput?.mode === 'grounding') return grounding(goal.id, retainedInput, context, authority)
      const reject = async (reason: Refusal) => {
        const latest = await saved(goal.id)
        const { input, creation } = retainedDiscussion(latest, request, context)
        if (input?.mode === 'grounding') return grounding(goal.id, input, context, authority)
        if (creation || latest.discussionIntent?.requestOperationId === request.requestId)
          return unavailable('The original verification creation has been reserved. Check this same request before choosing another recipient.')
        return { operation: request.operation, demand: projectHostGoal(latest), receipt: {
          demandId: goal.id, requestId: request.requestId, mode: 'grounding', route: 'rejected', reason, hostId: null, agentSessionId: null } } as const
      }
      let closeoutScope: Omit<GoalCloseoutGrant, 'runtimeId'> | undefined
      if (request.mode === 'closeout') {
        if (context.caller || !actor || actor.kind !== 'user' && actor.kind !== 'device' || !actor.id.trim())
          throw new AgentMuxError('An authenticated person or device must authorize this Goal handoff.', 'CONTROL_PERMISSION_DENIED')
        if (!retainedInput) {
          const workRound = nextGoalCloseoutWorkRound(goal)
          if (workRound === undefined || goalClosureBasis(goal) !== request.expectedCloseoutBasis)
            throw new AgentMuxError('Read the current Goal and its original closeout handoff before sending.', 'CONTROL_REQUEST_CONFLICT')
          closeoutScope = { authorizedBy: { kind: actor.kind, id: actor.id }, basis: request.expectedCloseoutBasis,
            workRound, projectId: goal.projectId,
            confirmedRevision: goal.alignment?.confirmedAt != null ? goal.alignment.revision : null }
        }
      }
      if (request.mode === 'plan') {
        const retained = goal.patrols?.find(item => (item.operationId === request.requestId || item.requestOperationIds?.includes(request.requestId)))
        if (retained && retained.purpose !== 'plan') throw new AgentMuxError('This operation already belongs to an inspection. Keep its original request.', 'CONTROL_REQUEST_CONFLICT')
        // A creation receipt requires this Goal's frozen intent. A matching
        // producer claim alone prevents redirecting the operation.
        const frozen = goal.discussionIntent?.requestOperationId === request.requestId ? goal.discussionIntent : undefined
        if (frozen && (frozen.mode !== 'plan' || request.executorId !== undefined && request.executorId !== frozen.executorId ||
            frozen.callerAgentSessionId !== context.caller?.agentSessionId))
          throw new AgentMuxError('Keep the original planning request, caller and Agent choice.', 'CONTROL_REQUEST_CONFLICT')
        if (!retained) {
          const state = await options.spatial?.read()
          if (!state) return unavailable('The original discussion bindings could not be observed while reconciling this planning operation.')
          const originalBinding = readGoalDiscussionBinding(state.graph, goal.id)
          if (originalBinding?.recipient.kind === 'agent') {
            const recipient = originalBinding.recipient
            if (frozen) {
              const original = await options.runtime.agentCreation(recipient.hostId, recipient.agentSessionId)
              if (!frozen.prompt || original.kind !== 'agent' || !original.creation?.createdRun ||
                  original.creation.createOperationId !== goal.discussionOperationId || original.creation.initialPrompt !== 'confirmed')
                return unavailable('The original planning creation is unconfirmed. Inspect its original input without resending.')
              resolveGoalDiscussionBinding(state.graph, originalBinding)
              return { operation: request.operation, demand: projectHostGoal(goal), receipt: { demandId: goal.id, requestId: request.requestId, mode: 'plan', route: 'discussion',
                tabId: originalBinding.tabId, regionId: originalBinding.regionId, hostId: recipient.hostId, agentSessionId: recipient.agentSessionId } }
            }
            if (await options.runtime.hasGoalInputClaim({ hostId: recipient.hostId, agentSessionId: recipient.agentSessionId,
              submissionId: request.requestId, messageId: deriveObjectId('goal-discussion-message', request.requestId) }, context.signal)) {
              return unavailable('The original discussion input has no confirmed planning source for this Goal. Inspect the same operation before making a separate plan request.')
            }
          }
        }
        if (!retained && frozen) return unavailable('The original frozen planning discussion is retained. Inspect its original creation and input; no new planning body was sent.')
        if (!options.requestPlan || !authority) throw new AgentMuxError('The original Supervisor planning request owner or authenticated requester is unavailable. Keep this request and original work.', 'CONTROL_UNAVAILABLE')
        await current(context)
        const planned = await options.requestPlan(goal.id, request.requestId, context, authority), target = planned.attempts.at(-1)?.target
        return { operation: request.operation, demand: projectHostGoal(await saved(goal.id)), receipt: { demandId: goal.id, requestId: request.requestId, mode: 'plan', route: 'supervisor',
          requestOperationId: planned.operationId, agentSessionId: planned.supervisorAgentSessionId!, hostId: target?.hostId ?? null, runId: target?.runId ?? null } }
      }
      if (!options.spatial) return unavailable('The original Core spatial owner is unavailable.')
      let state = await options.spatial.read()
      if (!state) return unavailable('The original Core spatial document is unavailable.')
      const creation = retainedCreation ?? (target && target.kind !== 'agent' ? await prepareVerifier(goal, request, target, context) : undefined)
      if (typeof creation === 'string') return reject(creation)
      let binding: GoalDiscussionBinding | null = null
      if (target?.kind === 'agent') {
        binding = agentBinding(target.tabId, target.regionId, target.hostId, target.agentSessionId)
      } else if (!target) binding = readGoalDiscussionBinding(state.graph, goal.id)
      if (retainedInput?.closeout && !binding)
        return unavailable('The original handoff recipient has no confirmed discussion. Open the original conversation or choose a separate verifier.')
      // A separately requested verification never acquires or changes the original Goal binding.
      const original = creation?.intent ?? (!target && (goal.discussionIntent || !binding)
        ? await intent(goal, { ...request, mode: request.mode === 'closeout' ? 'open' : request.mode }, context) : undefined)
      if (typeof original === 'string') return reject(original)
      goal = await saved(goal.id)
      const retained = retainedDiscussion(goal, request, context)
      if (retained.input?.mode === 'grounding') return grounding(goal.id, retained.input, context, authority)
      const checkingCreation = request.mode === 'grounding' && original?.requestOperationId === request.requestId && original.prompt !== undefined
      const openId = creation?.operationId ?? goal.discussionOperationId
      const priorOpen = checkingCreation && openId && spatialAgentOpenRecord(state.graph, openId)
      if (priorOpen && original) {
        const digest = spatialAgentOpenDigest({ schemaVersion: request.schemaVersion, operation: 'agent.open', requestId: priorOpen.requestId,
          ...discussionOpen(original), ...(context.caller ? { caller: context.caller } : {}) })
        if (priorOpen.digest !== digest || original.callerAgentSessionId !== context.caller?.agentSessionId)
          throw new AgentMuxError('The saved creation belongs to another original verification request.', 'CONTROL_REQUEST_CONFLICT')
        binding = agentBinding(priorOpen.address.tabId, priorOpen.address.regionId, priorOpen.execution.hostId, priorOpen.agentSessionId)
      }
      if (!binding && !creation) {
        // Another caller/profile can contribute a retained binding while the
        // Demand source is reserved. The earlier absence is not a creation lease.
        state = await options.spatial.read()
        if (!state) return unavailable('The original Core spatial document is unavailable before discussion creation.')
        binding = readGoalDiscussionBinding(state.graph, goal.id)
        if (binding) {
          const created = goal.discussionOperationId && spatialAgentOpenRecord(state.graph, goal.discussionOperationId)
          if (!created || binding.recipient.kind !== 'agent' || binding.tabId !== created.address.tabId || binding.regionId !== created.address.regionId ||
              binding.recipient.hostId !== created.execution.hostId || binding.recipient.agentSessionId !== created.agentSessionId)
            return unavailable('A retained discussion was contributed while this source was being prepared. Inspect both original sources; no replacement was created.')
        }
      }
      if (!binding) {
        const operationId = creation?.operationId ?? goal.discussionOperationId!
        const opened = await options.call('agent.open', { ...discussionOpen(original!), operationId }, context)
        if (!opened.to || !opened.agent || opened.outcome !== 'opened') return unavailable('The original dedicated discussion creation is unconfirmed. Inspect its same operation without choosing another recipient.')
        state = await options.spatial.read()
        const record = state && spatialAgentOpenRecord(state.graph, operationId)
        if (!state || !record || record.agentSessionId !== opened.agent.agentSessionId) return unavailable('The original discussion creation workface is unconfirmed.')
        binding = agentBinding(record.address.tabId, record.address.regionId, record.execution.hostId, record.agentSessionId)
        await current(context)
        if (!creation) state = (await contributeGoalDiscussionBinding({ spatial: options.spatial, goalId: goal.id, binding })).state
      }
      if (binding.recipient.kind === 'launcher') {
        const confirmed = await confirmSpatialGoalDiscussionLauncher({ spatial: options.spatial, original: { goalId: goal.id, binding }, agent: options.runtime.agentCreation, candidates: options.runtime.spatialCreationCandidates })
        if (confirmed) { state = confirmed.state; binding = readGoalDiscussionBinding(state.graph, goal.id)! }
      }
      // A confirmed prior input can still be read after its view was moved or closed.
      const freshCheck = request.mode === 'grounding' && !checkingCreation
      if (!checkingCreation) {
        try { resolveGoalDiscussionBinding(state.graph, binding) }
        catch (error) {
          if (freshCheck) return reject(refusal(error))
          throw error
        }
      }
      const receipt = () => ({ demandId: goal.id, requestId: request.requestId, mode: request.mode, route: 'discussion' as const, tabId: binding.tabId, regionId: binding.regionId,
        hostId: binding.recipient.kind === 'agent' ? binding.recipient.hostId : null, agentSessionId: binding.recipient.kind === 'agent' ? binding.recipient.agentSessionId : null })
      if (binding.recipient.kind === 'launcher') {
        if (freshCheck) return reject('target-unavailable')
        if (request.mode !== 'open') return unavailable('Open the original discussion launcher and explicitly choose its Agent before sending this request.')
        return { operation: request.operation, demand: projectHostGoal(goal), receipt: receipt() }
      }
      const recipient = binding.recipient
      if (original?.prompt && request.requestId === original.requestOperationId) {
        const created = await options.runtime.agentCreation(recipient.hostId, recipient.agentSessionId)
        const firstInput = created.kind === 'agent' ? created.creation : undefined
        const operationId = creation?.operationId ?? goal.discussionOperationId!
        if (created.kind !== 'agent' || firstInput?.createOperationId !== operationId || !firstInput?.createdRun)
          return unavailable('The original discussion creation input and Run are unconfirmed.')
        const originalGoalCreation = !target && goal.creationOrigin && !goal.creationOrigin.requesterParticipationId &&
          goal.discussionOperationId === await goalPmoOperation({ goalId: goal.id, creationOperationId: goal.creationOrigin.operationId }, 'create')
        await options.confirmParticipation({ goalId: goal.id, ...(originalGoalCreation ? { creationOperationId: goal.creationOrigin!.operationId } : {}), hostId: recipient.hostId,
          agentSessionId: recipient.agentSessionId, expectedRun: firstInput.createdRun, evidence: 'creation-input', operationId }, context)
        if (priorOpen && !creation && !readGoalDiscussionBinding(state.graph, goal.id) && originalAgentOpenRegion(state.graph, priorOpen)) {
          await current(context)
          await contributeGoalDiscussionBinding({ spatial: options.spatial, goalId: goal.id, binding })
        }
      }
      if (request.mode !== 'open' && (request.mode === 'closeout' || request.requestId !== original?.requestOperationId)) {
        let frozen = retained.input
        if (frozen && (frozen.hostId !== recipient.hostId || frozen.agentSessionId !== recipient.agentSessionId))
          throw new AgentMuxError('The original discussion request belongs to another frozen input or recipient.', 'CONTROL_REQUEST_CONFLICT')
        if (!frozen) {
          let check: Pick<DemandDiscussionInput, 'grounding' | 'verification'> = {}
          if (request.mode === 'grounding') {
            const authorizedBy = groundingAuthor(context, authority), runtimeId = await options.runtime.goalHostRuntimeId(recipient.hostId)
            check = target?.kind === 'agent' && authorizedBy.kind !== 'agent'
              ? { verification: { target, authorizedBy, runtimeId }, grounding: { state: 'prepared' } }
              : { grounding: { state: 'prepared', discussion: { authorizedBy, runtimeId, tabId: binding.tabId, regionId: binding.regionId } } }
          }
          const observed = await options.runtime.observeGoalAgent(recipient.hostId, recipient.agentSessionId)
          const condition = agentPromptCondition(observed.session)
          const closeout = closeoutScope && { ...closeoutScope, runtimeId: await options.runtime.goalHostRuntimeId(recipient.hostId) }
          const note = request.mode === 'closeout'
            ? [renderAmuxProtocol('goal-task', 'closeout', { goalId: goal.id, operationId: request.requestId }), await projectContext(goal)].join('\n\n')
            : await taskContext(goal, request.mode)
          const inputEpoch = await options.runtime.readInputEpoch(recipient.hostId)
          await current(context)
          const prepared = await options.demands.prepareDiscussionInput(goal.id, { operationId: request.requestId, mode: request.mode,
            hostId: recipient.hostId, agentSessionId: recipient.agentSessionId, runId: condition.expectedRun.runId,
            ...optionalInputEpoch(inputEpoch), afterSubmissionId: condition.afterSubmissionId,
            prompt: discussionPrompt(request.mode), agentMuxNote: note, ...(closeout ? { closeout } : {}), ...check,
            ...(context.caller ? { callerAgentSessionId: context.caller.agentSessionId } : {}) })
          frozen = prepared.demand.discussionInputs!.find(item => item.operationId === request.requestId)!
          if (frozen.mode === 'grounding') return grounding(goal.id, frozen, context, authority)
        }

        const handoff = frozen.closeout && goalCloseoutHandoff(goal)
        if (handoff?.operationId === frozen.operationId && handoff.delivery === 'confirmed')
          return { operation: request.operation, demand: projectHostGoal(goal), receipt: receipt() }
        const messageId = deriveObjectId('goal-discussion-message', request.requestId)
        const inputId = context.caller ? messageId : request.requestId
        const session = await options.runtime.agentCreation(recipient.hostId, recipient.agentSessionId)
        if (session.kind !== 'agent') return unavailable('The original discussion Session was explicitly retired. Keep its history and recover that exact Session before sending.')
        const expectedRuntimeId = frozen.closeout?.runtimeId
        const inspectInput = async (runId: string) => {
          const first = await options.runtime.inspectGoalAttention({ hostId: recipient.hostId, supervisorAgentSessionId: recipient.agentSessionId,
            supervisorRunId: runId, operationId: inputId, ...(context.caller ? { producer: 'message' as const } : {}),
            ...(expectedRuntimeId ? { expectedRuntimeId } : {}) })
          if (!first || !context.caller) return first
          return await readGoalMessageInput({ operationId: request.requestId, agentSessionId: recipient.agentSessionId, expectedRun: { runId } },
            messageId, first, async selector => (await options.call('agent.input.inspect', selector, context, recipient.hostId)).input)
            ?? unavailable('The original discussion message is unconfirmed. Inspect its original input without resending.')
        }
        const runs = expectedRuntimeId ? [{ runId: frozen.runId }] : [...new Map([session.run, ...session.retiredRuns].map(run => [run.runId, run])).values()]
        let prior: Awaited<ReturnType<GoalRuntimePort['inspectGoalAttention']>> = null
        for (const run of runs) {
          prior = await inspectInput(run.runId)
          if (prior) break
        }
        if (prior && !prior.admission?.acknowledged) return unavailable('The original discussion request input is unconfirmed; it was not automatically repeated.')
        if (!prior && frozen.closeout) {
          let observed = await options.runtime.observeGoalAgent(recipient.hostId, recipient.agentSessionId)
          // A restored cut can hide a prior delivery. Never renew the frozen epoch on a retry.
          if (await options.runtime.readInputEpoch(recipient.hostId) !== frozen.inputEpoch)
            return unavailable('Delivery cannot be verified across a storage restore. Check the original conversation before making a separate request.')
          const runChanged = observed.run.runId !== frozen.runId
          if (runChanged) {
            const original = await options.runtime.observeOriginalRun(recipient.hostId, frozen.runId)
            if (original.runId !== frozen.runId || original.state !== 'exited' && original.state !== 'interrupted')
              return unavailable('The original recipient has not been confirmed stopped. Check this same handoff again.')
          }
          const ended = observed.run.state === 'exited' || observed.run.state === 'interrupted'
          if (runChanged || ended || agentPromptCondition(observed.session).afterSubmissionId !== frozen.afterSubmissionId) {
            // The original writer is now fenced. A late or uncertain admission still owns its exact Run.
            prior = await inspectInput(frozen.runId)
            if (!prior && ended) {
              const latest = currentGoalCloseoutInput(await saved(goal.id))
              if (!isDeepStrictEqual(latest, frozen)) return unavailable('The handoff changed. Read the current Goal before restoring the recipient.')
              const recoveryId = deriveObjectId('goal-closeout-resume', JSON.stringify([goal.id, frozen.operationId, observed.run.runId]))
              observed = await options.runtime.recoverGoalRecipient({ ...recipient, run: observed.session.run,
                expectedRuntimeId: frozen.closeout.runtimeId, ...optionalInputEpoch(frozen.inputEpoch) }, recoveryId, context)
            }
            if (!prior) {
              const condition = agentPromptCondition(observed.session)
              await current(context)
              const next = { runId: condition.expectedRun.runId, afterSubmissionId: condition.afterSubmissionId, ...optionalInputEpoch(frozen.inputEpoch) }
              const continued = await options.demands.continueUnsubmittedCloseout(goal.id, frozen.operationId, discussionInputBinding(frozen), next)
              frozen = continued.demand.discussionInputs!.find(item => item.operationId === request.requestId)!
              prior = await inspectInput(frozen.runId)
            }
          }
        }
        const key = { kind: 'prompt' as const, agentSessionId: recipient.agentSessionId, expectedRun: { runId: frozen.runId }, submissionId: request.requestId }
        if (!prior) {
          if (frozen.closeout && (currentGoalCloseoutInput(await saved(goal.id))?.operationId !== frozen.operationId ||
              await options.runtime.goalHostRuntimeId(recipient.hostId) !== frozen.closeout.runtimeId))
            throw new AgentMuxError('The current Goal or exact closeout recipient changed. The original handoff is retained.', 'CONTROL_REQUEST_CONFLICT')
          if (context.caller) await sendMessage(goal.id, frozen, context)
          else {
            await options.runtime.submitPrompt({ kind: 'agent', hostId: recipient.hostId, agentSessionId: recipient.agentSessionId, run: key.expectedRun,
              ...(expectedRuntimeId ? { expectedRuntimeId } : {}) },
              frozen.prompt, request.requestId, { expectedRun: key.expectedRun, afterSubmissionId: frozen.afterSubmissionId, ...optionalInputEpoch(frozen.inputEpoch) }, undefined, undefined, true,
              frozen.agentMuxNote, 'api', undefined, context)
          }
          prior = await inspectInput(frozen.runId)
        }
        if (!prior?.admission?.acknowledged) return unavailable('The original discussion input remains unconfirmed. Its operation and recipient are retained; it was not repeated.')
        const message = prior.admission.intent?.message, inputKey = prior.admission.inputKey
        if (!context.caller && (message?.userContent !== frozen.prompt || message.systemContext !== frozen.agentMuxNote ||
            expectedRuntimeId && (prior.agentSessionId !== frozen.agentSessionId || prior.run.runId !== frozen.runId ||
              inputKey?.kind !== 'prompt' || inputKey.submissionId !== frozen.operationId || inputKey.agentSessionId !== frozen.agentSessionId ||
              inputKey.expectedRun.runId !== frozen.runId || message.authorHuman !== true)))
          throw new AgentMuxError('This original discussion input belongs to another frozen request. Its input and recipient remain retained.', 'CONTROL_REQUEST_CONFLICT')
        if (context.caller) {
          const { message } = await options.call('message.read', { hostId: recipient.hostId, operationId: request.requestId }, context)
          if (message?.envelope.messageId !== messageId || message.envelope.correlationId !== deriveObjectId('goal-discussion-' + request.mode, goal.id) || message.envelope.body !== frozen.agentMuxNote)
            throw new AgentMuxError('The original discussion message belongs to another business request. Its actual sender, recipient and input remain retained.', 'CONTROL_REQUEST_CONFLICT')
        }
        await options.confirmParticipation({ goalId: goal.id, hostId: recipient.hostId, agentSessionId: recipient.agentSessionId, expectedRun: prior.run, evidence: context.caller ? 'message-input' : 'prompt-input', operationId: request.requestId }, context)
      }
      return { operation: request.operation, demand: projectHostGoal(await saved(goal.id)), receipt: receipt() }
    }
  }
}
