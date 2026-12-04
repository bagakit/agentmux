import { useOriginalFolderLabels } from '../lib/use-original-folder-labels'
import type { ReactNode } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { originalFolderSpaces } from '../../../shared/space-mount'
import { isOriginalSourceWorkspaceProjection, originalSourceEntryForSelection } from '../lib/original-space-navigation'
import { SelectorListHeader, SelectorRow } from './SelectorList'
import { acceptsMountedSnapshot } from '../lib/space-mount-view'
import { contentSlotPresentation } from '../lib/surface-tool-dock'
import { useWorkspaceZoneContext } from '../lib/workspace-zone-context'
import { openWorkspaceZoneFile, openWorkspaceZoneTerminal } from '../lib/workspace-zone-file-actions'
import { useAppStore } from '../store'
import { WorkspaceZonesPanel } from './WorkspaceZonesPanel'
import { WorkspaceChangesSummary } from './WorkspaceGitTool'
import { WorkspaceFilesFrame, type WorkspaceFileActions } from './WorkspaceFilesFrame'

const FOLDER_PRESENTATION = { ...contentSlotPresentation(false), fileTreeDefaultSize: 45 }

type ProjectFilesProps = WorkspaceFileActions & { actions: ReactNode }

export function ProjectFilesTool(props: ProjectFilesProps) {
  return isOriginalSourceWorkspaceProjection(props.workspace.id) ? <SourceProjectFiles {...props} /> : <WorkspaceProjectFiles {...props} />
}

const FolderIcon = semanticIconComponent('object.folder')
const SelectedIcon = semanticIconComponent('status.selected')

/** Source Zone ids and Host ids belong to the original Core. Never look them up in observer config. */
function SourceProjectFiles({ workspace, visible, actions }: ProjectFilesProps) {
  const source = useAppStore(state => originalSourceEntryForSelection(state, workspace.id))
  const observation = useAppStore(state => source && state.mountedSpaceObservations[source.key])
  const snapshot = observation?.snapshot
  const space = snapshot?.scope.space
  const folders = source && snapshot && space && acceptsMountedSnapshot(source.target, snapshot) && source.target.hostId === workspace.hostId
    ? originalFolderSpaces(workspace.hostId, snapshot.reference.runtimeId, { ...snapshot.scope, spaces: [space] }) : []
  const labels = useOriginalFolderLabels(folders, visible)
  const selected = folders.find(({ target, resource }) => target.zoneId === source?.target.zoneId &&
    target.workspaceId === source.target.workspaceId && resource.path === workspace.path)
  const choose = (folder: typeof folders[number]) => {
    const store = useAppStore.getState()
    if (source && observation && snapshot && originalSourceEntryForSelection(store, workspace.id) === source &&
        store.mountedSpaceObservations[source.key]?.snapshot === snapshot) {
      store.observeSpaceMount(folder.target, { snapshot, reading: observation.reading })
      store.openOriginalSpaceLocation(folder)
    }
  }
  return <WorkspaceFilesFrame workspace={workspace} visible={visible} presentation={FOLDER_PRESENTATION}
    title={workspace.name} subtitle={workspace.branch} actions={actions}
    explorer={{ rootLabel: workspace.name, rootPath: '' }}>
    <section className="workspace-zones-panel" aria-label="Original working directories">
      <SelectorListHeader title="Working directories" count={folders.length} />
      {!selected || observation?.error ? <div className="workspace-zones-notice" role="status">
        {observation?.error ?? (observation?.reading ? 'Reading original directories…' : 'Open this folder again on its original device to check its binding.')}
      </div> : null}
      <div className="workspace-zones-list" role="group" aria-label="Original folder bindings">
        {folders.map(folder => <div className="workspace-zone-item" key={folder.target.zoneId}>
          <button className="workspace-zone-entry" type="button" data-zone-id={folder.target.zoneId}
            aria-pressed={folder === selected} title={labels.get(folder.target.zoneId)?.detail ?? folder.resource.path} onClick={() => choose(folder)}>
            <SelectorRow leading={<FolderIcon size={14} aria-hidden="true" />}
              title={[labels.get(folder.target.zoneId)?.text, folder.resource.branch || folder.resource.path.split('/').filter(Boolean).at(-1) || folder.resource.name].filter(Boolean).join(' · ')}
              subtitle={<span className="workspace-zone-entry__path">{folder.resource.path}</span>}
              trailing={folder === selected ? <SelectedIcon size={12} aria-label="Selected Zone" /> : null} />
          </button>
        </div>)}
      </div>
    </section>
  </WorkspaceFilesFrame>
}

function WorkspaceProjectFiles({ workspace, visible, onOpenPath, onOpenTerminal, actions }: ProjectFilesProps) {
  const context = useWorkspaceZoneContext(workspace)
  const openGit = (view: 'changes' | 'branches') => {
    useAppStore.getState().setWorkspaceGitView(view)
    useAppStore.getState().setWorkspaceTool('git')
  }
  const zones = <WorkspaceZonesPanel workspace={workspace} visible={visible} onManageWorktrees={() => openGit('branches')}
    footer={context.resource ? <WorkspaceChangesSummary workspace={context.resource} active={visible} onOpen={() => openGit('changes')} /> : null} />
  if (!context.files) return <div className="workspace-tool-explorer workspace-tool-explorer--zones-only">
    {zones}
  </div>
  const files = context.files
  return <WorkspaceFilesFrame workspace={files.workspace} visible={visible} presentation={FOLDER_PRESENTATION}
    title={files.workspace.name} subtitle={files.workspace.branch} contextPath={files.directoryPath} actions={actions}
    explorer={{ rootPath: files.rootPath, rootLabel: files.workspace.name,
      onOpenPath: onOpenPath ?? (path => openWorkspaceZoneFile(workspace, path)),
      onOpenTerminal: onOpenTerminal ?? (path => openWorkspaceZoneTerminal(workspace, path)) }}>
    <div className="workspace-zone-content">
      {zones}
    </div>
  </WorkspaceFilesFrame>
}
