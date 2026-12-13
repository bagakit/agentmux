import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import type { AgentMuxRpcParams, AgentMuxRpcResult, SpaceAuthorityRef } from '@agentmux/core'
import { MOTE_GROUP_DISCUSSIONS_PER_MESSAGE, MOTE_GROUP_MAX_BODY_LENGTH, MOTE_GROUP_PROGRESS_LIMIT, type MoteGroupDelivery, type MoteGroupDiscussion, type MoteGroupDiscussionProgress, type MoteGroupLocalThread, type MoteGroupMember, type MoteGroupMessage, type MoteGroupMethod, type MoteGroupRemoteThread, type MoteGroupSummary } from '@agentmux/core/mote/group'
import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { mintObjectId } from '@agentmux/core/object-id'
import { formatAmuxObjectLink } from '@agentmux/core/sharing'
import { chineseConversationToolLabels, ClientUiProvider, useClientUiPlatform, useConversationToolLabels, useMarkdownCopyText } from '../platform.js'
import { useContentCopyAction } from '../lib/use-content-copy-action.js'
import { conversationReplyPreview } from '../lib/conversation-reply-preview.js'
import { conversationTimeFormatters } from '../lib/conversation-time.js'
import { ConversationSpeakerScope, createSpeakerResolver } from '../lib/conversation-speaker.js'
import { Button } from './Button.js'
import { IconButton } from './IconButton.js'
import { SearchInput } from '../input/SearchInput.js'
import { Notice, NoticeDiagnostics } from './feedback/Notice.js'
import { MoteAssignmentButton } from './MoteAssignment.js'
import { MoteChatAvatar, MoteGroupAvatar, MoteGroupDetails, MoteGroupMemberAvatar, MoteGroupSettingsFields, type MoteGroupSettingsValue, type RenderMoteGroupAvatar } from './MoteGroupSettings.js'
import type { MoteGroupLinkedInvites } from './MoteGroupInvitePicker.js'
export { MoteGroupAvatar, type RenderMoteGroupAvatar } from './MoteGroupSettings.js'
import { groupDraftBody, groupDraftMentions, MoteGroupMessageInput, MoteGroupMessageText } from './MoteGroupMessageInput.js'
import { MoteGroupProgress } from './MoteGroupProgress.js'
import { AgentMarkdown, type OpenHttpLink } from './AgentMarkdown.js'
import { ConversationActionMenu, ConversationMenuCommand, ConversationMenuContribution } from './ConversationActionMenu.js'
import { ConversationMessageBody, ConversationMessageSurface, ConversationMessageText, ConversationSpeechCard } from './ConversationMessageCard.js'
import { ConversationBodyWorkContext } from './ConversationProgressiveBody.js'
import { useConversationBodyWork } from '../lib/conversation-body-work.js'
import { ComposerLayoutToggle, type ComposerToolPhase } from './ComposerLayoutToggle.js'
import { ConversationLatestButton } from './ConversationLatestButton.js'
import { isImeOwnedKeyboardEvent } from '../lib/ime-keyboard-event.js'
import { markProgrammaticReadingScroll } from '../lib/reading-scroll.js'
import { useConversationReadingPosition, type ConversationReadingPosition } from '../lib/use-conversation-reading-position.js'
import { SemanticIcon } from '../theme/semantic-icon.js'
import '../styles/mote-group.css'

type ClientMethod = Exclude<MoteGroupMethod, 'space.mote.group.reply' | 'space.mote.group.discuss'>
export type MoteGroupCall = <M extends ClientMethod>(method: M, input: AgentMuxRpcParams<M>) => Promise<AgentMuxRpcResult<M>>
export type MoteGroupCandidate = { target: MotePreferencesTarget; name: string }
export type MoteGroupDraft = { body: string; recipientIds: string[]; selectedMentions?: string[]; participation?: 'contextual'; operationId?: string; replyToMessageId?: string }
export type MoteGroupReadingPositions = Map<string, ConversationReadingPosition>
export type MoteGroupCreation = AgentMuxRpcParams<'space.mote.group.create'>

/** Group membership supplies display identity to the original Session reader in either client. */
export function MoteGroupThreadIdentity({ thread, members, renderAvatar, children }: {
  thread: MoteGroupLocalThread | MoteGroupRemoteThread
  members: readonly MoteGroupMember[]
  renderAvatar?: RenderMoteGroupAvatar
  children: ReactNode
}) {
  const scope = useMemo(() => {
    const actors = new Map<string, MoteGroupMember | null>()
    for (const member of members) {
      const candidate = member.thread
      if (!candidate) continue
      const sameSource = 'runtimeId' in candidate
        ? 'runtimeId' in thread && candidate.runtimeId === thread.runtimeId
        : 'hostId' in thread && candidate.hostId === thread.hostId
      if (!sameSource) continue
      actors.set(candidate.agentSessionId, actors.has(candidate.agentSessionId) ? null : member)
    }
    const original = createSpeakerResolver()
    return { sessionId: thread.agentSessionId, describeSpeaker: ((speaker, size, attribution) => {
      const member = speaker.role === 'agent' && !attribution ? actors.get(speaker.id) : undefined
      return member ? { name: member.name, identifiedMote: true, avatar: <MoteGroupMemberAvatar member={member} render={renderAvatar} {...(size !== undefined && size <= 22 ? { size: 'small' } : {})} /> } : original(speaker, size)
    }) satisfies typeof original }
  }, [thread, members, renderAvatar])
  return <ConversationSpeakerScope.Provider value={scope}>{children}</ConversationSpeakerScope.Provider>
}

type DraftOwner = {
  read(groupId: string): MoteGroupDraft | null
  write(groupId: string, draft: MoteGroupDraft): void | Promise<void>
  clear?(groupId: string, operationId: string): void | Promise<void>
}
type CreationOwner = {
  read(): MoteGroupCreation | null
  write(input: MoteGroupCreation): void | Promise<void>
  clear(operationId: string): void | Promise<void>
}
type Props = {
  call: MoteGroupCall
  candidates: readonly MoteGroupCandidate[]
  linkedInvites?: MoteGroupLinkedInvites
  topicCandidates?: readonly MoteGroupCandidate[]
  renderMoteAvatar?: RenderMoteGroupAvatar
  renderMemberPresence?(member: MoteGroupMember): ReactNode
  initialGroup?: MoteGroupSummary | undefined
  onOpenTopicFiles?(target: MotePreferencesTarget, trigger: HTMLButtonElement): void
  groupId: string | null
  creating?: boolean
  active?: boolean
  initialMoteId?: string
  initialMembers?: boolean
  onOpen(groupId: string): void
  onChanged?(group?: MoteGroupSummary): void
  onPerspectiveChange?(moteId: string | undefined): void
  onClose(): void
  onCreate?(): void
  draft?: DraftOwner
  creation?: CreationOwner
  positions?: MoteGroupReadingPositions
  openHttpLink?: OpenHttpLink | undefined
  renderThread?(thread: MoteGroupLocalThread): ReactNode
  renderLinkedThread?(thread: MoteGroupRemoteThread, reference: SpaceAuthorityRef): ReactNode
}

const EMPTY_DRAFT: MoteGroupDraft = { body: '', recipientIds: [] }
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)

export function useMoteGroups(call: MoteGroupCall, { enabled = true, moteId }: { enabled?: boolean; moteId?: string } = {}) {
  const [page, setPage] = useState<{ key: string | undefined; groups: MoteGroupSummary[]; next: number | null; confirmed?: true }>({ key: moteId, groups: [], next: null })
  const [error, setError] = useState<string | null>(null)
  const [pageIssue, setPageIssue] = useState<{ key: string | undefined; cursor: number; message: string }>()
  const [loading, setLoading] = useState(false)
  const version = useRef(0)
  const inFlight = useRef(false)
  const read = useCallback(async (cursor?: number, quiet = false) => {
    if (!enabled || inFlight.current && (quiet || cursor === undefined)) return
    inFlight.current = true
    const current = ++version.current
    if (!quiet) setLoading(true)
    try {
      const result = await call('space.mote.group.list', { ...(moteId ? { moteId } : {}), ...(cursor === undefined ? {} : { beforeSequence: cursor }), limit: 30, receiptProjection: 'stored' })
      if (current !== version.current) return
      setPage(previous => {
        const byId = new Map(previous.groups.map(group => [group.id, group]))
        const observed = result.groups.map(group => {
          const known = byId.get(group.id)
          return known && known.revision > group.revision ? known : group
        })
        if (cursor !== undefined && previous.key === moteId) return { key: moteId, groups: [...new Map([...previous.groups, ...observed].map(group => [group.id, group])).values()], next: result.nextBeforeSequence, confirmed: true }
        if (result.nextBeforeSequence !== null && previous.key === moteId && previous.groups.length > observed.length) {
          const visible = new Set(observed.map(group => group.id))
          return { key: moteId, groups: [...observed, ...previous.groups.filter(group => !visible.has(group.id))], next: previous.next, confirmed: true }
        }
        return { key: moteId, groups: observed, next: result.nextBeforeSequence, confirmed: true }
      })
      if (cursor === undefined) setError(null)
      else setPageIssue(undefined)
    } catch (issue) {
      if (current !== version.current) return
      if (cursor === undefined) setError(errorText(issue))
      else setPageIssue({ key: moteId, cursor, message: errorText(issue) })
    } finally {
      if (current === version.current) { inFlight.current = false; setLoading(false) }
    }
  }, [call, enabled, moteId])
  useEffect(() => {
    void read()
    const timer = enabled ? setInterval(() => void read(undefined, true), 5000) : undefined
    return () => { ++version.current; inFlight.current = false; clearInterval(timer) }
  }, [enabled, read])
  const observe = useCallback((confirmed?: MoteGroupSummary) => {
    if (confirmed && (!moteId || confirmed.members.some(member => member.moteId === moteId && member.state === 'active'))) {
      setPage(previous => previous.key === moteId ? { ...previous, groups: previous.groups.some(group => group.id === confirmed.id)
        ? previous.groups.map(group => group.id === confirmed.id && confirmed.revision >= group.revision ? {
          ...confirmed, lastMessage: (group.lastMessage?.sequence ?? 0) > (confirmed.lastMessage?.sequence ?? 0) ? group.lastMessage : confirmed.lastMessage,
        } : group)
        : [confirmed, ...previous.groups] } : previous)
    }
    void read()
  }, [moteId, read])
  const failedPage = pageIssue?.key === moteId ? pageIssue : undefined
  const next = failedPage?.cursor ?? (page.key === moteId ? page.next : null)
  const refresh = useCallback(() => { void read(error ? undefined : failedPage?.cursor) }, [read, error, failedPage])
  const loadMore = useCallback(() => { if (next !== null) void read(next) }, [read, next])
  return { groups: page.key === moteId ? page.groups : [], confirmed: page.key === moteId && page.confirmed === true,
    error: error ?? (failedPage ? '更多群聊未读到。' + failedPage.message : null), loading, refresh, observe, loadMore, hasMore: next !== null }
}

function CopyMoteGroupLink({ groupId }: { groupId: string }) {
  const copyText = useMarkdownCopyText()
  const copy = useContentCopyAction(groupId, copyText, true, 1800)
  if (!copyText) return null
  const label = copy.state === 'copied' ? '已复制群链接' : copy.state === 'failed' ? '重试复制群链接' : '复制群链接'
  return <button type="button" className="mote-group__quiet-action" aria-label={label} title={label}
    aria-busy={copy.state === 'copying' || undefined}
    onClick={() => { void copy.copy(formatAmuxObjectLink({ kind: 'mote-group', groupId })) }}>
    <SemanticIcon name={copy.state === 'copied' ? 'status.copied' : copy.state === 'failed' ? 'status.failed' : 'object.link'} size={13} />
  </button>
}

export function MoteGroupConversation(props: Props) {
  if (props.creating) return <GroupCreate {...props} />
  if (props.groupId) return <GroupView key={props.groupId} {...props} groupId={props.groupId} />
  return <section className="mote-group mote-group--empty">
    <SemanticIcon name="object.team" size={28} />
    <h2>群聊</h2>
    {props.onCreate ? <Button onClick={props.onCreate}>创建群聊</Button> : null}
  </section>
}

function GroupCreate({ call, candidates, topicCandidates = [], renderMoteAvatar, onOpen, onChanged, onClose, creation }: Props) {
  const [saved] = useState(() => creation?.read() ?? null)
  const [name, setName] = useState(saved?.name ?? '')
  const [selected, setSelected] = useState<MoteGroupCandidate[]>(() => (saved?.members ?? []).map(target => ({
    target, name: candidates.find(candidate => candidate.target.spaceId === target.spaceId)?.name ?? '待识别的 Mote'
  })))
  const [query, setQuery] = useState('')
  const [setup, setSetup] = useState<MoteGroupSettingsValue>(() => ({
    avatarMoteIds: saved?.avatarMoteIds ?? [], announcement: saved?.announcement ?? '', topic: saved?.topic ?? null
  }))
  const [issue, setIssue] = useState<{ step: string; detail: string }>()
  const attempted = useRef(saved)
  const mounted = useRef(false)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const submitting = useRef(false)
  const [pending, setPending] = useState(false)
  const locked = attempted.current !== null
  const needle = query.trim().toLocaleLowerCase()
  const matching = candidates.filter(candidate => candidate.name.toLocaleLowerCase().includes(needle))
  const members = selected.map(({ target, name }) => ({
    moteId: target.spaceId, target,
    name: candidates.find(candidate => candidate.target.spaceId === target.spaceId)?.name ?? name
  }))
  const groupName = name.trim() || '未命名群聊'
  function remove(id: string) {
    setSelected(current => current.filter(member => member.target.spaceId !== id))
    setSetup(current => ({ ...current, avatarMoteIds: current.avatarMoteIds.filter(member => member !== id) }))
  }
  async function create(event: FormEvent) {
    event.preventDefault()
    if (submitting.current) return
    const selectedAvatars = setup.avatarMoteIds.filter(id => members.some(member => member.moteId === id))
    const input = attempted.current ?? {
      operationId: mintObjectId(), name: name.trim(),
      members: selected.map(member => member.target),
      ...(selectedAvatars.length ? { avatarMoteIds: selectedAvatars } : {}),
      ...(setup.announcement.trim() ? { announcement: setup.announcement.trim() } : {}),
      ...(setup.topic ? { topic: setup.topic } : {})
    }
    if (!input.name || input.members.length === 0) return
    attempted.current = input
    submitting.current = true
    setPending(true)
    let step = '创建记录未保存，本次未发起建群'
    try {
      await creation?.write(input)
      step = '建群结果未确认'
      const receipt = await call('space.mote.group.create', input)
      step = '群聊已创建，本地记录未更新'
      onChanged?.(receipt.group)
      await creation?.clear(input.operationId)
      if (mounted.current) onOpen(receipt.group.id)
    } catch (error) { setIssue({ step, detail: errorText(error) }) }
    finally { submitting.current = false; setPending(false) }
  }
  return <section className="mote-group mote-group--create" aria-label="创建群聊">
    <header className="mote-group__header"><h2>创建群聊</h2><Button type="button" onClick={onClose}>返回</Button></header>
    <form className="mote-group__create" onSubmit={create} aria-busy={pending}>
      <div className="mote-group__create-body">
        <fieldset className="mote-group__people">
          <legend>选择成员</legend>
          <SearchInput aria-label="搜索 Mote" clearLabel="清空成员搜索" placeholder="搜索 Mote" value={query} onValueChange={setQuery}
            onKeyDown={event => { if (event.key === 'Enter') event.preventDefault() }} />
          {matching.length ? <div className="mote-group__candidate-list">{matching.map(candidate => {
            const id = candidate.target.spaceId
            const checked = members.some(member => member.moteId === id)
            return <label key={id} className="mote-group__candidate">
              <MoteGroupMemberAvatar member={{ moteId: id, name: candidate.name, target: candidate.target }} render={renderMoteAvatar} />
              <strong>{candidate.name}</strong>
              <input type="checkbox" checked={checked} disabled={locked} onChange={event => {
                if (event.target.checked) setSelected(current => [...current, candidate])
                else remove(id)
              }} />
            </label>
          })}</div> : <p className="mote-group__picker-status" role="status">{needle ? '没有匹配的 Mote' : '暂未读到可选成员'}</p>}
        </fieldset>
        <section className="mote-group__create-draft" aria-label="群资料预览">
          <div className="mote-group__create-preview">
            <MoteGroupAvatar memberIds={setup.avatarMoteIds} members={members} renderMoteAvatar={renderMoteAvatar} />
            <div><strong>{groupName}</strong></div>
          </div>
          {members.length > 0 && <ul className="mote-group__selected" aria-label="已选成员">{members.map(member => <li key={member.moteId}>
            <MoteGroupMemberAvatar member={member} render={renderMoteAvatar} />
            <span>{member.name}</span>
            <IconButton type="button" aria-label={`移除 ${member.name}`} disabled={locked} onClick={() => remove(member.moteId)}><SemanticIcon name="action.close" size={12} /></IconButton>
          </li>)}</ul>}
          <label className="mote-group__field">群名称<input value={name} maxLength={120} placeholder="输入群名称" disabled={locked} onChange={event => setName(event.target.value)} /></label>
          <details className="mote-group-settings__create">
            <summary>头像、公告与群文件</summary>
            <MoteGroupSettingsFields value={setup} disabled={locked} members={members}
              topicCandidates={topicCandidates} renderMoteAvatar={renderMoteAvatar} onChange={setSetup} />
          </details>
        </section>
      </div>
      {issue ? <Notice tone="unknown" density="compact" heading={issue.step} messageRole="status">
        继续时沿用原群名和成员，已创建的群聊会直接打开。
        <NoticeDiagnostics text={issue.detail} identity={attempted.current?.operationId} />
      </Notice> : null}
      <div className="mote-group__create-actions">
        <output className="mote-group__muted">已选 {members.length} 位成员</output>
        <Button type="submit" variant="primary" disabled={pending || !name.trim() || selected.length === 0}>{pending ? '正在创建…' : locked ? '继续原建群请求' : '创建群聊'}</Button>
      </div>
    </form>
  </section>
}

const { minuteClock, detailed } = conversationTimeFormatters()
function indexMessages(entries: MoteGroupMessage[]) {
  const byMessage = new Map(entries.map(message => [message.id, message]))
  const messages = [...byMessage.values()].sort((left, right) => left.sequence - right.sequence)
  return { messages, byMessage }
}

const discussionEvidence: Record<MoteGroupDiscussion['state'], number> = {
  unconfirmed: 0, queued: 1, notified: 2, delivered: 3, accepted: 4,
  replied: 5, failed: 5, 'timed-out': 5, cancelled: 5,
}

type ObservedDiscussion = MoteGroupDiscussionProgress & { inWindow: boolean }

function mergeDiscussions(previous: Map<string, ObservedDiscussion[]>, entries: readonly MoteGroupDiscussionProgress[],
  checked?: ReadonlyMap<string, ReadonlySet<string>>) {
  const bySource = new Map<string, MoteGroupDiscussionProgress[]>()
  for (const entry of entries) {
    const group = bySource.get(entry.sourceMessageId)
    if (group) group.push(entry)
    else bySource.set(entry.sourceMessageId, [entry])
  }
  let next = previous
  for (const source of new Set([...bySource.keys(), ...checked?.keys() ?? []])) {
    const known = previous.get(source) ?? []
    const incoming = new Map((bySource.get(source) ?? []).map(entry => [entry.messageId, entry]))
    const checkedIds = checked?.get(source)
    const merged = known.map(entry => {
      const observed = incoming.get(entry.messageId)
      incoming.delete(entry.messageId)
      // A precise read can retire only candidates known when it started.
      const inWindow = checkedIds && (observed || checkedIds.has(entry.messageId)) ? Boolean(observed) : entry.inWindow
      return { ...(observed && discussionEvidence[observed.state] > discussionEvidence[entry.state] ? observed : entry), inWindow }
    })
    const retained = [...merged, ...[...incoming.values()].map(entry => ({ ...entry, inWindow: true }))]
      .sort((left, right) => left.sequence - right.sequence).slice(-MOTE_GROUP_DISCUSSIONS_PER_MESSAGE)
    if (JSON.stringify(known) === JSON.stringify(retained)) continue
    if (next === previous) next = new Map(previous)
    next.set(source, retained)
  }
  return next
}

const noMembers: readonly MoteGroupMember[] = []

function isSettledTurn(turn: MoteGroupDelivery['turn']) {
  return turn !== undefined && turn !== 'working'
}

function projectGroupDeliveries(saved: MoteGroupDelivery[], observed: MoteGroupDelivery[] | undefined) {
  if (!observed?.length) return saved
  return saved.map(delivery => {
    const current = observed.find(value => value.moteId === delivery.moteId && value.operationId === delivery.operationId)
    return current && (current.status === 'accepted' || delivery.status === current.status || delivery.status === 'pending' || delivery.status === 'unknown')
      ? mergeGroupDelivery(delivery, current) : delivery
  })
}

function mergeGroupDelivery(previous: MoteGroupDelivery | undefined, current: MoteGroupDelivery): MoteGroupDelivery {
  if (previous?.status !== 'accepted') return current
  if (current.status !== 'accepted') return previous
  // A semantic idle may later acquire its exact native result. A recorded native result is final for this operation.
  const turn = isSettledTurn(previous.turn) && (previous.turn !== 'idle' || !isSettledTurn(current.turn)) ? previous.turn : current.turn
  return { ...current, ...(turn ? { turn } : {}), ...(previous.read ? { read: true } : {}) }
}

function needsGroupProgress(deliveries: readonly MoteGroupDelivery[], replies: ReadonlyMap<string, MoteGroupMessage> | undefined,
  discussions: readonly ObservedDiscussion[] | undefined) {
  return deliveries.some(delivery => delivery.status !== 'failed' && !isSettledTurn(delivery.turn) && !replies?.has(delivery.moteId))
    || discussions?.some(({ canAdvance, inWindow }) => inWindow && canAdvance)
}

function GroupQuoteText({ body, fallback }: { body: string | undefined; fallback: string }) {
  return useMemo(() => body ? conversationReplyPreview(body) || fallback : fallback, [body, fallback])
}

const GroupMessageBody = memo(function GroupMessageBody({ message, members, openHttpLink, visible }: {
  message: MoteGroupMessage; members: readonly MoteGroupMember[]; openHttpLink: OpenHttpLink | undefined; visible: boolean
}) {
  const recipients = message.participation ? [] : message.deliveries.filter(delivery => !delivery.participation).map(delivery => delivery.moteId)
  const decorate = (body: string) => <MoteGroupMessageText body={body} recipients={recipients} members={members} />
  return <AgentMarkdown content={message.body} exportBlocks inputMode={message.author.kind === 'human'} className="mote-group__markdown" primaryMessageBody visible={visible}
    decorateText={decorate} {...(openHttpLink ? { openHttpLink } : {})} />
})

function GroupMessageActions({ message, active, onReply }: { message: MoteGroupMessage; active: boolean; onReply?: () => void }) {
  const copy = useContentCopyAction(message.id, useMarkdownCopyText(), active)
  const labels = useConversationToolLabels()
  return <>
    <ConversationActionMenu active={active} copied={copy.state === 'copied'} onCopy={() => void copy.copy(message.body)}>
      {onReply ? <ConversationMenuContribution section="replies">{() =>
        <ConversationMenuCommand label="回复此消息" icon="action.quote" onSelect={onReply} />}
      </ConversationMenuContribution> : null}
    </ConversationActionMenu>
    {copy.state === 'failed' ? <span className="log-turn__copy-error" role="alert">{labels.retryCopy}</span> : null}
  </>
}

function groupAuthorName(message: MoteGroupMessage, viewerId: string | undefined) {
  return message.author.kind === 'system' ? '群公告'
    : message.author.kind === 'mote' ? message.author.name : message.author.id === viewerId ? '我' : '用户'
}

type GroupPublicMessagesProps = {
  messages: readonly MoteGroupMessage[]
  members: readonly MoteGroupMember[]
  roster: ReadonlyMap<string, MoteGroupMember>
  viewerId: string | undefined
  byMessage: ReadonlyMap<string, MoteGroupMessage>
  byReply: ReadonlyMap<string, ReadonlyMap<string, MoteGroupMessage>>
  progress: ReadonlyMap<string, MoteGroupDelivery[]>
  discussions: ReadonlyMap<string, MoteGroupDiscussion[]>
  readingViewport: RefObject<HTMLDivElement | null>
  call: MoteGroupCall
  renderMoteAvatar: RenderMoteGroupAvatar | undefined
  openHttpLink: OpenHttpLink | undefined
  active: boolean
  locked: boolean
  retrying: boolean
  retryIssues: ReadonlyMap<string, string>
  onRetry(messageId: string, memberId: string, operationId: string): void
  onObserve(messageId: string): void
  onOpenReply(messageId: string): void
  onReply(messageId: string): void
}

const GroupPublicMessages = memo(function GroupPublicMessages({ messages, byMessage, byReply, progress, discussions, ...props }: GroupPublicMessagesProps) {
  return messages.map(message => message.author.kind === 'system'
    ? <Notice key={message.id} className="mote-group__announcement" data-conversation-layout-key={message.id} density="compact" heading="群公告已更新">
      {message.body}
    </Notice>
    : <GroupPublicMessage key={message.id} message={message} {...props}
      reply={message.replyToMessageId ? byMessage.get(message.replyToMessageId) : undefined}
      replies={byReply.get(message.id)} observed={progress.get(message.id)} discussions={discussions.get(message.id)} />)
})

const GroupPublicMessage = memo(function GroupPublicMessage({ message, members, roster, viewerId, reply, replies, observed, discussions, readingViewport,
  call, renderMoteAvatar, openHttpLink, active, locked, retrying, retryIssues, onRetry, onObserve, onOpenReply, onReply }:
    Omit<GroupPublicMessagesProps, 'messages' | 'byMessage' | 'byReply' | 'progress' | 'discussions'> & {
      message: MoteGroupMessage; reply: MoteGroupMessage | undefined; replies: ReadonlyMap<string, MoteGroupMessage> | undefined
      observed: MoteGroupDelivery[] | undefined; discussions: MoteGroupDiscussion[] | undefined
    }) {
  const messageSurface = useRef<HTMLDivElement>(null)
  const { renderMessageAvatar } = useClientUiPlatform()
  const own = message.author.kind === 'human' && message.author.id === viewerId
  const name = groupAuthorName(message, viewerId)
  const deliveries = projectGroupDeliveries(message.deliveries, observed)
  const avatar = message.author.kind === 'mote'
    ? <MoteGroupMemberAvatar member={roster.get(message.author.moteId) ?? message.author} render={renderMoteAvatar} />
    : <MoteChatAvatar name={name} size="small">{own && message.author.kind === 'human' ? renderMessageAvatar({
      speaker: { role: 'human', id: message.author.id }, name, size: 22
    }) : null}</MoteChatAvatar>
  return <article className="mote-group__message" data-own={own || undefined} data-group-message-id={message.id}
    data-conversation-layout-key={message.id} tabIndex={-1}>
    <ConversationMessageSurface className="mote-group__speech" ref={messageSurface} bubble personIdentity alignWithinRow
      speakerRole={message.author.kind === 'mote' ? 'agent' : 'human'}>
      <ConversationSpeechCard avatar={avatar} badges={null}
        time={<time className="log-turn__time" dateTime={new Date(message.createdAt).toISOString()} title={detailed(message.createdAt)}>{minuteClock(message.createdAt)}</time>}
        person={{ name, identified: own || message.author.kind === 'mote', key: message.id }}
        sender={null} senderIdentity={null} bodyFirst={false} details={null} metadata={null}
        actions={<GroupMessageActions message={message} active={active} {...(!locked ? { onReply: () => onReply(message.id) } : {})} />}
        renderBody={() => <ConversationMessageBody>
          {message.replyToMessageId ? <p className="mote-group__quote">
            {reply ? `${groupAuthorName(reply, viewerId)} · ` : null}<GroupQuoteText body={reply?.body} fallback="回复一条较早的消息" />
          </p> : null}
          <ConversationMessageText><GroupMessageBody message={message} members={members} openHttpLink={openHttpLink} visible={active} /></ConversationMessageText>
          {message.author.kind === 'mote' && message.deliveries.length > 0
            ? <MoteAssignmentButton target={{ kind: 'group', conversationId: message.groupId, messageId: message.id, read: call }} /> : null}
        </ConversationMessageBody>} />
    </ConversationMessageSurface>
    {deliveries.length || discussions?.length ? <MoteGroupProgress deliveries={deliveries} discussions={discussions} members={roster}
      replies={replies} renderAvatar={renderMoteAvatar} retrying={retrying} retryIssues={retryIssues}
      onRetry={delivery => onRetry(message.id, delivery.moteId, delivery.operationId)} onOpenReply={onOpenReply}
      active={active} own={own} onObserve={() => onObserve(message.id)} messageSurface={messageSurface} readingViewport={readingViewport} /> : null}
  </article>
})

function GroupView({ call, groupId, active = true, initialGroup, initialMoteId, initialMembers, onChanged, onClose, onPerspectiveChange, draft, renderThread, renderLinkedThread, positions, openHttpLink, candidates, linkedInvites, topicCandidates = [], renderMoteAvatar, renderMemberPresence, onOpenTopicFiles }: Props & { groupId: string }) {
  const platform = useClientUiPlatform()
  const readingPlatform = useMemo(() => ({ ...platform, conversationToolLabels: chineseConversationToolLabels }), [platform])
  const [group, setGroup] = useState<MoteGroupSummary | null>(initialGroup ?? null)
  const timelineId = useId()
  const [{ messages, byMessage }, setHistory] = useState(() => indexMessages(initialGroup?.lastMessage ? [initialGroup.lastMessage] : []))
  const [viewerId, setViewerId] = useState<string>()
  const [newerAvailable, setNewerAvailable] = useState(false)
  const [cursor, setCursor] = useState<number | null>(null)
  const [moteId, setMoteId] = useState(initialMoteId)
  const [membersOpen, setMembersOpen] = useState(initialMembers ?? false)
  const [memberViewsOpen, setMemberViewsOpen] = useState(false)
  const [toolPhase, setToolPhase] = useState<ComposerToolPhase>('collapsed')
  const memberViewsId = useId()
  const memberViewsButton = useRef<HTMLButtonElement>(null)
  const [value, setValue] = useState(() => draft?.read(groupId) ?? EMPTY_DRAFT)
  const committedDraft = useRef(value)
  useLayoutEffect(() => { committedDraft.current = value }, [value])
  const [issue, setIssue] = useState<string | null>(null)
  const [earlierIssue, setEarlierIssue] = useState<string | null>(null)
  const [sendIssue, setSendIssue] = useState<{ submitted: boolean; detail: string } | null>(null)
  const [draftIssue, setDraftIssue] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [sending, setSending] = useState(false)
  const [retrying, setRetrying] = useState<string | null>(null)
  const [retryIssues, setRetryIssues] = useState(() => new Map<string, string>())
  const sendingRef = useRef(false)
  const observing = useRef(0)
  const reading = useRef<number | null>(null)
  const observingProgress = useRef(new Map<string, symbol>())
  const [observedProgress, setObservedProgress] = useState(new Map<string, MoteGroupMessage['deliveries']>())
  const [discussions, setDiscussions] = useState(new Map<string, ObservedDiscussion[]>())
  const committedDiscussions = useRef(discussions)
  useLayoutEffect(() => { committedDiscussions.current = discussions }, [discussions])
  const loaded = useRef(false)
  const latestSequence = useRef<number | null>(null)
  const composer = useRef<HTMLFormElement>(null)
  const groupDetailsButton = useRef<HTMLButtonElement>(null)
  const viewTabs = useRef<HTMLElement>(null)
  const focusView = useRef(false)
  const roster = useMemo(() => new Map(group?.members.map(member => [member.moteId, member])), [group])
  const byReply = useMemo(() => {
    const threads = new Map<string, Map<string, MoteGroupMessage>>()
    for (const message of messages) {
      if (!message.replyToMessageId || message.author.kind !== 'mote') continue
      const replies = threads.get(message.replyToMessageId) ?? new Map<string, MoteGroupMessage>()
      replies.set(message.author.moteId, message)
      threads.set(message.replyToMessageId, replies)
    }
    return threads
  }, [messages])
  const currentProgress = useMemo(() => messages.slice(-MOTE_GROUP_PROGRESS_LIMIT).filter(message => needsGroupProgress(
    projectGroupDeliveries(message.deliveries, observedProgress.get(message.id)), byReply.get(message.id), discussions.get(message.id),
  )).map(message => message.id), [messages, observedProgress, byReply, discussions])
  const progressTargets = useRef(currentProgress)
  useLayoutEffect(() => { progressTargets.current = currentProgress }, [currentProgress])
  const member = group?.members.find(item => item.moteId === moteId)
  const activeMembers = useMemo(() => group?.members.filter(item => (item.state ?? 'active') === 'active') ?? noMembers, [group?.members])
  const locked = Boolean(value.operationId)
  const mentions = locked ? [] : groupDraftMentions(value)
  const requested = locked ? value.recipientIds : [...new Set([...value.recipientIds, ...mentions])]
  const unavailableRecipients = locked ? [] : requested.filter(id => !activeMembers.some(member => member.moteId === id))
  const receiverIds = unavailableRecipients.length ? requested.filter(id => !unavailableRecipients.includes(id)) : requested
  const draftRecipients = locked ? [] : value.recipientIds.filter(id => receiverIds.includes(id) && !mentions.includes(id))
  const publicView = !moteId && !membersOpen
  const readingActive = active && publicView
  const scroll = useConversationReadingPosition(groupId, readingActive, positions?.get(groupId), position => positions?.set(groupId, position))
  const bodyWork = useConversationBodyWork(scroll.content, readingActive, messages, scroll.readingGeometry)
  const bodyScope = useMemo(() => ({ work: bodyWork, active: readingActive }), [bodyWork, readingActive])
  const list = scroll.viewport

  const readProgress = useCallback(async (ids: readonly string[]) => {
    const inFlight = observingProgress.current
    const messageIds = ids.filter(id => !inFlight.has(id))
    if (!messageIds.length) return
    const request = Symbol()
    for (const id of messageIds) inFlight.set(id, request)
    const discussionsAtStart = messageIds.map(id => [id,
      new Set(committedDiscussions.current.get(id)?.map(entry => entry.messageId))] as const)
    const isCurrent = (id: string) => inFlight.get(id) === request
    try {
      const { messages: observed, discussionProgress: entries } = await call('space.mote.group.progress', { groupId, messageIds })
      const selected = observed.filter(message => isCurrent(message.id) && message.deliveries.length)
      if (selected.length) setObservedProgress(previous => {
        let next = previous
        for (const { id, deliveries } of selected) {
          const retained = previous.get(id)
          const progress = deliveries.map(delivery => mergeGroupDelivery(retained?.find(old =>
            old.moteId === delivery.moteId && old.operationId === delivery.operationId), delivery))
          if (JSON.stringify(retained) === JSON.stringify(progress)) continue
          if (next === previous) next = new Map(previous)
          next.set(id, progress)
        }
        return next
      })
      const checked = new Map(discussionsAtStart.filter(([id]) => isCurrent(id)))
      if (checked.size) setDiscussions(previous => mergeDiscussions(previous,
        entries?.filter(entry => checked.has(entry.sourceMessageId)) ?? [], checked))
    } catch {
      const currentIds = messageIds.filter(isCurrent)
      // Current activity can lapse independently of retained delivery or a terminal result.
      if (currentIds.length) setObservedProgress(previous => {
        let next = previous
        for (const id of currentIds) {
          const deliveries = previous.get(id)
          if (!deliveries?.some(delivery => delivery.turn === 'working')) continue
          if (next === previous) next = new Map(previous)
          next.set(id, deliveries.map(delivery => {
            if (delivery.turn !== 'working') return delivery
            const { turn: _, ...retained } = delivery
            return retained
          }))
        }
        return next
      })
    } finally {
      for (const id of messageIds) if (isCurrent(id)) inFlight.delete(id)
    }
  }, [call, groupId])
  const observeMessage = useCallback((id: string) => { void readProgress([id]) }, [readProgress])

  const read = useCallback(async (beforeSequence?: number, quiet = false, replace = false) => {
    if (quiet && reading.current !== null) return
    const request = ++observing.current
    reading.current = request
    if (!quiet) setLoading(true)
    try {
      const result = await call('space.mote.group.inspect', { groupId, limit: quiet ? 12 : 60,
        receiptProjection: 'stored', includeDiscussionProgress: true, ...(beforeSequence === undefined ? {} : { beforeSequence }) })
      if (request !== observing.current) return
      if (result.discussionProgress?.length) setDiscussions(previous => mergeDiscussions(previous, result.discussionProgress!))
      setGroup(known => {
        if (!known || result.group.revision > known.revision) return result.group
        if (result.group.revision < known.revision) return known
        return JSON.stringify(result.group.members) === JSON.stringify(known.members) ? known : result.group
      })
      setViewerId(result.viewerId)
      const first = result.messages[0]?.sequence
      if (!replace && beforeSequence === undefined && first !== undefined && latestSequence.current !== null && first > latestSequence.current) {
        setNewerAvailable(true)
      } else {
        const last = result.messages.at(-1)?.sequence
        if (beforeSequence === undefined && last !== undefined) latestSequence.current = last
        setHistory(previous => {
          if (replace) return indexMessages(result.messages)
          const changes = result.messages.filter(message =>
            JSON.stringify(previous.byMessage.get(message.id)?.deliveries) !== JSON.stringify(message.deliveries))
          return changes.length ? indexMessages([...previous.messages, ...changes]) : previous
        })
        if (!loaded.current || beforeSequence !== undefined || replace) setCursor(result.nextBeforeSequence)
        if (beforeSequence === undefined) setNewerAvailable(false)
      }
      loaded.current = true
      if (beforeSequence === undefined) setIssue(null)
      if (beforeSequence !== undefined || replace) setEarlierIssue(null)
    } catch (error) {
      if (request === observing.current) (beforeSequence === undefined ? setIssue : setEarlierIssue)(errorText(error))
    }
    finally {
      if (reading.current === request) reading.current = null
      if (request === observing.current) setLoading(false)
    }
  }, [call, groupId])

  useEffect(() => {
    setMoteId(initialMoteId)
    setMembersOpen(Boolean(initialMembers))
  }, [initialMembers, initialMoteId])
  useEffect(() => {
    if (!active) return
    void read()
    const timer = setInterval(() => {
      void read(undefined, true)
      if (list.current) void readProgress(progressTargets.current)
    }, 2000)
    return () => { ++observing.current; reading.current = null; observingProgress.current.clear(); clearInterval(timer) }
  }, [active, membersOpen, read, readProgress])
  useLayoutEffect(() => {
    const end = messages.at(-1)
    scroll.committed({ itemCount: messages.length, lastItemId: end?.id ?? null, lastItemLength: end?.body.length ?? 0 })
  }, [messages, scroll.committed])
  useEffect(() => {
    if (!focusView.current || membersOpen) return
    focusView.current = false
    viewTabs.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus()
  }, [membersOpen, moteId])

  const change = useCallback(async (next: MoteGroupDraft) => {
    setValue(next)
    await draft?.write(groupId, next)
  }, [draft, groupId])
  const edit = useCallback((next: MoteGroupDraft) => {
    void change(next).then(() => setDraftIssue(null), error => setDraftIssue(errorText(error)))
  }, [change])
  const replyToMessage = useCallback((messageId: string) => {
    const current = committedDraft.current
    if (current.operationId) return
    edit({ ...current, replyToMessageId: messageId })
    composer.current?.querySelector<HTMLElement>('[role="textbox"]')?.focus({ preventScroll: true })
  }, [edit])
  function removeRecipients(ids: readonly string[]) {
    const retained = (id: string) => !ids.includes(id)
    edit({ ...value, body: ids.reduce((draft, id) => groupDraftBody(draft, id), value.body),
      recipientIds: value.recipientIds.filter(retained), selectedMentions: value.selectedMentions?.filter(retained) ?? [] })
  }
  async function send(event: FormEvent) {
    event.preventDefault()
    const body = groupDraftBody(value.body)
    if (sendingRef.current || !body.trim() || body.length > MOTE_GROUP_MAX_BODY_LENGTH) return
    sendingRef.current = true
    scroll.latest()
    setSending(true)
    setSendIssue(null)
    const operationId = value.operationId ?? mintObjectId()
    const participation = value.operationId ? value.participation : requested.length ? undefined : 'contextual'
    const exact: MoteGroupDraft = { ...value, recipientIds: receiverIds, operationId, ...(participation ? { participation } : {}) }
    let submitted = false
    try {
      await change(exact)
      submitted = true
      const receipt = await call('space.mote.group.send', { groupId, body, recipientIds: receiverIds, operationId, receiptProjection: 'stored',
        ...(participation ? { participation } : {}), ...(value.replyToMessageId ? { replyToMessageId: value.replyToMessageId } : {}) })
      setHistory(previous => indexMessages([...previous.messages, receipt.message]))
      onChanged?.(group ? { ...group, lastMessage: receipt.message } : undefined)
      setValue(current => current.operationId === operationId ? EMPTY_DRAFT : current)
      const clear = async () => {
        if (draft?.clear) await draft.clear(groupId, operationId)
        else if (draft && draft.read(groupId)?.operationId === operationId) await draft.write(groupId, EMPTY_DRAFT)
      }
      void clear().then(() => setDraftIssue(null), error => setDraftIssue(errorText(error)))
      void read()
    } catch (error) { setSendIssue({ submitted, detail: errorText(error) }) }
    finally { sendingRef.current = false; setSending(false) }
  }

  const retry = useCallback(async (messageId: string, memberId: string, operationId: string) => {
    if (retrying) return
    setRetrying(memberId)
    try {
      const { delivery } = await call('space.mote.group.retry', { groupId, messageId, memberId })
      setRetryIssues(previous => {
        if (!previous.has(operationId)) return previous
        const next = new Map(previous)
        next.delete(operationId)
        return next
      })
      setHistory(previous => {
        const message = previous.byMessage.get(messageId)
        return message ? indexMessages([...previous.messages,
          { ...message, deliveries: message.deliveries.map(old => old.moteId === memberId ? delivery : old) }]) : previous
      })
      void read()
    } catch (error) { setRetryIssues(previous => new Map(previous).set(operationId, errorText(error))) }
    finally { setRetrying(null) }
  }, [call, groupId, read, retrying])

  function selectView(next: string | undefined) {
    focusView.current = membersOpen
    if (membersOpen) setMemberViewsOpen(true)
    setMembersOpen(false)
    setMoteId(next)
    onPerspectiveChange?.(next)
  }
  function navigateViews(event: KeyboardEvent<HTMLElement>) {
    if (isImeOwnedKeyboardEvent(event) || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    const index = tabs.indexOf(event.target as HTMLButtonElement)
    if (index < 0) return
    const next = ({ ArrowLeft: (index + tabs.length - 1) % tabs.length, ArrowRight: (index + 1) % tabs.length,
      Home: 0, End: tabs.length - 1 } as Record<string, number>)[event.key]
    if (next === undefined) return
    event.preventDefault()
    tabs[next]?.click()
    tabs[next]?.focus()
  }
  function closeDetails() {
    setMembersOpen(false)
    groupDetailsButton.current?.focus({ preventScroll: true })
  }
  function jumpToLatest() {
    if (!scroll.latest()) return
    if (newerAvailable) void read(undefined, false, true)
  }
  function handleEscape(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Escape' || event.defaultPrevented || isImeOwnedKeyboardEvent(event)) return
    const target = event.target instanceof Element ? event.target : null
    if (membersOpen) {
      event.preventDefault()
      closeDetails()
    } else if (memberViewsOpen && target?.closest('.mote-group__conversation-views')) {
      event.preventDefault()
      setMemberViewsOpen(false)
      memberViewsButton.current?.focus({ preventScroll: true })
    }
  }
  const body = groupDraftBody(value.body)
  const overLimit = body.length > MOTE_GROUP_MAX_BODY_LENGTH
  const boundTopic = group?.topic
  const topicName = boundTopic && topicCandidates.find(candidate => candidate.target.zoneId === boundTopic.zoneId)?.name
  const revealReply = useCallback((id: string) => {
    const viewport = list.current
    const article = viewport?.querySelector<HTMLElement>(`[data-group-message-id='${CSS.escape(id)}']`)
    if (viewport && article) {
      article.scrollIntoView({ block: 'nearest' })
      markProgrammaticReadingScroll(viewport, 'navigation')
      scroll.detach()
      article.focus({ preventScroll: true })
    }
  }, [list, scroll.detach])
  const originalThread = !membersOpen && member?.thread ? member.reference
    ? renderLinkedThread?.(member.thread, member.reference) : renderThread?.(member.thread) : null
  return <section className="mote-group" hidden={!active} aria-label={group?.name ?? '群聊'} onKeyDown={handleEscape} data-mote-group-id={publicView ? group?.id : undefined} data-group-local-escape={membersOpen || undefined}>
    <header className="mote-group__header mote-group__conversation-header">
      <div className="mote-group__identity"><MoteGroupAvatar memberIds={group?.avatarMoteIds ?? []} members={group?.members ?? []} renderMoteAvatar={renderMoteAvatar} />
        <div><h2 title={group?.name}>{group?.name ?? '群聊'}</h2>
          {group ? <p>{activeMembers.length} 位成员</p> : null}</div></div>
      <div className="mote-group__header-actions">
        {group ? <CopyMoteGroupLink key={group.id} groupId={group.id} /> : null}
        {boundTopic && onOpenTopicFiles ? <button type="button" className="mote-group__quiet-action" aria-label="群文件" title={topicName || '群文件'}
          onClick={event => onOpenTopicFiles(boundTopic, event.currentTarget)}><SemanticIcon name="object.folder" size={13} /><span className="mote-group__topic-title">{topicName || '群文件'}</span></button> : null}
        {group && !membersOpen ? <button ref={memberViewsButton} type="button" className="mote-group__quiet-action mote-group__member-view-toggle"
          aria-expanded={memberViewsOpen} aria-controls={memberViewsId} onClick={() => setMemberViewsOpen(open => !open)}>
          <span>Club 成员</span><SemanticIcon name={memberViewsOpen ? 'navigation.up' : 'navigation.down'} size={11} />
        </button> : null}
        {group ? <button ref={groupDetailsButton} type="button" className="mote-group__quiet-action mote-group__details-action" aria-label="群资料" title="群资料" aria-expanded={membersOpen} onClick={() => setMembersOpen(open => !open)}><SemanticIcon name="status.info" size={13} /><span>群资料</span></button> : null}
        <button type="button" className="mote-group__quiet-action mote-group__back-action" aria-label="返回" title="返回" onClick={membersOpen ? closeDetails : onClose}><SemanticIcon name="navigation.back" size={13} /><span>返回</span></button>
      </div>
    </header>
    {group && !membersOpen && memberViewsOpen ? <nav id={memberViewsId} ref={viewTabs} className="mote-group__views mote-group__conversation-views" role="tablist" aria-label="群聊与成员会话" data-group-local-escape onKeyDown={navigateViews}>
      <button type="button" role="tab" aria-selected={!moteId} title="公开群聊" tabIndex={moteId ? -1 : 0} aria-controls={timelineId} onClick={() => selectView(undefined)}><SemanticIcon name="object.team" size={13} />群聊</button>
      {group.members.map(item => <button type="button" key={item.moteId} role="tab" aria-selected={item.moteId === moteId} title={`${item.name}的群内会话`}
        tabIndex={item.moteId === moteId ? 0 : -1} aria-controls={timelineId} onClick={() => selectView(item.moteId)}>
        <MoteGroupMemberAvatar member={item} render={renderMoteAvatar} size="small" />
        <span>{item.name}</span>
      </button>)}
    </nav> : null}
    {publicView && group?.announcement ? <details className="mote-group__current-announcement">
      <summary><strong>群公告</strong><span>{group.announcement.body}</span></summary>
      <p>{group.announcement.body}</p>
    </details> : null}
    {membersOpen && group ? <MoteGroupDetails group={group} candidates={candidates} linkedInvites={linkedInvites} topicCandidates={topicCandidates} call={call}
      onReload={() => void read()} onUpdated={summary => { ++observing.current; setGroup(summary); onChanged?.(summary); void read() }}
      onPerspective={selectView} renderMoteAvatar={renderMoteAvatar} renderMemberPresence={renderMemberPresence} /> : null}
    {issue ? <Notice tone="unknown" density="compact" messageRole="status" heading="群聊暂未更新"
      actions={<Button onClick={() => void read()} disabled={loading}>重读群聊</Button>}>
      <NoticeDiagnostics text={issue} identity={groupId} /></Notice> : null}
    {moteId && !membersOpen ? <div key={moteId} className="mote-group__original-thread" data-workbench-reading-scroll id={timelineId} role="tabpanel" tabIndex={0}
      aria-label={member ? `${member.name} 的群内会话` : '成员群内会话'}>
      {originalThread != null && member?.thread && group ? <MoteGroupThreadIdentity thread={member.thread} members={group.members} {...(renderMoteAvatar ? { renderAvatar: renderMoteAvatar } : {})}>
        {originalThread}
      </MoteGroupThreadIdentity> : <div className="mote-group__empty" role="status">
        <h3>{!group ? '正在读取成员会话' : !member ? '成员来源待确认' : member.thread ? '原会话暂不可读' : '暂无群内会话'}</h3>
        {member && !member.thread ? <p>{member.state === 'active' ? '首次参与群聊时建立会话。' : '此成员没有保留的群内会话。'}</p> : null}
      </div>}
    </div> : null}
    {publicView ? <div className="mote-group__reading">
      <div className="mote-group__timeline" id={timelineId} ref={list} data-workbench-reading-scroll role="tabpanel" tabIndex={0} aria-label="公开群聊记录">
        <ClientUiProvider platform={readingPlatform}><ConversationBodyWorkContext.Provider value={bodyScope}><div className="mote-group__reading-content" ref={scroll.content}>
          {cursor !== null && (earlierIssue ? <Notice tone="warning" density="compact" messageRole="status" heading="更早的消息未读到"
            actions={<Button disabled={loading} onClick={() => { scroll.detach(); void read(cursor) }}>重读更早的消息</Button>}>
            <NoticeDiagnostics text={earlierIssue} identity={groupId} /></Notice>
            : <Button type="button" disabled={loading} onClick={() => { scroll.detach(); void read(cursor) }}>更早的消息</Button>)}
          {!messages.length && !issue ? <div className="mote-group__empty">
            <h3>{!loaded.current ? '正在读取消息' : '开始群聊'}</h3>
            {loaded.current ? <p>你可以直接发言，也可以选择希望回答的 Mote。</p> : null}
          </div> : null}
          <GroupPublicMessages messages={messages} members={group?.members ?? noMembers} roster={roster} viewerId={viewerId}
            byMessage={byMessage} byReply={byReply} progress={observedProgress} discussions={discussions} readingViewport={list}
            call={call} renderMoteAvatar={renderMoteAvatar} openHttpLink={openHttpLink} active={readingActive} locked={locked}
            retrying={retrying !== null} retryIssues={retryIssues} onRetry={retry} onObserve={observeMessage} onOpenReply={revealReply} onReply={replyToMessage} />
          <div ref={scroll.tail} className="mote-group__tail" aria-hidden="true" />
        </div></ConversationBodyWorkContext.Provider></ClientUiProvider>
      </div>
      {!scroll.atTail || newerAvailable ? <div className="mote-group__latest"><ConversationLatestButton onClick={jumpToLatest} /></div> : null}
    </div> : null}
    {group && publicView ? <form className="mote-group__composer" ref={composer} onSubmit={send}>
      {sendIssue || (locked && !sending) ? <Notice tone="unknown" density="compact" messageRole="status"
        heading={sendIssue && !sendIssue.submitted ? '发送记录未保存，本次未发送' : '原发送结果待确认'}
        actions={<Button type="submit" disabled={sending || !body.trim() || overLimit}>继续原发送</Button>}>
        沿用原消息和收件人，已发布的消息不会重复发布。
        {sendIssue ? <NoticeDiagnostics text={sendIssue.detail} identity={value.operationId} /> : null}
      </Notice> : null}
      {draftIssue ? <Notice tone="warning" density="compact" heading="草稿保存待核对" messageRole="status">{draftIssue}</Notice> : null}
      {unavailableRecipients.length ? <Notice tone="warning" density="compact" messageRole="status"
        actions={<Button onClick={() => removeRecipients(unavailableRecipients)}>清除失效点名</Button>}>{unavailableRecipients.length} 个点名已失效</Notice> : null}
      {draftRecipients.length ? <Notice density="compact" actions={<Button onClick={() => removeRecipients(draftRecipients)}>清除受众</Button>}>
        已保存受众：{draftRecipients.map(id => roster.get(id)?.name).join('、')}</Notice> : null}
      {value.replyToMessageId ? <div className="mote-group__quote-preview"><span><GroupQuoteText body={byMessage.get(value.replyToMessageId)?.body} fallback="回复原消息" /></span>
        <Button type="button" aria-label="取消引用" disabled={locked} onClick={() => { const { replyToMessageId: _, ...rest } = value; edit(rest) }}>取消</Button></div> : null}
      <MoteGroupMessageInput value={value} members={activeMembers} locked={locked} active={active} onEdit={edit} renderAvatar={renderMoteAvatar}
        {...(!locked && !overLimit ? { onSend: () => composer.current?.requestSubmit() } : {})}
        feedback={overLimit ? <small className="composer-feedback" role="status">群消息最多 {MOTE_GROUP_MAX_BODY_LENGTH} 个字符。</small> : null}
        tools={<div className="composer-tools" data-mode={toolPhase}><ComposerLayoutToggle phase={toolPhase} onChange={setToolPhase} /></div>} />
    </form> : null}
  </section>
}
