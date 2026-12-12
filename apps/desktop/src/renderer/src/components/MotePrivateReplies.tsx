import { useEffect, useMemo, useRef, useState } from 'react'
import type { MoteChatRepliesInput, MoteChatReplyEntry } from '@agentmux/core/mote-chat'
import { Button } from '@agentmux/client-ui/components/Button'
import { ConversationMessage } from '@agentmux/client-ui/components/ConversationMessage'
import { conversationPresentationKey, conversationProcessPeer, type ConversationRecordInsertion } from '@agentmux/client-ui/components/ConversationRecordSequence'
import type { ConversationRecord } from '@agentmux/client-ui/conversation-records'
import type { DescribeSpeaker } from '@agentmux/client-ui/conversation-speaker'
import { sameMotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { api } from '../lib/api'
import { useAppStore } from '../store'
import { moteChatHostingKey } from '../lib/mote-chat-intent'

type Scope = Pick<MoteChatRepliesInput, 'target' | 'executionHostId' | 'agentSessionId'>
type Reading = { identity: string; owner?: string; replies: MoteChatReplyEntry[]; next: string | null; unavailable?: boolean; issue?: boolean }

const delivery = { confirmed: '私信已送达', saved: '私信待发送', unconfirmed: '私信送达待核对', 'not-applied': '私信未送达' }

/** Only the original reply operation supplies the body. Times position it for reading,
 * never to infer a recipient, an association with native prose, or delivery. */
export function moteReplyInsertions(page: Reading, records: readonly ConversationRecord[], sessionId: string,
  describeSpeaker: DescribeSpeaker | undefined, older: () => void, refresh: () => void): ConversationRecordInsertion[] {
  const rows: ConversationRecordInsertion[] = []
  const positions = page.replies.length ? records.filter(record => record.recordedAt !== undefined &&
    record.role === 'message' && !conversationProcessPeer(record)) : []
  const before = (at: number | null) => {
    const next = at === null ? undefined : positions.find(record => record.recordedAt! > at)
    return next ? { beforeRecordId: conversationPresentationKey(next) } : {}
  }
  if (page.next) rows.push({ key: 'mote-replies-older', role: 'message', ...before(page.replies.at(-1)?.observedAt ?? null),
    content: <Button onClick={older}>查看更早的私信回复</Button> })
  for (const entry of [...page.replies].reverse()) {
    const key = JSON.stringify(['mote-reply', page.identity, entry.operationId])
    const count = entry.total > 1 && entry.state !== 'confirmed' ? ' · ' + entry.confirmed + '/' + entry.total : ''
    rows.push({ key, role: 'message', ...before(entry.observedAt), content:
      <ConversationMessage speaker={{ role: 'agent', id: sessionId }} conversationSessionId={sessionId}
        {...(describeSpeaker ? { describeSpeaker } : {})} messageId={key} content={entry.body} contentBoundary="body" detailsOnlyMetadata showInputSource={false}
        {...(entry.observedAt === null ? {} : { createdAt: entry.observedAt })}
        messageBadge={<span className="log-row__chip" title="原私信的投递状态，时间为首个已确认片段的回执时间">{delivery[entry.state]}{count}</span>} /> })
  }
  if (page.unavailable) rows.push({ key: 'mote-replies-unavailable', role: 'message', content:
    <p role="status" className="mote-conversation__issue">部分私信未能核实，已保留原记录。</p> })
  if (page.issue) rows.push({ key: 'mote-replies-issue', role: 'message', content:
    <Button onClick={refresh}>私信回复更新失败，重新读取</Button> })
  return rows
}

/** A visible Main reads its own private replies, never those of another workface.
 * Serialize page reads and retain one refresh when activity arrives during a read. */
export function useMotePrivateReplies(scope: Scope | null, visible: boolean, revision: string,
  records: readonly ConversationRecord[], describeSpeaker?: DescribeSpeaker) {
  const selection = useAppStore(state => scope ? state.moteChatHosting[moteChatHostingKey(scope.target)] : undefined)
  const identity = JSON.stringify([scope, selection])
  const [page, setPage] = useState<Reading>()
  const reader = useRef<((older?: boolean) => void) | null>(null)
  useEffect(() => {
    if (!visible || !scope) return
    let closed = false, pending = false, refresh = false, earlier = false
    let current: Reading = page?.identity === identity ? page : { identity, replies: [], next: null }
    let timer: ReturnType<typeof setTimeout> | undefined
    let rechecks = 0
    const read = async (older = false) => {
      if (closed || (older && !current.next)) return
      if (pending) { if (older) earlier = true; else refresh = true; return }
      pending = true
      clearTimeout(timer)
      try {
        const owner = selection ?? await api.connections.hostingTarget()
        if (closed) return
        const source = JSON.stringify([owner.hostId, owner.runtimeId])
        if (current.owner && current.owner !== source) {
          current = { identity, replies: [], next: null }
          setPage(current)
        }
        const result = await api.moteChat.call('space.mote.chat.replies', { ...scope, limit: 20,
          ...(older && current.next ? { cursor: current.next } : {}) }, owner)
        if (closed) return
        if (result.agentSessionId !== scope.agentSessionId || result.executionHostId !== scope.executionHostId ||
          !sameMotePreferencesTarget(result.target, scope.target)) {
          current = { identity, replies: [], next: null, issue: true }
          return
        }
        // A page can be empty even with a continuation. Advance by the owner's
        // cursor, never by a count of verified bodies. A missed window can be reread.
        const entries = older ? [...current.replies, ...result.replies]
          : result.unavailable ? result.replies : [...result.replies, ...current.replies]
        const unique = new Map(entries.map(entry => [entry.operationId, entry]))
        for (const entry of result.replies) unique.set(entry.operationId, entry)
        const overlap = unique.size < entries.length
        current = { identity, owner: source, replies: [...unique.values()], next: older || !overlap ? result.next : current.next,
          unavailable: Boolean(result.unavailable || (older || overlap) && current.unavailable) }
        if (!result.replies.some(item => item.state === 'saved')) rechecks = 0
        else if (rechecks < 3) timer = setTimeout(read, 1000 * 2 ** rechecks++)
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
        current = code === 'CONTROL_PERMISSION_DENIED' || code === 'MOTE_CHAT_TARGET_CHANGED'
          ? { identity, replies: [], next: null, issue: true } : { ...current, issue: true }
      } finally {
        pending = false
        if (!closed) {
          setPage(current)
          if (earlier && current.next) { earlier = false; void read(true) }
          else if (refresh) { refresh = false; void read() }
        }
      }
    }
    reader.current = read
    return () => { closed = true; clearTimeout(timer); reader.current = null }
  }, [identity, visible])
  // A long turn can issue private replies between captured input and completion.
  // Observe changes to the visible cut, coalescing activity without idle polling.
  const tail = records.at(-1)?.id
  const observed = useRef(tail)
  const activity = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => {
    observed.current = tail
    reader.current?.()
    return () => { clearTimeout(activity.current); activity.current = undefined }
  }, [identity, visible, revision])
  useEffect(() => {
    if (!reader.current || observed.current === tail) return
    observed.current = tail
    activity.current ??= setTimeout(() => { activity.current = undefined; reader.current?.() }, 1500)
  }, [tail])
  return useMemo(() => scope && page?.identity === identity ? moteReplyInsertions(page, records, scope.agentSessionId,
    describeSpeaker, () => reader.current?.(true), () => reader.current?.()) : [], [page, identity, records, describeSpeaker])
}
