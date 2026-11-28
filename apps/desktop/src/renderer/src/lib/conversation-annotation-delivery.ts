import { formatConversationQuote } from '@agentmux/core/conversation-quote'
import type { ConversationAnnotation } from '@agentmux/client-ui/components/ConversationMessage'
import type { AgentMuxSpaceControlRequest } from '@agentmux/core/control'
import type { OpenHttpLinkOrigin } from './open-destination'
import { createConversationSpeakerMetadataReader } from './conversation-sender-details'
import { workspaceAgentOrderKey } from './workspace-agent-key'
import { scratchTopicKind, scratchTopicsForConfig } from './scratch-topic-snapshots'
import { topicIdForSession, workspaceForSession } from './workbench-tabs'
import { workspaceProjectId } from './workspace-projects'
import { sessionPresentationById, uniqueSessionPresentation } from './session-presentation'
import { spatialCatalog } from './space-agent-control'
import { useAppStore } from '../store'

type Snapshot = Pick<ReturnType<typeof useAppStore.getState>, 'config' | 'sessions' | 'agentNames' | 'timelines' | 'scratchTopicSnapshots' | 'spaceObjectIcons'>
export type AnnotationRecipient = { id: string; name: string; group: 'project' | 'mote' | 'other'; subject?: string;
  current: boolean; metadata: ReturnType<ReturnType<typeof createConversationSpeakerMetadataReader>> }

/** The displayed order is a reading preference. Only the Session catalogue supplies recipients. */
export function annotationRecipientOrder(document: Document, workspaceId: string | undefined, saved: readonly string[]) {
  const ranks = new Map<string, number>()
  if (!workspaceId) return ranks
  const lists = [...document.querySelectorAll<HTMLElement>('[data-agent-list-workspace]')].filter(list =>
    list.dataset.agentListWorkspace === workspaceId && !list.closest('[hidden], [inert], [aria-hidden="true"]'))
  if (lists.length === 1) {
    for (const row of lists[0]!.querySelectorAll<HTMLElement>('[data-agent-key]')) {
      const key = row.dataset.agentKey
      if (key && !ranks.has(key)) ranks.set(key, ranks.size)
    }
  }
  for (const key of saved) if (!ranks.has(key)) ranks.set(key, ranks.size)
  return ranks
}

/** Execution ownership determines recommendations; the displayed Tab never changes it. */
export function annotationRecipients(snapshot: Snapshot, sessionId: string, view: { only?: string; order?: ReadonlyMap<string, number> } = {}) {
  const sessions = sessionPresentationById(snapshot.sessions)
  const current = uniqueSessionPresentation(snapshot.sessions, sessionId)
  const topics = scratchTopicsForConfig(snapshot.config, snapshot.scratchTopicSnapshots)
  const workspace = current?.kind === 'agent' ? workspaceForSession(snapshot.config, current, topics) : undefined
  const projectId = workspace ? workspaceProjectId(workspace) : null
  const recipients: AnnotationRecipient[] = []
  const readMetadata = createConversationSpeakerMetadataReader({ ...snapshot, workspaces: snapshot.config?.workspaces ?? [] })
  const ranks = new Map<string, number>()
  const candidates = view.only === undefined ? sessions.values() : [sessions.get(view.only)]
  for (const session of candidates) {
    if (session?.kind !== 'agent' || uniqueSessionPresentation(snapshot.sessions, session.id) === null) continue
    const owner = workspaceForSession(snapshot.config, session, topics)
    const topicId = topicIdForSession(snapshot.config, session, topics)
    const isMote = topicId !== null && scratchTopicKind(topicId, topics) === 'mote'
    const metadata = readMetadata(session.id)
    const subject = workspaceAgentOrderKey(session)
    const rank = view.order?.get(subject)
    if (rank !== undefined) ranks.set(session.id, rank)
    recipients.push({ id: session.id, name: metadata?.label ?? session.label, current: session.id === sessionId, metadata, subject,
      group: isMote ? 'mote' : projectId && owner && workspaceProjectId(owner) === projectId ? 'project' : 'other' })
  }
  if ((!view.only || view.only === sessionId) && !recipients.some(item => item.id === sessionId)) recipients.unshift({ id: sessionId, name: sessionId, group: 'other', current: true, metadata: undefined })
  recipients.sort((left, right) => Number(right.current) - Number(left.current) ||
    (ranks.get(left.id) ?? Infinity) - (ranks.get(right.id) ?? Infinity) ||
    left.name.localeCompare(right.name) || left.id.localeCompare(right.id))
  return { workspace, recipients, sourceSessionId: current?.kind === 'agent' ? current.control.agentSessionId : sessionId }
}

/** One admitted creation intent, routed by exact execution and display identities. */
export function annotationCreationRequest(sessionId: string, origin: OpenHttpLinkOrigin, executorId: string,
  annotation: ConversationAnnotation, requestId: string): Extract<AgentMuxSpaceControlRequest, { operation: 'agent.open' }> {
  const state = useAppStore.getState()
  const { workspace } = annotationRecipients(state, sessionId, { only: sessionId })
  if (!workspace) throw new Error('原会话的执行项目尚未确认；批注已保留，请确认项目后再新建 Agent。')
  const topics = scratchTopicsForConfig(state.config, state.scratchTopicSnapshots) ?? []
  const catalog = spatialCatalog(state, topics)
  const source = sessionPresentationById(state.sessions).get(sessionId)
  const sourceId = source?.control.kind === 'agent' ? source.control.agentSessionId : undefined
  const sourceHost = source?.control.kind === 'agent' ? source.control.hostId : undefined
  const matches = catalog.locations.filter(item => item.displayWorkspaceId === origin.workspaceId &&
    item.groupId === origin.tabGroupId && item.tabId === origin.tabId && item.regionId === origin.regionId)
  const location = matches[0]
  const region = catalog.regions.find(item => item.tabId === origin.tabId && item.regionId === origin.regionId)
  if (!sourceId || matches.length !== 1 || !location?.zoneId || region?.kind !== 'agent' || region.agentSessionId !== sourceId ||
      region.execution && region.execution.hostId !== sourceHost) {
    throw new Error('原会话的显示位置已改变或尚未确认；批注已保留，不会使用其他位置。')
  }
  return { schemaVersion: 5, requestId, operation: 'agent.open', focus: false,
    destination: { zoneId: location.zoneId, displayWorkspaceId: location.displayWorkspaceId, groupId: location.groupId, newTab: true },
    content: { kind: 'new-agent', executorId, executionWorkspaceId: workspace.id, prompt: formatConversationQuote({ ...annotation, sourceSessionId: sourceId }) } }
}
