import { useState } from 'react'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { ProjectKnowledgeSource } from '@agentmux/core/control'
import type { WorkspaceRecord } from '../../../shared/contracts'
import { fileExplorerContains } from '../lib/file-explorer-scope'
import type { WorkspaceZoneContext } from '../lib/workspace-zone-context'
import { useAppStore } from '../store'
import { ProjectKnowledgePanel } from './ProjectKnowledgePanel'

const KnowledgeIcon = semanticIconComponent('object.bookmark')

/** Both file trees hand Knowledge a path relative to the confirmed Zone. */
export function useProjectKnowledgeAccess(workspace: WorkspaceRecord, context: WorkspaceZoneContext, enabled = true) {
  const [request, setRequest] = useState<{ key: string; candidate: ProjectKnowledgeSource | null } | null>(null)
  const { selectedZoneId, spaceId, files } = context
  if (!enabled || !files || !selectedZoneId) return { panel: null, toggle: null, onAddKnowledge: undefined }
  const { workspace: original, rootPath, directoryPath } = files
  const resource = { zoneId: selectedZoneId, hostId: original.hostId, workspaceId: original.id,
    workspacePath: original.path, zonePath: directoryPath }
  const key = JSON.stringify([spaceId, resource, rootPath])
  const active = request?.key === key
  const toggle = <IconButton type="button" className="project-knowledge-toggle" aria-label="Project knowledge" title="Project knowledge"
    aria-pressed={active} onClick={() => setRequest(active ? null : { key, candidate: null })}>
      <KnowledgeIcon size={13}/><span>Project knowledge</span>
    </IconButton>
  const onAddKnowledge = (path: string, directory: boolean) => {
    if (!fileExplorerContains(rootPath, path, original.path)) {
      useAppStore.getState().reportError(new Error('Select a file inside the original working directory.'))
      return
    }
    const relative = rootPath ? path.slice(rootPath.length + 1) : path
    setRequest({ key, candidate: { resource, path: relative || '.', kind: directory ? 'directory' : 'markdown' } })
  }
  const panel = active ? <ProjectKnowledgePanel key={key} workspace={workspace} resource={resource} spaceId={spaceId}
    candidate={request.candidate} onClear={() => setRequest(previous => previous === request ? { key, candidate: null } : previous)}
    onClose={() => setRequest(null)} /> : null
  return { panel, toggle, onAddKnowledge }
}
