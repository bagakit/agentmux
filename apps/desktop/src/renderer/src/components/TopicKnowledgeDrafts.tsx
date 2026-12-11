import { useLayoutEffect, useRef, useState } from 'react'
import type { TopicKnowledge, TopicKnowledgeResource } from '@agentmux/core/control'
import { directoryIdentity } from '../../../shared/space-addresses'
import type { ScratchTopicSnapshot, WorkspaceRecord } from '../../../shared/contracts'
import { topicContentZoneId } from '@agentmux/host/topic-categories'
import { TopicKnowledgeEditor, type KnowledgeEditTarget } from './TopicKnowledgeEditor'

type Draft = { scope: string; target: KnowledgeEditTarget }
type Saved = { scope: string; entry: TopicKnowledge; resource: TopicKnowledgeResource }

export function topicSnapshotResource(workspace: WorkspaceRecord, topic?: ScratchTopicSnapshot): TopicKnowledgeResource | null {
  return topic?.physicalDirectoryPath && topic.identityDirectoryPath ? {
    hostId: workspace.hostId, workspaceId: workspace.id, workspacePath: workspace.path,
    zoneId: topicContentZoneId(workspace, topic), zonePath: topic.physicalDirectoryPath
  } : null
}
export function topicKnowledgeProject(workspace: WorkspaceRecord, spaceId?: string | null) {
  return spaceId && spaceId !== directoryIdentity(workspace.hostId, workspace.path) ? spaceId : undefined
}
export function topicKnowledgeScope(workspace: WorkspaceRecord, topicId?: string | null, topic?: ScratchTopicSnapshot, spaceId?: string) {
  // An exact Topic keeps its draft across display links. Search editors belong
  // to the Project that opened them, including a distinct all-Topics search.
  if (!topicId) return JSON.stringify([workspace.hostId, workspace.id, workspace.path, null, spaceId ?? null])
  const resource = topicSnapshotResource(workspace, topic)
  return JSON.stringify([workspace.hostId, workspace.id, workspace.path, topicId ?? null, resource?.zoneId ?? null, resource?.zonePath ?? null])
}

/** The draft belongs to the Files surface, above the navigation panels that are replaced. */
export function useTopicKnowledgeDrafts(activeScope: string | null) {
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [saved, setSaved] = useState<Saved | null>(null)
  const currentScope = useRef(activeScope)
  useLayoutEffect(() => { currentScope.current = activeScope; setSaved(null) }, [activeScope])

  function open(scope: string, target: KnowledgeEditTarget) {
    setDrafts(previous => previous.some(draft => draft.scope === scope) ? previous : [...previous, { scope, target }])
  }

  return {
    open,
    saved: saved?.scope === activeScope ? saved : undefined,
    editors: drafts.map(draft => <TopicKnowledgeEditor key={draft.scope} target={draft.target}
      presented={draft.scope === activeScope}
      onClose={() => setDrafts(previous => previous.filter(candidate => candidate !== draft))}
      onSaved={entry => {
        if (currentScope.current === draft.scope && draft.target.expectedResource) setSaved({ scope: draft.scope, entry, resource: draft.target.expectedResource })
      }} />),
  }
}

export type TopicKnowledgeDrafts = ReturnType<typeof useTopicKnowledgeDrafts>
