import { searchAgentMuxMetadata, agentMuxSearchSessionKey, type AgentMuxSearchSession, type AgentMuxSearchLocation, type AgentMuxSearchMatch } from '@agentmux/core/search'
import type { AgentMuxSpaceCatalog, AgentSessionHistoryDescriptor } from '@agentmux/core'
import type { AgentFocusHistoryEntry } from './agent-focus'
import type { FocusContext } from './focus-context'
import { focusProjectKey, type FocusProjectLane, type FocusRetainedProject } from './focus-project-lanes'

export const focusSearchContextKey = agentMuxSearchSessionKey
export type FocusSearchLocation = AgentMuxSearchLocation
export type FocusSearchMatch = AgentMuxSearchMatch

/** The structural catalog has no execution authority. Read each original Agent
 * Region once at the surface; unknown stays unknown, independent of SID count. */
export function focusSearchCatalog(catalog: AgentMuxSpaceCatalog, executionFor: (reference: {
 tabId: string; regionId: string; agentSessionId: string
}) => AgentMuxSpaceCatalog['regions'][number]['execution']): AgentMuxSpaceCatalog {
 return { ...catalog, regions: catalog.regions.map(region => region.kind === 'agent' && region.agentSessionId
  ? { ...region, execution: executionFor({ tabId: region.tabId, regionId: region.regionId, agentSessionId: region.agentSessionId }) }
  : region) }
}

/** Adapt already observed client facts; Core owns every matching and identity rule. */
export function searchFocus(query: string, input: {
 rows: readonly FocusContext[]; lanes: readonly FocusProjectLane[]; catalog: AgentMuxSpaceCatalog
 sources: readonly AgentSessionHistoryDescriptor[]; history: readonly AgentFocusHistoryEntry[]; retained: readonly FocusRetainedProject[]
}) {
 const sessions: AgentMuxSearchSession[] = input.rows.map(row => ({
  agentSessionId: row.id, hostId: row.hostId, kind: row.kind,
  workspaceId: row.workspaceId, workspacePath: row.workspacePath, topicId: row.topicId,
  title: row.name,
  identities: [row.runId, row.nativeSessionId, ...row.retainedRunIds ?? []].filter((id): id is string => Boolean(id)),
  text: [row.detail, row.recap?.text ?? '', row.stateLabel, row.providerId ?? ''],
  context: row.workspaceName ? [{ label: `Workspace: ${row.workspaceName}`, value: row.workspaceName }] : []
 }))
 const kinds = new Map<string, Set<FocusContext['kind']>>()
 for (const row of input.rows) { const key = JSON.stringify([row.hostId, row.id]), values = kinds.get(key) ?? new Set<FocusContext['kind']>(); values.add(row.kind); kinds.set(key, values) }
 for (const lane of input.lanes) for (const ref of lane.contextRefs) {
  const laneLabel = lane.objectKind === 'mote' ? `Mote: ${lane.name}` : lane.objectKind === 'topic' ? `Topic: ${lane.name}` : `Project: ${lane.name}`
  for (const kind of kinds.get(JSON.stringify([ref.hostId, ref.id])) ?? []) sessions.push({
   agentSessionId: ref.id, hostId: ref.hostId, kind,
   identities: [lane.workspaceId, lane.projectWorkspaceId, lane.topicId].filter((id): id is string => Boolean(id)),
   text: [],
   context: lane.name ? [{ label: laneLabel, value: lane.name }] : []
  })
 }
 for (const entry of input.history) if (entry.identity) {
  const saved = entry.identity
  const context: { label: string; value: string }[] = []
  if (saved.project?.name) context.push({ label: `Project: ${saved.project.name}`, value: saved.project.name })
  if (saved.branch) context.push({ label: `Branch: ${saved.branch}`, value: saved.branch })
  if (saved.topicId) context.push({ label: 'Topic', value: saved.topicId })
  sessions.push({
   agentSessionId: entry.sessionId, hostId: saved.hostId, kind: saved.kind,
   workspacePath: saved.workspacePath,
   title: saved.name,
   identities: [saved.project?.id, saved.topicId].filter((id): id is string => Boolean(id)),
   text: [],
   context
  })
 }
 const members = new Map<string, string[]>()
 for (const entry of input.history) if (entry.identity?.project) {
  const key = focusProjectKey(entry.identity.hostId, entry.identity.project.id), ids = members.get(key) ?? []
  ids.push(entry.sessionId); members.set(key, ids)
 }
 const result = searchAgentMuxMetadata(query, { sessions, catalog: input.catalog, sources: input.sources,
  projects: input.retained.map(project => ({ hostId: project.hostId, projectId: project.projectId, name: project.name, sessionIds: members.get(project.key) ?? [] })) })
 const contextKeys = new Set(result.sessions.map(session => agentMuxSearchSessionKey(session.hostId, session.agentSessionId, session.kind)))
 const rowKeys = new Set(input.rows.map(row => agentMuxSearchSessionKey(row.hostId, row.id, row.kind)))
 return { contextKeys, sessionMatches: result.sessionMatches, projectKeys: new Set(result.projects.map(project => focusProjectKey(project.hostId, project.projectId))),
  locations: result.locations, unplaced: result.unplaced, issue: result.issue,
  sources: query.trim() ? input.sources.filter(source => contextKeys.has(agentMuxSearchSessionKey(source.hostId, source.agentSessionId)) && !rowKeys.has(agentMuxSearchSessionKey(source.hostId, source.agentSessionId))) : [] }
}
