import type { ComponentProps, ComponentPropsWithoutRef, CSSProperties, ReactNode } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { SpaceIconChoice, SpaceIconTarget } from '../lib/space-object-appearance'
import { SpaceDisclosure } from './SpaceSectionHeader'
import { SpaceObjectIcon } from './SpaceObjectIcon'
import { WorkspaceRowContextMenu } from './WorkspaceRowContextMenu'

const FolderIcon = semanticIconComponent('object.folder')

type ProjectRailRowProps = ComponentPropsWithoutRef<'button'> & {
  target: SpaceIconTarget
  manualIcon: SpaceIconChoice | null
  automaticIcon?: ReactNode
  detail?: string
  depth: number
  active: boolean
  navigationId: string
  parentId: string
  disclosure?: { expanded: boolean; disabled: boolean; onToggle(): void } | undefined
  menu: Omit<ComponentProps<typeof WorkspaceRowContextMenu>, 'children'>
  accessory?: ReactNode
}

/** One hit area for the disclosure, label, path and activity. Only configured
 * projects have a Workspace that can resolve an automatic repository icon. */
export function ProjectRailRow({ target, manualIcon, automaticIcon, detail, depth, active, navigationId, parentId,
  disclosure, menu, accessory, children, ...button }: ProjectRailRowProps) {
  const identity = manualIcon !== null
    ? <SpaceObjectIcon kind="folder" name={target.name} manualIcon={manualIcon} />
    : automaticIcon ?? <span className="project-rail-row__icon"><FolderIcon size={14} aria-hidden="true" /></span>
  const style = { '--rail-depth': depth } as CSSProperties
  return <WorkspaceRowContextMenu {...menu}>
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
          <span className="project-rail-row__identity"><strong>{target.name}</strong>{detail ? <small>{detail}</small> : null}</span>
        </button>
        {accessory}
      </div>
      {children}
    </div>
  </WorkspaceRowContextMenu>
}
