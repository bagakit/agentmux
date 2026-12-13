import type { AgentTimelineSnapshot, AppConfig, SessionSnapshot, WorkspaceRecord } from '../../../shared/contracts'
import type { ConversationSenderDetails, ConversationSpeaker, DescribeSpeaker } from '@agentmux/client-ui/conversation-speaker'
import type { DemandRecord } from './global-demand-board'
import { agentDisplayName, topicIdForSession, workspaceForSession } from './workbench-tabs'
import { firstPromptFromTimeline } from '@agentmux/client-ui/display-name'
import { projectWorkspaces, workspaceProjectId, type WorkspaceProject } from './workspace-projects'
import { sessionPresentationById, sessionPresentationSettings } from './session-presentation'
import { scratchTopicKind, scratchTopicsForConfig, scratchTopicsForWorkspace, type ScratchTopicsSnapshot } from './scratch-topic-snapshots'
import { topicSpaceIconTarget, type SpaceIconOverrides } from './space-object-appearance'
import type { MoteConversationIdentity } from './mote-conversation-identity'
import type { SpaceZoneBindings } from '../../../shared/space-addresses'

/** Desktop appearance stays outside the shared UI's speaker identity contract. */
export type FocusDescribeSpeaker = (speaker: ConversationSpeaker) => ReturnType<DescribeSpeaker> & { mote?: MoteConversationIdentity; executorId?: string }

type SpeakerSnapshot = {
  sessions: readonly SessionSnapshot[]
  workspaces: readonly WorkspaceRecord[]
  agentNames: Readonly<Record<string, string>>
  timelines?: Readonly<Record<string, AgentTimelineSnapshot>> | undefined
  config?: AppConfig | null
  scratchTopicSnapshots?: Readonly<Record<string, ScratchTopicsSnapshot>>
  spaceObjectIcons?: Readonly<SpaceIconOverrides>
  spaceZoneBindings?: SpaceZoneBindings
}

/** The reading surface's identity dependencies, scoped to its actual speakers. */
export function createConversationSpeakerFactsSelector(speakerIds: readonly string[]) {
  let previous: readonly unknown[] | undefined
  let value: readonly unknown[] = []
  return (state: { sessions: readonly SessionSnapshot[]; config: AppConfig | null;
    agentNames: Readonly<Record<string, string>>; timelines: Readonly<Record<string, AgentTimelineSnapshot>> }): readonly unknown[] => {
    const sessions = sessionPresentationById(state.sessions)
    const membership = sessionPresentationSettings(state)?.workspaces
    const facts: unknown[] = [membership]
    for (const id of speakerIds) {
      const sender = sessions.get(id)
      const timeline = state.timelines[id]
      facts.push(state.agentNames[id], sender?.kind, sender?.label, sender?.hostId, sender?.workspacePath,
        sender?.kind === 'agent' ? sender.providerId : undefined, sender?.kind === 'agent' ? sender.executorId : undefined,
        timeline, timeline?.revision, timeline?.items, timeline?.items.length)
    }
    if (previous && facts.every((fact, i) => fact === previous![i])) return value
    previous = facts
    // The original project resolver also consumes sibling order/closeout when
    // choosing a preferred workface. Preserve that immutable metadata boundary.
    value = [membership, ...speakerIds.flatMap(id => {
      const sender = sessions.get(id)
      if (!sender || sender.kind !== 'agent') return [id, state.agentNames[id]]
      const workspaces = membership ?? []
      const workspace = workspaces.find(item => item.hostId === sender.hostId && item.path === sender.workspacePath)
      const projectRoot = workspace ? workspaces.find(item => item.hostId === workspace.hostId &&
        item.path === (workspace.repoPath ?? workspace.path) && item.kind === 'folder') : undefined
      return [id, state.agentNames[id], sender.label, sender.providerId, sender.executorId, sender.hostId, sender.workspacePath,
        firstPromptFromTimeline(state.timelines[id]), workspace?.id, workspace?.repoPath, workspace?.branch,
        workspace?.name, projectRoot?.id, projectRoot?.name]
    })]
    return value
  }
}

/** Cheap current identity only. Complete sender details and goals remain an explicit disclosure read. */
export function createConversationSpeakerMetadataReader(snapshot: SpeakerSnapshot) {
  const sessions = sessionPresentationById(snapshot.sessions)
  let projects: Map<string, WorkspaceProject> | undefined
  const sourceTopics = scratchTopicsForConfig(snapshot.config, snapshot.scratchTopicSnapshots)
  const contexts = new Map<string, { project: ConversationSenderDetails['project']; mote: MoteConversationIdentity | undefined }>()
  return (sessionId: string, promptTitle?: string): (Omit<ConversationSenderDetails, 'goals'> & { mote?: MoteConversationIdentity; executorId?: string }) | undefined => {
    const sender = sessions.get(sessionId)
    if (!sender || sender.kind !== 'agent') return undefined
    const resource = JSON.stringify([sender.hostId, sender.workspacePath])
    let context = contexts.get(resource)
    if (!context) {
      const workspace = snapshot.workspaces.find((item) =>
        item.hostId === sender.hostId && item.path === sender.workspacePath)
      const project = workspace ? (projects ??= new Map(projectWorkspaces(snapshot.workspaces).map(project => [project.id, project]))).get(workspaceProjectId(workspace)) : undefined
      const sourceWorkspace = workspaceForSession(snapshot.config ?? null, sender, sourceTopics)
      const topicId = topicIdForSession(snapshot.config ?? null, sender, sourceTopics)
      const topics = snapshot.scratchTopicSnapshots ? scratchTopicsForWorkspace(snapshot.scratchTopicSnapshots, sourceWorkspace) : null
      const topic = topicId ? topics?.find(item => item.id === topicId) : undefined
      const target = sourceWorkspace && topicId && topic && !topic.readError && scratchTopicKind(topicId, topics) === 'mote'
        ? topicSpaceIconTarget(sourceWorkspace, topic, snapshot.spaceZoneBindings) : undefined
      const mote = target && sourceWorkspace && topic ? { workspaceId: sourceWorkspace.id, topicId: topic.id,
        objectKey: target.key, name: topic.title, icon: snapshot.spaceObjectIcons?.[target.key] ?? null } : undefined
      context = { mote, project: project ? { workspaceId: project.preferredWorkspaceId, name: project.name, path: project.repoPath,
        ...(workspace?.branch ? { branch: workspace.branch } : {}) } : undefined }
      contexts.set(resource, context)
    }
    return {
      sessionId: sender.id,
      label: agentDisplayName({ userName: snapshot.agentNames[sender.id],
        promptTitle, firstPrompt: promptTitle ? undefined : firstPromptFromTimeline(snapshot.timelines?.[sender.id]),
        fallbackLabel: sender.label, providerLabel: sender.providerId }),
      providerId: sender.providerId,
      ...(sender.executorId ? { executorId: sender.executorId } : {}),
      createdAt: sender.createdAt,
      ...(context.mote ? { mote: context.mote } : {}),
      ...(context.project ? { project: context.project } : {})
    }
  }
}

/** A single current read uses the same resolver as a batch menu. */
export function currentConversationSpeakerMetadata(sessionId: string, snapshot: SpeakerSnapshot) {
  if (sessionPresentationById(snapshot.sessions).get(sessionId)?.kind !== 'agent') return undefined
  return createConversationSpeakerMetadataReader(snapshot)(sessionId)
}

/** An explicit detail read over the existing Store snapshot and exact identity. */
export function currentConversationSenderDetails(sessionId: string,
  snapshot: SpeakerSnapshot & { demands: Readonly<Record<string, DemandRecord>> }): ConversationSenderDetails | undefined {
  const metadata = currentConversationSpeakerMetadata(sessionId, snapshot)
  if (!metadata) return undefined
  return { ...metadata, goals: Object.values(snapshot.demands).filter((goal) => goal.sessionIds.includes(sessionId))
    .map((goal) => ({ id: goal.id, title: goal.title })) }
}
