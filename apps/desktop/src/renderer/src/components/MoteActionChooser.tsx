import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useMemo } from 'react'
import type { ScratchTopicSnapshot } from '../../../shared/contracts'
import { moteDirectoryTopics, SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { useAppStore } from '../store'
import { topicSpaceIconTarget } from '../lib/space-object-appearance'
import { SpaceObjectIcon } from './SpaceObjectIcon'
import * as DropdownMenu from './HoverDropdownMenu'

const ThemeStatusSelectedIcon = semanticIconComponent('status.selected')
const ThemeNavigationDownIcon = semanticIconComponent('navigation.down')
const AgentIcon = semanticIconComponent('object.agent')

export type MoteChooserNewAgent = { kind: 'new-agent'; key: string; label?: string; selected: boolean; onSelect(): void }

function LauncherMoteAvatar({ mote, topicId, active }: { mote?: ScratchTopicSnapshot | undefined; topicId: string; active: boolean }) {
  const workspace = useAppStore(state => state.config?.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID))
  const target = useMemo(() => workspace && mote ? topicSpaceIconTarget(workspace, mote) : undefined, [workspace, mote])
  const icon = useAppStore(state => target ? state.spaceObjectIcons[target.key] ?? null : null)
  return <SpaceObjectIcon kind="mote" name={mote?.title ?? 'Saved Mote'} manualIcon={icon} visible={active} readActive={active}
    avatarWorkspaceId={workspace?.id} avatarTopicId={topicId} avatarObjectKey={target?.key} />
}

/** One existing Mote choice, shared by creation and ordinary task handoffs. */
export function MoteActionChooser({ motes, topicId, pending, onSelect, active = true, showMotes = true, newAgent, existingAgent, original, menuContainer, onOpenChange }: {
  motes: readonly ScratchTopicSnapshot[]; topicId: string; pending: boolean; onSelect(id: string): void; active?: boolean; showMotes?: boolean
  existingAgent?: { selected: boolean; label?: string; onSelect(): void } | undefined
  original?: { selected: boolean; label: string; menuLabel: string; groupLabel: string; onSelect(): void }
  onOpenChange?(open: boolean): void
  newAgent?: MoteChooserNewAgent | undefined; menuContainer?: HTMLElement | null | undefined
}) {
  const zh = navigator.language.startsWith('zh')
  const selectedMote = motes.find(mote => mote.id === topicId)
  const availableMotes = moteDirectoryTopics(motes, 'new-targets')
  const moteName = selectedMote?.title ?? (zh ? '已保存的 Mote' : 'Saved Mote')
  const agentSelected = existingAgent?.selected || newAgent?.selected || original?.selected
  const recipientName = original?.selected ? original.label : existingAgent?.selected ? existingAgent.label ?? '已有 Agent' : newAgent?.selected ? newAgent.label ?? 'New Agent' : moteName
  const face = agentSelected ? <AgentIcon size={18} /> : <LauncherMoteAvatar mote={selectedMote} topicId={topicId} active={active} />
  if (!original && !existingAgent && !newAgent && availableMotes.length === 1 && availableMotes[0]!.id === topicId) {
    return <span className="launcher-mote__target" title={moteName}>{face}<span className="launcher-mote__name">{moteName}</span></span>
  }
  return <DropdownMenu.Root {...(onOpenChange ? { onOpenChange } : {})}>
    <DropdownMenu.Trigger className="launcher-mote__target" aria-label={`${original || newAgent || existingAgent ? zh ? '选择收件人' : 'Choose recipient' : zh ? '选择 Mote' : 'Choose Mote'}: ${recipientName}`}
      title={recipientName} disabled={pending}>{face}<span className="launcher-mote__name">{recipientName}</span><ThemeNavigationDownIcon size={12} /></DropdownMenu.Trigger>
    <DropdownMenu.Portal {...(menuContainer ? { container: menuContainer } : {})}>
      <DropdownMenu.Content className="tab-context-menu composer-menu" side="top" align="start">
        {original ? <>
          <DropdownMenu.Item className="tab-context-menu__item" onSelect={original.onSelect}>
            <AgentIcon size={18} /><span>{original.menuLabel}</span>
            {original.selected ? <span aria-label={zh ? '已选收件人' : 'Selected recipient'}><ThemeStatusSelectedIcon size={12} /></span> : null}
          </DropdownMenu.Item>
          <DropdownMenu.Separator className="tab-context-menu__separator" />
          <DropdownMenu.Label className="tab-context-menu__heading">{original.groupLabel}</DropdownMenu.Label>
        </> : null}
        {availableMotes.map(mote => <DropdownMenu.Item key={mote.id} className="tab-context-menu__item" onSelect={() => onSelect(mote.id)}>
          <LauncherMoteAvatar mote={mote} topicId={mote.id} active={active} /><span>{mote.title}</span>
          {!agentSelected && mote.id === topicId ? <span aria-label={zh ? '已选 Mote' : 'Selected Mote'}><ThemeStatusSelectedIcon size={12} /></span> : null}
        </DropdownMenu.Item>)}
        {showMotes && availableMotes.length === 0 ? <DropdownMenu.Item className="tab-context-menu__item" disabled>{zh ? '暂无活跃的 Mote' : 'No active Motes'}</DropdownMenu.Item> : null}
        {showMotes && (existingAgent || newAgent) ? <DropdownMenu.Separator className="tab-context-menu__separator" /> : null}
        {existingAgent ? <DropdownMenu.Item className="tab-context-menu__item" onSelect={existingAgent.onSelect}>
          <AgentIcon size={18} /><span>{existingAgent.label ?? '已有 Agent'}</span>{existingAgent.selected ? <span aria-label={zh ? '已选收件人' : 'Selected recipient'}><ThemeStatusSelectedIcon size={12} /></span> : null}
        </DropdownMenu.Item> : null}
        {newAgent ? <DropdownMenu.Item className="tab-context-menu__item" onSelect={newAgent.onSelect}>
          <AgentIcon size={18} /><span>{newAgent.label ?? 'New Agent'}</span>{newAgent.selected ? <span aria-label={zh ? '已选收件人' : 'Selected recipient'}><ThemeStatusSelectedIcon size={12} /></span> : null}
        </DropdownMenu.Item> : null}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>
}
