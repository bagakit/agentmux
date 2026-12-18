import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { Fragment, useContext, useMemo, type CSSProperties } from 'react'
import type { WorkspaceBranchesSnapshot, WorkspaceRecord } from '../../../shared/contracts'
import { usePathDisplay } from '../hooks/usePathDisplay'
import { useZoneWorktrees } from '../hooks/useZoneWorktrees'
import { openProjectBranches } from '../lib/project-branch-navigation'
import { workspaceProjectId, type WorkspaceProject } from '../lib/workspace-projects'
import { projectBranchCheckouts } from '../lib/zone-worktree-observation'
import { useAppStore } from '../store'
import * as DropdownMenu from './HoverDropdownMenu'
import { WindowSidebarLayoutContext } from './TopRowChrome'

const PinIcon = semanticIconComponent('action.pin')
const UnpinIcon = semanticIconComponent('action.unpin')
const BranchIcon = semanticIconComponent('object.branch')
const ArrowIcon = semanticIconComponent('navigation.forward')
const DownIcon = semanticIconComponent('navigation.down')

export function ProjectPinnedBranches({ project, visible = true, snapshot = null }: {
  project: WorkspaceProject; visible?: boolean; snapshot?: WorkspaceBranchesSnapshot | null
}) {
  const branches = useAppStore(state => state.pinnedItems[project.id])
  if (!branches?.length) return null
  return <section className="project-home__card" aria-label="Pinned branches">
    <div className="project-home__card-heading"><span><PinIcon size={14} aria-hidden="true" />Pinned branches</span></div>
    <div className="project-home__recent-list">
      <PinnedBranchRows key={project.id} surface="home" project={project} branches={branches} visible={visible} snapshot={snapshot} />
    </div>
  </section>
}

type PinnedBranchRowsProps = {
  project: WorkspaceProject
  branches: readonly string[]
  visible?: boolean
} & ({ surface: 'sidebar'; depth: number } | { surface: 'home'; snapshot: WorkspaceBranchesSnapshot | null })

function openCheckout(target: WorkspaceRecord) {
  const state = useAppStore.getState()
  const current = state.config?.workspaces.find(workspace => workspace.id === target.id)
  if (!current || current.closeout || current.path !== target.path || workspaceProjectId(current) !== workspaceProjectId(target)) {
    state.reportError(new Error('The pinned directory changed. Refresh branches and select the original worktree again.'))
    return
  }
  return state.selectWorkspace(target.id).catch(state.reportError)
}

// A pin identifies a branch within one Project. It may have no registered checkout or several.
export function PinnedBranchRows(props: PinnedBranchRowsProps) {
  const { project, branches } = props
  const displayPath = usePathDisplay()
  const sidebars = useContext(WindowSidebarLayoutContext)
  const style = props.surface === 'sidebar' ? { '--rail-depth': props.depth } as CSSProperties : undefined
  const source = project.workspaces.find(workspace => workspace.id === project.preferredWorkspaceId) ?? null
  const inventory = useZoneWorktrees(project.id, source, props.visible ?? true, 'pins')
  const snapshot = props.surface === 'home' ? props.snapshot : null
  const checkouts = useMemo(() => projectBranchCheckouts(project, inventory.snapshot, snapshot), [project, inventory.snapshot, snapshot])

  return branches.map(branch => {
    const matches = checkouts.get(branch) ?? []
    const target = matches.length === 1 ? matches[0] : undefined
    const detail = target ? displayPath(target.path, target.hostId) + (inventory.stale && !snapshot ? ' · Last registered directory' : '')
      : matches.length ? 'Choose a worktree' : 'No registered worktree · Find this branch in Git'
    const hint = matches.length ? 'Choose…' : 'Find…'
    const action = {
      type: 'button' as const,
      'aria-description': detail,
      title: `Pinned branch · ${branch}\n${detail}`,
      onClick: target ? () => void openCheckout(target) : undefined
    }
    const row = props.surface === 'sidebar'
      ? <button {...action} className="project-rail-row project-rail-row--pinned-child" style={style}
          data-space-nav={`pin:${project.id}:${branch}`} data-space-parent={project.id} data-space-pin-owner={project.id}
          aria-label={branch}>
          <span className="project-rail-row__icon" aria-hidden="true"><PinIcon size={11} /></span>
          <span className="project-rail-row__identity"><strong>{branch}</strong>{!target ? <small>{hint}</small> : null}</span>
        </button>
      : <button {...action} className="project-home__recent-item" aria-label={`Open pinned branch · ${branch}`}>
          <span className="project-home__recent-icon"><BranchIcon size={13} aria-hidden="true" /></span>
          <span><strong>{branch}</strong><small>{target ? displayPath(target.path, target.hostId) : hint}</small></span>
          {target ? <ArrowIcon size={13} aria-hidden="true" /> : <DownIcon size={13} aria-hidden="true" />}
        </button>
    const entry = target ? row : <DropdownMenu.Root>
      {/* Only the tree owns vertical navigation. Enter and Space still open the chooser. */}
      <DropdownMenu.Trigger asChild onKeyDown={event => {
        if (props.surface === 'sidebar' && event.key === 'ArrowDown') event.preventDefault()
      }}>
        {row}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="tab-context-menu branch-pin-menu" collisionPadding={8} align="start">
          <DropdownMenu.Label className="tab-context-menu__heading">{branch} · {matches.length ? 'Choose worktree' : 'No registered worktree'}</DropdownMenu.Label>
          {matches.map(workspace => <DropdownMenu.Item key={workspace.id} className="tab-context-menu__item"
            onSelect={() => void openCheckout(workspace)}>{displayPath(workspace.path, workspace.hostId)}</DropdownMenu.Item>)}
          <DropdownMenu.Item className="tab-context-menu__item" onSelect={() => void openProjectBranches(project.preferredWorkspaceId, sidebars?.revealTools).catch(useAppStore.getState().reportError)}>
            Open Branches in {project.name}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
    if (props.surface === 'home') return <Fragment key={branch}>{entry}</Fragment>
    return <div key={branch} className="project-rail-entry" style={style}>
      <div className="project-rail-row-shell" style={style}>
        {entry}
        <IconButton type="button" className="branch-pin-remove" title={`Unpin ${branch}`} aria-label={`Unpin ${branch}`}
          onClick={event => {
            event.currentTarget.closest('[data-space-folder]')?.querySelector<HTMLButtonElement>('[data-space-nav]')?.focus({ preventScroll: true })
            useAppStore.getState().togglePinnedItem(project.id, branch)
          }}><UnpinIcon size={12} /></IconButton>
      </div>
    </div>
  })
}
