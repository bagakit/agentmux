import { navigationProjectId } from '../lib/inbox-navigation'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { SCRATCH_WORKSPACE_ID, scratchTopicLogicalPath } from '@agentmux/host/mote-model'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { isKnowledgeTopicInBindings } from '@agentmux/host/topic-categories'
import { useScratchTopics } from '../hooks/useScratchTopics'
import { contentSlotPresentation } from '../lib/surface-tool-dock'
import { useAppStore } from '../store'
import { confirmedScratchTopicPhysicalPath } from '../lib/scratch-topic-snapshots'
import type { FileExplorerRevealRequest } from './FileExplorer'
import { topicKnowledgeProject, type TopicKnowledgeDrafts } from './TopicKnowledgeDrafts'
import { TopicNavigationPanel } from './TopicNavigationPanel'
import { useDesktopProjectCatalog } from '../lib/project-topic-navigation'
import { useWorkspaceZoneContext } from '../lib/workspace-zone-context'
import { useProjectKnowledgeAccess } from './ProjectKnowledgeAccess'
import { ProjectViewLinks } from './ProjectViewLinks'
import { WorkspaceZonesPanel } from './WorkspaceZonesPanel'
import { WorkspaceFilesFrame, type WorkspaceFileActions } from './WorkspaceFilesFrame'
import { TOPIC_DIRECTORY_INITIAL_VIEW_DEFAULT } from '../../../shared/contracts'

const ThemeActionRefreshIcon = semanticIconComponent('action.refresh')


/** Topic/Category observations and original directory scope belong to this assembly. */
export function TopicFilesTool({ workspace, visible, isScratch, topicId, onOpenPath, onOpenTerminal, actions, drafts }: WorkspaceFileActions & {
  isScratch: boolean; topicId?: string | null | undefined; actions: ReactNode; drafts?: TopicKnowledgeDrafts | undefined
}) {
  const choice = useAppStore(state => state.workbenchSpaceSelection?.workspaceId === workspace.id ? state.workbenchSpaceSelection : null)
  const scratch = useAppStore(state => state.config?.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID))
  const { topics } = useScratchTopics(scratch?.id ?? null, visible)
  const bindings = useAppStore(state => state.spaceZoneBindings)
  const initialView = useAppStore(state => state.config?.topicDirectoryInitialView ?? TOPIC_DIRECTORY_INITIAL_VIEW_DEFAULT)
  const viewRequest = useAppStore(state => state.topicDirectoryViewRequest?.workspaceId === workspace.id ? state.topicDirectoryViewRequest : null)
  const selectedTopicId = topicId ?? choice?.topicId
  const topic = selectedTopicId ? topics?.find(item => item.id === selectedTopicId && (isKnowledgeTopicInBindings(item, bindings) || Object.values(bindings).some(binding => binding.topicId === item.id && (binding.contentKind === 'topic' || binding.contentKind === 'mote')))) : undefined
  const categorySpaceId = topicKnowledgeProject(workspace, useAppStore(state => state.workbenchSpaceSelection?.workspaceId === workspace.id ? navigationProjectId(state) : undefined))
  const [reveal, setReveal] = useState<{ selection: string | null; categorySpaceId: string | undefined; request: FileExplorerRevealRequest }>()
  useEffect(() => setReveal(undefined), [selectedTopicId, workspace.id, categorySpaceId])
  const revealRequest = reveal?.request.workspaceId === workspace.id && reveal.selection === (selectedTopicId ?? null) && reveal.categorySpaceId === categorySpaceId ? reveal.request : undefined
  const fileTopic = revealRequest ? topics?.find(item => scratchTopicLogicalPath(workspace, item) === revealRequest.path) : topic
  const rootPath = revealRequest?.path ?? (fileTopic && scratch ? scratchTopicLogicalPath(scratch, fileTopic) : null)
  const confirmedPhysicalPath = fileTopic && scratch ? confirmedScratchTopicPhysicalPath(scratch, fileTopic) : null
  const fileTargetConfirmed = Boolean((selectedTopicId || revealRequest) && fileTopic && rootPath !== null && confirmedPhysicalPath)
  const context = useWorkspaceZoneContext(workspace)
  const catalog = useDesktopProjectCatalog()
  const selectedZone = context.zones.find(zone => zone.zoneId === context.selectedZoneId)
  const member = selectedZone && catalog.byZone.get(selectedZone.zoneId)
  const managed = fileTargetConfirmed && member?.source === 'managed' && member.topicId === fileTopic?.id &&
    member.spaceIds.includes(context.spaceId) && context.files?.workspace.id === workspace.id &&
    context.files.directoryPath === confirmedPhysicalPath && context.files.rootPath === rootPath
  const { panel, toggle, onAddKnowledge } = useProjectKnowledgeAccess(workspace, context, managed)
  const requestId = useRef(0)
  const presentation = contentSlotPresentation(isScratch)
  const frame = (content: ReactNode) => <WorkspaceFilesFrame workspace={workspace} fileTopic={fileTopic} visible={visible} presentation={presentation}
    directoryFirst={presentation.showTopics} title={presentation.showTopics ? 'Files' : fileTopic?.title ?? workspace.name}
    subtitle={presentation.showTopics ? fileTopic?.title ?? (selectedTopicId ? undefined : workspace.name) : workspace.branch}
    contextPath={fileTargetConfirmed ? confirmedPhysicalPath : null}
    showExplorer={Boolean(selectedTopicId || revealRequest)}
    actions={fileTargetConfirmed ? <>{toggle}{actions}</> : null}
    explorer={{ rootPath: rootPath ?? '', rootLabel: fileTopic?.title ?? workspace.name, revealRequest, onAddKnowledge, onOpenPath, onOpenTerminal }}
    fileIssue={(selectedTopicId || revealRequest) && !fileTargetConfirmed ? <div className="surface-inline-error" role="status">The selected object's file root is not confirmed. Its original workface is kept.
      {scratch ? <IconButton type="button" aria-label="Retry directory discovery" title="Retry directory discovery" onClick={() => void useAppStore.getState().refreshScratchTopics(scratch.id, true)}><ThemeActionRefreshIcon size={13} /></IconButton> : null}</div> : undefined}>
    {content}
  </WorkspaceFilesFrame>
  return presentation.showTopics ? frame(<>
    <div className="workspace-zone-content" style={panel ? { display: 'none' } : undefined}>
      <TopicNavigationPanel workspace={workspace} topic={topic} selectedTopicId={selectedTopicId} initialView={initialView}
        linkedViews={selectedZone && member?.source === 'managed' ?
          <ProjectViewLinks key={JSON.stringify([context.spaceId, selectedZone.zoneId])}
            workspace={workspace} context={context} source={selectedZone} observedRepoPath={null} /> : null}
        requestedView={viewRequest?.view} requestNonce={viewRequest?.nonce}
        topics={topics ?? []} drafts={drafts} categorySpaceId={categorySpaceId} visible={visible && !panel} onRevealDirectory={path => {
          setReveal({ selection: selectedTopicId ?? null, categorySpaceId, request: { workspaceId: workspace.id, path, requestId: ++requestId.current } })
          useAppStore.getState().setExplorerCollapsed(workspace.id, false)
        }} />
    </div>
    {panel}
  </>) : frame(<WorkspaceZonesPanel workspace={workspace} visible={visible} onManageWorktrees={() => {
      useAppStore.getState().setWorkspaceGitView('branches')
      useAppStore.getState().setWorkspaceTool('git')
    }} />)
}
