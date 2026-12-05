import { getAmuxProtocolTemplate, renderAmuxProtocol } from '@agentmux/core/amux-protocol'
import { mintObjectId } from '@agentmux/core/object-id'
import type { AgentMuxSpaceMutationReport } from '@agentmux/core/control'
import type { SessionHistoryReference } from '../../../shared/contracts'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import type { AgentInputSubmissionReceipt } from '@agentmux/core'
import { originalInputAcceptance } from '@agentmux/core/input-receipt-projection'
import type { SpatialRequestBinding } from '../../../shared/space-addresses'
import { dequal } from 'dequal'
import { api } from './api'
import { confirmedResumeInputDelivery } from './steer-queue-delivery'
import { scratchTopicsForWorkspace, scratchTopicKind } from './scratch-topic-snapshots'
import { spatialCatalog, unissuedRecoveryStart } from './space-agent-control'
import { canStartNewConversationBeside } from './continuity-failure-notice'
import { useAppStore, consumeInputReceipt, retainRecoveryMessageIntent, agentRegionExecution, rereadAgentRegionExecution, adoptAgentRegionObservation } from '../store'

export type RecoveryMode = 'analyze' | 'start-new'
export type RecoverySource = SessionHistoryReference & {
  workspaceId: string; tabId: string; regionId: string; displayWorkspaceId: string; groupId?: string
  diagnostic: string
  observation?: 'unconfirmed'
}
export type RecoveryMoteTarget = { topicId: string; tabId: string; regionId: string; agentSessionId: string; hostId: string; label: string }
export type RecoveryActionResult = { kind: 'confirmed' | 'unknown'; message: string; requestId: string; report?: AgentMuxSpaceMutationReport }

export type RecoveryRegionIdentity = Pick<RecoverySource, 'agentSessionId' | 'tabId' | 'regionId' | 'displayWorkspaceId' | 'groupId'>

/** Missing observations retain the original reference; conflicting owners never select a winner. */
export function unobservedRecoveryReference(identity: RecoveryRegionIdentity): { source: RecoverySource | null; issue: string | null } {
  const state = useAppStore.getState(), tab = state.tabs[identity.tabId], region = tab?.regions[identity.regionId]
  if (region?.kind !== 'agent' || region.sessionId !== identity.agentSessionId)
    return { source: null, issue: 'The original Region no longer contains this Session. Its work is retained.' }
  const session = state.sessions.find(item => item.id === identity.agentSessionId)
  const hosts = new Set([
    session?.kind === 'agent' ? session.control.hostId : undefined,
    state.pendingAgentLaunches[identity.agentSessionId]?.request?.hostId,
    ...state.recoveryCandidates.filter(candidate => candidate.agentSessionId === identity.agentSessionId).map(candidate => candidate.hostId),
    agentRegionExecution(identity)?.hostId
  ].filter((host): host is string => Boolean(host)))
  if (hosts.size > 1) return { source: null, issue: 'Original Host references conflict. Re-read the original owner; no replacement Host is selected.' }
  const hostId = [...hosts][0]
  if (!hostId) return { source: null, issue: 'The original execution Host is not confirmed. The display Project does not establish it.' }
  return { source: { ...identity, hostId, workspaceId: tab!.workspaceId, diagnostic: 'Original Session state is not confirmed.', observation: 'unconfirmed' }, issue: null }
}

/** Read canonical facts only. Neither a missing Run nor a failed read authorizes native recovery. */
export async function rereadUnobservedSession(identity: RecoveryRegionIdentity, current: () => boolean): Promise<void> {
  const originalIntent = useAppStore.getState().pendingAgentLaunches[identity.agentSessionId]?.request
  const originalWorkspace = useAppStore.getState().tabs[identity.tabId]?.workspaceId
  const originalOperation = useAppStore.getState().pendingAgentLaunches[identity.agentSessionId]?.created?.creation?.createOperationId
  const initial = unobservedRecoveryReference(identity)
  const assertSource = (expectedHost?: string) => {
    const next = unobservedRecoveryReference(identity)
    const pending = useAppStore.getState().pendingAgentLaunches[identity.agentSessionId], request = pending?.request
    const operation = pending?.created?.creation?.createOperationId
    if (!current() || (request && request !== originalIntent) || (originalOperation && operation && operation !== originalOperation) || useAppStore.getState().tabs[identity.tabId]?.workspaceId !== originalWorkspace ||
      useAppStore.getState().tabs[identity.tabId]?.regions[identity.regionId]?.kind !== 'agent' ||
      (useAppStore.getState().tabs[identity.tabId]?.regions[identity.regionId] as { sessionId?: string } | undefined)?.sessionId !== identity.agentSessionId)
      throw new Error('The original observation scope or creation intent changed. Its work is retained.')
    if (expectedHost && next.source?.hostId !== expectedHost)
      throw new Error(next.issue ?? 'The original execution Host changed during observation.')
    return next
  }
  assertSource(initial.source?.hostId)
  if (!initial.source) {
    await rereadAgentRegionExecution(identity)
    assertSource()
  }
  const reference = unobservedRecoveryReference(identity)
  if (!reference.source) throw new Error(reference.issue!)
  const hostId = reference.source.hostId
  const canonical = await api.sessions.creation(hostId, identity.agentSessionId)
  assertSource(hostId)
  if (canonical.agentSessionId !== identity.agentSessionId) throw new Error('The original Core owner returned another Session identity.')
  if (canonical.kind === 'retired-agent') throw new Error('The original Session was closed. Its history and workface are kept; use its explicit recovery action to continue.')
  if (originalOperation && canonical.creation?.createOperationId !== originalOperation)
    throw new Error('The original creation operation is not confirmed. No replacement is attached.')
  if (canonical.kind !== 'agent')
    throw new Error('The original Session Run is not confirmed by this creation observation. Its request, Region and drafts are retained. Re-read this original owner.')
  const session = await api.sessions.refresh({ kind: 'agent', hostId, agentSessionId: identity.agentSessionId, run: canonical.run })
  assertSource(hostId)
  if (session.kind !== 'agent' || session.id !== identity.agentSessionId || session.control.hostId !== hostId ||
    session.control.agentSessionId !== identity.agentSessionId || session.control.run.runId !== canonical.run.runId)
    throw new Error('The original Session observation returned another Host, Session or Run.')
  adoptAgentRegionObservation({ ...identity, hostId }, { created: canonical, session, projectionFailures: [] })
}

/** The original display reference must still contain the exact original Session. */
export function ownsRecoverySource(source: RecoverySource): boolean {
  const state = useAppStore.getState(), tab = state.tabs[source.tabId], region = tab?.regions[source.regionId]
  const session = state.sessions.find(item => item.id === source.agentSessionId)
  return tab?.workspaceId === source.workspaceId && region?.kind === 'agent' && region.sessionId === source.agentSessionId &&
    (session ? session.kind === 'agent' && session.control.hostId === source.hostId && session.control.agentSessionId === source.agentSessionId
      : source.observation !== 'unconfirmed' || unobservedRecoveryReference(source).source?.hostId === source.hostId)
}

/** Deterministic correlation is retained by the existing spatial intent / message queue owners. */
export async function recoveryOperationId(source: RecoverySource, mode: RecoveryMode): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([
    source.hostId, source.agentSessionId, source.workspaceId, source.tabId, source.regionId, mode
  ])))
  return 'recovery:' + [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

export function recoveryReferenceNote(source: RecoverySource, mode: 'analyze', historySource: 'captured' | 'native'): string {
  return renderAmuxProtocol('agent-recovery-task', 'original', {
    source: JSON.stringify({ hostId: source.hostId, agentSessionId: source.agentSessionId, historySource, mode }),
    diagnostic: source.diagnostic.slice(0, 700) || 'Current native resume identity or state is unconfirmed.'
  })
}

export function recoveryMoteTargets(): RecoveryMoteTarget[] {
  const state = useAppStore.getState(), scratch = state.config?.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID)
  const topics = scratchTopicsForWorkspace(state.scratchTopicSnapshots, scratch)
  return Object.values(state.tabs).flatMap(tab => {
    const topic = topics?.find(item => item.id === tab.topicId && scratchTopicKind(item.id, topics) === 'mote' && item.moteArchive?.state !== 'archived' && !item.readError)
    if (tab.workspaceId !== SCRATCH_WORKSPACE_ID || !topic) return []
    return Object.values(tab.regions).flatMap(region => {
      if (region.kind !== 'agent' || tab.layout.activeRegionId !== region.regionId) return []
      const session = state.sessions.find(item => item.id === region.sessionId)
      return session?.kind === 'agent' ? [{ topicId: topic.id, tabId: tab.id, regionId: region.regionId,
        agentSessionId: session.id, hostId: session.control.hostId, label: `${topic.title} · ${state.agentNames[session.id] ?? session.label}` }] : []
    })
  })
}
export function ownsRecoveryMote(target: RecoveryMoteTarget): boolean {
  const state = useAppStore.getState(), tab = state.tabs[target.tabId], region = tab?.regions[target.regionId]
  return recoveryMoteTargets().some(item => item.topicId === target.topicId && item.tabId === target.tabId &&
    item.regionId === target.regionId && item.agentSessionId === target.agentSessionId && item.hostId === target.hostId) &&
    tab?.layout.activeRegionId === target.regionId && region?.kind === 'agent'
}

function assertSource(source: RecoverySource, current: () => boolean): void {
  if (!current() || !ownsRecoverySource(source)) throw new Error('The original Session or this selection changed. Its request and work are retained; no replacement target is used.')
}
export async function inspectRecoveryRequest(source: RecoverySource, mode: RecoveryMode): Promise<RecoveryActionResult | null> {
  const requestId = await recoveryOperationId(source, mode)
  const binding = useAppStore.getState().spatialRequests[requestId]
  if (!binding) return null
  if (binding.operation === 'agent.message') return readRecoveryDelivery(binding)
  const result = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: `inspect:${mintObjectId()}`,
    operation: 'space.inspect', target: { requestId } })
  if (result.operation !== 'space.inspect') throw new Error('The original request inspection returned another operation.')
  const report = result.request?.report ?? undefined
  return { requestId, kind: report?.outcome === 'opened' ? 'confirmed' : 'unknown', ...(report ? { report } : {}),
    message: report?.outcome === 'opened' ? 'The existing new Agent is confirmed. The original Session remains available.' :
      `The original creation result remains unknown. ${report?.issues.map(item => item.message).join(' ') ?? ''} Check this same request; creation is not resent.` }
}

type AnalysisRecipient = NonNullable<SpatialRequestBinding['recoveryRecipient']>

export function recoveryRecipientKey(target: AnalysisRecipient): string {
  return JSON.stringify([target.hostId, target.agentSessionId, target.topicId, target.tabId, target.regionId])
}

/** A queue row may leave the active list. Inspect only the frozen Core input, never recent history. */
async function readRecoveryDelivery(binding: SpatialRequestBinding, refresh = true): Promise<RecoveryActionResult> {
  const { requestId, recoveryRecipient: target, recoveryInput } = binding
  const unknown = (message: string): RecoveryActionResult => ({ requestId, kind: 'unknown', message })
  const confirmed = (message: string): RecoveryActionResult => ({ requestId, kind: 'confirmed', message })
  if (!target) return unknown('The original recipient is unconfirmed. No replacement recipient or input will be used.')
  if (recoveryInput?.phase === 'unsent') return unknown('Analysis has not been sent. Continue the original request to send it.')
  const { hostId, agentSessionId } = target
  const entry = useAppStore.getState().agentSteerQueues[agentSessionId]?.find(item => item.operationId === requestId)
  const queued = entry?.directInputControl
  const resumed = entry?.resumeInputReceipt
  const resumedRun = resumed?.key?.kind === 'prompt' && resumed.key.agentSessionId === agentSessionId &&
    resumed.key.submissionId === requestId && entry?.resumeInputIntent?.control.hostId === hostId &&
    entry.resumeInputIntent.control.agentSessionId === agentSessionId
    ? resumed.key.expectedRun : undefined
  const run = resumedRun ?? recoveryInput?.expectedRun ??
    (queued?.hostId === hostId && queued.agentSessionId === agentSessionId ? queued.run : undefined)
  if (!run) return unknown('The original Run is unconfirmed. Check the retained message in its Mote. Nothing was resent.')
  const key = { kind: 'prompt' as const, agentSessionId, expectedRun: run, submissionId: requestId }
  const accepted = confirmed('The Agent accepted the analysis request. Analysis results are not yet confirmed.')
  const written = confirmed('Written to the original terminal. Agent acceptance is not yet confirmed.')
  const carried = confirmed('The original Run started with this input. Agent acceptance is not yet confirmed.')
  const matches = (receipt: AgentInputSubmissionReceipt) => dequal(receipt.key, key) && dequal(receipt.ref.key, key)
  function result(receipt: AgentInputSubmissionReceipt | undefined): RecoveryActionResult | undefined {
    if (!receipt || receipt.persistence !== 'confirmed' || !matches(receipt)) return
    if (originalInputAcceptance(receipt)) return accepted
    if (receipt.status === 'terminal-confirmed') return written
    if (receipt.status === 'launch-carried') return carried
    if (receipt.status === 'not-applied') return unknown('Core did not apply the original input. Review the retained message in its Mote.')
    if (receipt.status === 'waiting' || receipt.status === 'stopped') return unknown('Core retained the input without confirming delivery. Review the original message in its Mote.')
  }
  const originalQueue = queued?.hostId === hostId && queued.agentSessionId === agentSessionId && dequal(queued.run, run)
  const prior = resumedRun && confirmedResumeInputDelivery(resumed)
    ? resumed?.state === 'native-admitted' ? accepted : resumed?.state === 'terminal-confirmed' ? written : carried
    : originalQueue ? result(entry?.inputReceipt) : undefined
  // A subsequent transport-only observation cannot withdraw confirmed native acceptance.
  if (prior && (!refresh || (resumedRun ? resumed?.state === 'native-admitted' : originalInputAcceptance(entry?.inputReceipt)))) return prior
  try {
    const receipt = await api.sessions.inspectInput({ kind: 'agent', hostId, agentSessionId, run }, key, true)
    if (receipt && matches(receipt)) {
      if (originalQueue) consumeInputReceipt(agentSessionId, receipt)
      const observed = result(receipt)
      if (observed && (prior?.kind !== 'confirmed' || observed.kind === 'confirmed')) return observed
    }
  } catch (error) {
    if (!prior) throw error
    return { ...prior, message: prior.message + ' The latest receipt check failed. Check the original request again.' }
  }
  return prior ?? unknown('Delivery to the original Mote is unconfirmed. Check the original request. Nothing was resent.')
}

export async function createRecoveryAgent(source: RecoverySource, mode: 'analyze', executorId: string,
  historySource: 'captured' | 'native', current: () => boolean): Promise<RecoveryActionResult> {
  const requestId = await recoveryOperationId(source, mode)
  assertSource(source, current)
  const original = await inspectRecoveryRequest(source, mode)
  if (original) return original
  assertSource(source, current)
  const state = useAppStore.getState()
  if (Object.values(state.agentSteerQueues).some(queue => queue.some(entry => entry.operationId === requestId))) {
    throw new Error('This analysis already belongs to a retained Mote message. Check that original message instead of creating another Agent.')
  }
  if (!executorId || !state.config?.executors[executorId]) throw new Error('Choose an exact configured Executor before creating an Agent.')
  const scratch = state.config.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID)
  const topics = scratchTopicsForWorkspace(state.scratchTopicSnapshots, scratch) ?? []
  const catalog = spatialCatalog(state, topics)
  const location = catalog.locations.find(item => item.tabId === source.tabId && item.regionId === source.regionId &&
    item.displayWorkspaceId === source.displayWorkspaceId && (!source.groupId || item.groupId === source.groupId))
  if (!location?.spaceId || !location.zoneId) throw new Error('The original Project placement is unconfirmed. Its Session and work remain; re-read the same Project before creating a new Agent.')
  const result = await state.executeControl({ schemaVersion: 5, requestId, operation: 'agent.open', focus: false,
    destination: { spaceId: location.spaceId, zoneId: location.zoneId, displayWorkspaceId: location.displayWorkspaceId, groupId: location.groupId, newTab: true },
    content: { kind: 'new-agent', executorId, prompt: getAmuxProtocolTemplate('agent-recovery-task', 'analyze') }
  }, undefined, { agentMuxNote: recoveryReferenceNote(source, mode, historySource), authorize: () => current() && ownsRecoverySource(source), recovery: {
    hostId: source.hostId, agentSessionId: source.agentSessionId, tabId: source.tabId, regionId: source.regionId, mode, historySource, executorId
  } })
  if (result.operation !== 'agent.open') throw new Error('Creation returned another operation; its result is unknown. Check the original request.')
  return { requestId, report: result, kind: result.outcome === 'opened' ? 'confirmed' : 'unknown', message: result.outcome === 'opened'
    ? 'New analysis Agent created in a separate Tab. The original Session is retained.'
    : `Creation is unconfirmed. ${result.issues.map(item => item.message).join(' ')}` }
}

/**
 * Start a separate Session with the original execution context. The original input and its receipts stay put.
 */
export async function startNewConversation(source: RecoverySource, expected: { executorId: string; runId: string }, current: () => boolean): Promise<RecoveryActionResult> {
  const requestId = await recoveryOperationId(source, 'start-new')
  assertSource(source, current)
  const original = await inspectRecoveryRequest(source, 'start-new')
  if (original && (original.report?.agent || !unissuedRecoveryStart(useAppStore.getState().spatialRequests[requestId]))) return original
  assertSource(source, current)
  const state = useAppStore.getState()
  const session = state.sessions.find(item => item.id === source.agentSessionId)
  const { executorId, runId } = expected
  if (!canStartNewConversationBeside(session) || session.executorId !== executorId || session.control.run.runId !== runId)
    throw new Error('The original Run or recovery state changed. Re-read that Session to see its current actions.')
  if (session.toolExecution)
    throw new Error('The original work uses a separate tool Workspace. Choose an explicit tool Workspace for a new Agent, or use Take over to review the original work.')
  const launchOptions = session.launchOptions ? structuredClone(session.launchOptions) : undefined
  const hostId = session.control.hostId
  const executorRevision = state.config?.hosts.find(host => host.id === hostId)?.kind === 'ssh' ? session.creation?.executorRevision : undefined
  const scratch = state.config?.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID)
  const catalog = spatialCatalog(state, scratchTopicsForWorkspace(state.scratchTopicSnapshots, scratch) ?? [])
  const location = catalog.locations.find(item => item.tabId === source.tabId && item.regionId === source.regionId &&
    item.displayWorkspaceId === source.displayWorkspaceId && (!source.groupId || item.groupId === source.groupId))
  if (!location?.zoneId) throw new Error('The original Project placement is unconfirmed. Its Session and work remain; re-read the same Project before starting a new conversation.')
  const zones = catalog.zones.filter(zone => zone.hostId === session.control.hostId && zone.directoryPath === session.workspacePath)
  const zone = zones.find(item => item.zoneId === location.zoneId) ?? (zones.length === 1 ? zones[0] : undefined)
  if (!zone) throw new Error('The original execution location is unconfirmed. Re-read its Project; the original Session and draft are kept.')
  const ownsExecution = () => {
    const latest = useAppStore.getState().sessions.find(item => item.id === source.agentSessionId)
    return current() && ownsRecoverySource(source) && canStartNewConversationBeside(latest) && !latest.toolExecution &&
      latest.control.run.runId === runId && latest.executorId === executorId && latest.control.hostId === hostId &&
      latest.workspacePath === session.workspacePath && dequal(latest.launchOptions, launchOptions)
  }
  // The source Session supplies execution; its current display only places the new Tab.
  // The original Host's launch owner validates its Executor, including remote-only templates.
  const result = await state.executeControl({ schemaVersion: 5, requestId, operation: 'agent.open', focus: true,
    destination: { zoneId: zone.zoneId, displayWorkspaceId: location.displayWorkspaceId,
      groupId: location.groupId, newTab: true },
    content: { kind: 'new-agent', executorId, ...(launchOptions ? { launchOptions } : {}) }
  }, undefined, { besideTabId: source.tabId, ...(executorRevision ? { executorRevision } : {}), authorize: launch => {
    if (!ownsExecution()) return false
    if (!launch) return true
    const executionPath = launch.scratchTopicId === undefined ? launch.workspacePath : launch.expectedTopicPath
    return launch.hostId === hostId && executionPath === session.workspacePath &&
      launch.executorId === executorId && launch.executorRevision === executorRevision && dequal(launch.launchOptions, launchOptions)
  }, recovery: {
    hostId: source.hostId, agentSessionId: source.agentSessionId, tabId: source.tabId, regionId: source.regionId, mode: 'start-new', executorId
  } })
  if (result.operation !== 'agent.open') throw new Error('Creation returned another operation; its result is unknown. Check the original request.')
  return { requestId, report: result, kind: result.outcome === 'opened' ? 'confirmed' : 'unknown', message: result.outcome === 'opened'
    ? 'A new conversation started beside the original. The original Session is kept.'
    : result.issues.map(item => item.message).join(' ') || 'Core has not confirmed the new Session yet.' }
}

export async function analyzeWithRecoveryMote(source: RecoverySource, target: RecoveryMoteTarget,
  historySource: 'captured' | 'native', current: () => boolean): Promise<RecoveryActionResult> {
  const requestId = await recoveryOperationId(source, 'analyze')
  assertSource(source, current)
  const state = useAppStore.getState()
  const previous = state.spatialRequests[requestId]
  if (previous && previous.recoveryInput?.phase !== 'unsent') return (await inspectRecoveryRequest(source, 'analyze'))!
  const { topicId, tabId, regionId, hostId, agentSessionId } = target
  const recipient = { topicId, tabId, regionId, hostId, agentSessionId }
  if (previous && (!previous.recoveryRecipient || !dequal(previous.recoveryRecipient, recipient) ||
      previous.recovery?.mode !== 'analyze' || previous.recovery.historySource !== historySource)) {
    throw new Error('The retained analysis belongs to a different recipient or history source. Continue the original request.')
  }
  if (Object.values(state.agentSteerQueues).some(queue => queue.some(entry => entry.operationId === requestId))) {
    throw new Error('The original message is already in its queue. Check that message without sending it again.')
  }
  const session = state.sessions.find(item => item.id === agentSessionId)
  if (!ownsRecoveryMote(target) || session?.kind !== 'agent' || session.control.agentSessionId !== agentSessionId)
    throw new Error('The chosen Mote input changed. Nothing was sent to a replacement target.')
  const expectedRun = { ...session.control.run }
  const binding: SpatialRequestBinding = { requestId, inputDigest: requestId, operation: 'agent.message', createAgent: false,
    agentSessionId, executionHostId: hostId, tabId, regionId, target: { tabId, regionId },
    recovery: { hostId: source.hostId, agentSessionId: source.agentSessionId, tabId: source.tabId, regionId: source.regionId,
      mode: 'analyze', historySource }, recoveryRecipient: recipient, recoveryInput: { phase: 'reserved', expectedRun } }
  const saved = await retainRecoveryMessageIntent(binding, previous)
  if (!saved) return (await inspectRecoveryRequest(source, 'analyze'))!
  // Only this caller can prove that this reservation never crossed the queue boundary.
  // Once handed off, an exception, a vanished row or a failed observation grants no replay.
  try {
    if (!saved.clientStateWritten) throw new Error(saved.reason ?? 'The original recipient reference could not be saved.')
    assertSource(source, current)
    const latest = useAppStore.getState()
    const owner = latest.sessions.find(item => item.id === agentSessionId)
    if (latest.spatialRequests[requestId] !== binding || !ownsRecoveryMote(target) || owner?.kind !== 'agent' ||
      owner.control.agentSessionId !== agentSessionId || !dequal(owner.control.run, expectedRun)) {
      throw new Error('The chosen Mote or Run changed. Nothing was sent to a replacement target.')
    }
    const note = recoveryReferenceNote(source, 'analyze', historySource) + '\n\nChosen analysis recipient: ' + JSON.stringify(recipient)
    if (!latest.enqueueAgentSteer(agentSessionId, getAmuxProtocolTemplate('agent-recovery-task', 'analyze'),
      undefined, requestId, 'manual', note, { awaitingExplicitSend: true })) throw new Error('The chosen Mote could not queue this request.')
  } catch (error) {
    useAppStore.setState(snapshot => snapshot.spatialRequests[requestId] === binding &&
      !snapshot.agentSteerQueues[agentSessionId]?.some(item => item.operationId === requestId)
      ? { spatialRequests: { ...snapshot.spatialRequests, [requestId]: { ...binding, recoveryInput: { phase: 'unsent' } } } }
      : snapshot)
    throw error
  }
  await useAppStore.getState().sendQueuedAgentSteer(agentSessionId, requestId)
  return readRecoveryDelivery(binding, false)
}
