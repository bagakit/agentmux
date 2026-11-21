import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import * as ContextMenu from '@radix-ui/react-context-menu'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { Button } from '@agentmux/client-ui/components/Button'
import { MoteGroupAvatar, MoteGroupConversation, useMoteGroups, type MoteGroupDraft, type MoteGroupCreation, type MoteGroupCandidate, type MoteGroupReadingPositions, type RenderMoteGroupAvatar } from '@agentmux/client-ui/components/MoteGroupConversation'
import type { MoteGroupSummary } from '@agentmux/core/mote/group'
import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { formatAmuxObjectLink } from '@agentmux/core/sharing'
import { scratchTopicLogicalPath } from '@agentmux/host/mote-model'
import { MoteGroupFiles } from '@agentmux/client-ui/components/MoteGroupFiles'
import type { ScratchTopicSnapshot, WorkspaceRecord } from '../../../shared/contracts'
import { useAppStore } from '../store'
import { topicSpaceIconTarget } from '../lib/space-object-appearance'
import { SpaceObjectIcon } from './SpaceObjectIcon'
import { api } from '../lib/api'
import { checkpointLauncherState, useLauncherState } from '../lib/launcher-state'
import { requestMoteGroupFloatingOpen, requestPmoTeamsTopicFloatingClose } from '../lib/pmo-teams-topic-floating'
import { MoteSessionConversation } from './MoteSessionConversation'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { opensContextMenuFromKeyboard } from '../lib/context-menu-key'
import { moteConnectionTarget } from '../lib/mote-connection-default'

const draftKey = (groupId: string) => 'mote-group:' + groupId
const creationKey = 'mote-group-creation'
function readSaved<T>(key: string): T | null {
  const saved = useLauncherState.getState().drafts[key]?.prompt
  if (!saved) return null
  try { return JSON.parse(saved) as T } catch { return null }
}
function save(key: string, value: string) {
  if (!useLauncherState.getState().setDraft(key, 'prompt', value)) throw new Error('群聊草稿保存失败。')
}
const draft = {
  read(groupId: string): MoteGroupDraft | null {
    const value = readSaved<MoteGroupDraft>(draftKey(groupId))
    return value && typeof value.body === 'string' && Array.isArray(value.recipientIds) ? value : null
  },
  async write(groupId: string, value: MoteGroupDraft) {
    save(draftKey(groupId), JSON.stringify(value))
    if (value.operationId || !value.body) await checkpointLauncherState()
  },
  async clear(groupId: string, operationId: string) {
    if (draft.read(groupId)?.operationId !== operationId) return
    save(draftKey(groupId), '')
    await checkpointLauncherState()
  }
}
const creation = {
  read() { return readSaved<MoteGroupCreation>(creationKey) },
  async write(input: MoteGroupCreation) {
    save(creationKey, JSON.stringify(input))
    await checkpointLauncherState()
  },
  async clear(operationId: string) {
    if (creation.read()?.operationId !== operationId) return
    save(creationKey, '')
    await checkpointLauncherState()
  }
}

type TopicCandidate = MoteGroupCandidate & { topicId: string }
export function DesktopGroupMoteAvatar({ workspace, topic }: { workspace: WorkspaceRecord; topic: ScratchTopicSnapshot }) {
  const bindings = useAppStore(state => state.spaceZoneBindings)
  const target = topicSpaceIconTarget(workspace, topic, bindings)
  const manualIcon = useAppStore(state => target ? state.spaceObjectIcons[target.key] ?? null : null)
  return <SpaceObjectIcon kind="mote" name={topic.title} manualIcon={manualIcon} avatarObjectKey={target?.key}

export function useDesktopGroupMotes(workspace: WorkspaceRecord | undefined, motes: readonly ScratchTopicSnapshot[], visible: boolean) {
  const bindings = useAppStore(state => state.spaceZoneBindings)
  const identities = useMemo(() => visible && workspace ? motes.flatMap(topic => {
    const rootPath = scratchTopicLogicalPath(workspace, topic)
    if (rootPath === null) return []
    const target = moteConnectionTarget({ workspace, topic, rootPath }, bindings)
    return target ? [{ target, name: topic.title, topic }] : []
  }) : [], [visible, workspace, motes, bindings])
  const renderAvatar: RenderMoteGroupAvatar = useCallback((moteId, _name, target) => {
    const identity = identities.find(item => item.target.spaceId === moteId) ?? identities.find(item => target && item.target.zoneId === target.zoneId &&
      item.target.expectedResource.hostId === target.expectedResource.hostId && item.target.expectedResource.workspaceId === target.expectedResource.workspaceId &&
      item.target.expectedResource.workspacePath === target.expectedResource.workspacePath)
    return identity && workspace ? <DesktopGroupMoteAvatar workspace={workspace} topic={identity.topic} /> : null
  }, [identities, workspace])
  return { identities, renderAvatar }
}
    avatarWorkspaceId={target?.avatarTarget?.workspaceId} avatarTopicId={target?.avatarTarget?.topicId} />
}

export function DesktopMoteGroup({ groupId, initialGroup, moteId, members, creating, candidates, topicCandidates, renderMoteAvatar, onOpen, onClose, onChanged, onPerspectiveChange, positions }: {
  groupId: string | null
  initialGroup?: MoteGroupSummary | undefined
  moteId?: string | undefined
  members?: boolean | undefined
  creating: boolean
  candidates: readonly MoteGroupCandidate[]
  topicCandidates: readonly TopicCandidate[]
  renderMoteAvatar: RenderMoteGroupAvatar
  onOpen(groupId: string): void
  onClose(): void
  onChanged(group?: MoteGroupSummary): void
  positions: MoteGroupReadingPositions
  onPerspectiveChange(moteId: string | undefined): void
}) {
  const [files, setFiles] = useState<{ groupId: string | null; target: MotePreferencesTarget } | null>(null)
  const fileTrigger = useRef<HTMLButtonElement | null>(null)
  const activeFiles = !creating && groupId && files?.groupId === groupId ? files : null
  useLayoutEffect(() => {
    if (activeFiles) return
    fileTrigger.current?.focus({ preventScroll: true })
    fileTrigger.current = null
  }, [activeFiles])
  const original = activeFiles && topicCandidates.find(candidate => candidate.target.spaceId === activeFiles.target.spaceId && candidate.target.zoneId === activeFiles.target.zoneId)
  return <>
    <MoteGroupConversation call={api.moteGroup.call} initialGroup={initialGroup} candidates={candidates} topicCandidates={topicCandidates} renderMoteAvatar={renderMoteAvatar}
      active={!activeFiles} onOpenTopicFiles={(target, trigger) => { fileTrigger.current = trigger; setFiles({ groupId, target }) }}
      groupId={groupId} creating={creating}
      {...(moteId === undefined ? {} : { initialMoteId: moteId })} {...(members === undefined ? {} : { initialMembers: members })}
      onOpen={onOpen} onClose={onClose} onChanged={onChanged} onPerspectiveChange={onPerspectiveChange} draft={draft} creation={creation} positions={positions}
      renderThread={thread => <MoteSessionConversation {...thread} identity={'mote-group:' + groupId} active={!activeFiles} />} />
    {activeFiles && groupId && <MoteGroupFiles key={groupId} call={api.moteGroup.call} groupId={groupId} target={activeFiles.target} name={original?.name} onBack={() => setFiles(null)}
      actions={original && <Button onClick={() => {
        void useAppStore.getState().openScratchTopic(original.topicId, activeFiles.target.expectedResource.workspaceId).then(opened => {
          if (opened) { setFiles(null); requestPmoTeamsTopicFloatingClose({ restoreFocus: false }) }
        }).catch(error => useAppStore.getState().reportError(error instanceof Error ? error.message : String(error)))
      }}>打开 Topic</Button>} />}
  </>
}

export function MoteRailTime({ at, id }: { at: number; id?: string }) {
  const time = new Date(at)
  const detail = time.toLocaleString()
  return <time id={id} className="mote-chooser__time" dateTime={time.toISOString()} title={detail}>
    {time.toDateString() === new Date().toDateString()
      ? time.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      : time.toLocaleDateString(undefined, { month: 'numeric', day: 'numeric' })}
  </time>
}

export function DesktopMoteGroupRow({ group, selected, avatars, renderMoteAvatar, open, container }: {
  group: MoteGroupSummary
  selected: boolean
  avatars: boolean
  renderMoteAvatar: RenderMoteGroupAvatar
  open(groupId: string, members: boolean, trigger: HTMLButtonElement): void
  container(): HTMLElement | null
}) {
  const invoker = useRef<HTMLButtonElement | null>(null)
  const showDetails = useRef(false)
  return <ContextMenu.Root modal={false}>
    <ContextMenu.Trigger asChild onContextMenu={event => {
      showDetails.current = false
      invoker.current = (event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button') : null)
        ?? event.currentTarget.querySelector<HTMLButtonElement>('.mote-chooser__choice')
    }} onKeyDown={event => {
      if (!opensContextMenuFromKeyboard(event) || !(event.target instanceof HTMLButtonElement)) return
      event.preventDefault()
      const button = event.target
      const bounds = button.getBoundingClientRect()
      button.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true,
        clientX: bounds.left + 8, clientY: bounds.bottom }))
    }}>
      <div className="mote-chooser__row">
        <button type="button" className="mote-chooser__profile mote-chooser__group-icon" aria-label={group.name + ' · 群成员'}
          title={group.name + ' · 群成员'} onClick={event => open(group.id, true, event.currentTarget)}>
          <MoteGroupAvatar memberIds={group.avatarMoteIds ?? []} members={group.members} renderMoteAvatar={renderMoteAvatar} /></button>
        <button type="button" className="mote-chooser__choice" aria-pressed={selected} aria-label={group.name}
          title={group.name + ' · 群聊'} onClick={event => open(group.id, false, event.currentTarget)}>
          {avatars ? <span className="mote-chooser__group-selection" aria-hidden="true" /> : <>
            <span className="mote-chooser__headline"><span className="mote-chooser__name"><strong>{group.name}</strong></span>
              <span className="mote-chooser__group-label">群聊</span>{group.lastMessage && <MoteRailTime at={group.lastMessage.createdAt} />}</span>
            <span className="mote-chooser__summary"><span className="mote-chooser__preview" data-mote-message-preview={group.lastMessage ? true : undefined}>
              {group.lastMessage ? (group.lastMessage.author.kind === 'mote' ? group.lastMessage.author.name + ' · ' : group.lastMessage.author.kind === 'system' ? '群公告 · ' : '我 · ') + group.lastMessage.body.replace(/\s+/gu, ' ') : group.members.filter(member => (member.state ?? 'active') === 'active').length + ' 位 Mote'}
            </span></span>
          </>}
        </button>
      </div>
    </ContextMenu.Trigger>
    <DocumentOverlayPortal component={ContextMenu.Portal} container={container()}>
      <ContextMenu.Content className="tab-context-menu" collisionPadding={8}
        onInteractOutside={() => { invoker.current = null }} onCloseAutoFocus={event => {
          event.preventDefault()
          const trigger = invoker.current
          invoker.current = null
          trigger?.focus({ preventScroll: true })
          if (trigger && showDetails.current) open(group.id, true, trigger)
        }}>
        <ContextMenu.Item className="tab-context-menu__item" onSelect={() => { showDetails.current = true }}>
          <SemanticIcon name="object.team" size={14} /><span>群资料</span>
        </ContextMenu.Item>
        <ContextMenu.Item className="tab-context-menu__item" onSelect={() => {
          void copyTextToClipboard(formatAmuxObjectLink({ kind: 'mote-group', groupId: group.id }), useAppStore.getState().reportError)
        }}><SemanticIcon name="object.link" size={14} /><span>复制群链接</span></ContextMenu.Item>
      </ContextMenu.Content>
    </DocumentOverlayPortal>
  </ContextMenu.Root>
}

export function DesktopMoteThreadGroups({ moteId, active }: { moteId: string | undefined; active: boolean }): ReactNode {
  const directory = useMoteGroups(api.moteGroup.call, { enabled: active && Boolean(moteId), ...(moteId ? { moteId } : {}) })
  if (!active || !moteId || (!directory.groups.length && !directory.error)) return null
  return <details className="mote-thread-groups">
    <summary>群聊 <span>{directory.groups.length}</span></summary>
    {directory.groups.map(group => <button className="mote-thread-groups__row" type="button" key={group.id} onClick={() => requestMoteGroupFloatingOpen(group.id, moteId)}>
      <SemanticIcon name="object.team" size={16} /><strong>{group.name}</strong><span>群内视角</span></button>)}
    {directory.error ? <div role="status" className="mote-thread-groups__issue"><span>{directory.error}</span><Button onClick={directory.refresh}>重读群聊</Button></div> : null}
    {directory.hasMore ? <Button disabled={directory.loading} onClick={directory.loadMore}>更多群聊</Button> : null}
  </details>
}
