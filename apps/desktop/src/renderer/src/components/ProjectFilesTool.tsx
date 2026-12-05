import { originalPathHost, PathResource, usePathDisplay } from '../hooks/usePathDisplay'
import { currentFolder, listedFolder, folderGroups, useOriginalFolderLabels } from '../lib/use-original-folder-labels'
import { useState, type ReactNode } from 'react'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import type { ProjectKnowledgeSource } from '@agentmux/core/control'
import { fileExplorerContains } from '../lib/file-explorer-scope'
import { ProjectKnowledgePanel } from './ProjectKnowledgePanel'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { originalFolderSpaces } from '../../../shared/space-mount'
import { isOriginalSourceWorkspaceProjection, originalSourceEntryForSelection, originalSourceWorkspaceId } from '../lib/original-space-navigation'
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

const KnowledgeIcon = semanticIconComponent('object.bookmark')
const FolderIcon = semanticIconComponent('object.folder')
const RefreshIcon = semanticIconComponent('action.refresh')
const SelectedIcon = semanticIconComponent('status.selected')

/** Source Zone ids and Host ids belong to the original Core. Never look them up in observer config. */
function SourceProjectFiles({ workspace, visible, actions }: ProjectFilesProps) {
  const displayPath = usePathDisplay()
  const source = useAppStore(state => originalSourceEntryForSelection(state, workspace.id))
  const observation = useAppStore(state => source && state.mountedSpaceObservations[source.key])
  const snapshot = observation?.snapshot
  const space = snapshot?.scope.space
  const folders = source && snapshot && space && acceptsMountedSnapshot(source.target, snapshot) && source.target.hostId === workspace.hostId
    ? originalFolderSpaces(workspace.hostId, snapshot.reference.runtimeId, { ...snapshot.scope, spaces: [space] }) : []
  const pathHost = ({ target, resource }: typeof folders[number]) => target.hostId === 'local'
    ? resource.hostId : originalPathHost(target.reference.runtimeId, resource.hostId)
  const groups = folderGroups(folders)
  const { directory, retry } = useOriginalFolderLabels(groups, visible)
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
  const group = groups.find(items => selected && items.includes(selected))
  const current = group && currentFolder(group, directory)
  const fileWorkspace = current && current !== selected ? { ...workspace, id: originalSourceWorkspaceId(current.target),
    name: current.resource.name, ...(current.resource.branch ? { branch: current.resource.branch } : {}) } : workspace
  const counts = new Map<boolean | undefined, number>()
  for (const item of group ?? []) {
    const kind = listedFolder(item, directory)
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  const details = <>
    {!selected || observation?.error ? <div className="workspace-zones-notice" role="status">
      {observation?.error ?? (observation?.reading ? 'Reading original directories…' : 'Open this folder again on its original device to check its binding.')}
    </div> : null}
    {group && group.length > 1 ? <details className="original-folder-choices" key={selected?.target.zoneId}>
      <summary>{current ? current === selected ? 'Workspace history' : 'Saved workspace · Current files' :
        directory ? 'Review workspaces' : 'Checking workspaces…'}</summary>
      {directory?.issue ? <span role="status">{directory.issue}</span> : null}
      {group.map(folder => {
        const listed = listedFolder(folder, directory)
        const title = listed === undefined ? 'Workspace' : listed ? 'Current workspace' : 'Saved workspace'
        const tabs = snapshot?.scope.tabs.filter(tab => tab.zoneId === folder.target.zoneId && tab.workspaceId === folder.target.workspaceId)
        const identity = folder.resource.id + ' · ' + folder.target.zoneId
        return <button type="button" key={folder.target.zoneId} title={displayPath(folder.resource.path, pathHost(folder)) + '\n' + identity} aria-description={identity}
          aria-pressed={folder === selected} data-zone-id={folder.target.zoneId} onClick={() => choose(folder)}>
          <span>{title}{tabs?.length ? ' · ' + tabs.length + (tabs.length === 1 ? ' tab' : ' tabs') : ''}</span>
            {(counts.get(listed) ?? 0) > 1 ? <small>{folder.resource.id}</small> : null}
          {folder === selected ? <SelectedIcon size={12} aria-hidden="true" /> : null}
        </button>
      })}
      <button type="button" className="original-folder-refresh" onClick={retry}><RefreshIcon size={12} aria-hidden="true" />Check folder</button>
    </details> : null}
  </>
  return <PathResource.Provider value={selected ? { carrier: workspace.hostId, hostId: pathHost(selected) } : null}>
    <WorkspaceFilesFrame workspace={fileWorkspace} visible={visible} presentation={FOLDER_PRESENTATION}
      title={fileWorkspace.name} subtitle={fileWorkspace.branch} actions={actions} folderDetails={details}
      explorer={{ rootLabel: fileWorkspace.name, rootPath: '' }}>
      {groups.length > 1 ? <section className="workspace-zones-panel" aria-label="Original working directories">
        <SelectorListHeader title="Working directories" count={groups.length} />
        <div className="workspace-zones-list" role="group" aria-label="Original folder bindings">
          {groups.map(items => {
            const chosen = selected && items.includes(selected)
            const folder = currentFolder(items, directory) ?? (chosen ? selected : undefined)
            const resource = items[0]!.resource
            const path = displayPath(resource.path, pathHost(items[0]!))
            if (!folder) return <details className="original-folder-choices" key={items[0]!.target.zoneId}>
              <summary>{path}</summary>
              {items.map(item => <button key={item.target.zoneId} type="button" onClick={() => choose(item)}>{item.resource.id}</button>)}
              <button type="button" className="original-folder-refresh" onClick={retry}><RefreshIcon size={12} aria-hidden="true" />Check folder</button>
            </details>
            return <div className="workspace-zone-item" key={folder.target.zoneId}>
              <button className="workspace-zone-entry" type="button" data-zone-id={folder.target.zoneId}
                aria-pressed={!!chosen} title={path} onClick={() => choose(folder)}>
                <SelectorRow leading={<FolderIcon size={14} aria-hidden="true" />}
                  title={resource.branch || resource.path.split('/').filter(Boolean).at(-1) || resource.name}
                  subtitle={<span className="workspace-zone-entry__path">{path}</span>}
                  trailing={chosen ? <SelectedIcon size={12} aria-label="Selected Zone" /> : null} />
              </button>
            </div>
          })}
        </div>
      </section> : null}
    </WorkspaceFilesFrame>
  </PathResource.Provider>
}

function WorkspaceProjectFiles({ workspace, visible, onOpenPath, onOpenTerminal, actions }: ProjectFilesProps) {
  const context = useWorkspaceZoneContext(workspace)
  const [knowledge,setKnowledge] = useState<{ spaceId: string; candidate: ProjectKnowledgeSource | null } | null>(null)
  const openGit = (view: 'changes' | 'branches') => {
    useAppStore.getState().setWorkspaceGitView(view)
    useAppStore.getState().setWorkspaceTool('git')
  }
  const knowledgeVisible = knowledge?.spaceId === context.spaceId && !!context.files && !!context.selectedZoneId
  const zones = <WorkspaceZonesPanel workspace={workspace} visible={visible && !knowledgeVisible} onManageWorktrees={() => openGit('branches')}
    footer={context.resource ? <WorkspaceChangesSummary workspace={context.resource} active={visible && !knowledgeVisible} onOpen={() => openGit('changes')} /> : null} />
  if (!context.files) return <div className="workspace-tool-explorer workspace-tool-explorer--zones-only">
    {zones}
  </div>
  const files = context.files
  const {selectedZoneId,spaceId} = context
  const resource = selectedZoneId ? { zoneId:selectedZoneId, hostId:files.workspace.hostId, workspaceId:files.workspace.id,
    workspacePath:files.workspace.path, zonePath:files.directoryPath } : null
  const show = knowledge?.spaceId === spaceId && resource
  const toggle = resource ? <IconButton type="button" aria-label="Project knowledge" title="Project knowledge"
    aria-pressed={!!show} onClick={()=>setKnowledge(show ? null : {spaceId,candidate:null})}><KnowledgeIcon size={13}/></IconButton> : null
  return <WorkspaceFilesFrame workspace={files.workspace} visible={visible} presentation={FOLDER_PRESENTATION}
    title={files.workspace.name} subtitle={files.workspace.branch} contextPath={files.directoryPath} actions={<>{toggle}{actions}</>}
    explorer={{ rootPath: files.rootPath, rootLabel: files.workspace.name,
      onAddKnowledge: resource ? (path,directory) => {
        if (!fileExplorerContains(files.rootPath,path,files.workspace.path)) {
          useAppStore.getState().reportError(new Error('Select a file inside the original working directory.'))
          return
        }
        const relative = files.rootPath ? path.slice(files.rootPath.length + 1) : path
        setKnowledge({spaceId,candidate:{ resource, path:relative || '.', kind:directory ? 'directory':'markdown' }})
      } : undefined,
      onOpenPath: onOpenPath ?? (path => openWorkspaceZoneFile(workspace, path)),
      onOpenTerminal: onOpenTerminal ?? (path => openWorkspaceZoneTerminal(workspace, path)) }}>
    <div className="workspace-zone-content" style={show ? {display:'none'} : undefined}>{zones}</div>
    {show ? <ProjectKnowledgePanel key={spaceId} workspace={workspace} resource={show} spaceId={spaceId} candidate={knowledge?.candidate ?? null}
      onClear={()=>setKnowledge(previous=>previous === knowledge ? {spaceId,candidate:null} : previous)} onClose={()=>setKnowledge(null)}/> : null}
  </WorkspaceFilesFrame>
}
