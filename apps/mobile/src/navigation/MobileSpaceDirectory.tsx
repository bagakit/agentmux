import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { AgentMuxSpaceCatalog, AgentMuxSpaceFact } from '@agentmux/core/control'
import { projectRailTree, projectRailNodes, filterProjectRail, projectGroupKey, railGroupAddress, PROJECT_RAIL_MAX_DEPTH, type ProjectRailGroup } from '@agentmux/client-ui/project-rail-tree'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { isPrimaryMoteSpace } from '@agentmux/core/mote-preferences'

/** Horizontal Mote choices and the shared Desktop Space tree retain original public identities. */
export function MobileSpaceDirectory({ catalog, home, query, selectedSpaceId, onSelect, renderIdentity, renderContents, renderPrimary, renderProfile }: {
  catalog: AgentMuxSpaceCatalog; home: 'mote' | 'space'; query: string; selectedSpaceId: string | null
  onSelect(space: AgentMuxSpaceFact | null): void
  renderIdentity(space: AgentMuxSpaceFact): ReactNode; renderContents(space: AgentMuxSpaceFact): ReactNode
  renderPrimary?(space: AgentMuxSpaceFact): ReactNode
  renderProfile?(space: AgentMuxSpaceFact): ReactNode
}) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(selectedSpaceId ? [selectedSpaceId] : []))
  const previousSelection = useRef(selectedSpaceId)
  useEffect(() => {
    if (previousSelection.current === selectedSpaceId) return
    previousSelection.current = selectedSpaceId
    setExpanded(previous => selectedSpaceId ? new Set([...previous, selectedSpaceId]) : new Set())
  }, [selectedSpaceId])
  const matching = (space: AgentMuxSpaceFact) => `${space.name} ${space.directoryPath} ${space.hostId}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
  const filtering = query.trim().length > 0
  const spaces = catalog.spaces.filter(space => home === 'mote' ? space.kind === 'mote' : space.kind !== 'mote')
  const folders = useMemo(() => home === 'space' ? projectRailTree(catalog.spaces.filter(space => space.kind === 'folder').map(space => ({
    id: space.spaceId, hostId: space.hostId, repoPath: space.directoryPath, space
  }))) : [], [catalog.spaces, home])
  type FolderGroup = ProjectRailGroup<{ id: string; hostId: string; repoPath: string; space: AgentMuxSpaceFact }>
  const folderBranches = useMemo(() => new Set(projectRailNodes(folders).filter(node => node.children.length).map(node => node.project.id)), [folders])
  const groupLabels = useMemo(() => {
    const counts = new Map<string, number>()
    for (const group of [...folders, ...projectRailNodes(folders).flatMap(node => node.children)]) {
      if (group.label) counts.set(group.label, (counts.get(group.label) ?? 0) + 1)
    }
    return counts
  }, [folders])
  const shownFolders = filtering ? filterProjectRail(folders, project => matching(project.space)) : folders
  const tabCounts = useMemo(() => {
    const members = new Map<string, string[]>()
    for (const binding of catalog.bindings) members.set(binding.zoneId, [...(members.get(binding.zoneId) ?? []), binding.spaceId])
    const counts = new Map<string, number>()
    if (home === 'space') for (const tab of catalog.tabs) for (const id of tab.zoneId ? members.get(tab.zoneId) ?? [] : []) {
      counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    return counts
  }, [catalog.bindings, catalog.tabs, home])
  const row = (space: AgentMuxSpaceFact, depth = 0, children?: ReactNode) => {
    const open = expanded.has(space.spaceId)
    const hasChildren = (tabCounts.get(space.spaceId) ?? 0) > 0 || folderBranches.has(space.spaceId)
    const entry = <button type="button" className="mobile-space-row" aria-expanded={hasChildren ? open : undefined} onClick={() => {
        setExpanded(previous => { const next = new Set(previous); open ? next.delete(space.spaceId) : next.add(space.spaceId); return next })
        previousSelection.current = open ? null : space.spaceId
        onSelect(open ? null : space)
      }}>
        {hasChildren && <SemanticIcon name="navigation.disclosure" size={14} className="mobile-tree-chevron" />}{renderIdentity(space)}
        <strong>{space.name}</strong><small>{tabCounts.get(space.spaceId) ?? 0}</small>
      </button>
    return <li key={space.spaceId} className="mobile-space-node" data-space-id={space.spaceId} style={{ '--tree-depth': depth } as import('react').CSSProperties}>
      {renderPrimary ? <div className="mobile-space-entry">{entry}{renderPrimary(space)}</div> : entry}
      {open && <div role="group" aria-label={`${space.name} 的 Tabs`} className="mobile-space-children">{renderContents(space)}</div>}
      {children}
    </li>
  }
  function renderFolders(groups: readonly FolderGroup[], depth: number, nested = false): ReactNode {
    return groups.map(group => {
      const key = projectGroupKey(group)
      const rowDepth = Math.min(depth + (key && nested ? 1 : 0), PROJECT_RAIL_MAX_DEPTH)
      const entries = group.nodes.map(node => {
        const children = node.children.length > 0 && (filtering || expanded.has(node.project.id))
          ? <ul className="mobile-space-tree mobile-session-list">{renderFolders(node.children, rowDepth + 1, true)}</ul> : null
        return row(node.project.space, rowDepth, children)
      })
      if (!key) return <Fragment key={group.nodes[0]?.project.id}>{entries}</Fragment>
      return <li key={key} className="mobile-space-node" style={{ '--tree-depth': depth } as import('react').CSSProperties}>
        <details className="mobile-tree-folder-group" open>
          <summary title={group.groupPath ?? undefined}><SemanticIcon name="navigation.disclosure" size={13} /><span>{group.label}</span>
            {group.label && group.groupPath && (groupLabels.get(group.label) ?? 0) > 1 ? <small>{railGroupAddress(group.groupPath)}</small> : null}
          </summary>
          <ul className="mobile-space-tree mobile-session-list">{entries}</ul>
        </details>
      </li>
    })
  }
  if (home === 'mote') {
    const primaries = spaces.filter(isPrimaryMoteSpace)
    const selected = selectedSpaceId ? spaces.find(space => space.spaceId === selectedSpaceId)
      : primaries.length === 1 ? primaries[0] : undefined
    const shown = spaces.filter(matching)
    return <div className="mobile-mote-directory">
      <nav className="mobile-mote-rail" aria-label="切换 Mote">{shown.map(space => <button type="button" key={space.spaceId}
        className="mobile-mote-choice" data-space-id={space.spaceId} aria-pressed={selected?.spaceId === space.spaceId}
        aria-label={`打开 Mote 主对话 · ${space.name}`} title={space.name} onClick={() => onSelect(space)}>
        {renderIdentity(space)}<span>{space.name}</span>
      </button>)}</nav>
      {!shown.length && <p className="mobile-spatial-empty">没有匹配的 Mote。</p>}
      {selected ? <section className="mobile-mote-selected" aria-label={selected.name} data-space-id={selected.spaceId}>
        <header><h2 title={selected.name}>{selected.name}</h2><div>{renderPrimary?.(selected)}{renderProfile?.(selected)}</div></header>
        {renderContents(selected)}
      </section> : spaces.length > 0 && <p className="mobile-spatial-empty">选择一位 Mote，继续主对话或查看资料。</p>}
    </div>
  }
  const hosts = [...new Set(folders.map(group => group.hostId))]
  return <div className="mobile-space-directory">
    {(catalog.projectGroups ?? []).map(group => {
      const members = group.projectIds.map(id => spaces.find(space => space.projectId === id))
      if (filtering && !group.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()) && !members.some(space => space && matching(space))) return null
      return <details className="mobile-tree-section" key={group.groupId} open><summary><SemanticIcon name="object.link" size={14} /><strong>{group.name}</strong><small>{group.projectIds.length}</small></summary>
        <ul className="mobile-space-tree mobile-session-list">{members.map((space, index) => space ? row(space) : <li className="mobile-tree-unconfirmed" key={group.projectIds[index]}>项目暂未确认 <code>{group.projectIds[index]}</code></li>)}</ul>
      </details>
    })}
    {hosts.map(host => <details className="mobile-tree-section" key={host} open>
      <summary title={host === 'local' ? undefined : host}><SemanticIcon name="object.folders" size={14} /><strong>{host === 'local' || hosts.length === 1 ? '文件夹' : host}</strong></summary>
      <ul className="mobile-space-tree mobile-session-list">{renderFolders(shownFolders.filter(group => group.hostId === host), 0)}</ul>
    </details>)}
    {spaces.some(space => space.kind !== 'folder' && matching(space)) && <details className="mobile-tree-section" open><summary><SemanticIcon name="object.topic" size={14} /><strong>Topics 与其他</strong></summary>
      <ul className="mobile-space-tree mobile-session-list">{spaces.filter(space => space.kind !== 'folder' && matching(space)).map(space => row(space))}</ul></details>}
    {filtering && !spaces.some(matching) && <p className="mobile-spatial-empty">没有匹配的空间。</p>}
  </div>
}
