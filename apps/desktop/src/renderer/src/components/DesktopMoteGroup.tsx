import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import * as ContextMenu from '@radix-ui/react-context-menu'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { Button } from '@agentmux/client-ui/components/Button'
import { Notice } from '@agentmux/client-ui/components/Notice'
import { MoteGroupAvatar, MoteGroupConversation, MoteGroupThreadIdentity, useMoteGroups, type MoteGroupDraft, type MoteGroupCreation, type MoteGroupCandidate, type MoteGroupReadingPositions, type RenderMoteGroupAvatar } from '@agentmux/client-ui/components/MoteGroupConversation'
import type { SpaceAuthorityRef } from '@agentmux/core'
import type { MoteGroupRemoteThread, MoteGroupSummary } from '@agentmux/core/mote/group'
import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { formatAmuxObjectLink } from '@agentmux/core/sharing'
import { SCRATCH_WORKSPACE_ID, scratchTopicLogicalPath } from '@agentmux/host/mote-model'
import { MoteGroupFiles } from '@agentmux/client-ui/components/MoteGroupFiles'
import type { ScratchTopicSnapshot, WorkspaceRecord } from '../../../shared/contracts'
import { useAppStore } from '../store'
import { topicSpaceIconTarget } from '../lib/space-object-appearance'
import { SpaceObjectIcon } from './SpaceObjectIcon'
import { api } from '../lib/api'
import { checkpointLauncherState, useLauncherState } from '../lib/launcher-state'
import { requestMoteGroupFloatingOpen, requestPmoTeamsTopicFloatingClose, useLinkedMotes } from '../lib/pmo-teams-topic-floating'
import { MoteSessionConversation } from './MoteSessionConversation'
import { LinkedMoteAvatar, LinkedMotePresence } from './DesktopLinkedMote'
import { linkedMoteKey } from '../lib/linked-mote-contract'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { opensContextMenuFromKeyboard } from '../lib/context-menu-key'
import { moteConnectionTarget } from '../lib/mote-connection-default'
import { useScratchTopics } from '../hooks/useScratchTopics'
import { scratchMoteTopics } from '../lib/scratch-topic-snapshots'
import { FocusListLine } from './FocusListLine'
import { MoteConversationBrowser } from './MoteConversationBrowser'
import { MoteThreadHeading, type MoteThreadCount } from './MoteThreadNavigation'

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

export function useDesktopGroupMotes(workspace: WorkspaceRecord | undefined, motes: readonly ScratchTopicSnapshot[], visible: boolean) {
  const bindings = useAppStore(state => state.spaceZoneBindings)
  const linkedMotes = useLinkedMotes()
  const linkedByKey = useMemo(() => new Map(visible ? linkedMotes.map(entry => [linkedMoteKey(entry), entry]) : []), [linkedMotes, visible])
  const identities = useMemo(() => visible && workspace ? motes.flatMap(topic => {
    const rootPath = scratchTopicLogicalPath(workspace, topic)
    if (rootPath === null) return []
    const target = moteConnectionTarget({ workspace, topic, rootPath }, bindings)
    return target ? [{ target, name: topic.title, topic }] : []
  }) : [], [visible, workspace, motes, bindings])
  const renderAvatar: RenderMoteGroupAvatar = useCallback((moteId, name, target, reference) => {
    if (reference) return <LinkedMoteAvatar entry={linkedByKey.get(linkedMoteKey({ reference })) ?? { reference, name }} />
    const identity = identities.find(item => item.target.spaceId === moteId) ?? identities.find(item => target && item.target.zoneId === target.zoneId &&
      item.target.expectedResource.hostId === target.expectedResource.hostId && item.target.expectedResource.workspaceId === target.expectedResource.workspaceId &&
      item.target.expectedResource.workspacePath === target.expectedResource.workspacePath)
    return identity && workspace ? <DesktopGroupMoteAvatar workspace={workspace} topic={identity.topic} /> : null
  }, [identities, workspace, linkedByKey])
  return { identities, renderAvatar }
}

const readInvitationRoutes = async (signal: AbortSignal) => (await api.hostRoutes.call({ hostId: 'local' }, 'route.choices', {}, signal)).routes

/** Club readers can be detached from every workbench Region. */
function openGroupHttpLink(url: string): void {
  void api.ui.openExternal(url).catch(useAppStore.getState().reportError)
}

function LinkedGroupThread({ thread, reference, identity, active }: {
  thread: MoteGroupRemoteThread; reference: SpaceAuthorityRef; identity: string; active: boolean
}) {
  const links = useLinkedMotes()
  const host = useAppStore(state => {
    const selected = links.find(entry => linkedMoteKey(entry) === linkedMoteKey({ reference }))
    if (selected) return state.config?.hosts.find(entry => entry.id === selected.hostId && entry.kind === 'ssh')
    const matching = state.config?.hosts.filter(entry => entry.kind === 'ssh' && entry.runtimeId === reference.runtimeId)
    return matching?.length === 1 ? matching[0] : undefined
  })
  if (!host) return <Notice tone="warning" density="compact" messageRole="status">在 Mote 收件箱链接原 Base 后，即可读取这段群内会话。</Notice>
  return <MoteSessionConversation hostId="local" agentSessionId={thread.agentSessionId} identity={identity} active={active} openHttpLink={openGroupHttpLink}
    source={{ hostId: host.id, expectedRuntimeId: thread.runtimeId }} />
}
export function DesktopGroupMoteAvatar({ workspace, topic }: { workspace: WorkspaceRecord; topic: ScratchTopicSnapshot }) {
  const bindings = useAppStore(state => state.spaceZoneBindings)
  const target = topicSpaceIconTarget(workspace, topic, bindings)
  const manualIcon = useAppStore(state => target ? state.spaceObjectIcons[target.key] ?? null : null)
  return <SpaceObjectIcon kind="mote" name={topic.title} manualIcon={manualIcon} avatarObjectKey={target?.key}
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
  const linkedMotes = useLinkedMotes()
  const linkedInvites = useMemo(() => ({ candidates: linkedMotes, readRoutes: readInvitationRoutes }), [linkedMotes])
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
      linkedInvites={linkedInvites}
      renderMemberPresence={({ reference, name }) => reference ? <LinkedMotePresence entry={linkedMotes.find(entry => linkedMoteKey(entry) === linkedMoteKey({ reference }))
        ?? { reference, name }} /> : null}
      active={!activeFiles} onOpenTopicFiles={(target, trigger) => { fileTrigger.current = trigger; setFiles({ groupId, target }) }}
      groupId={groupId} creating={creating} openHttpLink={openGroupHttpLink}
      {...(moteId === undefined ? {} : { initialMoteId: moteId })} {...(members === undefined ? {} : { initialMembers: members })}
      onOpen={onOpen} onClose={onClose} onChanged={onChanged} onPerspectiveChange={onPerspectiveChange} draft={draft} creation={creation} positions={positions}
      renderThread={thread => <MoteSessionConversation {...thread} identity={'mote-group:' + groupId} active={!activeFiles} openHttpLink={openGroupHttpLink} />}
      renderLinkedThread={(thread, reference) => <LinkedGroupThread thread={thread} reference={reference} identity={'mote-group:' + groupId} active={!activeFiles} />} />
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

export function DesktopMoteGroupRow({ group, selected, avatars, renderMoteAvatar, open, container, inboxActions }: {
  group: MoteGroupSummary
  selected: boolean
  avatars: boolean
  renderMoteAvatar: RenderMoteGroupAvatar
  open(groupId: string, members: boolean, trigger: HTMLButtonElement): void
  container(): HTMLElement | null
  inboxActions?: React.ReactNode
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
        {inboxActions ? <><ContextMenu.Separator className="tab-context-menu__separator" />{inboxActions}</> : null}
      </ContextMenu.Content>
    </DocumentOverlayPortal>
  </ContextMenu.Root>
}

export function DesktopMoteThreadGroups({ moteId, active, observe, onCount }: {
  moteId: string | undefined; active: boolean; observe: boolean; onCount(count: MoteThreadCount): void
}) {
  const directory = useMoteGroups(api.moteGroup.call, { enabled: observe && Boolean(moteId), ...(moteId ? { moteId } : {}) })
  const workspace = useAppStore(state => state.config?.workspaces.find(candidate => candidate.id === SCRATCH_WORKSPACE_ID))
  const { topics } = useScratchTopics(SCRATCH_WORKSPACE_ID)
  const motes = useMemo(() => scratchMoteTopics(topics), [topics])
  const { renderAvatar } = useDesktopGroupMotes(workspace, motes, active)
  const choices = directory.groups.flatMap(group => {
    const member = group.members.find(entry => entry.moteId === moteId && entry.state === 'active')
    if (!member) return []
    const thread = member.reference ? null : member.thread
    return [{
      id: group.id, title: group.name + ' · 群内会话',
      row: <FocusListLine identity={<MoteGroupAvatar memberIds={group.avatarMoteIds} members={group.members} renderMoteAvatar={renderAvatar} />}
        title={group.name} supporting={<span className="focus-task-list__summary">{member.name} · {thread ? '群内会话' : '尚未参与'}</span>}
        trailing={group.lastMessage && <MoteRailTime at={group.lastMessage.createdAt} />} />,
      actions: <Button type="button" onClick={() => requestMoteGroupFloatingOpen(group.id)}>打开公开群聊</Button>,
      conversation: (visible: boolean) => thread ? <MoteGroupThreadIdentity thread={thread} members={group.members} renderAvatar={renderAvatar}>
        <MoteSessionConversation {...thread} identity={'mote-group:' + group.id} active={visible} openHttpLink={openGroupHttpLink} />
      </MoteGroupThreadIdentity>
        : <p className="mote-conversation__muted">这位 Mote 尚未参与发言或讨论。首次参与时建立原群内会话。</p>
    }]
  })
  useEffect(() => {
    if (observe) onCount({ value: directory.confirmed ? choices.length : null, more: directory.hasMore, unavailable: Boolean(directory.error) })
  }, [observe, directory.confirmed, choices.length, directory.hasMore, directory.error, onCount])
  return <MoteConversationBrowser key={moteId} active={active} choices={choices} listFirst
    heading={<MoteThreadHeading title="Club" />}
    empty={directory.error && !directory.confirmed ? null : <p className="mote-conversation__muted">{directory.confirmed ? '尚未加入群聊。' : '群聊来源正在确认。'}</p>}
    footer={<>
      {directory.error ? <p className="mote-conversation__issue" role="status">{directory.error}<Button onClick={directory.refresh}>重读群聊</Button></p> : null}
      {directory.hasMore ? <Button disabled={directory.loading} onClick={directory.loadMore}>更早的群聊</Button> : null}
    </>} />
}
