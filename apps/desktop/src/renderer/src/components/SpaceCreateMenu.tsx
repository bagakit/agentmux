import { IconButton } from '@agentmux/client-ui/components/IconButton'
import * as DropdownMenu from './HoverDropdownMenu'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { MoteIcon } from '@agentmux/client-ui/components/MoteIcon'
import { useState } from 'react'
import { useAppStore } from '../store'
import { DocumentOverlayPortal } from './WindowOverlayHost'

const ThemeActionCreateSpaceIcon = semanticIconComponent('action.create-space')
const ThemeObjectFolderOpenIcon = semanticIconComponent('object.folder-open')
const ThemeObjectTopicIcon = semanticIconComponent('object.topic')
const ThemeObjectLinkIcon = semanticIconComponent('object.link')


export function SpaceCreateMenu({ onOpenFolder, onCreateTopicProject, onCreateProjectGroup }: { onOpenFolder(): Promise<void>; onCreateTopicProject?: (() => void) | undefined; onCreateProjectGroup?(): void }) {
  const createTopic = useAppStore((state) => state.createScratchTopic)
  const reportError = useAppStore((state) => state.reportError)
  const [busy, setBusy] = useState(false)
  async function run(action: () => Promise<unknown>): Promise<void> {
    setBusy(true)
    try { await action() } catch (error) { reportError(error) } finally { setBusy(false) }
  }
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <IconButton type="button" aria-label="Add Space" title="Add Space" disabled={busy}><ThemeActionCreateSpaceIcon size={15} /></IconButton>
      </DropdownMenu.Trigger>
      <DocumentOverlayPortal component={DropdownMenu.Portal}>
        <DropdownMenu.Content className="tab-context-menu" collisionPadding={8} align="end">
          <DropdownMenu.Item className="tab-context-menu__item" onSelect={() => void run(onOpenFolder)}>
            <ThemeObjectFolderOpenIcon size={14} /><span>Open Folder As a Project</span>
          </DropdownMenu.Item>
          {onCreateTopicProject ? <DropdownMenu.Item className="tab-context-menu__item" onSelect={onCreateTopicProject}>
            <ThemeObjectTopicIcon size={14} /><span>Create project</span>
          </DropdownMenu.Item> : null}
          <DropdownMenu.Item className="tab-context-menu__item" onSelect={() => void run(() => createTopic())}>
            <ThemeObjectTopicIcon size={14} /><span>Create Another Topic</span>
          </DropdownMenu.Item>
          <DropdownMenu.Item className="tab-context-menu__item" onSelect={() => void run(() => createTopic('mote'))}>
            <MoteIcon size={14} /><span>Create Mote</span>
          </DropdownMenu.Item>
          {onCreateProjectGroup ? <DropdownMenu.Item className="tab-context-menu__item" onSelect={onCreateProjectGroup}>
            <ThemeObjectLinkIcon size={14} /><span>Create project group</span>
          </DropdownMenu.Item> : null}
        </DropdownMenu.Content>
      </DocumentOverlayPortal>
    </DropdownMenu.Root>
  )
}
