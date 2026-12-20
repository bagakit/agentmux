import { ProjectPathButton } from './ProjectRailRow'
import { Fragment, useMemo, type CSSProperties, type ReactNode } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { projectGroupKey, projectRailNodes, PROJECT_RAIL_MAX_DEPTH,
  type RailDirectory, type ProjectRailGroup, type ProjectRailNode, type RailProject } from '@agentmux/client-ui/project-rail-tree'
import type { WorkspaceRecord } from '../../../shared/contracts'
import { usePathDisplay } from '../hooks/usePathDisplay'
import { agentActivityCounts } from '../lib/project-board'
import { rowAttention, rowAttentionLabel } from '../lib/row-attention'
import { useRailProjectSessions } from '../lib/rail-project-presence'
import { useAppStore } from '../store'
import { ProjectActivity } from './ProjectActivity'
import { ProjectMenuEntry } from './ProjectMenu'
import { SpaceObjectIcon } from './SpaceObjectIcon'
import { folderSpaceIconTarget, isSpaceObjectIdentityKey, type SpaceIconOverrides, type SpaceIconTarget } from '../lib/space-object-appearance'

import { BuiltInFolderIcon } from './SpaceFolderIcon'
const ThemeObjectFoldersIcon = semanticIconComponent('object.folders')
export function projectCollapseKey(id: string): string { return `project:${id}` }

type Project = RailProject & { workspaces?: readonly WorkspaceRecord[] }

export type ProjectDisclosure = { expanded: boolean; disabled: boolean; onToggle(): void }

type GroupAppearance = {
  icons: SpaceIconOverrides
  onChangeIcon: ((target: SpaceIconTarget) => void) | undefined
}

export function ProjectRailGroups<T extends Project>({ groups, parentKey, filtering, visible, row, icons, onChangeIcon, preferences, current }: GroupAppearance & {
  current?: (project: T) => boolean
  preferences?: ReadonlyMap<string, RailDirectory>
  groups: readonly ProjectRailGroup<T>[]
  parentKey: string
  filtering: boolean
  visible: boolean
  row(node: ProjectRailNode<T>, parentKey: string, disclosure: ProjectDisclosure | undefined): ReactNode
}) {
  const collapsedProjectGroups = useAppStore(state => state.collapsedProjectGroups)
  const toggleProjectGroup = useAppStore(state => state.toggleProjectGroup)
  function render(branch: readonly ProjectRailGroup<T>[], parent: string, depth: number): ReactNode {
    return branch.map(group => {
      const key = projectGroupKey(group)
      const collapsed = !filtering && key !== null && collapsedProjectGroups[key] === true
      const rowDepth = Math.min(depth + (key === null ? 0 : 1), PROJECT_RAIL_MAX_DEPTH + 2)
      const rows = collapsed ? null : group.nodes.map(node => {
        const id = projectCollapseKey(node.project.id)
        const expanded = filtering || !collapsedProjectGroups[id]
        const disclosure = node.children.length ? { expanded, disabled: filtering, onToggle: () => toggleProjectGroup(id) } : undefined
        return <Fragment key={node.project.id}>
          {row({ ...node, depth: rowDepth }, key ?? parent, disclosure)}
          {expanded ? render(node.children, node.project.id, rowDepth + 1) : null}
        </Fragment>
      })
      if (key === null) return <Fragment key={group.nodes[0]?.project.id}>{rows}</Fragment>
      return <div className="project-rail-group" key={key}>
        <GroupHeader group={group} current={current} automatic={!!preferences?.get(key)?.automatic} icons={icons} onChangeIcon={onChangeIcon} parentKey={parent} depth={Math.min(depth, PROJECT_RAIL_MAX_DEPTH + 2)}
          collapsed={collapsed} filtering={filtering} visible={visible}
          onToggle={() => { if (!filtering) toggleProjectGroup(key) }} />
        {rows}
      </div>
    })
  }
  return render(groups, parentKey, 1)
}

/** Path-derived disclosure; member attention remains visible when collapsed. */
function GroupHeader<T extends Project>({
  group,
  automatic,
  current,
  icons,
  onChangeIcon,
  parentKey,
  depth,
  collapsed,
  filtering,
  visible,
  onToggle
}: GroupAppearance & {
  parentKey: string
  group: ProjectRailGroup<T>
  automatic: boolean
  current: ((project: T) => boolean) | undefined
  depth: number
  collapsed: boolean
  filtering: boolean
  visible: boolean
  onToggle: () => void
}) {
  const displayPath = usePathDisplay()
  const projects = useMemo(() => projectRailNodes([group]).map(node => node.project), [group])
  const containsCurrent = collapsed && current && projects.some(current)
  const groupSessions = useRailProjectSessions(projects, visible)
  const attention = rowAttention(groupSessions)
  const activity = agentActivityCounts(groupSessions)
  const attentionLabel = rowAttentionLabel(attention.category === 'needs-you' ? { ...attention, count: activity.needsYou } : attention)
  const producing = activity.working
  const workingLabel = producing > 0
    ? `${producing} ${producing === 1 ? 'Agent is' : 'Agents are'} working`
    : null
  const idle = activity.idle
  const idleLabel = idle > 0 ? `${idle} idle` : null
  const unknownLabel = activity.unknown > 0 ? `${activity.unknown} activity unknown` : null
  const requestLabel = activity.needsYou > 0 && attention.category !== 'needs-you' ? rowAttentionLabel({ ...attention, category: 'needs-you', count: activity.needsYou }) : null
  const topLevel = group.nodes.length
  const memberLabel = `${topLevel} ${topLevel === 1 ? 'project' : 'projects'}`
  if (group.groupPath === null || group.label === null) return null
  const target = folderSpaceIconTarget({ name: group.label, hostId: group.hostId, repoPath: group.groupPath })
  const icon = icons[target.key]
  const content = <>
    <ProjectPathButton name={target.name} data-space-icon-target={target.key}
      type="button"
      className="project-rail-group__header"
      style={{ '--rail-depth': depth } as CSSProperties}
      data-contains-current={containsCurrent || undefined}
      aria-label={[group.label, containsCurrent && 'Contains current project', memberLabel, workingLabel, idleLabel, unknownLabel, requestLabel, attentionLabel].filter(Boolean).join(' · ')}
      aria-expanded={!collapsed}
      data-space-nav={projectGroupKey(group) ?? undefined}
      data-space-parent={parentKey}
      data-space-expanded={!filtering ? !collapsed : undefined}
      data-space-disclosure
      detail={[displayPath(group.groupPath, group.hostId), automatic && 'Built-in AgentMux folder', memberLabel, workingLabel, idleLabel, unknownLabel]
        .filter(Boolean)
        .join(' · ')}
      onClick={onToggle}
    >
      <span className="project-rail-group__identity">
        {icon ? <SpaceObjectIcon kind="folder" name={target.name} manualIcon={icon} />
          : automatic ? <BuiltInFolderIcon /> : <span className="space-disclosure__type project-rail-row__icon"><ThemeObjectFoldersIcon size={14} aria-label="Automatic path group" /></span>}
        <span className="project-rail-group__label">{group.label}</span>
        {collapsed ? <small className="project-rail-group__count">{topLevel}</small> : null}
      </span>
    </ProjectPathButton>
    {collapsed && groupSessions.some((session) => session.kind === 'agent') ? (
      <ProjectActivity
        compact
        visible={visible}
        sessions={groupSessions}
      />
    ) : null}
  </>
  return onChangeIcon && isSpaceObjectIdentityKey(target.key)
    ? <ProjectMenuEntry directory={{ hostId: group.hostId, repoPath: group.groupPath }} copyPath={group.groupPath} target={target} onChangeIcon={onChangeIcon} actionLabel={`Actions for directory group ${target.name}`}>{content}</ProjectMenuEntry>
    : <div className="project-rail-entry" data-space-entry>{content}</div>
}
