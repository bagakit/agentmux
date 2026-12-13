import { navigationProjectId } from '../lib/inbox-navigation'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useState } from 'react'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { selectedKnowledgeSources } from '../lib/topic-knowledge-actions'
import { useMoteWorkfaceScope } from '../lib/mote-workface'
import type { WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { useAppStore } from '../store'
import { TopicKnowledgeCapture } from './TopicKnowledgeEditor'
import { topicKnowledgeProject, topicKnowledgeScope, useTopicKnowledgeDrafts } from './TopicKnowledgeDrafts'
import { scratchTopicsScope } from '../lib/scratch-topic-snapshots'
import { TopicFilesTool } from './TopicFilesTool'
import { MoteFilesTool } from './MoteFilesTool'
import { ProjectFilesTool } from './ProjectFilesTool'
import type { WorkspaceFileActions } from './WorkspaceFilesFrame'

const CollectSourcesIcon = semanticIconComponent('action.collect-sources')


/** Select the original domain; common layout and business observations stay separate. */
export function WorkspaceFilesTool(props: WorkspaceFileActions & {
  isScratch: boolean; topicId?: string | undefined; reference?: WorkbenchProjectionSelection | null | undefined
}) {
  const { workspace, visible, topicId, isScratch } = props
  const choice = useAppStore(state => state.workbenchSpaceSelection?.workspaceId === workspace.id ? state.workbenchSpaceSelection : null)
  const selectedTopicId = topicId ?? choice?.topicId
  const project = topicKnowledgeProject(workspace, useAppStore(state => state.workbenchSpaceSelection?.workspaceId === workspace.id ? navigationProjectId(state) : undefined))
  const mote = useMoteWorkfaceScope(workspace.id, topicId, visible)
  const selectedTopic = useAppStore(state => {
    if (!selectedTopicId || !visible || !isScratch || mote) return undefined
    const snapshot = state.scratchTopicSnapshots[workspace.id]
    return snapshot?.scope === scratchTopicsScope(workspace) ? snapshot.topics?.find(topic => topic.id === selectedTopicId) : undefined
  })
  const drafts = useTopicKnowledgeDrafts(visible && isScratch && !mote ? topicKnowledgeScope(workspace, selectedTopicId, selectedTopic, project) : null)
  const [capture, setCapture] = useState<ReturnType<typeof selectedKnowledgeSources>>(null)
  const collect = <IconButton type="button" aria-label="Collect sources in a knowledge topic" title="Collect sources in a knowledge topic" onClick={() => {
    try {
      const target = selectedKnowledgeSources(workspace.id)
      if (!target) throw new Error('Choose a file, page or discussion to collect its reference in a knowledge topic.')
      setCapture(target)
    } catch (error) { useAppStore.getState().reportError(error) }
  }}><CollectSourcesIcon size={13} /></IconButton>
  return <>
    {drafts.editors}
    {capture ? <TopicKnowledgeCapture target={capture} onClose={() => setCapture(null)} /> : null}
    {mote ? <MoteFilesTool {...props} scope={mote} /> : isScratch || selectedTopicId ?
      <TopicFilesTool {...props} topicId={selectedTopicId} actions={collect} drafts={drafts} /> : <ProjectFilesTool {...props} actions={collect} />}
  </>
}
