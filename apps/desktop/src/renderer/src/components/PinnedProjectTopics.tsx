import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import type { CSSProperties } from 'react'
import type { ProjectOverviewEntry } from '../lib/space-projects'
import type { SpaceIconTarget } from '../lib/space-object-appearance'
import { useWorkbenchDocument } from '../lib/workbench-document'
import { useAppStore } from '../store'
import { SpaceObjectContextMenu } from './SpaceObjectContextMenu'

const ThemeActionPinIcon = semanticIconComponent('action.pin')

export function PinnedProjectTopics({ entry, depth, onChangeIcon }: {
  entry: ProjectOverviewEntry
  depth: number
  onChangeIcon(target: SpaceIconTarget): void
}) {
  const { category } = entry
  const ownerDocument = useWorkbenchDocument()
  const selection = useAppStore(state => state.workbenchSpaceSelection)
  const activeWorkspaceId = useAppStore(state => state.activeWorkspaceId)
  const openTopic = useAppStore(state => state.openScratchTopic)
  const togglePinned = useAppStore(state => state.togglePinnedItem)
  const reportError = useAppStore(state => state.reportError)
  return entry.pinnedTopics.map(({ topic, target: topicTarget }) => {
    const selected = activeWorkspaceId === SCRATCH_WORKSPACE_ID && selection?.topicId === topic.id && !selection.sourceRuntimeId && selection.spaceId === category.spaceId
    return <SpaceObjectContextMenu key={topic.id} target={topicTarget} onChangeIcon={onChangeIcon}
      returnFocus={() => {
        const sibling = [...ownerDocument.querySelectorAll<HTMLButtonElement>('[data-space-pin-owner="__scratch__"]')]
          .find(button => button.dataset.spaceParent === category.spaceId && button.dataset.spaceNav !== `topic:${topic.id}`)
        return sibling ?? [...ownerDocument.querySelectorAll<HTMLButtonElement>('[data-space-nav]')]
          .find(button => button.dataset.spaceNav === category.spaceId) ?? null
      }}
      topicActions={{ pinned: true, onTogglePin: () => togglePinned(SCRATCH_WORKSPACE_ID, topic.id) }}>
      <div className="project-rail-row-shell" style={{ '--rail-depth': depth + 1 } as CSSProperties}>
        <button type="button" className={`project-rail-row project-rail-row--pinned-child${selected ? ' project-rail-row--active' : ''}`}
          data-space-nav={`topic:${topic.id}`} data-space-parent={category.spaceId} data-space-pin-owner={SCRATCH_WORKSPACE_ID}
          {...(topicTarget ? { 'data-space-icon-target': topicTarget.key } : {})}
          aria-label={`Open pinned Topic · ${topic.title}`} aria-current={selected ? 'page' : undefined}
          title={`${topic.title}\nPinned Topic`}
          onClick={() => void openTopic(topic.id, SCRATCH_WORKSPACE_ID, { displaySpaceId: category.spaceId }).catch(reportError)}>
          <span className="project-rail-row__icon" aria-hidden="true"><ThemeActionPinIcon size={11} /></span>
          <span className="project-rail-row__identity"><strong>{topic.title}</strong></span>
        </button>
      </div>
    </SpaceObjectContextMenu>
  })
}
