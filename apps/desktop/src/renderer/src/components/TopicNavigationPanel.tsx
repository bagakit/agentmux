import { type ReactNode, useEffect, useRef, useState } from 'react'
import { TOPIC_DIRECTORY_INITIAL_VIEW_DEFAULT, type ScratchTopicSnapshot, type TopicDirectoryInitialView, type WorkspaceRecord } from '../../../shared/contracts'
import { topicKnowledgeScope, useTopicKnowledgeDrafts, type TopicKnowledgeDrafts } from './TopicKnowledgeDrafts'
import { TopicKnowledgePanel } from './TopicKnowledgePanel'
import { WorkspaceTopicsPanel } from './WorkspaceTopicsPanel'
import { SurfaceModeSwitch } from './SurfaceModeSwitch'

/** Category directory and knowledge share the secondary surface; Chats live in the right Tab strip. */
export function TopicNavigationPanel({ workspace, topic, selectedTopicId, topics, categorySpaceId, linkedViews, visible, onRevealDirectory, drafts, initialView = TOPIC_DIRECTORY_INITIAL_VIEW_DEFAULT, requestedView, requestNonce }: {
  workspace: WorkspaceRecord
  topic?: ScratchTopicSnapshot | undefined
  selectedTopicId?: string | null | undefined
  topics: readonly ScratchTopicSnapshot[]
  categorySpaceId?: string | undefined
  linkedViews?: ReactNode
  visible: boolean
  drafts?: TopicKnowledgeDrafts | undefined
  onRevealDirectory(path: string): void
  initialView?: TopicDirectoryInitialView | undefined
  requestedView?: TopicDirectoryInitialView | undefined
  requestNonce?: number | undefined
}) {
  const [view, setView] = useState<TopicDirectoryInitialView>(initialView)
  const [knowledgeOpened, setKnowledgeOpened] = useState(initialView === 'knowledge')
  const lastRequestNonce = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (requestedView === undefined || requestNonce === undefined || lastRequestNonce.current === requestNonce) return
    lastRequestNonce.current = requestNonce
    if (requestedView === 'knowledge') setKnowledgeOpened(true)
    setView(requestedView)
  }, [requestNonce, requestedView])
  const restoringTopic = Boolean(selectedTopicId && !topic)
  const active = visible && view === 'knowledge'
  const scope = topicKnowledgeScope(workspace, selectedTopicId ?? topic?.id, topic, categorySpaceId)
  const localDrafts = useTopicKnowledgeDrafts(!drafts && active ? scope : null)
  const owner = drafts ?? localDrafts
  return <section className="topic-navigation-panel" aria-label="Topic directory and knowledge">
    <SurfaceModeSwitch value={view} active={visible} ariaLabel="Topic directory view"
      options={[{ value: 'topics', label: 'Topics', ariaLabel: 'Show Topics' }, { value: 'knowledge', label: 'Knowledge', ariaLabel: 'Show Knowledge' }]}
      onChange={next => { if (next === 'knowledge') setKnowledgeOpened(true); setView(next) }} />
    <div className="topic-navigation-panel__topics" hidden={view !== 'topics'} data-topics-visible={visible && view === 'topics' || undefined}>
      {linkedViews}
      <WorkspaceTopicsPanel workspace={workspace} categorySpaceId={categorySpaceId} visible={visible && view === 'topics'} onRevealDirectory={onRevealDirectory} />
    </div>
    {localDrafts.editors}
    {knowledgeOpened ? <div className="topic-navigation-panel__knowledge" hidden={view !== 'knowledge'} data-knowledge-visible={active || undefined}>
      {restoringTopic ? <div className="surface-inline-error" role="status">The selected Topic is still restoring. Its workface and Topic directory remain available.</div> : null}
      <TopicKnowledgePanel key={JSON.stringify([selectedTopicId ?? topic?.id, categorySpaceId])} workspace={workspace} topic={topic} topics={topics}
        categorySpaceId={categorySpaceId} active={active && !restoringTopic} restoring={restoringTopic}
        onEdit={target => owner.open(scope, target)} savedEntry={owner.saved} />
    </div> : null}
  </section>
}
