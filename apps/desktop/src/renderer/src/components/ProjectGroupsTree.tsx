import { hostIndex } from '../lib/observation-index'
import { ProjectPathButton } from './ProjectRailRow'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { HostBadge } from './HostBadge'
import { hostIdentityProjection } from '../lib/region-execution-host'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useMemo, type CSSProperties, type ReactNode } from 'react'
import type { AgentMuxProjectGroupFact } from '@agentmux/core/control'
import { groupProjectsById, projectGroupMember, type GroupProject } from '../lib/cross-device-project-groups'
import { matchesSpaceQuery } from '../lib/space-tree-navigation'
import { useAppStore } from '../store'
import { usePathDisplay } from '../hooks/usePathDisplay'
import type { SessionSnapshot, WorkspaceRecord } from '../../../shared/contracts'
import { SpaceObjectIcon } from './SpaceObjectIcon'
import { useSpaceFolderIcon } from './SpaceFolderIcon'
import { folderSpaceIconTarget, type SpaceIconOverrides } from '../lib/space-object-appearance'
import { useDirectorySessions } from '../lib/workbench-session-subscriptions'
import { folderLastActivityAt } from '../lib/space-folder-icon-recency'
import { ProjectActivity } from './ProjectActivity'
import { SpaceDisclosure, SpaceSectionHeader } from './SpaceSectionHeader'

const ThemeObjectLinkIcon = semanticIconComponent('object.link')
const ThemeActionEditIcon = semanticIconComponent('action.edit')
const ThemeActionUnlinkIcon = semanticIconComponent('action.unlink')
const ThemeObjectFolderIcon = semanticIconComponent('object.folder')


const groupsNavigationId = 'space:project-groups'

export function ProjectGroupsTree({ projects, onOpen, query, activeProjectId, onCreate, onEdit, onDissolve, visible }: {
  visible: boolean
  onOpen(project: GroupProject): Promise<void>
  projects: readonly GroupProject[]
  query: string
  activeProjectId: string | null
  onCreate(): void
  onEdit(group: AgentMuxProjectGroupFact): void
  onDissolve(group: AgentMuxProjectGroupFact): void
}) {
  const icons = useAppStore(state => state.spaceObjectIcons)
  const groups = useAppStore(state => state.projectGroups)
  const collapsed = useAppStore(state => state.collapsedProjectGroups)
  const toggle = useAppStore(state => state.toggleProjectGroup)
  const hosts = useAppStore(state => state.config?.hosts)
  const mainSurface = useAppStore(state => state.mainSurface)
  const displayPath = usePathDisplay()
  const filtering = Boolean(query.trim()), sectionCollapsed = !filtering && collapsed[groupsNavigationId] === true
  const hasGroups = groups.length > 0
  const projectsById = useMemo(() => groupProjectsById(hasGroups ? projects : []), [projects, hasGroups])
  const hostsById = hosts ? hostIndex(hosts) : undefined
  const groupsShown = useMemo(() => groups.flatMap(group => {
    const members = group.projectIds.map(id => ({ id, ...projectGroupMember(id, projectsById) }))
    const shown = filtering ? members.filter(member => matchesSpaceQuery(query, group.name, member.name, member.path, displayPath(member.path, member.hostId ?? undefined),
      member.project?.deviceLabel ?? hostsById?.get(member.hostId ?? '')?.label, member.hostId ?? undefined)) : members
    return shown.length ? [{ group, shown, projectIds: filtering ? shown.map(member => member.id) : group.projectIds }] : []
  }), [groups, projectsById, filtering, query, displayPath, hostsById])
  if (!groupsShown.length) return null
  return <nav className="project-list project-groups" aria-label="Project groups">
    <SpaceSectionHeader label="Project groups" count={groupsShown.length} icon={<ThemeObjectLinkIcon size={14} />}
      navigationId={groupsNavigationId} expanded={!sectionCollapsed} filtering={filtering} onToggle={() => toggle(groupsNavigationId)}
      createLabel="Create project group" onCreate={async () => onCreate()} />
    {sectionCollapsed ? null : groupsShown.map(({ group, shown, projectIds }) => {
      const key = `project-group:${group.groupId}`, folded = !filtering && collapsed[key] === true
      const active = group.projectIds.includes(activeProjectId ?? '') && mainSurface === 'workbench'
      const depth = { '--rail-depth': 1 } as CSSProperties
      return <div key={group.groupId} className="project-group" data-project-group={group.groupId}>
        <div className="project-rail-row-shell project-group__heading" style={depth} data-space-entry>
          <SpaceDisclosure icon={<ThemeObjectLinkIcon size={13} />} expanded={!folded} label={`${folded ? 'Expand' : 'Collapse'} ${group.name}`}
            disabled={filtering} onToggle={() => toggle(key)} />
          <button type="button" className="project-rail-row project-rail-row--disclosure"
            title={filtering ? `${group.name} · Clear search to collapse` : `${folded ? 'Expand' : 'Collapse'} ${group.name}`}
            data-space-nav={key} data-space-parent={groupsNavigationId} data-space-expanded={filtering ? undefined : !folded}
            aria-expanded={!folded} aria-disabled={filtering || undefined} onClick={() => { if (!filtering) toggle(key) }}>
            <span className="project-rail-row__identity"><strong>{group.name}</strong></span><small className="project-group__count">{shown.length}</small>
          </button>
          <GroupActivity projects={projectsById} projectIds={projectIds} visible={visible} />
          <span className="project-group__actions"><IconButton type="button" aria-label={`Edit ${group.name}`} title="Edit project group" onClick={() => onEdit(group)}><ThemeActionEditIcon size={12} /></IconButton>
            <IconButton type="button" aria-label={`Dissolve ${group.name}`} title="Dissolve project group" onClick={() => onDissolve(group)}><ThemeActionUnlinkIcon size={12} /></IconButton></span>
        </div>
        {folded ? null : shown.map(member => {
          const hostIdentity = member.project?.deviceLabel
            ? { ...hostIdentityProjection(member.project.original?.target.hostId), label: member.project.deviceLabel }
            : hostIdentityProjection(member.hostId, hostsById?.get(member.hostId ?? ''))
          const hostLabel = hostIdentity.label
          const selected = active && member.id === activeProjectId
          const label = `${member.name} · ${hostLabel}${member.project?.original ? '' : ' · ' + (hostIdentity.id ?? 'Unknown Host')}${member.project ? '' : ' · Registration unavailable'}`
          const target = !member.project && member.hostId ? folderSpaceIconTarget({ hostId: member.hostId, repoPath: member.path, name: member.name }) : null
          const manualIcon = target ? icons[target.key] ?? null : null
          return <MemberPresence key={member.id} project={member.project} visible={visible} icons={icons}>{(sessions, identity) => <div className="project-group__member-shell">
          <ProjectPathButton name={member.name} type="button" key={member.id} className={`project-rail-row project-group__member${selected ? ' project-rail-row--active' : ''}`}
            style={{ '--rail-depth': 2 } as CSSProperties} data-space-nav={`${key}:member:${member.id}`} data-space-parent={key}
            data-project-group-member={member.id} aria-label={label} aria-current={selected ? 'page' : undefined}
            detail={[hostLabel, displayPath(member.path, member.hostId ?? undefined),
              member.project ? identity.detail : 'Restore the original device or registration; this member is retained.'].filter(Boolean).join('\n')}
            aria-disabled={!member.project} onClick={() => { if (member.project) void onOpen(member.project) }}>
            {identity.icon ?? (manualIcon ? <SpaceObjectIcon kind="folder" name={member.name} manualIcon={manualIcon} /> : <span className="project-rail-row__icon" aria-hidden="true" title="Project registration unavailable"><ThemeObjectFolderIcon size={14} /></span>)}
            <span className="project-rail-row__identity"><strong>{member.name}</strong><small><HostBadge context="Host" host={hostIdentity} />{member.project ? '' : ' · Unavailable'}</small></span>
          </ProjectPathButton>
          {sessions.some(session => session.kind === 'agent') ? <ProjectActivity compact visible={visible} sessions={sessions} /> : null}
          </div>}</MemberPresence>
        })}
      </div>
    })}
  </nav>
}

const NO_WORKSPACES: readonly WorkspaceRecord[] = []
function MemberPresence({ project, visible, icons, children }: {
  icons: SpaceIconOverrides
  project: GroupProject | undefined
  visible: boolean
  children(sessions: SessionSnapshot[], identity: ReturnType<typeof useSpaceFolderIcon>): ReactNode
}) {
  const workspaces = project?.workspaces ?? NO_WORKSPACES
  const sessions = useDirectorySessions(workspaces, visible)
  const lastActivityAt = useMemo(() => folderLastActivityAt(sessions, Date.now()), [sessions])
  const identity = useSpaceFolderIcon(project, icons, project?.preferredWorkspaceId, project?.original, lastActivityAt, visible)
  return children(sessions, identity)
}

function GroupActivity({ projects, projectIds, visible }: { projects: ReadonlyMap<string, GroupProject>; projectIds: readonly string[]; visible: boolean }) {
  const workspaces = useMemo(() => projectIds.flatMap(id => projects.get(id)?.workspaces ?? []), [projects, projectIds])
  const sessions = useDirectorySessions(workspaces, visible)
  return sessions.some(session => session.kind === 'agent') ? <ProjectActivity compact visible={visible} sessions={sessions} /> : null
}
