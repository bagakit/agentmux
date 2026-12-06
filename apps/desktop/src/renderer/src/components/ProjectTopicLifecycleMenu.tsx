import { useState } from 'react'
import type { ProjectTopicFact } from '@agentmux/core/spatial-graph'
import { ProjectTopicLifecycleDialog, type ProjectTopicLifecycleTarget } from './ProjectTopicLifecycleDialog'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import * as DropdownMenu from './HoverDropdownMenu'
import { DocumentOverlayPortal } from './WindowOverlayHost'

const ThemeActionMoreIcon = semanticIconComponent('action.more')
const ThemeActionEditIcon = semanticIconComponent('action.edit')
const ThemeActionArchiveIcon = semanticIconComponent('action.archive')
const ThemeActionMoveIcon = semanticIconComponent('action.move-to-folder')
const ThemeActionDeleteIcon = semanticIconComponent('action.remove')

export type ProjectTopicLifecycleAction = 'rename' | 'archive' | 'transfer' | 'delete'

export function ProjectTopicLifecycleMenu({ title, archived, onAction }: {
  title: string
  archived?: boolean
  onAction(action: ProjectTopicLifecycleAction): void
}) {
  return <DropdownMenu.Root>
    <DropdownMenu.Trigger asChild>
      <IconButton type="button" className="workspace-zone-action" aria-label={`Actions for project Topic ${title}`}
        title={`Actions for project Topic ${title}`} onClick={event => event.stopPropagation()}
        onPointerDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
        <ThemeActionMoreIcon size={13} />
      </IconButton>
    </DropdownMenu.Trigger>
    <DocumentOverlayPortal component={DropdownMenu.Portal}>
      <DropdownMenu.Content className="tab-context-menu" align="end" collisionPadding={8}
        onClick={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}
        onKeyDown={event => event.stopPropagation()}>
        <DropdownMenu.Item className="tab-context-menu__item" onSelect={() => onAction('rename')}>
          <ThemeActionEditIcon size={14} /><span>Rename project Topic…</span>
        </DropdownMenu.Item>
        <DropdownMenu.Item className="tab-context-menu__item" onSelect={() => onAction('archive')}>
          <ThemeActionArchiveIcon size={14} /><span>{archived ? 'Restore project Topic' : 'Archive project Topic'}</span>
        </DropdownMenu.Item>
        <DropdownMenu.Item className="tab-context-menu__item" onSelect={() => onAction('transfer')}>
          <ThemeActionMoveIcon size={14} /><span>Transfer project Topic…</span>
        </DropdownMenu.Item>
        <DropdownMenu.Separator className="tab-context-menu__separator" />
        <DropdownMenu.Item className="tab-context-menu__item" onSelect={() => onAction('delete')}>
          <ThemeActionDeleteIcon size={14} /><span>Delete project Topic…</span>
        </DropdownMenu.Item>
      </DropdownMenu.Content>
    </DocumentOverlayPortal>
  </DropdownMenu.Root>
}

/** One dialog per directory, with the exact owner observed at the time of the action. */
export function useProjectTopicLifecycle() {
  const [request, setRequest] = useState<{ target: ProjectTopicLifecycleTarget; action: ProjectTopicLifecycleAction } | null>(null)
  function menu(topic: ProjectTopicFact | undefined, scope?: string) {
    if (topic?.source !== 'directory' || !topic.ownerSpaceId || !topic.title ||
        scope !== undefined && scope !== topic.ownerSpaceId) return null
    const target = { spaceId: topic.ownerSpaceId, zoneId: topic.zoneId, topicId: topic.topicId,
      title: topic.title, archived: topic.archived === true }
    return <ProjectTopicLifecycleMenu title={target.title} archived={target.archived}
      onAction={action => setRequest({ action, target })} />
  }
  return { menu, dialog: <ProjectTopicLifecycleDialog target={request?.target ?? null} action={request?.action ?? null}
    onClose={() => setRequest(null)} /> }
}
