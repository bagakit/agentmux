import { useMemo, type CSSProperties } from 'react'
import type { TopicCategory } from '@agentmux/core/control'
import { formatSpaceAddress } from '@agentmux/core/sharing'
import { scratchTopicPhysicalPath } from '@agentmux/host/mote-model'
import { isKnowledgeTopicInBindings } from '@agentmux/host/topic-categories'
import type { WorkspaceRecord } from '../../../shared/contracts'
import { originalTopicAddress } from '../../../shared/space-addresses'
import { useAppStore } from '../store'
import { scratchTopicsForWorkspace } from '../lib/scratch-topic-snapshots'
import { categorySpaceIconTarget, type SpaceIconOverrides, type SpaceIconTarget } from '../lib/space-object-appearance'
import { matchesSpaceQuery } from '../lib/space-tree-navigation'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { ProjectPathButton } from './ProjectRailRow'
import { SpaceObjectIcon } from './SpaceObjectIcon'
import { TopicCategoryContextMenu, TopicCategoryActionsMenu } from './TopicCategoryMenu'

type Entry = { category: TopicCategory; count: number | null; matches: boolean }

/** Reuse the original directory observation. Never infer membership from the name or path. */
export function useTopicProjects(workspace: WorkspaceRecord | null | undefined, query: string) {
  const topics = useAppStore(state => scratchTopicsForWorkspace(state.scratchTopicSnapshots, workspace))
  const categories = useAppStore(state => state.topicCategories)
  const bindings = useAppStore(state => state.spaceZoneBindings)
  return useMemo(() => {
    const byHost = new Map<string, Entry[]>()
    if (!workspace) return byHost
    const bySpace = new Map<string, Entry>()
    for (const category of categories) {
      if (bySpace.has(category.spaceId)) continue
      const matches = matchesSpaceQuery(query, 'Projects', 'Topics', category.title, category.hostId, category.directoryPath)
      const entry = { category, count: topics ? 0 : null, matches }
      bySpace.set(category.spaceId, entry)
      const group = byHost.get(category.hostId) ?? []
      group.push(entry)
      byHost.set(category.hostId, group)
    }
    for (const topic of topics ?? []) {
      if (!isKnowledgeTopicInBindings(topic, bindings)) continue
      const address = originalTopicAddress(workspace, topic, bindings)
      if (!address) continue
      for (const [spaceId, bound] of Object.entries(bindings[address.zoneId]?.relations ?? {})) {
        const entry = bySpace.get(spaceId)
        if (!entry || bound !== true) continue
        entry.count = (entry.count ?? 0) + 1
        if (!entry.matches) entry.matches = matchesSpaceQuery(query, 'Topics', entry.category.title, topic.title, topic.summary,
          scratchTopicPhysicalPath(workspace, topic), workspace.hostId)
      }
    }
    return byHost
  }, [workspace, categories, topics, bindings, query])
}

export function openTopicProject(workspace: WorkspaceRecord, category: TopicCategory) {
  // Selecting the project explicitly opens its overview. The original Tab layout remains untouched.
  useAppStore.setState({ activeWorkspaceId: workspace.id, mainSurface: 'workbench', workspaceTool: 'files-branches', toolsOpen: true,
    workbenchSpaceSelection: { spaceId: category.spaceId, zoneId: null, workspaceId: workspace.id, topicId: null, tabId: null, groupId: null, regionId: null },
    retainedSpatialFocus: null, workbenchNavigationInputPolicy: null })
}

export function TopicProjectEntry({ entry, workspace, parentId, active, icons, onChangeIcon, onRename }: {
  entry: Entry; workspace: WorkspaceRecord; parentId: string; active: boolean; icons: SpaceIconOverrides
  onChangeIcon(target: SpaceIconTarget): void; onRename(category: TopicCategory): void
}) {
  const { category, count } = entry
  const target = categorySpaceIconTarget(category)
  // The Category writer has no Host argument. A retained remote ID cannot identify a local write target.
  const local = useAppStore(state => category.hostId === 'local' && state.config?.hosts.some(host => host.id === category.hostId && host.kind === 'local'))
  const actions = { target, ...(local ? { onChangeIcon, onRename: () => onRename(category) } : {}),
    onCopyLink: () => void copyTextToClipboard(formatSpaceAddress({ spaceId: category.spaceId }), useAppStore.getState().reportError) }
  return <TopicCategoryContextMenu {...actions}>
    <div className="project-rail-entry" data-space-entry>
      <div className="project-rail-row-shell space-category-heading" style={{ '--rail-depth': 1 } as CSSProperties}>
        <ProjectPathButton name={category.title} detail={category.hostId + ' · ' + category.directoryPath} type="button"
          className={'project-rail-row' + (active ? ' project-rail-row--active' : '')}
          aria-label={category.title + ' overview'} aria-current={active ? 'page' : undefined}
          data-project-entry-space={category.spaceId} data-space-nav={local ? 'topic-category:' + category.categoryId : 'topic-project:' + category.spaceId}
          data-space-parent={parentId} data-space-icon-target={target.key}
          onClick={() => openTopicProject(workspace, category)}>
          <SpaceObjectIcon kind="category" name={category.title} manualIcon={icons[target.key] ?? null} imageTarget={target.imageTarget} />
          <span className="project-rail-row__identity"><strong>{category.title}</strong>
            <small className="project-rail-row__path">{count === null ? 'Topics' : count + (count === 1 ? ' Topic' : ' Topics')}</small>
          </span>
        </ProjectPathButton>
        <TopicCategoryActionsMenu {...actions} />
      </div>
      {category.readError ? <div className="surface-inline-error" role="status">{category.readError}</div> : null}
    </div>
  </TopicCategoryContextMenu>
}
