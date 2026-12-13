import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { ReactNode } from 'react'
import type { HostConfig, WorkspaceRecord } from '../../../shared/contracts'
import type { HostCheckState } from '../store'
import { hostCheckLabel } from '../lib/host-check'
import { hostIdentityProjection } from '../lib/region-execution-host'
import { useHostConnectionHint } from './HostConnectionTooltip'
import { HostIcon } from './HostBadge'
import { useWorkbenchNameTooltip } from './WorkbenchNameTooltip'

const MeshIcon = semanticIconComponent('object.network')
const ThemeObjectFolderIcon = semanticIconComponent('object.folder')


export type PendingProject = { name: string; hostId?: string | undefined; choice: 'topic' | 'location' | 'unavailable' }

/** The project and its device come from the Space entry; the start page only reads them. */
export function LauncherEnvironment({ pendingProject, workspace, host, check, displayPath, executionControl, projectDeviceName, inboxName }: {
  pendingProject?: PendingProject | undefined
  workspace: WorkspaceRecord | undefined
  host: HostConfig | undefined
  check: HostCheckState | undefined
  inboxName?: string | undefined
  displayPath: string
  projectDeviceName?: string | undefined
  executionControl?: ReactNode
}) {
  const identity = hostIdentityProjection(pendingProject?.hostId ?? workspace?.hostId, host)
  const label = projectDeviceName ?? identity.label
  const connection = useHostConnectionHint(identity.id, label)
  const target = pendingProject?.choice === 'unavailable' ? 'No location confirmed. Draft kept in project.'
    : pendingProject ? `Choose a ${pendingProject.choice === 'topic' ? 'Topic' : 'location'} to use files and launch.`
    : inboxName ? 'Launch creates a separate Topic for this Agent' : displayPath
  const path = inboxName ? target : workspace?.path && workspace.path !== displayPath ? workspace.path : displayPath
  // The home affordance belongs to the Space device entry, not to this read-only label.
  const channel = connection.detail.split('\n').filter(line => !line.startsWith('~ opens')).join('\n')
  const detail = [path || 'No working directory selected', channel, check ? `Last check: ${hostCheckLabel(check)}${check.detail ? ` · ${check.detail}` : ''}` : '']
    .filter(Boolean).join('\n')
  const tooltip = useWorkbenchNameTooltip(connection.name, detail, false, { pointerPassThrough: true })
  const name = pendingProject?.name ?? inboxName ?? workspace?.name ?? 'Choose a workspace'
  return <header className="launcher-environment">
    <div className="launcher-environment__project">
      <div className="launcher-environment__title">
        <ThemeObjectFolderIcon size={20} /><h2 title={name}>{name}</h2>
        <span className="launcher-environment__device" tabIndex={0} data-host-id={identity.id ?? ''} data-host-kind={identity.kind}
          aria-label={`Device: ${label}`} {...tooltip.props}>
          {projectDeviceName ? <MeshIcon size={12} /> : <HostIcon kind={identity.kind} size={12} />}<span>{label}</span>
        </span>
      </div>
      <span className="launcher-environment__path" title={target || undefined}>{target || 'No working directory selected'}</span>
    </div>
    {executionControl ? <div className="launcher-environment__execution">
      <span className="launcher-environment__execution-label">Agent device</span>
      {executionControl}
    </div> : null}
    {tooltip.content}
  </header>
}
