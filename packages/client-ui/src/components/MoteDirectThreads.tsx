import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { AgentMuxRpcParams, AgentMuxRpcResult, MoteDirectMessage, MoteDirectThread } from '@agentmux/core'
import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { Button } from './Button.js'
import * as Dialog from './Modal.js'
import { Notice, NoticeDiagnostics } from './feedback/Notice.js'
import { MoteAssignmentDetails, MoteAssignmentMessage, MoteAssignmentProgress, moteAssignmentDeliveryLabel, type MoteAssignmentTarget } from './MoteAssignment.js'
import '../styles/mote-direct.css'

type Method = 'space.mote.direct.list' | 'space.mote.direct.inspect' | 'space.mote.direct.image.read'
export type ReadMoteDirect = <M extends Method>(method: M, params: AgentMuxRpcParams<M>) => Promise<AgentMuxRpcResult<M>>
type GroupMethod = 'space.mote.group.list' | 'space.mote.group.inspect'
export type ReadMoteGroupWork = <M extends GroupMethod>(method: M, params: AgentMuxRpcParams<M>) => Promise<AgentMuxRpcResult<M>>
export type ReadMoteConversationWork = <M extends Method | GroupMethod>(method: M, params: AgentMuxRpcParams<M>) => Promise<AgentMuxRpcResult<M>>
type List = AgentMuxRpcResult<'space.mote.direct.list'>
type Detail = AgentMuxRpcResult<'space.mote.direct.inspect'>
const status = (message: MoteDirectMessage) => message.replyToMessageId && !message.deliveries.length ? '已回复'
  : message.deliveries[0] ? moteAssignmentDeliveryLabel[message.deliveries[0].status] : null
const issueText = (error: unknown) => error instanceof Error ? error.message : String(error)
const assignmentId = (message: MoteDirectMessage) => message.deliveries.length ? message.id : message.replyToMessageId

/** The same original direct transcripts back the Main shortcut and Threads directory. */
export function MoteDirectThreads({ mote, active, inline = false, read, readGroup, renderAvatar, renderRow, onCount }: {
  mote: MotePreferencesTarget; active: boolean; inline?: boolean; read: ReadMoteDirect; readGroup?: ReadMoteGroupWork;
  renderAvatar?(moteId: string, name: string): ReactNode
  renderRow?: ((row: { name: string; face: ReactNode; preview?: string | undefined; status: string | null }) => ReactNode) | undefined
  onCount?: ((count: { value: number | null; more: boolean; unavailable: boolean }) => void) | undefined
}) {
  const [list, setList] = useState<List | null>(null)
  const [issue, setIssue] = useState('')
  const [groupIssue, setGroupIssue] = useState('')
  const [groups, setGroups] = useState<AgentMuxRpcResult<'space.mote.group.list'>>()
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [detailIssue, setDetailIssue] = useState('')
  const [selectedAssignment, setSelectedAssignment] = useState<{ messageId: string; anchor?: MoteDirectMessage } | null>(null)
  const assignment = useMemo<MoteAssignmentTarget | null>(() => {
    return selected && selectedAssignment ? { kind: 'direct', conversationId: selected, messageId: selectedAssignment.messageId, mote, read } : null
  }, [selected, selectedAssignment, mote, read])
  const [older, setOlder] = useState<MoteDirectMessage[]>([])
  const [cursor, setCursor] = useState<number | null | undefined>(undefined)
  const [more, setMore] = useState<MoteDirectThread[]>([])
  const [listCursor, setListCursor] = useState<number | null | undefined>(undefined)
  const [pageLoading, setPageLoading] = useState(false)
  const [moreIssue, setMoreIssue] = useState('')
  const [olderIssue, setOlderIssue] = useState('')
  const pageGeneration = useRef(0)
  const returnFocus = useRef<HTMLButtonElement | null>(null)
  const returnToReport = useRef<string | null>(null)
  const directoryThread = useRef<string | null>(null)
  const reportHeading = useRef<HTMLHeadingElement | null>(null)
  const dialog = useRef<HTMLDivElement | null>(null)
  const closing = useRef<Animation | null>(null)
  useEffect(() => () => {
    const motion = closing.current
    closing.current = null
    motion?.cancel()
  }, [])

  useEffect(() => {
    if (!active) return
    let live = true, timer: ReturnType<typeof setTimeout>
    async function refresh() {
      await Promise.all([
        read('space.mote.direct.list', { mote, limit: 12, ...(!inline ? { includeLastAssignment: true } : {}) }).then(
          result => { if (live) { setList(result); setIssue('') } }, error => { if (live) setIssue(issueText(error)) }),
        readGroup?.('space.mote.group.list', { moteId: mote.spaceId, limit: 8, includeLastAssignment: true }).then(
          result => { if (live) { setGroups(result); setGroupIssue('') } }, error => { if (live) setGroupIssue(issueText(error)) })
      ])
      if (live) timer = setTimeout(refresh, 8000)
    }
    void refresh()
    return () => { live = false; clearTimeout(timer) }
  }, [active, mote, read, readGroup, inline])

  useEffect(() => {
    if (!active || !(open || inline) || !selected || assignment) return
    const threadId = selected
    let live = true, timer: ReturnType<typeof setTimeout>
    async function refresh() {
      try {
        const next = await read('space.mote.direct.inspect', { mote, threadId, limit: 30 })
        if (live) { setDetail(current => current ? { ...next, messages: mergeMessages(current.messages, next.messages) } : next); setDetailIssue('') }
      } catch (error) { if (live) setDetailIssue(issueText(error)) }
      finally { if (live) timer = setTimeout(refresh, 3500) }
    }
    void refresh()
    return () => { live = false; clearTimeout(timer) }
  }, [active, mote, open, inline, read, assignment, selected])

  useEffect(() => {
    if (active && (open || inline) && assignment) reportHeading.current?.focus()
    const id = returnToReport.current
    if (!assignment && id) {
      returnToReport.current = null
      dialog.current?.querySelector<HTMLButtonElement>(`[data-direct-message-id="${CSS.escape(id)}"] [data-open-assignment]`)?.focus()
    }
  }, [active, open, inline, assignment])

  useEffect(() => {
    if (!active || !inline || directoryThread.current === selected) return
    if (selected) reportHeading.current?.focus()
    else {
      const id = directoryThread.current
      if (id) dialog.current?.querySelector<HTMLButtonElement>(`[data-direct-thread-id="${CSS.escape(id)}"]`)?.focus()
    }
    directoryThread.current = selected
  }, [active, inline, selected])

  const pick = (id: string | null) => {
    pageGeneration.current++
    setPageLoading(false)
    setDetail(null); setDetailIssue(''); setOlderIssue(''); setOlder([]); setCursor(undefined); setSelected(id); setSelectedAssignment(null)
  }
  const changeOpen = (next: boolean) => {
    if (next) { setOpen(true); return }
    const panel = dialog.current
    if (!panel || panel.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setOpen(false)
      return
    }
    if (closing.current) return
    // Keep the shared modal's focus lease until the visible exit finishes.
    const motion = panel.animate([{ translate: '0 0' }, { translate: '0 6px' }],
      { duration: 120, easing: 'ease-in', fill: 'both', id: 'mote-direct-exit' })
    closing.current = motion
    const finish = () => {
      if (closing.current !== motion) return
      closing.current = null
      setOpen(false)
    }
    void motion.finished.then(finish, finish)
  }
  const threads = [...list?.threads ?? [], ...more.filter(thread => !list?.threads.some(entry => entry.id === thread.id))]
  const latest = threads[0], latestPeer = latest?.participants.find(participant => participant.moteId !== mote.spaceId)
  const thread = detail?.thread ?? threads.find(value => value.id === selected)
  const currentPeer = thread?.participants.find(participant => participant.moteId !== mote.spaceId)
  const moreThreads = listCursor === undefined ? list?.nextBeforeSequence : listCursor
  const moreMessages = cursor === undefined ? detail?.nextBeforeSequence : cursor
  useEffect(() => {
    if (active) onCount?.({ value: list ? threads.length : null, more: Boolean(moreThreads), unavailable: Boolean(issue || moreIssue) })
  }, [active, list !== null, threads.length, moreThreads, issue, moreIssue, onCount])
  const recent = [
    ...(list?.threads ?? []).flatMap(thread => {
      const original = thread.lastAssignment
      return original ? [{ kind: 'direct' as const, conversationId: thread.id, messageId: original.messageId, at: original.createdAt }] : []
    }),
    ...(groups?.groups ?? []).flatMap(group => {
      const original = group.lastAssignment
      return original ? [{ kind: 'group' as const, conversationId: group.id, messageId: original.messageId, at: original.createdAt }] : []
    })
  ].sort((left, right) => right.at - left.at).slice(0, 3)
  const loadOlder = async () => {
    const generation = pageGeneration.current
    setPageLoading(true)
    try {
      if (selected && moreMessages) {
        const past = await read('space.mote.direct.inspect', { mote, threadId: selected, beforeSequence: moreMessages, limit: 30 })
        if (generation === pageGeneration.current) {
          setOlder(previous => mergeMessages(previous, past.messages)); setCursor(past.nextBeforeSequence); setOlderIssue('')
        }
      } else if (!selected && moreThreads) {
        const past = await read('space.mote.direct.list', { mote, beforeSequence: moreThreads, limit: 12 })
        if (generation === pageGeneration.current) {
          setMore(values => [...values, ...past.threads]); setListCursor(past.nextBeforeSequence); setMoreIssue('')
        }
      }
    } catch (error) {
      if (generation !== pageGeneration.current) return
      // Refreshing the newest page cannot verify the failed page or move its retry cursor.
      if (selected) { setCursor(moreMessages); setOlderIssue(issueText(error)) }
      else { setListCursor(moreThreads); setMoreIssue(issueText(error)) }
    }
    finally { if (generation === pageGeneration.current) setPageLoading(false) }
  }
  const face = (id: string, name: string) => renderAvatar?.(id, name) ?? Array.from(name)[0]
  const backToList = assignment
    ? <Button onClick={() => { returnToReport.current = detail ? selectedAssignment?.anchor?.id ?? null : null; setSelectedAssignment(null) }}>返回私聊</Button>
    : selected ? <Button onClick={() => pick(null)}>全部私聊</Button> : null
  const title = assignment ? '作业与回报' : currentPeer?.name ?? 'Mote 私聊'
  const body = assignment ? <MoteAssignmentDetails key={assignment.messageId} target={assignment} initialReply={selectedAssignment?.anchor} />
    : selected ? <div className="mote-direct-panel__body" aria-label="私聊消息">
      {detailIssue && <Notice tone="unknown" density="compact" messageRole="status" heading="私聊暂未更新，稍后自动重读">
        <NoticeDiagnostics text={detailIssue} identity={selected} /></Notice>}
      {!detail && !detailIssue && <p role="status">正在读取私聊…</p>}
      {olderIssue ? <Notice tone="warning" density="compact" messageRole="status" heading="更早的消息未读到"
        actions={<Button disabled={pageLoading} onClick={() => void loadOlder()}>重读更早的消息</Button>}>
        <NoticeDiagnostics text={olderIssue} identity={selected} /></Notice>
        : moreMessages ? <Button disabled={pageLoading} onClick={() => void loadOlder()}>更早的消息</Button> : null}
      {mergeMessages(older, detail?.messages ?? []).map(message => {
        const messageId = assignmentId(message)
        return <MoteAssignmentMessage key={message.id} message={message} own={message.author.moteId === mote.spaceId} opensFromReply={!message.deliveries.length}
          readImage={(original, imageOperationId) => read('space.mote.direct.image.read', { mote, threadId: original.threadId, messageId: original.id, imageOperationId })}
          onOpenAssignment={messageId ? () => setSelectedAssignment({ messageId, anchor: message }) : undefined} />
      })}
    </div> : <div className="mote-direct-panel__body" data-task-layout={renderRow ? 'list' : undefined}>
      {issue && <Notice tone="unknown" density="compact" messageRole="status" heading="私聊列表暂未更新，稍后自动重读">
        <NoticeDiagnostics text={issue} identity={mote.spaceId} /></Notice>}
      {inline && !threads.length && !issue ? <p className="mote-conversation__muted">{list ? '还没有 Mote 私聊。' : '正在读取 Mote 私聊…'}</p> : null}
      {threads.map(entry => {
        const peer = entry.participants.find(person => person.moteId !== mote.spaceId)
        if (!peer) return null
        const avatar = <span aria-hidden="true" className="mote-direct-row__avatar">{face(peer.moteId, peer.name)}</span>
        const preview = entry.lastMessage?.body, delivery = entry.lastMessage ? status(entry.lastMessage) : null
        return <button type="button" key={entry.id} data-direct-thread-id={entry.id} data-focus-card-key={renderRow ? entry.id : undefined}
          className={renderRow ? 'mote-conversation-browser__choice focus-context focus-context--card focus-context--list' : 'mote-direct-row'} onClick={() => pick(entry.id)}>
          {renderRow ? renderRow({ name: peer.name, face: avatar, preview, status: delivery }) : <>
            {avatar}<span className="mote-direct-row__text"><strong>{peer.name}</strong>{preview && <span>{preview}</span>}</span>
            {delivery && <small>{delivery}</small>}
          </>}
        </button>
      })}
      {moreIssue ? <Notice tone="warning" density="compact" messageRole="status" heading="更多私聊未读到"
        actions={<Button disabled={pageLoading} onClick={() => void loadOlder()}>重读更多私聊</Button>}>
        <NoticeDiagnostics text={moreIssue} identity={mote.spaceId} /></Notice>
        : moreThreads ? <Button disabled={pageLoading} onClick={() => void loadOlder()}>更多私聊</Button> : null}
    </div>
  if (inline) return <section ref={dialog} className="mote-direct-directory" aria-label="Mote 私聊">
    {selected ? <header>{backToList}<h3 ref={reportHeading} tabIndex={-1}>{title}</h3></header> : null}
    {body}
  </section>
  if (!threads.length && !recent.length && !issue && !groupIssue && !open) return null
  return <><Dialog.Root open={active && open} onOpenChange={changeOpen}>
    {(threads.length > 0 || issue || open) && <div className="mote-direct-entry">
      <Dialog.Trigger asChild><button type="button" className="mote-direct-row mote-direct-entry__summary" onClick={event => {
        returnFocus.current = event.currentTarget
        pick(latestPeer ? latest!.id : null)
      }}>
        {latestPeer && <span aria-hidden="true" className="mote-direct-row__avatar">{face(latestPeer.moteId, latestPeer.name)}</span>}
        <span className="mote-direct-row__text">
          <strong>{latestPeer ? latestPeer.name + ' · 历史对话' : '历史 Mote 对话'}</strong>
          <span>{latest?.lastMessage?.body ?? (issue ? '读取待核对' : '查看私聊')}</span>
        </span>
        {latest?.lastMessage && status(latest.lastMessage) && <small>{status(latest.lastMessage)}</small>}
      </button></Dialog.Trigger>
      {(threads.length > 1 || moreThreads) && <Button onClick={event => {
        returnFocus.current = event.currentTarget
        pick(null)
        setOpen(true)
      }}>全部私聊</Button>}
    </div>}
    <Dialog.Portal>
      <Dialog.Overlay className="mote-direct-overlay" />
      <Dialog.Content ref={dialog} className="mote-direct-panel" data-view={assignment ? 'assignment' : selected ? 'detail' : 'list'} aria-describedby={undefined}
        onCloseAutoFocus={event => { if (returnFocus.current?.isConnected) { event.preventDefault(); returnFocus.current.focus() } }}>
        <header>
          <div>{backToList}<Dialog.Title ref={reportHeading} tabIndex={-1}>{title}</Dialog.Title></div>
          <Dialog.Close asChild><Button aria-label="关闭私聊">关闭</Button></Dialog.Close>
        </header>
        {body}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
    {active && groupIssue ? <Notice tone="unknown" density="compact" messageRole="status" heading="群作业暂未更新，稍后自动重读">
      <NoticeDiagnostics text={groupIssue} identity={mote.spaceId} /></Notice> : null}
    {active && recent.length ? <div className="mote-assignment-progress-list">
      {recent.map(work => <RecentMoteAssignment key={JSON.stringify([work.kind, work.conversationId, work.messageId])}
        {...work} mote={mote} read={read} readGroup={readGroup} openPrivate={(conversationId, messageId, button) => {
          returnFocus.current = button
          pick(conversationId)
          setSelectedAssignment({ messageId })
          setOpen(true)
        }} />)}
    </div> : null}
  </>
}

function RecentMoteAssignment({ kind, conversationId, messageId, mote, read, readGroup, openPrivate }: {
  kind: 'direct' | 'group'; conversationId: string; messageId: string;
  mote: MotePreferencesTarget; read: ReadMoteDirect; readGroup: ReadMoteGroupWork | undefined
  openPrivate(conversationId: string, messageId: string, button: HTMLButtonElement): void
}) {
  const target = useMemo<MoteAssignmentTarget | null>(() => kind === 'direct'
    ? { kind, conversationId, messageId, mote, read }
    : readGroup ? { kind, conversationId, messageId, read: readGroup } : null,
  [kind, conversationId, messageId, mote, read, readGroup])
  return target ? <MoteAssignmentProgress target={target} coordinatorId={mote.spaceId} openPrivate={openPrivate} /> : null
}

function mergeMessages(previous: readonly MoteDirectMessage[], next: readonly MoteDirectMessage[]) {
  const messages = new Map(previous.map(message => [message.id, message]))
  for (const message of next) messages.set(message.id, message)
  return [...messages.values()].sort((left, right) => left.sequence - right.sequence)
}
