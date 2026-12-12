import { getAmuxProtocolTemplate, renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { formatAmuxTriggerNote } from '@agentmux/core/agent-outbound-message'
import { optionalInputEpoch } from '@agentmux/core/prompt-condition'
import { awaitUntilCancelled } from './await-until-cancelled.js'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { watch, type FSWatcher } from 'node:fs'
import { dirname, basename } from 'node:path'
import { AgentMuxError, type AgentMuxSpatialStateStore, type AgentMuxSpatialGraph } from '@agentmux/core'
import { DEFAULT_MOTE_PRESENCE, motePresenceSourceId, type MotePreferencesTarget, type MotePresenceReading, type MoteQuickPreferencesSaveParams, type MoteQuickPreferencesSaveResult } from '@agentmux/core/mote-preferences'
import type { ConnectionEnrollmentCallContext } from '@agentmux/core/connections'
import { MOTE_SUPERVISION_GUIDANCE, moteHeartbeatFaultPause, type MoteMainReader, type MoteMainSnapshot } from '@agentmux/core/mote-dialogue'
import type { AgentMuxRpcFilesOwner } from '@agentmux/core/files'
import type { ContinuousProgressLoop } from '@agentmux/core'
import type { MoteHeartbeatSource, MoteDialogueCallContext } from '@agentmux/core/mote-dialogue'
import { assertScheduledInputSource, scheduledDefinitionOperation } from './scheduled-input-source.js'
import type { GoalExecutionClient } from './goal-runtime.js'
import { MAINTENANCE_RETRY_LIMIT_MS, MAINTENANCE_RETRY_MS, schedulePauseDecision, type ContinuousProgressLoopManager, type MaintenanceSourceDecision } from './continuous-progress-loop-manager.js'
import { readMoteQuickModeSource, moteQuickModeDefaults } from './mote-quick-mode-source.js'
import { readOriginalMoteConfiguration } from './mote-resources.js'
import { SCRATCH_WORKSPACE_ID } from './mote-topic-model.js'
import { homeZoneId } from './mote-model.js'
import { createMoteMainObservation, moteTargetKey } from './mote-main-observation.js'

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
// A provider can exit cleanly during shutdown. Only Core can confirm stop intent.
type MainStopIntent = Pick<Awaited<ReturnType<GoalExecutionClient['observeAgentRun']>>, 'continuityCancelled' | 'exitReason'>
const requiresExplicitResume = (run: MainStopIntent) => run.continuityCancelled || run.exitReason === 'user-stopped'
const explicitResumeIssue = 'The original Agent was stopped or its recovery was cancelled. Resume the original arrangement explicitly.'
const pausedIssue = (loop: ContinuousProgressLoop) =>
  loop.pause?.reason === 'execution-ended' || loop.pause?.reason === 'source-disabled'
    ? schedulePauseDecision(loop.pause.reason)
    : loop.lastDecision ?? 'Original automatic maintenance is paused. Resume that exact arrangement explicitly.'
const heartbeat = getAmuxProtocolTemplate('official-schedules', 'mote-heartbeat')
const heartbeatGuidance = getAmuxProtocolTemplate('mote-task', 'heartbeat-source')
const heartbeatNote = (target: MotePreferencesTarget) => {
  const { hostId, workspaceId, workspacePath } = target.expectedResource
  return formatAmuxTriggerNote('heartbeat', [MOTE_SUPERVISION_GUIDANCE, renderAmuxProtocol('mote-task', 'heartbeat-source', {
    space: target.spaceId, zone: target.zoneId, host: hostId, workspace: workspaceId, directory: workspacePath
  })].join('\n\n'))
}
export const moteGuidanceRevision = () => 'sha256:' + digest([MOTE_SUPERVISION_GUIDANCE, heartbeatGuidance])

/** Mote policy adapts original files/roles to the one Host scheduler. No timer or input queue lives here. */
function originalRoleMappings(graph: AgentMuxSpatialGraph) {
  const zones = new Map(graph.zones.map(zone => [zone.zoneId, zone]))
  const bound = new Set(graph.bindings.filter(binding => binding.zoneId === homeZoneId(binding.spaceId)).map(binding => binding.spaceId))
  return graph.spaces.filter(space => space.kind === 'mote' && space.hostId === 'local').map(space => {
    const zoneId = homeZoneId(space.spaceId)
    const zone = bound.has(space.spaceId) ? zones.get(zoneId) : undefined
    return { spaceId: space.spaceId, zoneId,
      mapping: JSON.stringify([space.topicId, zone?.kind, zone?.hostId, zone?.workspaceId, zone?.directoryPath]) }
  })
}

export function createHostMotePresence(options: {
  configurationPath: string; spatial: AgentMuxSpatialStateStore; files: AgentMuxRpcFilesOwner
  main: MoteMainReader; schedules: ContinuousProgressLoopManager
  contextHeartbeat?(target: MotePreferencesTarget, loop: ContinuousProgressLoop): Promise<boolean>
  roles?: ReturnType<typeof createMoteMainObservation>
  clients(): readonly { hostId: string; client: GoalExecutionClient }[]
  subscribeClients?(listener: () => void): () => void
}) {
  const targets = new Map<string, MotePreferencesTarget>(), dirty = new Set<string>()
  const sourceTargets = new Map<string,string>()
  const roles = options.roles ?? createMoteMainObservation()
  const readings = new Map<string, MotePresenceReading>(), watchers = new Map<string, { path: string; watcher: FSWatcher }>()
  // An unconfirmed Mote is read again after a doubling wait, not on every scheduler tick. Any change event reads it at once.
  const retries = new Map<string, { at: number; waitMs: number }>()
  const targetChecks = new Map<string, Promise<void>>()
  let discovering: Promise<void> | undefined
  let discovery = true, closed = false, watching: FSWatcher | undefined, serviceIssue: string | undefined
  let discoveryRevision = 0, watchRetryAt = 0
  const rediscover = () => { discoveryRevision++; roles.invalidateTargets(); discovery = true }
  const exact = (hostId: string) => {
    const matches = options.clients().filter(value => value.hostId === hostId)
    if (matches.length !== 1) throw new AgentMuxError('The exact original Mote execution Host is unavailable or ambiguous.', 'CONTROL_UNAVAILABLE')
    return matches[0]!.client
  }
  const invalidate = (target: MotePreferencesTarget) => {
    roles.invalidate(target)
    const id = moteTargetKey(target); targets.set(id, target); dirty.add(id)
  }
  async function qualifyHeartbeatSource(source: MoteHeartbeatSource, main: MoteMainSnapshot, context: MoteDialogueCallContext) {
    const loop = options.schedules.inspectLoop(source.scheduleId), caller = context.caller
    if (!main.identity || !loop?.managedSource || motePresenceSourceId(main.identity) !== loop.managedSource.sourceId || loop.managedSource.revision !== source.mainRoleRevision ||
        source.inputKey.agentSessionId !== loop.agentSessionId || !caller?.run || caller.hostId !== loop.hostId || caller.agentSessionId !== loop.agentSessionId || !isDeepStrictEqual(caller.run, source.inputKey.expectedRun) || !context.readInput)
      throw new AgentMuxError('Only this original heartbeat input participant may report its work statement. Existing inputs and Agents remain available.', 'CONTROL_PERMISSION_DENIED')
    const operationId = scheduledDefinitionOperation(loop, source.definitionIntentId)
    if (!operationId) throw new AgentMuxError('The original heartbeat definition is unconfirmed.', 'SCHEDULE_INPUT_SOURCE_UNCONFIRMED')
    const record = await context.readInput(loop.hostId, source.inputKey)
    const intent = await exact(loop.hostId).readAgentFuturePromptIntent(loop.agentSessionId, source.definitionIntentId)
    assertScheduledInputSource(loop, { inputKey: source.inputKey, futureIntent: { intentId: source.definitionIntentId, occurrenceAt: source.occurrenceAt }, definitionOperationId: operationId, managedSource: loop.managedSource }, record, intent)
    // A historical source remains historical across Main changes. Recheck only
    // this original Mote identity, without granting current-role ownership.
    const fresh = await options.main.readCurrentMoteMain(main.target, context.signal)
    if (fresh.status !== 'ready' || !fresh.identity || motePresenceSourceId(fresh.identity) !== loop.managedSource.sourceId)
      throw new AgentMuxError('The original Mote source identity is unconfirmed. Keep this same report operation.', 'SCHEDULE_INPUT_SOURCE_UNCONFIRMED')
    context.signal?.throwIfAborted(); await context.assertCurrent?.()
  }
  async function adoptGuidance(input: MoteQuickPreferencesSaveParams, before: MoteMainSnapshot, context: ConnectionEnrollmentCallContext, mode?: { reconcilePublished: true }): Promise<NonNullable<MoteQuickPreferencesSaveResult['maintenanceAdoption']>> {
    const action = input.action
    if (!action || !['user', 'device'].includes(context.actor.kind) || !context.actor.id.trim()) throw new AgentMuxError('Adopting future guidance requires the original authenticated person or device.', 'CONTROL_PERMISSION_DENIED')
    const loop = options.schedules.inspectLoop(action.expectedSchedule.loopId)
    if (!loop) throw new AgentMuxError('The original Mote arrangement is unconfirmed.', 'UNKNOWN_SCHEDULE')
    const prior = loop.guidanceAdoptions?.find(value => value.operationId === input.operationId)
    if (!prior && action.guidanceRevision !== moteGuidanceRevision()) throw new AgentMuxError('The available guidance changed. Reread the original settings before adopting it.', 'SCHEDULE_REVISION_CONFLICT')
    const qualify = async (current: ContinuousProgressLoop) => {
      await options.main.assertCurrent(before, context.signal)
      const fresh = await options.main.readCurrentMoteMain(input.target, context.signal)
      if (fresh.status !== 'ready' || !fresh.identity || !fresh.current || fresh.roleRevision !== action.expectedMain.roleRevision ||
          !isDeepStrictEqual(fresh.current, action.expectedMain.reference) || !isDeepStrictEqual(before.current, fresh.current) ||
          current.managedSource?.sourceId !== motePresenceSourceId(fresh.identity) || current.managedSource.revision !== fresh.roleRevision ||
          current.hostId !== fresh.current.hostId || current.agentSessionId !== fresh.current.sessionId)
        throw new AgentMuxError('The original Mote Main or its role generation changed. Its existing Agent and inputs remain retained.', 'SCHEDULE_REVISION_CONFLICT')
      const original = await exact(current.hostId).inspectAgentCreation(current.agentSessionId)
      if (original.kind !== 'agent' || original.agentSessionId !== current.agentSessionId || original.providerId !== current.providerId || original.workspacePath !== current.workspacePath)
        throw new AgentMuxError('The original Mote execution target is unconfirmed.', 'STALE_AGENT_SESSION')
      await options.main.assertCurrent(fresh, context.signal)
    }
    const actor = { kind: context.actor.kind as 'user' | 'device', id: context.actor.id }
    return await options.schedules.adoptGuidance({ loopId: loop.loopId, expectedRevision: action.expectedSchedule.revision,
      expectedDefinition: action.expectedDefinition, operationId: input.operationId, requestDigest: digest({ input, actor }), actor,
      ...(mode?.reconcilePublished ? { publishedOnly: true as const } : {}),
      guidanceRevision: action.guidanceRevision,
      guidance: heartbeatNote(input.target) },
      qualify, { principal: actor, ...(context.signal ? { signal: context.signal } : {}), ...(context.assertCurrent ? { assertCurrent: context.assertCurrent } : {}) })
  }
  async function discover(signal?: AbortSignal) {
    const revision = discoveryRevision
    const state = await options.spatial.read()
    const current = () => !closed && !signal?.aborted && revision === discoveryRevision
    if (!current()) return
    if (!state) throw new Error('The original Mote topology is unconfirmed.')
    const mappings = originalRoleMappings(state.graph)
    const sources: { target: MotePreferencesTarget; mapping: string }[] = []
    if (mappings.length) {
      const configuration = await readOriginalMoteConfiguration(options.configurationPath)
      if (!current()) return
      const workspaces = configuration && typeof configuration === 'object' && 'workspaces' in configuration && Array.isArray(configuration.workspaces) ? configuration.workspaces : []
      const homes = workspaces.filter(value => value && typeof value === 'object' && value.id === SCRATCH_WORKSPACE_ID && value.hostId === 'local' && typeof value.path === 'string')
      if (homes.length !== 1) throw new Error('The original Mote workspace is unconfirmed.')
      const home = homes[0]
      const expectedResource = { hostId: home.hostId, workspaceId: home.id, workspacePath: home.path }
      for (const { spaceId, zoneId, mapping } of mappings) sources.push({ mapping, target: { spaceId, zoneId, expectedResource } })
    }
    const { changed, removed } = roles.setTargets(sources, !mappings.length || !!watching)
    const retired = new Set(removed.map(moteTargetKey))
    for (const id of retired) {
      watchers.get(id)?.watcher.close()
      watchers.delete(id)
      targets.delete(id)
      dirty.delete(id)
      readings.delete(id)
      contextIssues.delete(id)
      contextChecks.delete(id)
      retries.delete(id)
    }
    if (retired.size) for (const [source, owner] of sourceTargets) if (retired.has(owner)) sourceTargets.delete(source)
    for (const target of changed) {
      const id = moteTargetKey(target)
      targets.set(id, target)
      dirty.add(id)
    }
  }
  /** Confirmed role or preference changes pause the arrangement; anything not yet readable only skips this occurrence. */
  async function qualify(loop: ContinuousProgressLoop): Promise<MaintenanceSourceDecision> {
    if (!loop.managedSource) return { action: 'continue' }
    const targetId = sourceTargets.get(loop.managedSource.sourceId), target = targetId ? targets.get(targetId) : undefined
    if (!target) return { action: 'defer', reason: 'The original Mote maintenance source is not registered yet.' }
    const main = await options.main.readCurrentMoteMain(target)
    if (main.status !== 'ready' || !main.identity) return { action: 'defer', reason: main.issue ?? 'The original main role is unconfirmed.' }
    if (!main.current || main.roleRevision !== loop.managedSource.revision || motePresenceSourceId(main.identity) !== loop.managedSource.sourceId ||
      main.current.hostId !== loop.hostId || main.current.sessionId !== loop.agentSessionId) return { action: 'pause', pauseReason: 'source-changed', reason: 'The original main role changed.' }
    const { mode } = await readMoteQuickModeSource(options.files, target)
    if (mode.status === 'unconfirmed') return { action: 'defer', reason: mode.message }
    if (!(moteQuickModeDefaults(mode).presence ?? DEFAULT_MOTE_PRESENCE).enabled) return { action: 'pause', pauseReason: 'source-disabled', reason: schedulePauseDecision('source-disabled') }
    await options.main.assertCurrent(main)
    return { action: 'continue' }
  }
  async function reconcile(target: MotePreferencesTarget, signal: AbortSignal) {
    const id = moteTargetKey(target)
    const observe = roles.begin(target)
    const targetIsObserved = () => !closed && !signal.aborted && targets.has(id)
    const assertOpen = () => { signal.throwIfAborted(); if (closed) throw new Error('The original Mote maintenance owner was closed.') }
    const read = <T>(task: () => Promise<T>) => awaitUntilCancelled(task, signal)
    try {
      const main = await read(() => options.main.readCurrentMoteMain(target))
      if (!targetIsObserved()) return
      if (main.status !== 'ready' || !main.identity || !main.resource || !main.roleRevision) {
        roles.invalidate(target)
        throw new Error(main.issue ?? 'The original main role is unconfirmed.')
      }
      if (watchers.get(id)?.path !== main.resource.zonePath) {
        watchers.get(id)?.watcher.close(); watchers.delete(id)
        try {
          const watcher = watch(main.resource.zonePath, (_event, name) => { if (name === null || String(name) === 'MOTE.md') invalidate(target) })
          watcher.on('error', error => {
            watcher.close()
            watchers.delete(id)
            readings.set(id, { status: 'unconfirmed', schedule: readings.get(id)?.schedule ?? null, issue: 'Observing original Mote settings failed: ' + String(error) })
            invalidate(target)
          })
          watchers.set(id, { path: main.resource.zonePath, watcher })
        } catch (error) { if (!targetIsObserved()) return; readings.set(id, { status: 'unconfirmed', schedule: null, issue: 'Original Mote settings watcher is unavailable: ' + String(error) }) }
      }
      const { mode } = await read(() => readMoteQuickModeSource(options.files, target))
      const preference = moteQuickModeDefaults(mode).presence ?? DEFAULT_MOTE_PRESENCE, sourceId = motePresenceSourceId(main.identity)
      try { await read(() => options.main.assertCurrent(main)) }
      catch (error) { roles.invalidate(target); throw error }
      assertOpen()
      if (!targets.has(id)) return
      observe(main, watchers.has(id))
      sourceTargets.set(sourceId, id)
      const arrangements = options.schedules.listManaged(sourceId)
      // Rebinding revokes only future actions. Claimed/unknown records stay on their original target.
      for (const loop of arrangements) if (loop.status !== 'stopped' && (loop.managedSource!.revision !== main.roleRevision || !preference.enabled || !main.current)) {
        const method = loop.managedSource!.revision === main.roleRevision && main.current && !preference.enabled ? 'schedule.pause' : 'schedule.cancel'
        if (method === 'schedule.pause' && loop.status === 'paused' && !moteHeartbeatFaultPause(loop)) continue
        await options.schedules.call(method, { scheduleId: loop.loopId, expectedRevision: loop.revision!, operationId: 'mote-revoke-' + digest([loop.loopId, loop.revision, main.roleRevision, preference.enabled]) }, undefined, 'source-disabled')
      }
      const current = options.schedules.listManaged(sourceId).filter(value => value.managedSource?.revision === main.roleRevision)
      let loop = current.find(value => value.status !== 'stopped') ?? current[0]
      if (!preference.enabled || !main.current) { readings.set(id, { status: !preference.enabled ? 'disabled' : 'unbound', schedule: loop ?? null, issue: null }); return }
      const client = exact(main.current.hostId)
      const assertExecutionCurrent = () => {
        assertOpen()
        if (exact(main.current!.hostId) !== client) throw new AgentMuxError('The original Mote execution owner changed during observation. Its Session and input are retained.', 'STALE_AGENT_SESSION')
      }
      const original = await read(() => client.inspectAgentCreation(main.current!.sessionId))
      assertExecutionCurrent()
      if (original.kind !== 'agent') {
        if (loop?.status === 'active') await options.schedules.call('schedule.pause', { scheduleId: loop.loopId, expectedRevision: loop.revision!, operationId: 'mote-retired-' + digest([loop.loopId, loop.revision]) }, undefined, 'execution-ended')
        throw new Error('The original main Agent was explicitly retired. Its identity is retained; select or explicitly restore that original role.')
      }
      if (original.agentSessionId !== main.current.sessionId || original.hostId !== 'local' && original.hostId !== main.current.hostId) throw new Error('The original main execution identity changed.')
      await read(() => options.main.assertCurrent(main)); assertOpen()
      if (!loop) loop = (await options.schedules.call('schedule.create', { ...optionalInputEpoch(original.creation?.inputEpoch),target: { hostId: main.current.hostId, agentSessionId: original.agentSessionId, providerId: original.providerId, workspacePath: original.workspacePath }, everyMs: preference.intervalMs, prompt: heartbeat, managedSource: { sourceId, revision: main.roleRevision }, operationId: 'mote-presence-' + digest([sourceId, main.roleRevision]) }, { managedScheduleNote: heartbeatNote(target) })).schedule
      else if (loop.status === 'paused' && loop.lastOutcome === 'unknown' && !loop.lastTickId && !loop.pendingCompletion && !loop.lastMutation) {
        // This is the original unconfirmed configuration write, not an unknown input.
        // Reuse its complete immutable request; the original scheduler converges the same Future Intent.
        loop = (await options.schedules.call('schedule.create', { ...optionalInputEpoch(loop.inputEpoch),target: { hostId: loop.hostId, agentSessionId: loop.agentSessionId, providerId: loop.providerId, workspacePath: loop.workspacePath }, everyMs: loop.everyMs!, prompt: loop.prompt, managedSource: loop.managedSource!, operationId: loop.creationOperationId! })).schedule
      }
      if (loop.status !== 'stopped' && loop.everyMs !== preference.intervalMs) loop = (await options.schedules.call('schedule.update', { scope: 'future', scheduleId: loop.loopId, expectedRevision: loop.revision!, operationId: 'mote-interval-' + digest([loop.loopId, loop.revision, preference.intervalMs]), everyMs: preference.intervalMs })).schedule
      readings.set(id, { status: loop.status === 'active' ? 'active' : 'paused', schedule: loop, issue: loop.status === 'active' ? null : loop.status === 'stopped'
        ? 'The original automatic arrangement was stopped. Inspect its retained record and explicitly configure any future automatic work.'
        : pausedIssue(loop) })
      if (loop.status !== 'active' && !moteHeartbeatFaultPause(loop)) return
      const observed = await read(() => client.observeAgentRun(original.agentSessionId))
      assertExecutionCurrent()
      if (observed.state === 'running') return
      if (observed.restartInProgress) {
        readings.set(id, { status: 'unconfirmed', schedule: loop, issue: 'The original main Agent is restarting. Its schedule is retained.' })
        return
      }
      if (requiresExplicitResume(observed)) {
        if (loop.status === 'active') loop = (await options.schedules.call('schedule.pause', { scheduleId: loop.loopId, expectedRevision: loop.revision!, operationId: 'mote-ended-' + digest([loop.loopId, observed.run]) }, undefined, 'execution-ended')).schedule
        readings.set(id, { status: 'paused', schedule: loop, issue: explicitResumeIssue }); return
      }
      await read(() => options.main.assertCurrent(main)); assertOpen()
      // A fault pause retains its input. The original standing intent admits only Session recovery here.
      const source = await read(() => qualify(loop!))
      if (source.action === 'defer') throw new Error(source.reason)
      const currentLoop = options.schedules.inspectLoop(loop.loopId)
      if (source.action === 'pause' || !currentLoop || currentLoop.revision !== loop.revision || currentLoop.futureIntentId !== loop.futureIntentId ||
          currentLoop.status !== 'active' && !moteHeartbeatFaultPause(currentLoop)) return
      assertExecutionCurrent()
      const operationId = 'mote-maintain-' + digest([sourceId, main.roleRevision, observed.run])
      const recovered = await awaitUntilCancelled(() => { assertExecutionCurrent(); return client.ensureAgentContinuity({ agentSessionId: original.agentSessionId, expectedRun: observed.run, operationId, trigger: 'standing-maintenance', standingIntent: { ...loop!.managedSource!, intentId: loop!.futureIntentId!, operationId: loop!.currentDefinition?.operationId ?? loop!.creationOperationId! }, policy: { continuationEnabled: false, reminderMode: 'off' } }) }, signal)
      if (recovered.kind !== 'resumed' && recovered.kind !== 'reattachable') throw new Error(`Original maintenance recovery is ${recovered.kind}; inspect ${operationId}.`)
    } catch (error) { if (!targetIsObserved()) return; readings.set(id, { status: 'unconfirmed', schedule: readings.get(id)?.schedule ?? null, issue: String(error) }) }
  }
  function observeConfiguration(now: number) {
    if (watching || now < watchRetryAt) return
    watchRetryAt = now + MAINTENANCE_RETRY_MS
    try {
      const watcher = watch(dirname(options.configurationPath), (_event, name) => {
        if (name === null || String(name) === basename(options.configurationPath)) rediscover()
      })
      watching = watcher
      watcher.on('error', () => { watcher.close(); watching = undefined; rediscover() })
      rediscover()
    } catch { /* Discovery reports coverage without a configuration watcher. */ }
  }
  const releaseScheduler = options.schedules.setMaintenanceOwner({ qualify, async maintain(now, signal) {
    if (closed || signal.aborted) return
    serviceIssue = undefined
    observeConfiguration(now)
    // Discovery is shared source work; existing exact targets continue while its next read is held.
    if (discovery && !discovering) {
      discovery = false
      const observed = awaitUntilCancelled(() => discover(signal), signal).catch(error => {
        if (closed || signal.aborted) return
        discovery = true
        for (const id of targets.keys()) readings.set(id, { status: 'unconfirmed', schedule: readings.get(id)?.schedule ?? null, issue: String(error) })
      }).finally(() => { if (discovering === observed) discovering = undefined })
      discovering = observed
      await observed
    }
    if (closed || signal.aborted) return
    const jobs: Promise<void>[] = []
    for (const [id, target] of targets) {
      if (targetChecks.has(id)) continue
      const checking = (async () => {
        const reading = readings.get(id)
        if ((reading?.status === 'unconfirmed' || !watchers.has(id)) && now >= (retries.get(id)?.at ?? now)) dirty.add(id)
        // A headless Run may not publish output events. An unconfirmed observation already has a retry above.
        const loop = reading?.status !== 'unconfirmed' && reading?.schedule ? options.schedules.inspectLoop(reading.schedule.loopId) : undefined
        if (loop && (loop.status === 'active' || moteHeartbeatFaultPause(loop)) && !dirty.has(id)) {
          try {
            const observed = await awaitUntilCancelled(() => exact(loop.hostId).observeAgentRun(loop.agentSessionId), signal)
            const ended = observed.state !== 'running'
            if (ended && (observed.restartInProgress || loop.status === 'active' || !requiresExplicitResume(observed))) dirty.add(id)
            else if (loop.status === 'paused' && !dirty.has(id)) {
              // Only the diagnostic changes. The original pause still owns the outstanding input.
              const issue = ended ? explicitResumeIssue : pausedIssue(loop)
              if (reading?.issue !== issue) readings.set(id, { status: 'paused', schedule: loop, issue })
            }
          } catch (error) {
            if (closed || signal.aborted) return
            readings.set(id, { status: 'unconfirmed', schedule: loop, issue: 'Observing the original main Run is unconfirmed. Its identity and manual input are retained: ' + String(error) })
            dirty.add(id)
          }
        }
        if (closed || signal.aborted || !dirty.delete(id)) return
        await reconcile(target, signal)
        if (closed || signal.aborted || !targets.has(id)) return
        if (readings.get(id)?.status !== 'unconfirmed' && watchers.has(id)) { retries.delete(id); return }
        const waitMs = Math.min((retries.get(id)?.waitMs ?? MAINTENANCE_RETRY_MS / 2) * 2, MAINTENANCE_RETRY_LIMIT_MS)
        retries.set(id, { at: now + waitMs, waitMs })
      })().finally(() => { if (targetChecks.get(id) === checking) targetChecks.delete(id) })
      targetChecks.set(id, checking); jobs.push(checking)
    }
    // Join new work only. A later cadence can maintain healthy targets while another read is held.
    await Promise.all(jobs)
  } })
  const contextIssues = new Map<string,string>()
  const contextChecks = new Map<string,Promise<boolean>>()
  const releaseScheduleEvents = options.schedules.subscribe(loop => {
    const id = loop.managedSource && sourceTargets.get(loop.managedSource.sourceId)
    if (id) {
      dirty.add(id)
      const target = targets.get(id)
      if (target && options.contextHeartbeat && loop.lastOutcome === 'sent' && !loop.pendingCompletion) {
        const check = options.contextHeartbeat(target,loop)
        contextChecks.set(id,check)
        void check.then(checked => {
          if (checked && contextChecks.get(id) === check) contextIssues.delete(id)
        }, error => {
          if (!closed && contextChecks.get(id) === check) contextIssues.set(id,
            error instanceof AgentMuxError && error.code === 'AUTOMATION_HOOK_WRITE_UNCONFIRMED' ? error.message :
              'User Context could not check this heartbeat. Inspect context ls and retry context sync. Other heartbeat work is unchanged.')
        })
      }
    }
  })
  let spatialSignature: string | undefined
  const releaseSpatial = options.spatial.subscribe(state => {
    const signature = JSON.stringify(originalRoleMappings(state.graph))
    if (signature !== spatialSignature) { spatialSignature = signature; rediscover() }
  })
  const events = new Map<string, { client: GoalExecutionClient; release(): void }>()
  function subscribeClients() {
    const clients = options.clients(), unique = clients.filter(value => clients.filter(item => item.hostId === value.hostId).length === 1)
    const desired = new Map(unique.map(value => [value.hostId,value.client]))
    for (const [hostId,entry] of events) if (desired.get(hostId) !== entry.client) { entry.release(); events.delete(hostId) }
    for (const { client, hostId } of unique) if (!events.has(hostId)) events.set(hostId, { client, release: client.onEvent(event => {
      if (events.get(hostId)?.client !== client) return
      if (event.type === 'connection-state') { for (const id of targets.keys()) dirty.add(id); return }
      if (event.type !== 'process-state' && event.type !== 'agent-session') return
      const sid = event.type === 'agent-session' ? event.session.agentSessionId : event.agentSessionId
      if (sid) for (const main of roles.forAgent({ hostId, agentSessionId: sid }).targets?.values() ?? []) dirty.add(moteTargetKey(main.target))
    }) })
  }
  let releaseClients: (() => void) | undefined
  return { invalidate, adoptGuidance, qualifyHeartbeatSource, read(target: MotePreferencesTarget): MotePresenceReading {
    const withGuidance = (value: MotePresenceReading): MotePresenceReading => ({ ...value, guidance: {
      availableRevision: moteGuidanceRevision(), currentDefinition: value.schedule?.currentDefinition ?? (value.schedule?.futureIntentId && value.schedule.creationOperationId ? { intentId: value.schedule.futureIntentId, operationId: value.schedule.creationOperationId } : null),
      adoptedRevision: value.schedule?.guidanceAdoptions?.find(record => record.state === 'adopted' && record.newDefinition.intentId === value.schedule?.futureIntentId)?.newDefinition.guidanceRevision ?? null, adoptions: value.schedule?.guidanceAdoptions ?? [] } })
    if (serviceIssue) return withGuidance({ status: 'unconfirmed', schedule: readings.get(moteTargetKey(target))?.schedule ?? null, issue: serviceIssue })
    const reading = readings.get(moteTargetKey(target)); if (!reading) return withGuidance({ status: 'unconfirmed', schedule: null, issue: 'The original Host maintenance observation has not completed.' })
    const schedule = reading.schedule ? options.schedules.inspectLoop(reading.schedule.loopId) ?? reading.schedule : null
    const contextIssue = contextIssues.get(moteTargetKey(target))
    return withGuidance({ ...reading, schedule, ...(contextIssue && !reading.issue ? { issue:contextIssue } : {}), ...(schedule?.status === 'paused' && reading.status === 'active' ? { status: 'paused' as const, issue: pausedIssue(schedule) } : {}) })
  }, async start() {
      try {
        subscribeClients(); releaseClients = options.subscribeClients?.(() => { subscribeClients(); for (const id of targets.keys()) dirty.add(id) })
        await options.schedules.start()
      } catch (error) { serviceIssue = 'Starting original Mote maintenance is unconfirmed. The Host, Agents and manual input remain available. Inspect the original schedule owner: ' + String(error) }
    },
    dispose() { closed = true; releaseScheduler(); releaseScheduleEvents(); releaseSpatial(); watching?.close(); releaseClients?.(); for (const entry of watchers.values()) entry.watcher.close(); for (const entry of events.values()) entry.release() } }
}
