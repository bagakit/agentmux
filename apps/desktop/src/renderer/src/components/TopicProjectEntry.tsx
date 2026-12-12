import { type CSSProperties, type ReactNode, useMemo } from 'react'
import type { TopicCategory } from '@agentmux/core/control'
import { formatSpaceAddress } from '@agentmux/core/sharing'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { SCRATCH_WORKSPACE_ID, scratchTopicPhysicalPath, type ScratchTopicSnapshot } from '@agentmux/host/mote-model'
import { isTopicVisibleInBinding } from '@agentmux/host/topic-categories'
import type { WorkspaceRecord } from '../../../shared/contracts'
import { originalTopicAddress } from '../../../shared/space-addresses'
import { useAppStore } from '../store'
import { scratchTopicsForWorkspace } from '../lib/scratch-topic-snapshots'
import { projectOverviewIconTarget, topicSpaceIconTarget, type SpaceIconOverrides, type SpaceIconTarget } from '../lib/space-object-appearance'
import { matchesDirectoryTopic, useDesktopProjectCatalog, type ProjectOverview } from '../lib/project-topic-navigation'
import { matchesSpaceQuery } from '../lib/space-tree-navigation'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { ProjectPathButton } from './ProjectRailRow'
import { SpaceObjectIcon } from './SpaceObjectIcon'
import { SpaceObjectContextMenu } from './SpaceObjectContextMenu'
import { TopicCategoryContextMenu, TopicCategoryActionsMenu } from './TopicCategoryMenu'

type PinnedTopic = { topic: ScratchTopicSnapshot; target: SpaceIconTarget | null }
export type TopicProject = { category: ProjectOverview; count: number | null; matches: boolean; pinnedTopics: PinnedTopic[] }
const ThemeObjectTopicIcon = semanticIconComponent('object.topic')
const ThemeActionPinIcon = semanticIconComponent('action.pin')
const NO_PINNED_TOPIC_IDS: readonly string[] = []

/** Reuse the original directory observation. Never infer membership from the name or path. */
export function useTopicProjects(workspace: WorkspaceRecord | null | undefined, query: string) {
  const catalog = useDesktopProjectCatalog()
  const topics = useAppStore(state => scratchTopicsForWorkspace(state.scratchTopicSnapshots, workspace))
  // The aggregate error also includes individual Topic and Mote detail failures.
  const discoveryFailed = useAppStore(state => Boolean(workspace && state.scratchTopicSnapshots[workspace.id]?.discoveryError))
  const countKnown = topics !== null && !discoveryFailed
  const bindings = useAppStore(state => state.spaceZoneBindings)
  const pinnedIds = useAppStore(state => state.pinnedItems[SCRATCH_WORKSPACE_ID] ?? NO_PINNED_TOPIC_IDS)
  const topicsBySpace = useMemo(() => {
    const bySpace = new Map<string, ScratchTopicSnapshot[]>()
    if (!workspace || !topics) return bySpace
    for (const topic of topics) {
      const address = originalTopicAddress(workspace, topic, bindings)
      const binding = address && bindings[address.zoneId]
      if (!binding?.relations || !isTopicVisibleInBinding(topic, binding, bindings)) continue
      for (const [spaceId, bound] of Object.entries(binding.relations)) {
        if (bound !== true) continue
        const entries = bySpace.get(spaceId) ?? []
        entries.push(topic)
        bySpace.set(spaceId, entries)
      }
    }
    return bySpace
  }, [workspace, topics, bindings])
  return useMemo(() => {
    const byHost = new Map<string, TopicProject[]>()
    const bySpace = new Map<string, TopicProject>()
    if (!workspace) return { byHost, bySpace }
    const pinned = new Set(pinnedIds)
    for (const category of catalog.overviewById.values()) {
      if (bySpace.has(category.spaceId)) continue
      const matches = matchesSpaceQuery(query, 'Projects', 'Topics', category.title, category.hostId, category.directoryPath)
      const categoryTopics = topicsBySpace.get(category.spaceId) ?? []
      const directories = catalog.bySpace.get(category.spaceId)?.filter(topic => topic.source === 'directory') ?? []
      const entry = { category, count: countKnown ? categoryTopics.length + directories.length : null,
        matches: matches || directories.some(topic => matchesDirectoryTopic(query, catalog, topic)), pinnedTopics: [] as PinnedTopic[] }
      bySpace.set(category.spaceId, entry)
      const group = byHost.get(category.hostId) ?? []
      group.push(entry)
      byHost.set(category.hostId, group)
      for (const topic of categoryTopics) {
        const topicMatches = matchesSpaceQuery(query, 'Topics', entry.category.title, topic.title, topic.summary,
          scratchTopicPhysicalPath(workspace, topic), workspace.hostId)
        if (!entry.matches && topicMatches) entry.matches = true
        if (pinned.has(topic.id) && topicMatches) entry.pinnedTopics.push({
          topic,
          target: topicSpaceIconTarget(workspace, topic, bindings)
        })
      }
    }
    return { byHost, bySpace }
  }, [workspace, topicsBySpace, countKnown, bindings, pinnedIds, query, catalog])
}

export function openTopicProject(workspace: WorkspaceRecord, category: ProjectOverview) {
  useAppStore.setState({ activeWorkspaceId: workspace.id, mainSurface: 'workbench', workspaceTool: 'files-branches', toolsOpen: true,
    workbenchSpaceSelection: { spaceId: category.spaceId, zoneId: null, workspaceId: workspace.id, topicId: null, tabId: null, groupId: null, regionId: null },
    retainedSpatialFocus: null, workbenchNavigationInputPolicy: null })
}

export function TopicProjectEntry({ entry, workspace, parentId, active, icons, onChangeIcon, onRename, folder }: {
  folder?: { depth: number; render(overview: ReactNode, target?: SpaceIconTarget): ReactNode }
  entry: TopicProject; workspace: WorkspaceRecord; parentId: string; active: boolean; icons: SpaceIconOverrides
  onChangeIcon(target: SpaceIconTarget): void; onRename(category: TopicCategory): void
}) {
  const { category, count } = entry
  const target = projectOverviewIconTarget(category)
  const local = useAppStore(state => category.hostId === 'local' && state.config?.hosts.some(host => host.id === category.hostId && host.kind === 'local'))
  const activeWorkspaceId = useAppStore(state => state.activeWorkspaceId)
  const selection = useAppStore(state => state.workbenchSpaceSelection)
  const openTopic = useAppStore(state => state.openScratchTopic)
  const togglePinned = useAppStore(state => state.togglePinnedItem)
  const reportError = useAppStore(state => state.reportError)
  const categoryNavigationId = folder ? category.spaceId : local ? `topic-category:${category.categoryId}` : `topic-project:${category.spaceId}`
  const actions = { target, ...(local && category.categoryId !== undefined ? { onChangeIcon, onRename: () => onRename(category) } : {}),
    onCopyLink: () => void copyTextToClipboard(formatSpaceAddress({ spaceId: category.spaceId }), useAppStore.getState().reportError) }
  const overviewLabel = `${category.title} overview · ${count === null ? 'Topic count unavailable' : `${count} ${count === 1 ? 'Topic' : 'Topics'}`}`
  const visibleCount = count === 0 ? null : count ?? '—'
  const content = (
    <div className="topic-project-entry__content">
      {folder ? folder.render(
        <button type="button" className="project-topic-overview" data-project-entry-space={category.spaceId}
          title={count === 0 ? `${category.title} overview` : overviewLabel} aria-label={overviewLabel} aria-current={active ? 'page' : undefined}
          onClick={() => openTopicProject(workspace, category)}>
          <ThemeObjectTopicIcon size={13} aria-hidden="true" />{visibleCount}
        </button>, category.categoryId === undefined ? undefined : target
      ) : <TopicCategoryContextMenu {...actions}>
        <div className="project-rail-row-shell space-category-heading" style={{ '--rail-depth': 1 } as CSSProperties }>
          <ProjectPathButton name={category.title} detail={category.hostId + ' · ' + category.directoryPath} type="button"
            className={'project-rail-row' + (active ? ' project-rail-row--active' : '')}
            aria-label={overviewLabel} aria-current={active ? 'page' : undefined}
            data-project-entry-space={category.spaceId} data-space-nav={categoryNavigationId}
            data-space-parent={parentId} data-space-icon-target={target.key}
            onClick={() => openTopicProject(workspace, category)}>
            <SpaceObjectIcon kind="category" name={category.title} manualIcon={icons[target.key] ?? null} imageTarget={target.imageTarget} />
            <span className="project-rail-row__identity"><strong>{category.title}</strong>
              {visibleCount !== null ? <small className="project-rail-row__path">{visibleCount}</small> : null}
            </span>
          </ProjectPathButton>
        </div>
      </TopicCategoryContextMenu>}
      {entry.pinnedTopics.map(({ topic, target: topicTarget }) => {
        const selected = activeWorkspaceId === workspace.id && selection?.topicId === topic.id && selection.spaceId === category.spaceId
        return <SpaceObjectContextMenu key={topic.id} target={topicTarget} onChangeIcon={onChangeIcon}
          returnFocus={() => {
            const sibling = [...document.querySelectorAll<HTMLButtonElement>('[data-space-pin-owner="__scratch__"]')]
              .find(button => button.dataset.spaceParent === categoryNavigationId && button.dataset.spaceNav !== `topic:${topic.id}`)
            return sibling ?? document.querySelector<HTMLButtonElement>(`[data-space-nav="${CSS.escape(categoryNavigationId)}"]`)
          }}
          topicActions={{ pinned: true, onTogglePin: () => togglePinned(SCRATCH_WORKSPACE_ID, topic.id) }}>
          <div className="project-rail-row-shell" style={{ '--rail-depth': (folder?.depth ?? 1) + 1 } as CSSProperties}>
            <button type="button" className={`project-rail-row project-rail-row--pinned-child${selected ? ' project-rail-row--active' : ''}`}
              data-space-nav={`topic:${topic.id}`} data-space-parent={categoryNavigationId} data-space-pin-owner={SCRATCH_WORKSPACE_ID}
              {...(topicTarget ? { 'data-space-icon-target': topicTarget.key } : {})}
              aria-label={`Open pinned Topic · ${topic.title}`} aria-current={selected ? 'page' : undefined}
              title={`${topic.title}\nPinned Topic`}
              onClick={() => void openTopic(topic.id, workspace.id, { displaySpaceId: category.spaceId }).catch(reportError)}>
              <span className="project-rail-row__icon" aria-hidden="true"><ThemeActionPinIcon size={11} /></span>
              <span className="project-rail-row__identity"><strong>{topic.title}</strong></span>
            </button>
          </div>
        </SpaceObjectContextMenu>
      })}
      {category.readError ? <div className="surface-inline-error" role="status">{category.readError}</div> : null}
    </div>
  )
  // ProjectRailRow already owns the folder entry and its disclosure.
  if (folder && category.categoryId === undefined) return content
  return <div className="project-rail-entry" data-space-entry>
    {content}
    {category.categoryId !== undefined ? <TopicCategoryActionsMenu {...actions} /> : null}
  </div>
}
