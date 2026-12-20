import { optionalInputEpoch } from '@agentmux/core/prompt-condition'
import { renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { readGoalInputEpoch } from './goal-finite-runtime.js'
import { demandAgentReferenceKey, type DemandSpaceMemberReference } from '@agentmux/demand/relations'
import { createHash } from 'node:crypto'
import { mkdir, realpath } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { deriveBoundGoalId, formatAmuxObjectLink, formatGoalTicketLink, goalLinkMatchesAddress, parseGoalLink } from '@agentmux/core/sharing'
import { assertNewGoalSourceRelations, goalSourceRpc } from './goal-source-relations.js'
import { createHostGoalDiscussions } from './goal-discussions.js'
import { DEFAULT_GOAL_LOOP, isGoalLoopDefaults, resolveGoalsPreferences, type GoalsPreferences } from './goals-preferences.js'
import { readGoalWorkflowBudget, readGoalWorkflowPlan } from './goal-workflow-settings.js'
import { goalPmoOperation } from './goal-pmo-origin.js'
import { dirname, join } from 'node:path'
import { AgentMuxError, agentPromptCondition, continuousProgressRequestDigest, goalLoopSummary, heldGoalInput, type AgentMuxRpcCallContext,
  type AgentMuxSpatialStateStore, type AgentMuxRpcMethod, type AgentMuxRpcParams, type AgentMuxRpcResult, type ContinuousProgressLoop } from '@agentmux/core'
import type { AgentMuxControlDemandStartRequest, AgentMuxControlRequest, AgentMuxControlResult } from '@agentmux/core/control'
import type { AgentMuxNameContext } from '@agentmux/core/spatial-graph'
import { isDemandStoreError, openDemandStore, routingDecisionId, runBoundDemandDispatch, type Demand, type DemandParticipationSource, type DemandStore, type DemandReceipt } from '@agentmux/demand'
import type { GoalDelegationCorePort, GoalDelegationCoreMethod } from './goal-delegation-owner.js'
import { createGoalReportInbox } from './goal-report-inbox.js'
import { GoalDelegationOwner } from './goal-delegation-owner.js'
import { GoalWorkflowReviewOwner } from './goal-workflow-review.js'
import { GoalDelegationAttentionOwner } from './goal-delegation-attention.js'
import { GoalStartResponsibilityOwner } from './goal-start-responsibility.js'
import { currentResponsibilityWork, GoalResponsibilityOwner } from './goal-responsibility-owner.js'
import { GoalPatrolOwner } from './goal-patrol-owner.js'
import { GoalDispatchInputOwner } from './goal-dispatch-input.js'
import { goalRoleInputNote } from './goal-role-input.js'
import { resolveGoalLoopExecution } from './goal-loop-execution.js'
import { isGoalSupervisor } from './goal-supervisor-identity.js'
import type { DemandAlignmentConfirmer } from '@agentmux/demand/goals'
import { createHostAutomation, type HostAutomationOptions } from './automation-owner.js'
import { unsubmittedGoalInitial, waitingGoalInitial } from './continuous-progress-loop-manager.js'
import { createGoalParticipationOwner } from './goal-participation-owner.js'
import { createGoalApprovalOwner } from './goal-approval-owner.js'
import { admittedDemandParticipation } from './demand-participation.js'
import { hostNameHistory } from './name-history.js'
import { ScratchTopics } from './mote-resources.js'
import { hostGoalAddress, projectHostGoal } from './goal-projection.js'
import { createGoalWorkerCloseout } from './goal-worker-closeout.js'
import { readOriginalMoteConfiguration } from './mote-resources.js'
import type { FileReadParams, FileReadResult } from '@agentmux/core/files'

type GoalRequest = Extract<AgentMuxControlRequest, { operation: `demand.${string}` }>
const person = { kind: 'user' as const, id: `local-user:${process.getuid?.() ?? 'current'}` }
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const preparedStart = (receipt: DemandReceipt, operationId: string) => {
  const original = receipt.demand.dispatches?.find(value => value.operationId === operationId)
  if (!original || !runBoundDemandDispatch(original)) throw new AgentMuxError('The original Goal writer has not returned a prepared input. Its business request remains retained.', 'CONTROL_PROTOCOL_ERROR')
  return original
}

/** One original Demand store and automatic input owner, independent of every presentation client. */
export function createHostGoals(options: HostAutomationOptions & {
  spatial?: AgentMuxSpatialStateStore
  files?(input: FileReadParams): Promise<FileReadResult>
  coreCall<M extends AgentMuxRpcMethod>(hostId: string, method: M, params: AgentMuxRpcParams<M>, context: AgentMuxRpcCallContext): Promise<AgentMuxRpcResult<M>>
  projects(): Promise<readonly { projectId: string; name: string }[]>
  changed?(ids: string[]): void
  desktopCloseoutOccupation?: Parameters<typeof createGoalWorkerCloseout>[0]['desktopOccupation']
}, automation?: ReturnType<typeof createHostAutomation>) {
  const root = dirname(options.configurationPath)
  const demands = openDemandStore({ root: join(root, 'demands'),
    goalTicketSigner: async () => options.runtime().client.prepareGoalTicketSigner(await planOwner()) })
  const planOwner = async () => {
    const runtimeId = options.runtime().ownerIdentity().runtimeId
    if (!runtimeId) throw new AgentMuxError('The original semantic Runtime identity is unavailable.', 'CONTROL_UNAVAILABLE')
    const canonicalRoot = await realpath(demands.root).catch(() => {
      throw new AgentMuxError('The original canonical Goal store could not be read.', 'CONTROL_UNAVAILABLE')
    })
    const namespace = createHash('sha256').update(JSON.stringify(['agentmux.goal-namespace.v1', canonicalRoot])).digest('hex')
    return { runtimeId, namespace }
  }
  const projectGoals = async (goals: Demand[], includeResultHistory = false, activity?: 'latest') => {
    if (!goals.length) return []
    const ready = await progress.start().then(() => true, () => false)
    const withProgress = (goal: Demand, data: ReturnType<typeof projectHostGoal>) => {
      const goalLoop = ready && goal.status !== 'done' && goal.status !== 'cancelled' ? progress.summarizeGoal(goal.id, goal.workRound ?? 0) : undefined
      return goalLoop ? { ...data, goalLoop } : data
    }
    try {
      const owner = await planOwner()
      return goals.map(goal => withProgress(goal, projectHostGoal(goal, hostGoalAddress(goal, owner), includeResultHistory, activity)))
    } catch (error) {
      return goals.map(goal => withProgress(goal, { ...projectHostGoal(goal, undefined, includeResultHistory, activity), addressIssue: `Goal link source is unconfirmed: ${error instanceof Error ? error.message : String(error)} The original Goal and work are retained.` }))
    }
  }
  const projectGoal = async (goal: Demand) => (await projectGoals([goal], true))[0]!
  const approvals = createGoalApprovalOwner({ demands, runtimeId: () => options.runtime().ownerIdentity().runtimeId,
    client: () => options.runtime().client, changed: id => changed([id]) })
  const readGoal = async (goal: Demand) => ({ ...await projectGoal(goal), ...await approvals.read(goal) })

  const { clients, exact, runtime, progress, automaticInput } = automation ?? createHostAutomation(options)
  const releaseAutomationGoal = progress.setGoalOwner(
    { read: id => demands.get(id), responsibility: id => responsibility?.current(id), subscribe: listener => demands.subscribe((snapshot, _ids, changes) => listener(changes, snapshot.revision, snapshot.demands)),
      workflowGuidance: async loopId => {
        const { maxConcurrent, maxAttempts } = await readGoalWorkflowBudget(options.configurationPath)
        return renderAmuxProtocol('goal-task', 'workflow-budget', {
          loop: JSON.stringify(loopId), parallel: String(maxConcurrent || 'unlimited'), attempts: String(maxAttempts || 'unlimited')
        })
      },
      inspectInitial: loop => runtime.inspectContinuousProgressInitial(loop),
      continueInitial: async (loop, context) => {
        const source = loop.taskSource, initial = loop.initialDelivery
        if (source?.kind !== 'goal' || !initial) return
        const original = await demands.inspectDispatch(source.goalId, initial.operationId)
        if (!original || 'target' in original || original.execution !== 'continue' || original.loopId !== loop.loopId ||
            original.hostId !== loop.hostId || original.agentSessionId !== loop.agentSessionId || original.runId !== initial.condition.expectedRun.runId ||
            original.inputEpoch !== loop.inputEpoch || original.alignmentRevision !== source.alignmentRevision || original.prompt !== initial.prompt)
          throw new AgentMuxError('The original Goal start is unconfirmed. Its retained loop will wait without dispatching input.', 'CONTROL_UNAVAILABLE')
        await current(context)
        await startGoal(await get(source.goalId), original.agentSessionId, initial.operationId, context,
          { intervalMs: loop.intervalMs, alignmentRevision: source.alignmentRevision }, undefined, loop.inputEpoch, loop)
      } })
  const dispatch = new GoalDispatchInputOwner(demands, runtime)
  let attention: GoalDelegationAttentionOwner, starts: GoalStartResponsibilityOwner,
    responsibility: GoalResponsibilityOwner, patrol: GoalPatrolOwner
  const changeReaders = new Set<(change: import('@agentmux/core').GoalChanges) => void | Promise<void>>()
  const changed = (ids: string[]) => { options.changed?.(ids); for (const listener of changeReaders) void Promise.resolve(listener({ goalIds: ids })).catch(error => console.warn('Original Goal invalidation delivery is unconfirmed.', error)) }
  const releaseStoreChanges = demands.subscribe((_snapshot, ids) => changed([...ids]))
  const loopSummaries = new Map<string, string>()
  const releaseLoopChanges = progress.subscribe(loop => {
    const source = loop.taskSource
    if (source?.kind !== 'goal') return
    const summary = goalLoopSummary(loop)
    const previous = loopSummaries.get(loop.loopId)
    if (summary) {
      const current = JSON.stringify(summary)
      if (current === previous) return
      loopSummaries.set(loop.loopId, current)
    } else loopSummaries.delete(loop.loopId)
    changed([source.goalId])
  })
  const core: GoalDelegationCorePort = {
    // Once an owner route is selected its journal address is local to that Core.
    call: (hostId, method, params, context) => options.coreCall(hostId, method,
      method === 'message.read' || method === 'message.dispatch.read' ? { ...params, hostId: 'local' } : params, context),
    observeRun: (hostId, runId) => runtime.observeOriginalRun(hostId, runId),
    retainRetiredLocalReply: (input, context) => options.runtime().client.retainRetiredLocalReply(input, context),
    settleAutomaticMessageReference: (hostId, input) => exact(hostId).settleAutomaticMessageReference(input),
    // coreCall selects the original Core. Its own message journal is local to that Core.
    readGoalDispatchEvidence: async (hostId, sourceMessageId, signal) => {
      const client = exact(hostId), connected = client.captureControlConnection()
      const evidence = await client.readGoalDispatchEvidence(sourceMessageId, { signal })
      if (exact(hostId) !== client || !connected()) throw new AgentMuxError('The original Dispatch owner changed.', 'CONTROL_UNAVAILABLE')
      return evidence
    },
    readDispatch: (hostId, sourceMessageId) => options.coreCall(hostId, 'message.dispatch.read', { hostId: 'local', sourceMessageId }, { principal: person }),
    syncDispatch: (ownerHostId, sourceMessageId, workerHostId) => options.coreCall(ownerHostId, 'message.dispatch.sync', { sourceMessageId, hostId: workerHostId }, { principal: person }) }
  const workflowReview = new GoalWorkflowReviewOwner(demands, runtime, options.configurationPath, planOwner, changed)
  const delegations = new GoalDelegationOwner(demands, runtime, options.files, core,
    (goalId, saved) => attention.observe(goalId, saved), (goal, saved) => starts.observe(goal, saved),
    { observe: (goal, work) => responsibility.observe(goal, work), progress: (id, input, context, authority) => responsibility.progress(id, input, context, authority) },
    { request: (...args) => patrol.request(...args),
      continue: (id, patrolId, op, run, context, authority) => patrol.continue(id, patrolId, op, run, context, authority),
      report: (id, patrolId, report, authority) => patrol.report(id, patrolId, report, authority), observe: goal => patrol.observe(goal) }, planOwner, workflowReview)
  delegations.closeout = createGoalWorkerCloseout({
    demands, runtime, client: () => options.runtime().client, ...(options.spatial ? { spatial: options.spatial } : {}),
    ...(options.desktopCloseoutOccupation ? { desktopOccupation: options.desktopCloseoutOccupation } : {}),
  })
  const inputClear: import('./goal-advance-observer.js').GoalAdvancePort['inputClear'] = async (target, signal) => {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(5000)])
    if (target.hostId === 'local') return await options.desktopCloseoutOccupation?.(target.agentSessionId,
      target.runId, { transport: 'unix', signal: bounded }) === 'clear'
    const result = await options.coreCall(target.hostId, 'message.pending.ls', { agentSessionId: target.agentSessionId,
      closeoutRunId: target.runId }, { principal: person, signal: bounded })
    return result.agentSessionId === target.agentSessionId && result.occupation?.runId === target.runId && result.occupation.state === 'clear'
  }
  delegations.inputClear = inputClear
  delegations.authorizeWorkflow = async (goalId, intent, heldInput) => {
    const loop = (await progress.listGoals(goalId)).find(item => item.loopId === intent.workflowLoopId)
    const authorized = loop && (heldInput === undefined ? loop.status === 'active'
      : heldGoalInput(loop) === heldInput && intent.operationId !== heldInput && intent.workerAgentSessionId !== loop.agentSessionId)
    if (!authorized || loop.hostId !== intent.hostId || loop.agentSessionId !== intent.ownerAgentSessionId ||
        loop.taskSource?.kind !== 'goal' || loop.taskSource.goalId !== goalId || loop.taskSource.alignmentRevision !== intent.alignmentRevision)
      throw new AgentMuxError('This workflow attempt does not name the active original Goal continuation. Inspect that Goal and its original input; manual work remains available.', 'CONTROL_REQUEST_CONFLICT')
    const observed = await runtime.observeGoalAgent(intent.hostId, intent.ownerAgentSessionId)
    const destination = resolveGoalLoopExecution(loop, observed.session)
    if (destination.state !== 'ready' || destination.destination.runId !== intent.ownerRunId)
      throw new AgentMuxError('This workflow attempt does not name the current Run of the original Goal Supervisor.', 'CONTROL_REQUEST_CONFLICT')
    return heldInput === undefined ? {} : { heldWorkRound: loop.taskSource.workRound ?? 0 }
  }
  delegations.workflowBudget = () => readGoalWorkflowBudget(options.configurationPath).catch(() => {
    throw new AgentMuxError('The saved Workflow budget is unconfirmed. Inspect Goals → Workflows before a new automatic dispatch; original work remains available.', 'CONTROL_UNAVAILABLE')
  })
  const readDelegations = (goalId: string, context: AgentMuxRpcCallContext) => delegations.call('goal.delegations', { goalId }, context, { actor: person })
  const reportInbox = createGoalReportInbox(runtime)
  attention = new GoalDelegationAttentionOwner(demands, runtime, delegations, changed, reportInbox)
  starts = new GoalStartResponsibilityOwner(demands, runtime, changed)
  responsibility = new GoalResponsibilityOwner(demands, runtime, async (goalId, context, purpose) => {
    if (purpose === 'handoff') return readDelegations(goalId, context)
    const goal = await get(goalId), work = currentResponsibilityWork(goal)
    const observations = await Promise.all(work.delegations.map(item => delegations.observeDelegation(goalId, item, context, { actor: person }, goal)))
    const startObservations = await Promise.all(work.dispatches.filter(start => start.execution === 'finite').map(start => starts.observe(goal, start)))
    return { responsibility: await responsibility.observe(goal, { ...work, observations, startObservations }) }
  }, ids => {
    changed(ids)
    for (const id of ids) progress.reconsiderGoalWait(id)
  })
  patrol = new GoalPatrolOwner(demands, runtime, readDelegations, changed, () => readGoalWorkflowPlan(options.configurationPath), {
    reportInbox,
    runtimeId: hostId => runtime.goalHostRuntimeId(hostId),
    inputEpoch: hostId => runtime.readInputEpoch(hostId),
    managed: async goal => (await progress.listGoals(goal.id)).some(loop =>
      loop.taskSource?.kind === 'goal' && (loop.taskSource.workRound ?? 0) === (goal.workRound ?? 0)),
    links: async (goal, nodeId) => {
      const address = hostGoalAddress(goal, await planOwner())
      return { goal: address.goalUrl, ticket: formatGoalTicketLink(goal.id, address, nodeId) }
    },
    inputClear,
  })
  let starting: Promise<void> | undefined
  const start = () => starting ??= (async () => {
    const outcomes = await Promise.allSettled([...(!automation ? [progress.start()] : []), attention.start(), starts.start(), responsibility.start(), patrol.start(), workflowReview.start()])
    const failures = outcomes.filter(result => result.status === 'rejected').map(result => result.reason)
    if (failures.length) throw new AggregateError(failures, 'Some original Goal observers could not start; healthy domains and Agents remain available.')
  })()
  const discussions = createHostGoalDiscussions({ configurationPath: options.configurationPath, demands, ...(options.spatial ? { spatial: options.spatial } : {}), runtime,
    requestPlan: (id, op, context, authority) => patrol.request(id, op, context, authority, { purpose: 'plan' }),
    confirmParticipation: (input, context) => participation.confirm(input, context),
    call: (method, params, context, hostId = 'local') => options.coreCall(hostId, method, params, context) })
  const participation = createGoalParticipationOwner({ demands, client: exact,
    discussion: (goal, hostId, sessionId) => discussions.ownsRecipient(goal, hostId, sessionId),
    activeContinuation: async id => (await progress.listGoals(id)).some(loop => loop.status !== 'stopped'),
    source: async (hostId, agentSessionId, workspacePath) => {
      const context: AgentMuxNameContext = { source: 'core-input', transport: null, entryPoint: 'goal.participation.confirm', actor: { kind: 'agent', id: agentSessionId, verified: true },
        location: { hostId, callerSessionId: agentSessionId, callerCwd: workspacePath } }
      // Mote directory metadata decorates an already exact source. A metadata read
      // failure never erases the confirmed Core author or the original request.
      const raw = await readOriginalMoteConfiguration(options.configurationPath).catch(() => null)
      const workspaces = record(raw) && Array.isArray(raw.workspaces) ? raw.workspaces.filter(value => record(value) &&
        value.hostId === hostId && value.id === '__scratch__' && typeof value.path === 'string') as import('./content-types.js').WorkspaceRecord[] : []
      return (await admittedDemandParticipation(context, 'discussion', { workspaces }, new ScratchTopics()))!
    } })
  const get = async (id: string) => {
    const goal = await demands.get(id)
    if (!goal) throw new AgentMuxError('The original Goal was not found. Its Session and saved requests remain available.', 'GOAL_NOT_FOUND')
    return goal
  }
  const current = async (context: AgentMuxRpcCallContext) => { context.signal?.throwIfAborted(); await context.assertCurrent?.() }
  const participant = (context: AgentMuxNameContext | undefined, kind: DemandParticipationSource['kind']): DemandParticipationSource | undefined => {
    if (!context?.actor.verified || context.actor.kind !== 'agent' || !context.actor.id || context.location.callerSessionId !== context.actor.id || !context.location.hostId) return undefined
    return { kind, agentSessionId: context.actor.id, hostId: context.location.hostId, entryPoint: context.entryPoint }
  }
  const project = async (id: string | null | undefined) => {
    if (!id) return null
    const choices = (await options.projects()).filter(project => project.projectId === id)
    if (choices.length !== 1) throw new AgentMuxError('The exact original Project is unavailable or ambiguous. The Goal and input are retained.', 'UNKNOWN_WORKSPACE')
    return choices[0]!
  }
  const routingDecision = (decision: import('@agentmux/core/control').AgentMuxDemandDecision) => ({
    question: decision.input, decision: decision.selectedProjectId ?? '(unassigned)',
    rationale: decision.candidates.map(candidate => candidate.reason).join('; ') || 'Explicit routing decision', actorId: decision.sourceSessionId,
  })
  const update = async (goal: Demand, patch: Parameters<DemandStore['update']>[1], operationId: string, name: AgentMuxNameContext | undefined, context: AgentMuxRpcCallContext,
    { expectedUpdatedAt, relationAccess, decision }: Pick<import('@agentmux/core/control').AgentMuxControlDemandUpdateRequest, 'expectedUpdatedAt' | 'relationAccess' | 'decision'> = {}) => {
    await assertNewGoalSourceRelations(goal, patch, relationAccess, (access, runtimeId) => goalSourceRpc({ runtime: options.runtime, clients }, access, runtimeId, context), context.signal)
    const originalProject = Object.hasOwn(patch, 'projectId') ? await project(patch.projectId) : undefined
    const participation = patch.description !== undefined || patch.alignment !== undefined ? participant(name, 'requirements') : undefined
    await current(context)
    return await demands.update(goal.id, { ...patch, ...(originalProject === undefined ? {} : { projectName: originalProject?.name ?? null }) },
      { operationId, ...(name ? { context: name } : {}), ...(participation ? { participation } : {}),
        ...(expectedUpdatedAt === undefined ? {} : { expectedUpdatedAt }), ...(decision ? { routingDecision: routingDecision(decision) } : {}) })
  }
  const matchesSupervisor = async (goal: Demand, author: Extract<DemandAlignmentConfirmer, { kind: 'agent' }>) => {
    const supervisor = goal.supervisorSessionId
    return typeof supervisor === 'object' && supervisor !== null
      ? supervisor.execution.runtimeId === author.runtimeId && supervisor.execution.agentSessionId === author.id
      : await isGoalSupervisor(goal, { actor: { kind: 'agent', id: author.id }, hostId: author.hostId, runtimeId: author.runtimeId }, runtime)
  }
  const execute = async (request: AgentMuxControlRequest, name: AgentMuxNameContext | undefined, context: AgentMuxRpcCallContext = {}): Promise<AgentMuxControlResult | undefined> => {
    if (!request.operation.startsWith('demand.')) return undefined
    await current(context)
    const req = request as GoalRequest
    if ('expectedOwner' in req && req.expectedOwner && !isDeepStrictEqual(req.expectedOwner, await planOwner()))
      throw new AgentMuxError('The original Goal belongs to another Runtime or storage namespace. Reconnect to its original owner.',
        'CONTROL_REQUEST_CONFLICT', undefined, { disposition: 'not_applied', confirmedInputBytes: 0 })
    if (req.operation === 'demand.list') return { operation: req.operation, demands: await projectGoals(
      await demands.list(req.activity === 'latest' ? { activity: req.activity } : undefined), false, req.activity) }
    if (req.operation === 'demand.show') {
      if (req.link !== undefined) {
        const target = parseGoalLink(req.link), goal = await get(target.goalId)
        const address = hostGoalAddress(goal, await planOwner())
        if (!goalLinkMatchesAddress(target, goal.id, address))
          throw new AgentMuxError('This link names another Goal owner or has no confirmed original binding. Keep the link and select its original endpoint.', 'CONTROL_REQUEST_CONFLICT')
        if (target.nodeId !== undefined && !goal.plan?.nodes.some(node => node.id === target.nodeId))
          throw new AgentMuxError('The original Goal has no confirmed node for this Ticket. Keep its link and inspect the original plan.', 'TICKET_UNKNOWN')
        return { operation: req.operation, demand: await readGoal(goal), goalContinuations: await progress.listGoals(goal.id) }
      }
      if (req.creationOperationId !== undefined) {
        const goalId = await demands.originalGoalCreationId(req.creationOperationId)
        const goal = goalId === undefined ? null : await demands.get(goalId)
        return { operation: req.operation, demand: goal ? await readGoal(goal) : null, goalContinuations: goal ? await progress.listGoals(goal.id) : [] }
      }
      if (req.dispatchOperationId) {
        const reference = { goalId: req.demandId, operationId: req.dispatchOperationId }, original = await dispatch.original(reference)
        if (!runBoundDemandDispatch(original)) {
          // This cut has only a business request/refusal, not a Core input key.
          return { operation: req.operation, demand: await readGoal(await get(req.demandId)), goalContinuations: await progress.listGoals(req.demandId) }
        }
        if ('target' in original) {
          if (!req.access) throw new AgentMuxError('Choose current access to read this exact original qualified Goal input. The Goal and request remain retained.', 'CONTROL_UNAVAILABLE')
          const port = await runtime.openFiniteInspection({ reference: original.target, access: req.access, originalRunId: original.runId }, context)
          try { await dispatch.reconcileQualified(reference, port, () => current(context)) }
          finally { await port.dispose().catch(error => { console.warn('Closing this exact Goal input reader was unconfirmed.', error) }) }
        } else {
          const loop = original.loopId ? (await progress.listGoals(req.demandId)).find(value => value.loopId === original.loopId) : undefined
          if (loop?.creationOperationId !== original.operationId || !unsubmittedGoalInitial(loop)) {
            await dispatch.reconcile(reference, () => current(context))
            if (loop?.creationOperationId === original.operationId && loop.initialDelivery?.state !== 'confirmed')
              await progress.initialGoalInput(loop, loop.loopId, original.operationId, 'confirm')
          }
        }
      }
      const goal = await demands.get(req.demandId, req.activity === 'latest' ? { activity: req.activity } : undefined)
      if (req.activity === 'latest') return { operation: req.operation, demand: goal ? (await projectGoals([goal], false, req.activity))[0]! : null,
        goalContinuations: goal ? await progress.listGoals(goal.id) : [] }
      return { operation: req.operation, demand: goal ? await readGoal(goal) : null, goalContinuations: await progress.listGoals(req.demandId) }
    }
    if (req.operation === 'demand.create') {
      const selected = await project(req.projectId)
      if (!req.decision || req.decision.risk === 'unknown' || req.decision.confirmation === 'pending') throw new AgentMuxError('The original Goal write requires its explicit confirmation and resolved routing.', 'CONTROL_REQUEST_CONFLICT')
      await mkdir(demands.root, { recursive: true })
      const goalOwner = await planOwner()
      const goalId = await demands.originalGoalCreationId(req.requestId) ?? deriveBoundGoalId(goalOwner.runtimeId, goalOwner.namespace, req.requestId)
      const raw = await readOriginalMoteConfiguration(options.configurationPath), preferences = record(raw) && record(raw.goals) ? raw.goals : {}
      const participation = participant(name, 'create')
      await current(context)
      await assertNewGoalSourceRelations(await demands.get(goalId) ?? undefined, req, req.relationAccess, (access, runtimeId) => goalSourceRpc({ runtime: options.runtime, clients }, access, runtimeId, context), context.signal)
      const priorGoal = await demands.get(goalId)
      const birth = priorGoal?.creationOrigin ?? { ...optionalInputEpoch(await options.runtime().client.readAgentInputEpoch()), inputRuntimeId: options.runtime().ownerIdentity().runtimeId }
      const discussionOperationId = await goalPmoOperation({ goalId, creationOperationId: req.requestId }, 'create')
      await current(context)
      const saved = await demands.create({ title: req.title, description: req.description ?? '', projectId: req.projectId ?? null, projectName: selected?.name ?? null,
        ...(req.priority ? { priority: req.priority } : {}), ...(req.status ? { status: req.status } : {}), ...(req.assigneeSessionIds ? { assigneeSessionIds: req.assigneeSessionIds } : {}),
        ...(req.supervisorSessionId === undefined ? {} : { supervisorSessionId: req.supervisorSessionId }), ...(req.sessionIds ? { sessionIds: req.sessionIds } : {}), ...(req.tags ? { tags: req.tags } : {}), ...(req.plannedStartAt === undefined ? {} : { plannedStartAt: req.plannedStartAt }), ...(req.targetAt === undefined ? {} : { targetAt: req.targetAt }), ...(req.parentDemandId === undefined ? {} : { parentDemandId: req.parentDemandId }), ...(req.phaseIndex === undefined ? {} : { phaseIndex: req.phaseIndex }),  ...(req.contentRefs ? { contentRefs: req.contentRefs } : {}) },
        { goalOwner, operationId: req.requestId, discussionOperationId, routingDecision: routingDecision(req.decision),
          ...(name ? { context: name } : {}), ...(participation ? { participation } : {}), creationOrigin: { ...optionalInputEpoch(birth.inputEpoch), ...(birth.inputRuntimeId === undefined ? {} : { inputRuntimeId: birth.inputRuntimeId }), requesterAsSupervisor: resolveGoalsPreferences(preferences as GoalsPreferences).requesterAsSupervisor } })
      return { operation: req.operation, demand: await projectGoal(await get(saved.demand.id)), receipt: { demandId: saved.demand.id, createdAt: saved.demand.createdAt } }
    }
    if (req.operation === 'demand.activity.inspect') {
      const original = await demands.inspectActivity(req.demandId, req.requestId)
      return { operation: req.operation, demandId: original.demandId, requestId: original.operationId, activity: original.activity, diskDurability: original.diskDurability }
    }
    if (req.operation === 'demand.activity.collection') return { operation: req.operation, ...await demands.readActivityCollection(req.demandIds) }
    if (req.operation === 'demand.activity.read') return { operation: req.operation, ...await demands.readActivities(req.demandId) }
    if (req.operation === 'demand.discuss') {
      const discussed = await discussions.execute(req, context, name?.actor.verified && name.actor.id && ['agent', 'user', 'device'].includes(name.actor.kind)
        ? { actor: { kind: name.actor.kind as 'agent' | 'user' | 'device', id: name.actor.id }, ...(name.location.hostId ? { hostId: name.location.hostId } : {}), ...(name.location.callerRunId ? { runId: name.location.callerRunId } : {}) } : undefined)
      return req.mode === 'closeout' ? { ...discussed, demand: await projectGoal(await get(req.demandId)) } : discussed
    }
    if (req.operation === 'demand.patrol-all') return await discussions.patrol(req, context)
    const goal = await get(req.demandId)
    if (req.operation === 'demand.decision-log') return { operation: req.operation, demandId: goal.id, decisions: goal.decisions }
    if (req.operation === 'demand.update') {
      const { activityLog, ...patch } = req.patch
      if (activityLog && goal.activities.some((activity, index) => activityLog[index] !== `${activity.kind}: ${activity.message}`)) throw new AgentMuxError('Goal activity is append-only. Original records remain available.', 'CONTROL_REQUEST_CONFLICT')
      // Board appends have independent operation IDs and authorization. Routing follows the last confirmed append.
      const messages = activityLog?.slice(goal.activities.length)
      const { decision, ...edit } = req
      let { demand: saved } = await update(goal, patch, req.requestId, name, context, messages?.length ? edit : req)
      for (const [index, message] of messages?.entries() ?? []) {
        await current(context)
        saved = (await demands.addActivity(goal.id, { kind: 'board', message, actorId: name?.actor.id ?? null, operationId: req.requestId + ':activity:' + index })).demand
      }
      if (messages?.length && decision) {
        await current(context)
        saved = (await demands.addDecision(goal.id, { id: routingDecisionId(req.requestId), ...routingDecision(decision) })).demand
      }
      return { operation: req.operation, demand: await projectGoal(saved), receipt: { demandId: goal.id, updatedAt: saved.updatedAt } }
    }
    if (req.operation === 'demand.decision') {
      const action = req.action
      const decisionId = action.kind === 'ask' ? req.requestId : action.decisionId
      let author: DemandAlignmentConfirmer
      if (action.kind === 'answer') {
        const actor = context.principal
        if (context.caller || !actor || actor.kind !== 'user' && actor.kind !== 'device' || !actor.id.trim())
          throw new AgentMuxError('Only an authenticated person or device can answer this Goal question.', 'CONTROL_PERMISSION_DENIED')
        author = { kind: actor.kind, id: actor.id }
      } else {
        const actor = name?.actor, hostId = name?.location.hostId, runtimeId = name?.location.callerRuntimeId
        if (!context.caller || !actor?.verified || actor.kind !== 'agent' || !actor.id || context.caller.agentSessionId !== actor.id || !hostId || !runtimeId)
          throw new AgentMuxError('Use the authenticated Supervisor to ask or withdraw a Goal question.', 'CONTROL_PERMISSION_DENIED')
        author = { kind: 'agent', id: actor.id, hostId, runtimeId }
        // The store checks the original action and author before replay. A handover cannot revoke that receipt.
        const replay = goal.decisionRequests?.some(item => item.id === decisionId &&
          item.askedBy.agentSessionId === actor.id && item.askedBy.hostId === hostId && item.askedBy.runtimeId === runtimeId &&
          (action.kind === 'ask' || item.resolution?.kind === 'withdraw' && item.resolution.operationId === req.requestId))
        if (!replay && !await matchesSupervisor(goal, author))
          throw new AgentMuxError('Only the current Supervisor can ask or withdraw a Goal question.', 'CONTROL_PERMISSION_DENIED')
      }
      await current(context)
      const saved = await demands.decideGoal(goal.id, req.requestId, action, author, goal.updatedAt)
      return { operation: req.operation, demand: await projectGoal(saved.demand), receipt: { demandId: goal.id, requestId: req.requestId, decisionId } }
    }
    if (req.operation === 'demand.confirm') {
      let author: DemandAlignmentConfirmer
      let expectedUpdatedAt: number | undefined
      if (context.caller) {
        const actor = name?.actor
        const hostId = name?.location.hostId, runtimeId = name?.location.callerRuntimeId
        if (!actor?.verified || actor.kind !== 'agent' || !actor.id || !hostId || !runtimeId || req.continueWith)
          throw new AgentMuxError('Use the authenticated Supervisor to confirm a proposal without a continuation notification.', 'CONTROL_PERMISSION_DENIED')
        author = { kind: 'agent', id: actor.id, hostId, runtimeId }
        if (!await matchesSupervisor(goal, author)) throw new AgentMuxError('Only the current authenticated Supervisor can confirm this Goal as an Agent.', 'CONTROL_PERMISSION_DENIED')
        expectedUpdatedAt = goal.updatedAt
      } else {
        const actor = context.principal
        if (!actor || actor.kind !== 'user' && actor.kind !== 'device')
          throw new AgentMuxError('Goal confirmation requires an authenticated confirmer.', 'CONTROL_PERMISSION_DENIED')
        author = { kind: actor.kind, id: actor.id }
      }
      const continuation = req.continueWith && author.kind !== 'agent' ? { operationId: req.requestId, recipient: req.continueWith,
        goalUrl: formatAmuxObjectLink({ kind: 'goal', goalId: goal.id, ...await planOwner() }), requestedBy: author } : undefined
      await current(context)
      const saved = await demands.confirmAlignment(goal.id, req.expectedRevision, continuation,
        { operationId: req.requestId, author, ...(expectedUpdatedAt === undefined ? {} : { expectedUpdatedAt }) })
      return { operation: req.operation, demand: await projectGoal(saved.demand), receipt: { demandId: goal.id, confirmedRevision: saved.demand.alignment!.revision, confirmedAt: saved.demand.alignment!.confirmedAt! } }
    }
    if (req.operation === 'demand.close') {
      const actor = context.principal
      if (context.caller || !actor || (actor.kind !== 'user' && actor.kind !== 'device') || !actor.id.trim())
        throw new AgentMuxError('Goal closure requires an authenticated person or device.', 'CONTROL_PERMISSION_DENIED')
      await current(context)
      const saved = await demands.closeGoal(goal.id, { operationId: req.requestId, expectedBasis: req.expectedBasis,
        reason: req.reason, ...(req.activityId ? { activityId: req.activityId } : {}) }, { kind: actor.kind, id: actor.id })
      return { operation: req.operation, demand: await projectGoal(saved.demand), receipt: { demandId: goal.id, closure: saved.closure } }
    }
    if (req.operation === 'demand.accept') {
      const actor = context.principal
      let by: import('@agentmux/demand/goals').GoalFinishRequest['by']
      if (req.handoffOperationId) {
        const original = goal.discussionInputs?.find(item => item.operationId === req.handoffOperationId)
        const hostId = name?.location.hostId, runtimeId = name?.location.callerRuntimeId
        if (!context.caller || !original?.closeout || !name?.actor.verified || name.actor.kind !== 'agent' || !name.actor.id || !hostId || !runtimeId ||
            !req.finish || req.acceptGaps || req.unknownResults)
          throw new AgentMuxError('Delegated finish requires the authenticated Agent of the original Goal handoff.', 'CONTROL_PERMISSION_DENIED')
        by = { kind: 'agent', id: name.actor.id, hostId, runtimeId, handoffOperationId: original.operationId, authorizedBy: original.closeout.authorizedBy }
      } else {
        if (context.caller || !actor || actor.kind !== 'user' && actor.kind !== 'device' || !actor.id.trim())
          throw new AgentMuxError('Goal result acceptance requires an authenticated person, device or the exact closeout handoff.', 'CONTROL_PERMISSION_DENIED')
        by = { kind: actor.kind, id: actor.id }
      }
      await current(context)
      const saved = await demands.acceptGrounding(goal.id, req.expectedAlignmentRevision, req.expectedSubmissionId, req.acceptGaps,
        req.finish ? { operationId: req.requestId, expectedWorkRound: req.expectedWorkRound!, by } : undefined,
        req.unknownResults && by.kind !== 'agent' ? { by, checks: req.unknownResults } : undefined)
      const closure = req.finish ? saved.demand.closures!.find(item => item.operationId === req.requestId)! : undefined
      const accepted = closure?.result ?? saved.demand.grounding!
      return { operation: req.operation, demand: await projectGoal(saved.demand), receipt: { demandId: goal.id, alignmentRevision: accepted.alignmentRevision,
        submissionId: accepted.submissionId, acceptedAt: accepted.acceptedAt!, acceptedWithGaps: 'acceptedWithGaps' in accepted ? accepted.acceptedWithGaps : accepted.checks.some(check => check.outcome === 'gap'),
        ...(closure ? { closure } : {}) } }
    }
    if (req.operation === 'demand.delete') {
      await demands.delete(goal.id)
      return { operation: req.operation, demand: await projectGoal(goal), receipt: { demandId: goal.id, deletedAt: Date.now() } }
    }
    if (req.operation === 'demand.activity.append') {
      if (!name?.actor.verified) throw new AgentMuxError('The original Goal activity author is unconfirmed. Manual Agent input remains available.', 'CONTROL_PERMISSION_DENIED')
      const participation = req.kind === 'requirements' ? participant(name, 'requirements') : undefined
      const saved = await demands.addActivity(goal.id, { kind: req.kind, message: req.message, actorId: name.actor.id, operationId: req.requestId }, participation ? { participation } : {})
      const activity = saved.demand.activities.find(value => value.operationId === req.requestId)
      if (!activity) throw new AgentMuxError('The original Goal activity receipt is unconfirmed. Inspect this exact operation.', 'CONTROL_UNAVAILABLE')
      return { operation: req.operation, demand: await projectGoal(saved.demand), activity, receipt: { demandId: goal.id, requestId: req.requestId, activityId: activity.id, diskDurability: 'confirmed', replayed: saved.replayed === true } }
    }
    if (req.operation === 'demand.continuation-action') return { operation: req.operation, demandId: goal.id,
      continuation: await progress.goalAction(goal.id, req.loopId, req.action, req.expectedRevision, req.requestId, context, req.definition), diskDurability: 'confirmed' }
    if (req.operation === 'demand.link-session') {
      await runtime.resolveGoalAgent(req.sessionId); await current(context)
      const saved = await update(goal, { sessionIds: [...new Set([...goal.sessionIds, req.sessionId])] }, req.requestId, name, context)
      return { operation: req.operation, demand: await projectGoal(saved.demand), receipt: { demandId: goal.id, sessionId: req.sessionId } }
    }
    if (req.operation === 'demand.link-project') {
      const saved = await update(goal, { projectId: req.projectId }, req.requestId, name, context)
      return { operation: req.operation, demand: await projectGoal(saved.demand), receipt: { demandId: goal.id, projectId: req.projectId } }
    }
    if (req.operation === 'demand.assign' || req.operation === 'demand.handoff') {
      const saved = await update(goal, { ...(req.assigneeSessionIds ? { assigneeSessionIds: req.assigneeSessionIds } : req.operation === 'demand.handoff' && req.sessionId ? { assigneeSessionIds: [req.sessionId] } : {}),
        ...(req.supervisorSessionId === undefined ? {} : { supervisorSessionId: req.supervisorSessionId }), ...(req.operation === 'demand.assign' && req.projectId !== undefined ? { projectId: req.projectId } : {}) }, req.requestId, name, context, { ...req, expectedUpdatedAt: req.expectedUpdatedAt ?? goal.updatedAt })
      if (req.operation === 'demand.assign') {
        if (req.start) await startGoal(saved.demand, req.sessionId, req.requestId, context, undefined, undefined, req.inputEpoch)
        return { operation: req.operation, demand: await projectGoal((await get(goal.id))), receipt: { demandId: goal.id, assignedAt: saved.demand.updatedAt, startRequested: req.start } }
      }
      return { operation: req.operation, demand: await projectGoal(saved.demand), receipt: { demandId: goal.id, handedOffAt: saved.demand.updatedAt, sessionId: req.sessionId ?? null } }
    }
    if (req.operation === 'demand.start') return req.agentReference
      ? await startQualifiedGoal(goal, req, context, name)
      : await startGoal(goal, req.sessionId, req.requestId, context, req.continuation, req.expectedUpdatedAt, req.inputEpoch)
    return undefined
  }
  const startGoal = async (goal: Demand, sessionId: string | undefined, operationId: string, context: AgentMuxRpcCallContext,
    continuation?: AgentMuxControlDemandStartRequest['continuation'], expectedUpdatedAt?: number, inputEpoch?: string,
    scheduledWait?: ContinuousProgressLoop): Promise<Extract<AgentMuxControlResult, { operation: 'demand.start' }>> => progress.withGoalStart(operationId, async () => {
    const original = await demands.inspectDispatch(goal.id, operationId)
    if (original && 'target' in original) throw new AgentMuxError('The original qualified Start needs its frozen Source reference and current access, not a legacy Session alias.', 'CONTROL_REQUEST_CONFLICT')
    if (original && (sessionId !== undefined && original.agentSessionId !== sessionId || Boolean(continuation) !== (original.execution === 'continue'))) throw new AgentMuxError('The original Goal Start target or execution changed. Inspect that operation without replaying it.', 'CONTROL_REQUEST_CONFLICT')
    const selected = original?.agentSessionId ?? sessionId ?? (goal.assigneeSessionIds.length === 1 ? goal.assigneeSessionIds[0] : undefined)
    if (selected !== undefined && typeof selected !== 'string') throw new AgentMuxError('This Source-qualified Start requires its current finite Goal execution access. The original relation and Agent remain retained.', 'CONTROL_UNAVAILABLE')
    if (!selected || !original && !goal.assigneeSessionIds.includes(selected)) throw new AgentMuxError('Choose the exact responsible Agent before starting this Goal. Creation or assignment alone does not start it.', 'INVALID_CONTROL_REQUEST')
    const creationRequestDigest = continuation && continuousProgressRequestDigest(continuation)
    if (continuation) {
      let saved = (await progress.listGoals(goal.id)).find(loop => loop.creationOperationId === operationId)
      const initial = saved?.initialDelivery
      if ((saved || original && original.stage !== 'confirmed') && (!saved || !initial || initial.operationId !== operationId || saved.agentSessionId !== selected ||
          !scheduledWait && (saved.creationRequestDigest ? saved.creationRequestDigest !== creationRequestDigest
            : saved.intervalMs !== continuation.intervalMs || continuation.instruction !== undefined) ||
          saved.taskSource?.kind !== 'goal' || saved.taskSource.alignmentRevision !== continuation.alignmentRevision ||
          original && (original.loopId !== saved.loopId || original.hostId !== saved.hostId || original.runId !== initial.condition.expectedRun.runId ||
            original.alignmentRevision !== continuation.alignmentRevision || original.inputEpoch !== saved.inputEpoch || original.prompt !== initial.prompt)))
        throw new AgentMuxError('The original Goal Start target, evidence or continuation changed. Its input is retained for inspection.', 'CONTROL_REQUEST_CONFLICT')
      if (scheduledWait) {
        if (!original || !waitingGoalInitial(saved) || !isDeepStrictEqual(saved, scheduledWait))
          throw new AgentMuxError('The original Goal wait changed before scheduled delivery. Its current pause and input are retained.', 'CONTROL_REQUEST_CONFLICT')
        await current(context)
      } else if (saved && initial) {
        await runtime.authorizeFutureIntent(saved, context)
        if (initial.state === 'unknown' && original?.stage !== 'confirmed') {
          if (!original || await runtime.inspectContinuousProgressInitial(saved) !== 'confirmed')
            throw new AgentMuxError('The original Goal input transaction cannot be confirmed. Inspect the saved operation and original outbox.', 'AGENT_PROMPT_INPUT_UNCONFIRMED')
          await dispatch.reconcile({ goalId: goal.id, operationId }, () => current(context))
        }
        if (initial.state === 'unknown' || original?.stage === 'confirmed' && initial.state !== 'confirmed')
          saved = await progress.initialGoalInput(saved, saved.loopId, operationId, 'confirm')
        if (saved.pause?.reason === 'source-changed' && initial.state === 'prepared')
          throw new AgentMuxError(saved.lastDecision ?? 'The original Goal source changed. Inspect its saved request.', 'CONTROL_REQUEST_CONFLICT')
        return { operation: 'demand.start', demand: await projectGoal(await get(goal.id)), continuation: saved,
          receipt: { demandId: goal.id, startedAt: original?.preparedAt ?? initial.startedAt, sessionId: selected } }
      }
    }
    if (original?.stage === 'confirmed') {
      return { operation: 'demand.start', demand: await projectGoal(await get(goal.id)), receipt: { demandId: goal.id, startedAt: original.preparedAt, sessionId: selected } }
    }
    if (!original && continuation && expectedUpdatedAt !== undefined && expectedUpdatedAt !== goal.updatedAt)
      throw new AgentMuxError('The Goal changed before this new Start was prepared. Read the current Goal and explicitly start that version.', 'CONTROL_REQUEST_CONFLICT', undefined, { disposition: 'not_applied', confirmedInputBytes: 0 })
    const resolved = original ? { hostId: original.hostId, status: await runtime.observeGoalAgent(original.hostId, selected) } : await runtime.resolveGoalAgent(selected)
    const session = resolved.status.session
    await runtime.authorizeFutureIntent({ hostId: resolved.hostId, agentSessionId: selected, providerId: session.providerId, workspacePath: session.workspacePath }, context)
    if (original && original.runId !== session.run.runId) throw new AgentMuxError('The original Goal Start belongs to another Run. Its unknown input is retained without resending.', 'CONTROL_REQUEST_CONFLICT')
    let loop = scheduledWait
    if (continuation && !loop) {
      const raw = await readOriginalMoteConfiguration(options.configurationPath).catch(error => {
        if (error?.code === 'ENOENT') return null
        throw error
      })
      const configured = record(raw) && record(raw.goals) ? raw.goals.loop : undefined
      if (configured !== undefined && !isGoalLoopDefaults(configured)) throw new AgentMuxError('The saved Goal Loop defaults are invalid. Correct the Host settings before starting this Loop.', 'INVALID_CONTROL_REQUEST')
      const defaults = configured ?? DEFAULT_GOAL_LOOP
      loop = await progress.prepareGoal({ goalId: goal.id, agentSessionId: selected, hostId: resolved.hostId, providerId: session.providerId, workspacePath: session.workspacePath,
        intervalMs: continuation.intervalMs ?? defaults.intervalMs, goalInstruction: continuation.instruction ?? defaults.instruction,
        creationRequestDigest: creationRequestDigest!, alignmentRevision: continuation.alignmentRevision, ...optionalInputEpoch(inputEpoch), operationId,
        prompt: goal.description.trim() || goal.title }, context)
    }
    if (loop?.status === 'stopped') throw new AgentMuxError('The original Goal start was stopped. Inspect its retained operation and current Goal before a new start.', 'CONTROL_REQUEST_CONFLICT')
    const prompt = original?.prompt ?? loop?.initialDelivery?.prompt ?? (goal.description.trim() || goal.title)
    await current(context)
    const birthCut = original ?? optionalInputEpoch(inputEpoch)
    const prepared = await demands.prepareDispatch(goal.id, { operationId, ...optionalInputEpoch(birthCut.inputEpoch), agentSessionId: selected, hostId: resolved.hostId, runId: session.run.runId,
      execution: loop ? 'continue' : 'finite', prompt, ...(loop ? { loopId: loop.loopId, alignmentRevision: continuation!.alignmentRevision } : {}) }, original ? undefined : expectedUpdatedAt ?? goal.updatedAt).catch(async error => {
        const cause = isDemandStoreError(error) && record(error.cause) ? error.cause : undefined
        if (!original && cause?.kind === 'goal-start-version-conflict' && cause.goalId === goal.id && cause.operationId === operationId &&
            Number.isSafeInteger(cause.currentUpdatedAt) && Number(cause.currentUpdatedAt) >= 0) {
          if (loop) await progress.rejectGoalPreparation(loop.loopId, operationId, error.message)
          throw new AgentMuxError(error.message, 'CONTROL_REQUEST_CONFLICT', undefined, { disposition: 'not_applied', confirmedInputBytes: 0 })
        }
        throw error
      })
    const savedStart = preparedStart(prepared, operationId)
    const predecessor = loop?.initialDelivery?.condition ?? agentPromptCondition(session)
    const condition = { expectedRun: predecessor.expectedRun, afterSubmissionId: predecessor.afterSubmissionId, ...optionalInputEpoch(savedStart.inputEpoch) }
    const control = { kind: 'agent' as const, hostId: resolved.hostId, agentSessionId: selected, run: session.run }
    const note = goalRoleInputNote(undefined, { role: loop ? 'manager' : 'executor', goalId: goal.id, agentSessionId: selected, runId: session.run.runId,
      source: { kind: loop ? 'goal-native-continuation' : 'goal-start', operationId } }, await runtime.inspectGoalStart(savedStart))
    const submitted = await dispatch.submit({ goalId: goal.id, operationId, ...optionalInputEpoch(savedStart.inputEpoch) }, control, operationId, prompt, async () => {
      await current(context)
      if (loop) return await progress.submitGoalInitial(control, goal.id, loop.loopId, operationId, prompt, condition,
        async (isCurrent, signal) => { await runtime.submitPrompt(control, prompt, operationId, condition, { isCurrent, signal }, undefined, false, note, undefined, undefined, context) })
      await runtime.submitPrompt(control, prompt, operationId, condition, undefined, undefined, false, note, undefined, undefined, context)
    }, loop ? { goalId: goal.id, loopId: loop.loopId } : undefined)
    if (loop && submitted === 'waiting') return { operation: 'demand.start', demand: await projectGoal(await get(goal.id)),
      continuation: progress.inspectLoop(loop.loopId) ?? loop,
      receipt: { demandId: goal.id, startedAt: savedStart.preparedAt, sessionId: selected } }
    const latest = await get(goal.id)
    const checkingResults = latest.status === 'in_review' && loop?.initialDelivery?.goalResultCheck !== undefined
    if (!checkingResults && latest.status === goal.status && latest.status !== 'in_progress' && latest.status !== 'blocked' && latest.status !== 'done' && latest.status !== 'cancelled')
      await demands.update(goal.id, { status: 'in_progress' }, { expectedUpdatedAt: latest.updatedAt })
    const confirmed = loop ? await progress.initialGoalInput(loop, loop.loopId, operationId, 'confirm') : undefined
    return { operation: 'demand.start', demand: await projectGoal(await get(goal.id)), ...(confirmed ? { continuation: confirmed } : {}), receipt: { demandId: goal.id, startedAt: savedStart.preparedAt, sessionId: selected } }
  })
  const startQualifiedGoal = async (goal: Demand, request: Extract<Extract<AgentMuxControlRequest, { operation: 'demand.start' }>, { agentReference: DemandSpaceMemberReference }>,
    context: AgentMuxRpcCallContext, name: AgentMuxNameContext | undefined): Promise<Extract<AgentMuxControlResult, { operation: 'demand.start' }>> => {
    const reference = { goalId: goal.id, operationId: request.requestId }
    let original: Awaited<ReturnType<typeof demands.inspectDispatch>>, fresh = false
    if (request.resumeOriginal) {
      original = await demands.inspectDispatch(goal.id, request.requestId)
      if (!original) throw new AgentMuxError('This original Goal Start has no saved intent yet. No replacement operation or input was created.', 'CONTROL_REQUEST_CONFLICT')
    } else {
      const actor = name?.actor
      if (!actor?.verified || !actor.id?.trim() || actor.id.includes('\0') ||
          (actor.kind === 'agent' ? !context.caller : actor.kind !== 'user' && actor.kind !== 'device'))
        throw new AgentMuxError('Saving a Goal Start request requires its original authenticated business author. The Agent and private request remain retained.', 'CONTROL_PERMISSION_DENIED')
      await current(context)
      const requestedBy = actor.kind === 'user' || actor.kind === 'device' ? { kind: actor.kind, id: actor.id } : undefined
      const receipt = await demands.requestDispatch(goal.id, {
        ...optionalInputEpoch(request.inputEpoch), operationId: request.requestId, target: request.agentReference
      }, request.expectedUpdatedAt, requestedBy)
      original = receipt.demand.dispatches?.find(item => item.operationId === request.requestId) ?? null
      fresh = receipt.replayed !== true
    }
    if (!original || !('target' in original) || demandAgentReferenceKey(original.target) !== demandAgentReferenceKey(request.agentReference))
      throw new AgentMuxError('The original Goal Start names another source or execution member. Its frozen operation was retained.', 'CONTROL_REQUEST_CONFLICT')
    if (original.stage === 'rejected') throw new AgentMuxError(original.rejection.kind === 'goal-start-version-conflict'
      ? 'The Goal changed before this task was accepted. Check the original rejection, then explicitly prepare a new task from the current version.'
      : 'This task did not name a current responsible Agent. Check the original rejection, review assignees and explicitly prepare a new task.',
      original.rejection.kind === 'goal-start-version-conflict' ? 'CONTROL_REQUEST_CONFLICT' : 'INVALID_CONTROL_REQUEST')
    if (original.stage === 'requested' && !fresh && !request.resumeOriginal)
      throw new AgentMuxError('This original task is saved before input preparation. Check it and explicitly continue the same operation using current access.', 'CONTROL_REQUEST_CONFLICT')
    if (original.stage === 'confirmed') return { operation: 'demand.start', demand: await projectGoal(await get(goal.id)), receipt: {
      demandId: goal.id, startedAt: original.preparedAt, agentReference: original.target, run: { runId: original.runId } } }
    const port = await runtime.openFinite({ reference: original.target, access: request.access,
      ...(runBoundDemandDispatch(original) ? { originalRunId: original.runId } : {}) }, context)
    try {
      const runId = runBoundDemandDispatch(original) ? original.runId : (await port.readCurrent()).runId
      const prompt = original.prompt
      const agentMuxNote = runBoundDemandDispatch(original) ? original.agentMuxNote : goalRoleInputNote('Source member: ' + JSON.stringify(original.target), {
        role: 'executor', goalId: goal.id, agentSessionId: original.target.execution.agentSessionId, runId,
        source: { kind: 'goal-start', operationId: request.requestId } }, null)
      await current(context)
      const prepared = await demands.prepareDispatch(goal.id, { operationId: request.requestId, target: original.target, runId, ...optionalInputEpoch(original.inputEpoch),
        execution: 'finite', prompt, ...(agentMuxNote === undefined ? {} : { agentMuxNote }) })
      const savedStart = preparedStart(prepared, request.requestId)
      await dispatch.submitQualified(reference, port, request.resumeOriginal === true, () => current(context))
      const latest = await get(goal.id)
      if (latest.status === goal.status && latest.status !== 'done' && latest.status !== 'cancelled')
        await demands.update(goal.id, { status: 'in_progress' }, { expectedUpdatedAt: latest.updatedAt })
      return { operation: 'demand.start', demand: await projectGoal(await get(goal.id)), receipt: { demandId: goal.id,
        startedAt: savedStart.preparedAt, agentReference: original.target, run: { runId } } }
    } finally { await port.dispose().catch(error => { console.warn('Closing this exact Goal input reader was unconfirmed.', error) }) }
  }
  return { execute, approval: approvals.respond, inputEpoch: (input: import('@agentmux/core').GoalInputEpochInput, context: AgentMuxRpcCallContext) => readGoalInputEpoch({ runtime: options.runtime, clients }, input, context), goalChanges: { subscribe: async (listener: (change: import('@agentmux/core').GoalChanges) => void | Promise<void>, _end: (error?: Error) => void | Promise<void>, signal: AbortSignal) => {
      signal.throwIfAborted(); changeReaders.add(listener)
      try { const initial = { goalIds: (await demands.list()).map(goal => goal.id) }; signal.throwIfAborted(); return { initial, dispose: () => { changeReaders.delete(listener) } } }
      catch (error) { changeReaders.delete(listener); throw error }
    } }, progress: { call: progress.callProgress.bind(progress) }, schedules: progress, goalDelegations: delegations, automaticInput, participation, contextForSpatialOpen: discussions.contextForSpatialOpen, nameHistory: (query: import('@agentmux/core').AgentMuxNameHistoryQuery) => {
      if (!options.spatial) throw new AgentMuxError('The original name history owner is unavailable. Original Goal names are retained.', 'CONTROL_UNAVAILABLE')
      return hostNameHistory(options.spatial, demands, query)
    }, demands, runtime, start,
    list: async () => projectGoals(await demands.list()),
    async dispose() { releaseStoreChanges(); releaseLoopChanges(); loopSummaries.clear(); changeReaders.clear(); attention.dispose(); starts.dispose(); responsibility.dispose(); patrol.dispose(); workflowReview.dispose(); releaseAutomationGoal(); if (!automation) await progress.stop() } }
}
