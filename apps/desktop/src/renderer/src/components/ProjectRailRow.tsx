import type { ComponentPropsWithoutRef, CSSProperties, ReactNode } from 'react'
import { folderSpaceIconTarget, type SpaceIconOverrides, type SpaceIconTarget } from '../lib/space-object-appearance'
import type { ProjectDisclosure } from './ProjectRailGroups'
import { SpaceDisclosure } from './SpaceSectionHeader'
import { SpaceObjectIcon } from './SpaceObjectIcon'
import { WorkspaceRowContextMenu } from './WorkspaceRowContextMenu'

type ProjectRailRowProps = ComponentPropsWithoutRef<'button'> & {
  folder: { name: string; hostId: string; repoPath: string }
  path: string
  branch: string | null
  workspaceId: string
  registeredWorkspaceId?: string
  lastActivityAt?: number | null
  visible?: boolean
  icons: SpaceIconOverrides
  onChangeIcon?: ((target: SpaceIconTarget) => void) | undefined
  onRemove?: () => void
  onGroupProjects?: () => void
  depth: number
  active: boolean
  navigationId: string
  parentId: string
  disclosure?: ProjectDisclosure | undefined
  accessory?: ReactNode
}

/** The directory supplies its facts and operations. The row owns what is shown
 * and how context actions, keyboard focus and the disclosure relate. */
export function ProjectRailRow({ folder, path, branch, workspaceId, registeredWorkspaceId, lastActivityAt, visible,
  icons, onChangeIcon, onRemove, onGroupProjects, depth, active, navigationId, parentId,
  disclosure, accessory, children, ...button }: ProjectRailRowProps) {
  const target = folderSpaceIconTarget(folder)
  const manualIcon = icons[target.key] ?? null
  const identity = <SpaceObjectIcon kind="folder" name={target.name} manualIcon={manualIcon}
    workspaceId={registeredWorkspaceId ?? null} folderIdentityKey={target.key}
    lastActivityAt={manualIcon === null ? lastActivityAt : undefined} visible={manualIcon === null ? visible : undefined} />
  const style = { '--rail-depth': depth } as CSSProperties
  return <WorkspaceRowContextMenu path={path} branch={branch} workspaceId={workspaceId}
    isLocal={folder.hostId === 'local' && registeredWorkspaceId !== undefined}
    {...(onChangeIcon ? { onChangeIcon: () => onChangeIcon(target) } : {})}
    {...(onGroupProjects ? { onGroupProjects } : {})} {...(onRemove ? { onRemove } : {})}>
    <div className="project-rail-entry" data-space-entry>
      <div className="project-rail-row-shell" style={style}>
        {disclosure ? <SpaceDisclosure {...disclosure} icon={identity}
          label={(disclosure.expanded ? 'Collapse ' : 'Expand ') + target.name} /> : null}
        <button {...button} type="button" style={style}
          className={`project-rail-row${disclosure ? ' project-rail-row--disclosure' : ''}${active ? ' project-rail-row--active' : ''}`}
          aria-current={active ? 'page' : undefined}
          data-space-nav={navigationId} data-space-parent={parentId}
          data-space-expanded={disclosure && !disclosure.disabled ? disclosure.expanded : undefined}
          data-space-icon-target={target.key} data-focus-project-scope-control>
          {disclosure ? null : identity}
          <span className="project-rail-row__identity"><strong>{target.name}</strong><small className="project-rail-row__path">{path}</small></span>
        </button>
        {accessory}
      </div>
      {children}
    </div>
  </WorkspaceRowContextMenu>
}
