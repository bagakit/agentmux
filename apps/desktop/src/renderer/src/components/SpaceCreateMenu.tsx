import { IconButton } from '@agentmux/client-ui/components/IconButton'
import * as DropdownMenu from './HoverDropdownMenu'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { MoteIcon } from '@agentmux/client-ui/components/MoteIcon'
import { useState } from 'react'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { openInboxLauncher } from '../lib/inbox-agent-launcher'
import { defaultTopicProjectName } from '../lib/topic-creation-authorization'
import { newTopicTitle, useProjectTopicCreation } from '../hooks/useProjectTopicCreation'
import { useAppStore } from '../store'
import { DocumentOverlayPortal } from './WindowOverlayHost'

const ThemeActionCreateSpaceIcon = semanticIconComponent('action.create-space')
const NewAgentIcon = semanticIconComponent('action.create-agent')
const ThemeObjectFolderOpenIcon = semanticIconComponent('object.folder-open')
const ThemeObjectTopicIcon = semanticIconComponent('object.topic')
const ThemeObjectLinkIcon = semanticIconComponent('object.link')


export function SpaceCreateMenu({ onOpenFolder, onCreateTopicProject, onCreateProjectGroup }: { onOpenFolder(): Promise<void>; onCreateTopicProject?: (() => void) | undefined; onCreateProjectGroup?(): void }) {
  const workspace = useAppStore(state => state.config?.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID))
  const destination = useAppStore(defaultTopicProjectName)
  const { creating, createTopic } = useProjectTopicCreation(workspace)
  const createScratchTopic = useAppStore(state => state.createScratchTopic)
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
          {!workspace ? <DropdownMenu.Label className="tab-context-menu__heading">Topic workspace unavailable</DropdownMenu.Label> : null}
          <DropdownMenu.Item className="tab-context-menu__item" disabled={workspace?.hostId !== 'local'}
            title="Start a separate Topic when you launch the Agent" onSelect={() => void run(async () => openInboxLauncher())}>
            <NewAgentIcon size={14} /><span>New Agent in {destination}</span>
          </DropdownMenu.Item>
          <DropdownMenu.Item className="tab-context-menu__item" disabled={!workspace || creating} aria-busy={creating || undefined}
            title={newTopicTitle(destination)} onSelect={() => void createTopic().catch(reportError)}>
            <ThemeObjectTopicIcon size={14} /><span>New Topic in {destination}</span>
          </DropdownMenu.Item>
          <DropdownMenu.Item className="tab-context-menu__item" disabled={!workspace} onSelect={() => void run(() => createScratchTopic('mote'))}>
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
