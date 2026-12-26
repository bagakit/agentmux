import { assertAgentInputEpoch, optionalInputEpoch } from '@agentmux/core/prompt-condition'
import { isDeepStrictEqual } from 'node:util'
import type { AgentMuxHostExecutorInventory } from '@agentmux/core/executor-contract'
import { parseAgentOpenLaunchFields } from '@agentmux/core/agent-open-contract'
import { AgentMuxError, selectSpatialCatalog, spatialCatalog, sourceExecutionBindingId, type AgentMuxHeadlessRuntime, type AgentMuxRpcCallContext,
  type AgentMuxSpatialState, type AgentMuxSpatialStateStore } from '@agentmux/core'
import { spatialAgentOpenDigest, spatialAgentOpenRecord, spatialAgentFact,
  type AgentMuxSpatialAgentOpenRecord, type AgentMuxSpatialAgentOpenRequest } from '@agentmux/core/spatial-state'
import type { AgentMuxSpaceMutationReport } from '@agentmux/core/control'

export type AgentOpenObservation = { request?: AgentMuxSpatialAgentOpenRequest } & (
  | { mode: 'inspect' | 'replay'; graph: AgentMuxSpatialState['graph'] }
  | { mode: 'admitted' }
  | { mode: 'uncertain'; issue: unknown }
)

type NewAgentRequest = Omit<AgentMuxSpatialAgentOpenRequest, 'content'> & {
  content: Extract<AgentMuxSpatialAgentOpenRequest['content'], { kind: 'new-agent' }>
}
/** Resolve only the first admission. An existing intent owns its frozen revision. */
export function selectedSpatialExecutor(inventory: AgentMuxHostExecutorInventory, runtimeId: string | undefined, executorId: string, revision?: string) {
  if (!runtimeId || inventory.runtimeId !== runtimeId) throw new AgentMuxError('The chosen Executor belongs to another original Runtime.', 'RUNTIME_OWNER_MISMATCH')
  const matches = inventory.executors.filter(item => item.executorId === executorId)
  if (matches.length !== 1) throw new AgentMuxError('Choose an Executor configured on the original execution Host.', 'UNKNOWN_EXECUTOR')
  const selected = matches[0]!
  if (revision !== undefined && selected.configRevision !== revision) throw new AgentMuxError(
    'The selected Executor configuration changed on the Agent device. Refresh the configurations and confirm your selection before starting a new task.', 'EXECUTOR_REVISION_CONFLICT')
  return selected
}

/** Explicit source-owned placement with another Core's original execution owner.
 * No Desktop, copied executor configuration, or alternate creation journal. */
export async function openSpatialAgentTarget(options: {
  spatial: AgentMuxSpatialStateStore
  runtime(): AgentMuxHeadlessRuntime
  reconcile(record: AgentMuxSpatialAgentOpenRecord, context: AgentMuxRpcCallContext, observation: AgentOpenObservation): Promise<AgentMuxSpaceMutationReport>
  descriptor(record: Pick<AgentMuxSpatialAgentOpenRecord, 'agentSessionId' | 'execution' | 'placement'>, phase: 'launching' | 'attached'): import('@agentmux/core/spatial-state').SpatialJson
  admitAgentOpen?: AgentMuxSpatialStateStore['admitAgentOpen']
  agentMuxContext?(request: AgentMuxSpatialAgentOpenRequest): Promise<string | undefined>
}, request: NewAgentRequest, state: AgentMuxSpatialState, context: AgentMuxRpcCallContext) {
  // Same owner boundary as public agent.execution.create: a managed Agent cannot
  // mint the host-user resource grant by choosing a different spatial entry.
  if (context.caller || !context.principal || !['user', 'device'].includes(context.principal.kind) || request.caller) throw new AgentMuxError(
    'Split execution requires its original transport-approved person or device. Existing Agents and the chosen project are retained.', 'CONTROL_PERMISSION_DENIED')
  const target = request.content.agentTarget!
  const previous = spatialAgentOpenRecord(state.graph, request.requestId)
  if (previous && previous.digest !== spatialAgentOpenDigest(request)) throw new AgentMuxError('This operation belongs to another original spatial creation intent.', 'SPACE_REQUEST_CONFLICT')
  if (previous) {
    const observed = await options.reconcile(previous, context, { mode: 'replay', graph: state.graph, request })
    // Only a frozen Coordinator or Takeover invocation may continue. A local
    // placement alone must never be replayed from current launch context.
    if (observed.outcome === 'opened' || observed.outcome === 'retired' ||
        previous.execution.hostId === 'local' && !previous.executionBinding && !previous.takeover) return { operation: 'agent.open' as const, ...observed }
  }
  context.signal?.throwIfAborted(); await context.assertCurrent?.()
  const { spaceId, zoneId, tabId, regionId } = request.destination
  const catalog = selectSpatialCatalog(spatialCatalog(state.graph), { ...(spaceId ? { spaceId } : {}), ...(zoneId ? { zoneId } : {}), ...(tabId ? { tabId } : {}), ...(regionId ? { regionId } : {}) })
  if (catalog.zones.length !== 1) throw new AgentMuxError('Choose the exact original project Zone.', 'SPACE_ZONE_REQUIRED')
  const zone = catalog.zones[0]!
  if (zone.hostId !== 'local' || !zone.directoryPath) throw new AgentMuxError('This source has no confirmed local project resource for the chosen split execution. Keep the project and original request.', 'SPACE_RESOURCE_UNKNOWN')
  if (previous && (!previous.placement || !previous.execution.runtimeId || !previous.execution.executorRevision)) throw new AgentMuxError(
    'The original source admission has no confirmed frozen target. Keep its original operation; current settings cannot replace it.', 'SPATIAL_CREATION_UNCONFIRMED')
  const adoptedRoute = previous ? previous.execution.adoptedRoute : target.adoptedRoute
  const runtime = options.runtime(), host = await runtime.executionHost(previous?.execution.hostId ?? target.hostId, adoptedRoute, { context,
    call: { method: 'agent.open', params: { operationId: request.requestId, content: request.content, destination: request.destination, focus: request.focus } } })
  let response: AgentMuxSpaceMutationReport & { operation: 'agent.open' } | undefined
  try {
    const expectedRuntime = previous?.execution.runtimeId ?? target.runtimeId
    if (host.runtimeId !== expectedRuntime) throw new AgentMuxError('The selected Agent route answers for another original Runtime. No Agent or project was substituted.', 'RUNTIME_OWNER_MISMATCH')
    const local = runtime.ownerIdentity(), sameRuntime = host.runtimeId === local.runtimeId
    const placement = previous ? previous.placement! : { runtimeId: local.runtimeId, hostId: zone.hostId, workspacePath: zone.directoryPath, workspaceId: zone.workspaceId }
    if (placement.runtimeId !== local.runtimeId) throw new AgentMuxError('The original project belongs to another frozen source Runtime. No resource or coordinator was substituted.', 'RUNTIME_OWNER_MISMATCH')
    const agentSessionId = previous?.agentSessionId ?? await host.client.resolveAgentCreationSessionId(request.requestId)
    const binding = previous ? previous.executionBinding : (!sameRuntime ? {
      bindingId: sourceExecutionBindingId(local.runtimeId, target.hostId, agentSessionId, request.requestId),
      agentSessionId, createOperationId: request.requestId
    } : undefined)
    if (previous && !sameRuntime && !binding) throw new AgentMuxError('The original split creation has no confirmed coordinator reference. Keep its request; no replacement binding was constructed.', 'SPATIAL_CREATION_UNCONFIRMED')
    // A lost Core admission reply leaves no Source record. Consult the original
    // journal before current inventory, home or generated launch context.
    let retained: Awaited<ReturnType<typeof runtime.executionBindings.inspect>> = null
    if (binding && !previous) {
      if (!runtime.executionBindings.inspectSourceAdmission) throw new AgentMuxError(
        'The original Source admission cannot be observed. Keep the original request and binding.', 'CONTROL_UNAVAILABLE')
      retained = await runtime.executionBindings.inspectSourceAdmission(binding.bindingId)
    }
    const witness = retained?.association
    if (retained && (!binding || retained.bindingId !== binding.bindingId || retained.agentSessionId !== agentSessionId ||
        !isDeepStrictEqual(retained.agentRoute, adoptedRoute) || retained.resourceRoute !== undefined ||
        retained.agentHostId !== target.hostId || retained.resourceHostId !== placement.hostId || retained.resourceWorkspacePath !== placement.workspacePath ||
        retained.continuation?.bindingId !== binding.bindingId || retained.continuation.agentSessionId !== agentSessionId || retained.continuation.createOperationId !== request.requestId ||
        witness?.state !== 'confirmed' || witness.reference.bindingId !== binding.bindingId || witness.reference.agentSessionId !== agentSessionId || witness.reference.createOperationId !== request.requestId ||
        witness.agentRuntimeId !== host.runtimeId || witness.resourceRuntimeId !== placement.runtimeId || witness.resourceWorkspacePath !== placement.workspacePath ||
        witness.sourceRequestDigest !== spatialAgentOpenDigest(request) || !witness.agent || witness.agent.executorId !== request.content.executorId)) throw new AgentMuxError(
      'The original frozen intent does not confirm this Source request and placement. Current settings were not substituted.', 'EXECUTION_INTENT_UNCONFIRMED')
    const originalAgent = witness?.state === 'confirmed' ? witness.agent : undefined
    const inventory = previous || retained ? undefined : await host.client.listHostExecutors({ refresh: false, executorId: request.content.executorId })
    const selected = inventory && selectedSpatialExecutor(inventory, host.runtimeId, request.content.executorId, request.content.executorRevision)
    const launch = parseAgentOpenLaunchFields(request.content)
    const preparedNote = previous?.takeover ? previous.takeoverSourceAgentMuxNote : !previous && !retained
      ? [await options.agentMuxContext?.(request), context.agentTakeover?.agentMuxNote].filter(Boolean).join('\\n\\n') || undefined
      : undefined
    const note = context.agentTakeover && sameRuntime ? preparedNote ?? '' : preparedNote
    if (selected && (Object.keys(launch).length || Boolean(note)) && selected.creationContract?.ordinaryLaunch !== 1) throw new AgentMuxError(
      'The selected execution Core has no confirmed handler for this complete launch input. Keep this request and update or confirm that Core; no Agent or helper was started.', 'AGENT_OPEN_CONTRACT_UNCONFIRMED')
    const executionHostId = previous?.execution.hostId ?? (sameRuntime ? 'local' : target.hostId)
    if (!previous && !retained) try {
      const original = await host.client.inspectAgentCreation(agentSessionId)
      const retiredHistory = original.kind === 'retired-agent' && original.history?.creation?.createOperationId === request.requestId ? original.history : undefined
      const agent = original.kind === 'agent' ? spatialAgentFact(original, executionHostId) : original.kind === 'retired-agent' && retiredHistory ? {
        ...spatialAgentFact({ ...retiredHistory, agentSessionId: original.agentSessionId, run: original.run }, executionHostId),
        retirement: { source: original.source, observedAt: original.observedAt } } : null
      return response = { operation: 'agent.open' as const, requestId: request.requestId, outcome: retiredHistory ? 'retired' as const : 'unknown' as const,
        from: null, to: null, agent, resource: null,
        save: { layoutApplied: false, clientStateWritten: false, storageFlushRequested: false, diskDurability: 'unconfirmed' as const, reason: 'The original Agent has no confirmed association with this source Space.' },
        issues: [{ step: 'creation', code: 'SPATIAL_CREATION_UNCONFIRMED', message: 'The original creation has no confirmed source placement.', recovery: 'Inspect the original creation; do not recreate or resend its input.' }] }
    } catch (error) { if (!(error instanceof AgentMuxError) || error.code !== 'AGENT_CREATION_UNKNOWN') throw error }
    const execution = previous?.execution ?? { hostId: executionHostId, ...optionalInputEpoch(launch.inputEpoch), runtimeId: host.runtimeId,
      workspacePath: originalAgent ? originalAgent.workspacePath : sameRuntime ? placement.workspacePath : (await host.client.hostEnvironment({ agentSessionId })).agentWorkspace.workspacePath,
      workspaceId: sameRuntime ? placement.workspaceId : null, executorRevision: originalAgent?.executorRevision ?? selected!.configRevision,
      ...(adoptedRoute ? { adoptedRoute } : {}) }
    if (!previous && !retained) {
      if (launch.inputRuntimeId !== undefined && launch.inputRuntimeId !== host.runtimeId) throw new AgentMuxError('The original input belongs to another execution Runtime.', 'RUNTIME_OWNER_MISMATCH')
      assertAgentInputEpoch(optionalInputEpoch(await host.client.readAgentInputEpoch()), launch)
    }
    if (!execution.runtimeId || !execution.executorRevision) throw new AgentMuxError('The original target admission has no confirmed execution identity. Keep its request; no new target was chosen.', 'SPATIAL_CREATION_UNCONFIRMED')
    const admit = () => (options.admitAgentOpen ?? options.spatial.admitAgentOpen.bind(options.spatial))({ request, agentSessionId, placement, execution,
      ...(context.agentTakeover ? { takeover: { preparation: context.agentTakeover.preparation, requestDigest: context.agentTakeover.requestDigest, ...(note === undefined ? {} : { sourceAgentMuxNote: note }) } } : {}),
      ...(binding ? { executionBinding: binding } : context.agentTakeover ? {} : { localDispatch: true }), regionResource: options.descriptor({ agentSessionId, execution, placement }, 'launching') })
    // Takeover can persist its spatial intent before the Coordinator acknowledges
    // the binding. Recheck the complete saved launch through the same Admit.
    const needsBindingAdmission = !retained && (!previous || Boolean(previous.takeover))
    if (binding && needsBindingAdmission && !runtime.executionBindings.admit) throw new AgentMuxError(
      'The original Core cannot acknowledge this frozen execution intent. Keep the original Source request; no helper was started.', 'CONTROL_UNAVAILABLE')
    const frozenAdmission = context.agentTakeover && !previous ? await admit() : undefined
    if (binding && needsBindingAdmission) {
      const agent = { agentSessionId, createOperationId: request.requestId, executorId: request.content.executorId,
        executorRevision: execution.executorRevision, workspacePath: execution.workspacePath, ...launch,
        ...(request.content.prompt === undefined ? {} : { prompt: request.content.prompt }), ...(note ? { sourceAgentMuxNote: note } : {}) }
      context.signal?.throwIfAborted(); await context.assertCurrent?.()
      const acknowledged = await runtime.executionBindings.admit!({ bindingId: binding.bindingId, agentHostId: execution.hostId, agentRuntimeId: execution.runtimeId,
        ...(execution.adoptedRoute ? { agentRoute: execution.adoptedRoute } : {}), sourceRequestDigest: spatialAgentOpenDigest(request),
        resourceHostId: placement.hostId, resourceRuntimeId: placement.runtimeId, resourceWorkspacePath: placement.workspacePath,
        resourceGrant: { scope: 'host-user', bindingId: binding.bindingId }, agent }, context, { sourceRuntimeId: placement.runtimeId,
        ...(inventory && selected?.creationContract?.ordinaryLaunch === 1 ? { executorObservation: { runtimeId: inventory.runtimeId, executor: selected } } : {}) })
      if (acknowledged.bindingId !== binding.bindingId || acknowledged.agentSessionId !== agentSessionId || acknowledged.createOperationId !== request.requestId)
        throw new AgentMuxError('The Core did not acknowledge this original frozen intent. Keep the Source operation and inspect its original binding.', 'EXECUTION_INTENT_UNCONFIRMED')
    }
    context.signal?.throwIfAborted(); await context.assertCurrent?.()
    const admission = frozenAdmission ?? await admit()
    let record = admission.record
    if (!admission.admitted && !binding && !record.takeover)
      return response = { operation: 'agent.open' as const, ...await options.reconcile(record, context, { mode: 'replay', graph: admission.state.graph, request }) }
    try {
      context.signal?.throwIfAborted(); await context.assertCurrent?.()
      if (binding) await runtime.executionBindings.continueOriginal(binding, context)
      else {
        const sourceNote = admission.record.takeover ? admission.record.takeoverSourceAgentMuxNote : previous ? await options.agentMuxContext?.(request) : note
        const agent = { agentSessionId, createOperationId: request.requestId, executorId: request.content.executorId,
          executorRevision: execution.executorRevision, workspacePath: execution.workspacePath,
          ...launch,
          ...(request.content.prompt === undefined ? {} : { prompt: request.content.prompt }), ...(sourceNote === undefined ? {} : { sourceAgentMuxNote: sourceNote }) }
        context.signal?.throwIfAborted(); await context.assertCurrent?.()
        const create = { ...agent, spatialIntent: { tabId: admission.record.address.tabId, regionId: admission.record.address.regionId, executionWorkspaceId: placement.workspaceId } }
        if (admission.record.takeover) await runtime.client.createSpatialHostAgentWithDelivery(create, options.spatial)
        else {
          if (!admission.claimLocalDispatch) throw new AgentMuxError('The original dispatch claim is unavailable.', 'SPATIAL_CREATION_UNCONFIRMED')
          record = await admission.claimLocalDispatch(runtime.ownerIdentity().runtimeId)
          context.signal?.throwIfAborted(); await context.assertCurrent?.()
          await host.client.createHostAgentWithDelivery(create)
        }
      }
      return response = { operation: 'agent.open' as const, ...await options.reconcile(record, context,
        admission.admitted ? { mode: 'admitted', request } : { mode: 'replay', graph: admission.state.graph, request }) }
    } catch (error) { return response = { operation: 'agent.open' as const, ...await options.reconcile(record, context, { mode: 'uncertain', issue: error, request }) } }
  } finally {
    try { await host.dispose?.() }
    catch (error) {
      if (response) {
        response.issues.push({ step: 'observation', code: 'HOST_OBSERVATION_RELEASE_UNCONFIRMED',
          message: error instanceof Error ? error.message : String(error), recovery: 'Inspect this original operation; no creation or first input was repeated.' })
        if (response.outcome === 'opened') response.outcome = 'partial'
      } else console.warn('HOST_OBSERVATION_RELEASE_UNCONFIRMED', error instanceof Error ? error.message : String(error))
    }
  }
}
