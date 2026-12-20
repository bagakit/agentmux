import { formatSpaceAddress } from '@agentmux/core/sharing'
import type { DirectoryAddress } from '../lib/rail-directories'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { useAppStore } from '../store'
import { useWorkbenchNameTooltip } from './WorkbenchNameTooltip'
import type { ComponentPropsWithoutRef, CSSProperties, ReactNode } from 'react'
import { folderSpaceIconTarget, type SpaceIconOverrides, type SpaceIconTarget } from '../lib/space-object-appearance'
import type { ProjectDisclosure } from './ProjectRailGroups'
import { SpaceDisclosure } from './SpaceSectionHeader'
import { SpaceObjectIcon } from './SpaceObjectIcon'
import { useSpaceFolderIcon } from './SpaceFolderIcon'
import type { OriginalFolderIndexEntry } from '../../../shared/space-mount'
import { WorkspaceRowContextMenu } from './WorkspaceRowContextMenu'

// An activity badge and the action menu can extend past the path button.
function pathTooltipGap(anchor: Element, placement: string) {
  const row = placement.startsWith('right') && anchor.closest('.project-rail-entry')
  return row ? 8 + Math.max(0, row.getBoundingClientRect().right - anchor.getBoundingClientRect().right) : 8
}

export function ProjectPathButton({ name, detail, ...props }: Omit<ComponentPropsWithoutRef<'button'>, 'title'> & { name: string; detail: string }) {
  const hint = useWorkbenchNameTooltip(name, detail, false, { placement: 'right-start', gap: pathTooltipGap, pointerPassThrough: true })
  return <>
    <button {...props} {...hint.props} aria-description={detail} />
    {hint.content}
  </>
}

type ProjectRailRowProps = Omit<ComponentPropsWithoutRef<'button'>, 'title'> & {
  deviceLabel: string
  pathHint?: string | undefined
  detail?: string
  folder: { name: string; hostId: string; repoPath: string }
  directory?: DirectoryAddress
  builtIn?: boolean | undefined
  projectIcon?: SpaceIconTarget | undefined
  path: string
  branch: string | null
  projectId?: string
  onRename?: () => void
  workspaceId?: string | undefined
  registeredWorkspaceId?: string | undefined
  original?: OriginalFolderIndexEntry
  lastActivityAt?: number | null
  visible?: boolean
  icons: SpaceIconOverrides
  onChangeIcon?: ((target: SpaceIconTarget) => void) | undefined
  onRemove?: () => void
  onGroupProjects?: () => void
  depth: number
  active: boolean
  current?: boolean
  navigationId: string
  parentId: string
  disclosure?: ProjectDisclosure | undefined
  badge?: ReactNode
  accessory?: ReactNode
}

/** The directory supplies its facts and operations. The row owns what is shown
 * and how context actions, keyboard focus and the disclosure relate. */
export function ProjectRailRow({ folder, directory = folder, builtIn, projectId, onRename, projectIcon, path, deviceLabel, pathHint, detail, branch, workspaceId, registeredWorkspaceId, original, lastActivityAt, visible,
  icons, onChangeIcon, onRemove, onGroupProjects, depth, active, current = active, navigationId, parentId,
  disclosure, badge, accessory, children, ...button }: ProjectRailRowProps) {
  const target = projectIcon ?? folderSpaceIconTarget(folder)
  const { icon: folderIcon, detail: iconDetail } = useSpaceFolderIcon(projectIcon ? undefined : folder, icons, registeredWorkspaceId, original, lastActivityAt, visible, builtIn)
  const identity = projectIcon ? <SpaceObjectIcon kind={target.kind} name={target.name}
    folderIdentityKey={target.key} lastActivityAt={lastActivityAt} visible={visible}
    manualIcon={icons[target.key] ?? null} imageTarget={target.imageTarget} /> : folderIcon
  const style = { '--rail-depth': depth } as CSSProperties
  const project = {
    directory,
    ...(workspaceId === undefined ? { copyPath: folder.repoPath } : {}),
    target,
    ...(onRename ? { onRename } : {}),
    ...(onChangeIcon ? { onChangeIcon } : {}),
    ...(projectId ? { onCopyLink: () => void copyTextToClipboard(formatSpaceAddress({ spaceId: projectId }), useAppStore.getState().reportError) } : {})
  }
  const row = <>
    <div className="project-rail-row-shell" style={style}>
      {disclosure ? <SpaceDisclosure {...disclosure} icon={identity}
        label={(disclosure.expanded ? 'Collapse ' : 'Expand ') + target.name} /> : null}
      <ProjectPathButton {...button} type="button" style={style} name={target.name}
        detail={[deviceLabel, path, iconDetail, detail].filter(Boolean).join('\n')}
        className={`project-rail-row${disclosure ? ' project-rail-row--disclosure' : ''}${active ? ' project-rail-row--active' : ''}`}
        aria-current={current ? 'page' : undefined}
        data-space-nav={navigationId} data-space-parent={parentId}
        data-space-expanded={disclosure && !disclosure.disabled ? disclosure.expanded : undefined}
        data-space-icon-target={target.key} data-focus-project-scope-control>
        {disclosure ? null : identity}
        <span className="project-rail-row__identity"><strong>{target.name}</strong>
          {pathHint ? <small className="project-rail-row__path">{pathHint}</small> : null}
        </span>
        {badge}
      </ProjectPathButton>
      {accessory}
    </div>
    {children}
  </>
  return <WorkspaceRowContextMenu path={path} branch={branch} workspaceId={workspaceId} project={project}
    isLocal={folder.hostId === 'local' && registeredWorkspaceId !== undefined}
    {...(onChangeIcon ? { onChangeIcon: () => onChangeIcon(target) } : {})}
    {...(onGroupProjects ? { onGroupProjects } : {})} {...(onRemove ? { onRemove } : {})}>
    {row}
  </WorkspaceRowContextMenu>
}
