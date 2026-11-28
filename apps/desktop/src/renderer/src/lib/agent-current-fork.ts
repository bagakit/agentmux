import type { AgentMuxAgentForkSource } from '@agentmux/core'
import type { AgentMuxSpaceCatalog, AgentMuxSpaceControlRequest } from '@agentmux/core/control'
import { spatialAgentOpenDocument, type AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import type { SessionSnapshot } from '../../../shared/contracts'
import type { SpatialRequestBinding } from '../../../shared/space-addresses'
import { OPEN_DESTINATIONS, type OpenDestination, type OpenHttpLinkOrigin } from './open-destination'
import type { AgentNewTabDestination } from './agent-new-tab-destination'
import type { AgentOperationSubject } from './agent-operation'
import { agentSessionPresentationIndex } from './session-presentation'

export type CurrentForkSession = Extract<SessionSnapshot, { kind: 'agent' }>
export type CurrentForkReview = {
  operationId: string
  hostId: string
  source: AgentMuxAgentForkSource
  origin: Partial<OpenHttpLinkOrigin> & { sessionId: string }
  placement: 'region' | 'session'
  /** A user's fork action: the first message the forked conversation receives. */
  derived?: { id: string; label: string; instruction: string }
  sideQuestion?: true
}
export const CURRENT_FORK_DESTINATIONS = OPEN_DESTINATIONS.filter(destination => destination !== 'system')

function forkSourceKey(host: string, source: AgentMuxAgentForkSource) {
  const native = source.expectedNativeHandle
  return JSON.stringify([host, source.agentSessionId, source.expectedRun.runId, native.providerId, native.sessionId, native.transcriptPath])
}

const forkOperationIndexes = new WeakMap<AgentMuxSpatialGraph, Map<string, string>>()

/** Scope the already-observed Core creation fact to its exact fork source and request. */
export function observedForkChild(sessions: readonly SessionSnapshot[], subject: AgentOperationSubject, operationId: string,
  binding: SpatialRequestBinding | undefined, graph: AgentMuxSpatialGraph | null) {
  let childId = binding?.requestId === operationId && binding.operation === 'agent.open' &&
    binding.forkSource?.agentSessionId === subject.agentSessionId && binding.executionHostId === subject.hostId
    ? binding.agentSessionId : undefined
  if (!childId && graph) try {
    const record = spatialAgentOpenDocument(graph).requests[operationId]
    if (record && 'forkSource' in record && record.forkSource?.agentSessionId === subject.agentSessionId &&
      record.requestId === operationId && record.execution.hostId === subject.hostId) childId = record.agentSessionId
  } catch { /* An unavailable admission cannot confirm a creation. */ }
  if (!childId || !subject.agentSessionId || childId === subject.agentSessionId) return null
  const matches = (agentSessionPresentationIndex(sessions).get(childId) ?? []).filter(child =>
    child.control.hostId === subject.hostId && child.control.agentSessionId === childId &&
    child.forkedFrom?.agentSessionId === subject.agentSessionId && child.creation?.createOperationId === operationId &&
    child.creation.persistence !== 'unconfirmed' && !child.creation.failure)
  return matches.length === 1 ? matches[0]! : null
}

export function retainedCoreForkOperation(session: CurrentForkSession | null, graph: AgentMuxSpatialGraph | null): string | null {
  if (!graph || session?.nativeHandle?.kind !== 'provider') return null
  let index = forkOperationIndexes.get(graph)
  if (!index) {
    index = new Map()
    try {
      for (const [operationId, record] of Object.entries(spatialAgentOpenDocument(graph).requests)) {
        if (record && 'forkSource' in record && record.forkSource?.expectedNativeHandle && record.forkSource.expectedRun &&
          record.execution?.hostId && operationId === record.requestId) index.set(forkSourceKey(record.execution.hostId, record.forkSource), operationId)
      }
    } catch { return null }
    forkOperationIndexes.set(graph, index)
  }
  return index.get(forkSourceKey(session.control.hostId, {
    agentSessionId: session.control.agentSessionId, expectedRun: session.control.run, expectedNativeHandle: session.nativeHandle
  })) ?? null
}

/** Original admitted intent survives remounts, including the window before a child Run exists. */
export function retainedCurrentForkOperation(session: CurrentForkSession | null,
  requests: Readonly<Record<string, SpatialRequestBinding>>): string | null {
  const handle = session?.nativeHandle
  if (!session || handle?.kind !== 'provider') return null
  const admitted = Object.entries(requests).filter(([key, binding]) => {
    const source = binding.forkSource, expected = source?.expectedNativeHandle
    return key === binding.requestId && binding.operation === 'agent.open' && binding.createAgent &&
      binding.executionHostId === session.control.hostId && (source?.agentSessionId === session.control.agentSessionId || source?.agentSessionId === session.id) &&
      source.expectedRun.runId === session.control.run.runId && expected?.providerId === handle.providerId &&
      expected.sessionId === handle.sessionId && expected.transcriptPath === handle.transcriptPath
  })
  // Original request order is a presentation choice; the receipt reader alone proves its outcome.
  return admitted.at(-1)?.[1].requestId ?? null
}

export function supportsCurrentFork(session: CurrentForkSession): boolean {
  return session.capabilities.providerFork?.current === true
}

/** Eligibility describes only this action; it never changes terminal availability. */
export function currentForkUnavailableReason(session: CurrentForkSession | null, origin: Partial<OpenHttpLinkOrigin>, readOnly: boolean, sessionSource = false): string | null {
  if (readOnly) return 'Fork is unavailable in this read-only view.'
  if (!session) return 'The source Agent Session has not been observed.'
  if (!supportsCurrentFork(session)) return 'This Provider does not support forking its current conversation.'
  if (session.nativeSourceObservation) return 'The current native conversation is unconfirmed. Check its source before forking.'
  if (session.nativeHandle?.kind !== 'provider') return 'The current native conversation identity has not been observed.'
  if (origin.sessionId && origin.sessionId !== session.id) return 'The source Agent identity changed.'
  if (!sessionSource && (!origin.tabId || !origin.regionId || !origin.tabGroupId)) {
    return 'Fork requires the exact original Tab, Group and Region.'
  }
  return null
}

export function reviewCurrentFork(session: CurrentForkSession, origin: Partial<OpenHttpLinkOrigin>, operationId: string, sessionSource = false, derived?: CurrentForkReview['derived']): CurrentForkReview {
  const reason = currentForkUnavailableReason(session, origin, false, sessionSource)
  if (reason) throw new Error(reason)
  return { operationId, hostId: session.control.hostId,
    source: { agentSessionId: session.control.agentSessionId, expectedRun: { ...session.control.run }, expectedNativeHandle: structuredClone(session.nativeHandle!) as AgentMuxAgentForkSource['expectedNativeHandle'] },
    origin: { ...origin, sessionId: session.id }, placement: sessionSource ? 'session' : 'region', ...(derived ? { derived: { ...derived } } : {}) }
}

export function currentForkSourceMatches(review: CurrentForkReview, session: CurrentForkSession | null): boolean {
  const handle = session?.nativeHandle, expected = review.source.expectedNativeHandle
  return Boolean(session && session.id === review.origin.sessionId && session.control.agentSessionId === review.source.agentSessionId && session.control.hostId === review.hostId &&
    session.control.run.runId === review.source.expectedRun.runId && !session.nativeSourceObservation &&
    supportsCurrentFork(session) && handle?.kind === 'provider' && handle.providerId === expected.providerId &&
    handle.sessionId === expected.sessionId && handle.transcriptPath === expected.transcriptPath)
}

function forkContent(review: CurrentForkReview): Extract<Extract<AgentMuxSpaceControlRequest, { operation: 'agent.open' }>['content'], { kind: 'fork-agent' }> {
  return { kind: 'fork-agent', source: structuredClone(review.source), ...(review.derived ? { prompt: review.derived.instruction } : {}) }
}

/** Both new Tabs and splits retain the exact original display occurrence and resource Zone. */
export function currentForkRequest(review: CurrentForkReview, session: CurrentForkSession | null,
  catalog: AgentMuxSpaceCatalog, destination: OpenDestination, focus: boolean, newTab?: AgentNewTabDestination): Extract<AgentMuxSpaceControlRequest, { operation: 'agent.open' }> {
  if (!currentForkSourceMatches(review, session)) throw new Error('The reviewed source conversation changed. Review its current identity before this fork.')
  if (destination === 'system') throw new Error('Fork requires a new Tab or a split destination.')
  if (review.sideQuestion && destination !== 'right') throw new Error('The side question requires the right split reviewed by the user.')
  if (review.placement === 'session') {
    if (destination !== 'tab' || !newTab) throw new Error('Choose an exact existing Space, Zone and Group for the new Tab. Splits require an original Region.')
    return { schemaVersion: 5, requestId: review.operationId, operation: 'agent.open',
      content: forkContent(review), destination: { ...newTab }, focus: false }
  }
  const origin = review.origin
  if (!origin.tabId || !origin.regionId || !origin.tabGroupId || !origin.workspaceId) throw new Error('The original fork Region address is incomplete. Its Agent is kept.')
  const region = catalog.regions.find(value => value.regionId === origin.regionId && value.tabId === origin.tabId)
  if (!region || region.kind !== 'agent' || region.agentSessionId !== review.source.agentSessionId || region.runId !== review.source.expectedRun.runId) {
    throw new Error('The original Region no longer contains the reviewed Agent Session and Run.')
  }
  const locations = catalog.locations.filter(value => value.regionId === origin.regionId && value.tabId === origin.tabId &&
    value.displayWorkspaceId === origin.workspaceId && value.groupId === origin.tabGroupId)
  const location = locations[0]
  if (!location?.zoneId || new Set(locations.map(value => JSON.stringify(value))).size !== 1) {
    throw new Error('The original display location or resource Zone is unknown. Inspect the original Region before forking.')
  }
  return { schemaVersion: 5, requestId: review.operationId, operation: 'agent.open',
    content: { ...forkContent(review), sourceRegion: { tabId: origin.tabId, regionId: origin.regionId,
      displayWorkspaceId: origin.workspaceId, groupId: origin.tabGroupId } },
    destination: { ...(location.spaceId ? { spaceId: location.spaceId } : {}), zoneId: location.zoneId,
      displayWorkspaceId: location.displayWorkspaceId, groupId: location.groupId,
      ...(destination === 'tab' ? { newTab: true } : { tabId: origin.tabId, regionId: origin.regionId,
        split: destination }) }, focus }
}
