import { timelineInputVersion } from './session-timeline-patch'
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { AgentSessionUserMessage, AgentSessionHistoryResourceRequest } from '@agentmux/core'
import { createCapturedInputSelector } from './session-captured-inputs'
import { conversationInputReading, useAgentInputHistory, type InputHistoryRead, type InputHistoryReading } from '@agentmux/client-ui/use-agent-input-history'
import { inputHistoryText } from '@agentmux/client-ui/input-history-text'
import { restoreComposerInput } from '@agentmux/client-ui/composer-semantic-reference'
import type { ComposerInsertionHandle } from '@agentmux/client-ui/composer-insertion'
import type { AgentSessionControl, AgentTimelineSnapshot, SessionHistoryReference } from '../../../shared/contracts'
import type { ConversationReadApi } from '../../../shared/conversation-read'
import { api } from './api'
import { copyTextToClipboard } from './clipboard-copy'
import { useWorkfaceField } from './use-observed-app-store'
import { useSessionUserMessages } from './session-user-messages'
import { userInputHistoryMessages } from './user-input-history'
import { projectSessionInputs, type SessionInputGroup } from '@agentmux/core/conversation'
import type { ComposerHistoryBoundary } from './composer-history'

const EMPTY: readonly string[] = Object.freeze([])
const EMPTY_MESSAGES: readonly AgentSessionUserMessage[] = Object.freeze([])
type RecallPages = ReturnType<typeof useAgentInputHistory>['pages']
type RecallApply = (entries: readonly string[], olderBefore?: ComposerHistoryBoundary) => void

// Groups are oldest first. Freeze only the overlap covered by every paged
// source. An earlier page in one source can still precede the other's tail.
// Remember each original record at the cut, even when Core grouped aliases.
function recallWindow(records: readonly SessionInputGroup[], pages: RecallPages, before?: ComposerHistoryBoundary | null) {
  const end = { captured: records.length, native: records.length }
  for (const { source } of pages) {
    const id = before?.[source]
    if (id !== undefined) end[source] = records.findIndex(group => group.messages.some(message => message.source.kind === source && message.id === id))
  }
  const remaining = before ? records.filter((group, index) => group.messages.every(message => index < end[message.source.kind])) : records
  const exhausted: RecallPages[number][] = []
  let start = 0
  for (const page of pages) {
    if (!page.cursor && !page.retry?.restart) continue
    const oldest = remaining.findIndex(group => group.messages.some(message => message.source.kind === page.source))
    if (oldest < 0) exhausted.push(page)
    else start = Math.max(start, oldest)
  }
  // An unfilled cursor may still contain a newer item than the other
  // source's tail. Keep the cut intact for the next key if this read fails.
  if (exhausted.length) return { entries: EMPTY, boundary: { ...before }, exhausted }
  const boundary = { ...before }
  const entries = remaining.slice(start).map(group => {
    const message = group.primary!
    return restoreComposerInput(message.content, message.inputImages)
  })
  for (let index = remaining.length - 1; index >= start; index--) {
    for (const message of remaining[index]!.messages) boundary[message.source.kind] = message.id
  }
  return { entries, boundary, exhausted }
}

/** A fixed original reader supplies data only; it is never a Session or input grant. */
export type ComposerInputReading = {
  skills(): Promise<import('@agentmux/core').AgentSkill[]>
  inputEpoch(): Promise<string | null>
  reference: SessionHistoryReference
  conversation: { reference: SessionHistoryReference; identity: string; port: ConversationReadApi }
  readHistory: InputHistoryRead
  resource: (request: AgentSessionHistoryResourceRequest) => ReturnType<typeof api.sessions.historyResource>
  inputMailbox: (input: import('@agentmux/core/agent-input-mailbox').AgentInputMailboxRead) => Promise<import('@agentmux/core/agent-input-mailbox').AgentInputMailboxPage>
}
async function copyRecordedText(text: string): Promise<boolean> {
  let failure: unknown
  const copied = await copyTextToClipboard(text, error => { failure = error })
  if (!copied) throw failure ?? new Error('复制未完成，原记录保留。')
  return copied
}

/** The current editor consumes original history; it owns neither transcripts nor input receipts. */
export function useComposerInputHistory({ sessionId, control, visible, readOnly, insertion, timeline, draftOwner, originalReading }: {
  sessionId: string; draftOwner?: string | undefined
  control: AgentSessionControl | undefined; visible: boolean; readOnly: boolean
  insertion: RefObject<ComposerInsertionHandle | null>; timeline?: AgentTimelineSnapshot
  originalReading?: ComposerInputReading | undefined
}) {
  const [mailboxOpen, setMailboxOpen] = useState(false)
  const reference = originalReading?.reference ?? control
  const conversationHostId = originalReading?.conversation.reference.hostId ?? reference?.hostId ?? ''
  const sid = reference?.agentSessionId ?? sessionId
  const scope = JSON.stringify([reference?.hostId, sid, originalReading?.conversation.identity, draftOwner ?? sid])
  const latest = useRef({ scope, visible, readOnly })
  latest.current = { scope, visible, readOnly }
  const action = useRef<AbortController | null>(null)
  const read = useCallback<InputHistoryRead>((input, signal) => {
    if (!reference) return Promise.reject(new Error('当前 Agent 历史引用未提供。草稿仍可使用。'))
    return (originalReading ? originalReading.readHistory(input, signal) : api.sessions.readHistory({ hostId: reference.hostId, agentSessionId: sid }, input, { signal })).then(page => {
      if (page.hostId !== reference.hostId || page.agentSessionId !== sid) throw new Error('历史结果不属于当前 Agent，原草稿和发送能力保留。')
      return page
    })
  }, [reference?.hostId, sid, originalReading])
  const [recall, setRecall] = useState<{
    scope: string; editor: ComposerInsertionHandle | null; before: ComposerHistoryBoundary | null
    cursors: Set<string>; apply: RecallApply
    release(): void
  }>()
  const recalling = recall?.scope === scope && !readOnly
  const readable = visible && Boolean(reference)
  const enabled = readable && (recalling || mailboxOpen)
  // Reuse the existing scoped live reader. Both consumers share its original watch and page.
  const native = useSessionUserMessages(control, { enabled, ...(originalReading ? { reading: originalReading.conversation } : {}) })
  const selectCaptured = useMemo(createCapturedInputSelector, [])
  const captured = useMemo(() => selectCaptured(sid, timeline, reference?.hostId),
    [selectCaptured, sid, timelineInputVersion(timeline), reference?.hostId])
  // The original live reader retains input facts independently of its clipped continuous page.
  const nativeMessages = native.sourceMessages.length ? native.sourceMessages : EMPTY_MESSAGES
  const view = native.conversation?.snapshot
  const originals = native.conversation?.reading?.captured
  const conversation = useMemo(() => conversationInputReading(nativeMessages, view, originals, native.messages),
    [nativeMessages, view, originals, native.messages])
  const localReading = useMemo<InputHistoryReading>(() => ({ messages: captured, ...(timeline?.stream && timeline.sourceHostId && timeline.agentSessionId === sid
      ? { captured: { agentSessionId: sid, sourceHostId: timeline.sourceHostId, epoch: timeline.stream.epoch,
        sequence: timeline.stream.sequence, items: timeline.items } } : {}) }),
    [sid, captured, timelineInputVersion(timeline)])
  const readings = useMemo(() => [conversation, localReading], [conversation, localReading])
  const history = useAgentInputHistory({ scope, enabled: readable && mailboxOpen, recalling: readable && recalling, read, readings })
  const recallHistory = history.unfiltered
  // Apply the current accepted entity membership after every original query/page,
  // including search. Raw source seeds never acquire an author of their own.
  const selectUsers = useCallback((messages: readonly AgentSessionUserMessage[]) => messages.length
    ? userInputHistoryMessages(messages, native.messages, { hostId: conversationHostId, agentSessionId: sid })
    : EMPTY_MESSAGES, [native.messages, conversationHostId, sid])
  const userMessages = useMemo(() => selectUsers(history.messages), [history.messages, selectUsers])
  const recallMessages = useMemo(() => recallHistory.messages === history.messages ? userMessages : selectUsers(recallHistory.messages),
    [history.messages, recallHistory.messages, userMessages, selectUsers])
  const userHistory = { ...history, messages: userMessages, loading: history.loading || native.loading,
    complete: mailboxOpen ? history.complete : recallHistory.complete }
  // Recheck both original source-query records and their canonical membership.
  const refresh = useCallback(() => {
    history.refresh()
    return native.refresh()
  }, [history.refresh, native.refresh])
  const nativeHost = native.conversation?.reading?.timeline.reference?.hostId
  const sourceHost = useMemo(() => {
    const hosts = new Set([nativeHost, ...native.messages.map(input => input.sourceHostId)].filter((host): host is string => Boolean(host)))
    const [original] = hosts
    return (source?: string) => hosts.size > 1 || original && source && source !== original ? undefined : original ?? source
  }, [nativeHost, native.messages])
  const sourceHostId = sourceHost(history.sourceHostId)
  const recallHost = sourceHost(recallHistory.sourceHostId)
  const groups = useMemo(() => recallMessages.length ? projectSessionInputs({ hostId: conversationHostId, agentSessionId: sid,
    ...(recallHost ? { sourceHostId: recallHost } : {}), messages: recallMessages, inputs: native.messages }) : [],
    [conversationHostId, sid, recallHost, recallMessages, native.messages])
  useEffect(() => () => action.current?.abort(), [scope, visible, mailboxOpen, history.query])
  const local = useWorkfaceField('agentComposerHistory', history => Object.hasOwn(history, sessionId)
    ? history[sessionId] ?? EMPTY : EMPTY, visible)
  const records = useMemo(() => groups.filter(group => group.primary?.contentParts.every(part => part.kind === 'text')).reverse(), [groups])
  const batch = useMemo(() => recallWindow(records, recallHistory.pages, recall?.before), [records, recallHistory.pages, recall?.before])
  // A cancelled first page can leave the other source cached. Start the next
  // read before consuming that partial window, including after local entries.
  const partial = recallHistory.pages.some(page => page.origin) &&
    recallHistory.pages.some(page => !page.origin && !page.error)
  const entries = useMemo(() => recalling ? EMPTY : partial ? local : [...batch.entries, ...local],
    [recalling, partial, batch.entries, local])
  const olderBefore = !reference || mailboxOpen && recallHistory.complete ? undefined : partial ? {} : batch.boundary
  const localEntries = useMemo(() => local.map((text, index) => ({ id: `local:${scope}:${index}`, text })).reverse(), [local, scope])
  const watching = useRef<(() => void) | null>(null)
  const cancelRecall = useCallback(() => {
    if (!watching.current) return
    watching.current()
    watching.current = null
    setRecall(undefined)
  }, [])
  const selection = useRef<{ from: number; to: number } | null>(null)
  const onSelectionChange = useCallback((next: { from: number; to: number; composing: boolean }) => {
    if (next.composing || next.from !== selection.current?.from || next.to !== selection.current?.to) cancelRecall()
    selection.current = next
  }, [cancelRecall])
  useEffect(() => () => watching.current?.(), [])
  useEffect(() => {
    if (!recall || watching.current !== recall.release) return
    const current = visible && recalling && recall.editor === insertion.current
    if (!current) return cancelRecall()
    if (recallHistory.loading || native.loading) return
    let requested = false
    for (const { source, cursor } of batch.exhausted) {
      // One attempt per position per keypress, including a null cursor for
      // an expired read. A genuinely advancing empty page still has work.
      const position = JSON.stringify([source, cursor])
      if (recall.cursors.has(position)) continue
      recall.cursors.add(position)
      recallHistory.loadMore(source)
      requested = true
    }
    if (requested) return
    cancelRecall()
    if (batch.entries.length || recallHistory.complete)
      recall.apply(batch.entries, recallHistory.complete ? undefined : batch.boundary)
  }, [recall, visible, recalling, insertion, recallHistory, native.loading, batch, cancelRecall])
  function requestRecall(before: ComposerHistoryBoundary | null, observeDraft: (cancel: () => void) => () => void, apply: RecallApply) {
    if (watching.current) return
    const release = observeDraft(cancelRecall)
    watching.current = release
    setRecall({ scope, editor: insertion.current, before, cursors: new Set(), apply, release })
  }
  const resourceReader = useCallback(async (request: AgentSessionHistoryResourceRequest) => {
    if (originalReading) return originalReading.resource(request)
    if (!control) throw new Error('原 Agent 资源来源未提供。')
    return api.sessions.historyResource(control, request)
  }, [control?.hostId, sid, originalReading])
  function beginAction(filling: boolean) {
    if (latest.current.scope !== scope) throw new Error('已切换 Agent，原记录保留。')
    if (!latest.current.visible) throw new Error('已离开原工作面，原记录与草稿保留。')
    if (filling && latest.current.readOnly) throw new Error('当前工作面只读，原记录仍可阅读和复制。')
    action.current?.abort()
    const controller = new AbortController(); action.current = controller
    const editor = insertion.current
    if (filling && !editor) throw new Error('原编辑器尚未可用，草稿未改变。')
    return { controller, editor }
  }
  function assertCurrent(controller: AbortController, editor?: ComposerInsertionHandle | null) {
    controller.signal.throwIfAborted()
    if (latest.current.scope !== scope || !latest.current.visible) throw new Error('已离开原 Agent，草稿未改变。')
    if (editor && (latest.current.readOnly || insertion.current !== editor)) throw new Error('原编辑器已改变，当前草稿保留。')
  }
  function assertMessage(message: AgentSessionUserMessage) {
    if (message.agentSessionId !== sid) throw new Error('这条记录不属于原 Agent，草稿未改变。')
  }
  const fill = async (message: AgentSessionUserMessage) => {
    assertMessage(message)
    const { controller, editor } = beginAction(true)
    let attachments = false
    // Capture the maintained caret before reading. The editor maps it through later edits.
    await editor!.insert(async () => {
      const result = await inputHistoryText(message, resourceReader, controller.signal)
      assertCurrent(controller, editor)
      attachments = result.attachments
      return restoreComposerInput(result.text, message.inputImages)
    }, { separate: true })
    return attachments ? '已插入正文，尚未发送；附件仍在原记录' : undefined
  }
  const fillText = async (text: string | (() => Promise<string>)) => {
    const { controller, editor } = beginAction(true)
    await editor!.insert(async () => {
      const content = typeof text === 'function' ? await text() : text
      assertCurrent(controller, editor)
      return content
    }, { separate: true })
  }
  const fillLocal = async (entry: { text: string }) => fillText(entry.text)
  const copy = async (message: AgentSessionUserMessage) => {
    assertMessage(message)
    const { controller } = beginAction(false)
    const result = await inputHistoryText(message, resourceReader, controller.signal)
    assertCurrent(controller)
    return copyRecordedText(result.originalText)
  }
  return { history: userHistory, localEntries,
    fill, fillText, fillLocal, copy, canFill: visible && !readOnly, resourceReader,
    nativeReading: { error: native.error, observationError: native.observationError, windowFrozen: native.windowFrozen, refresh },
    entries, olderBefore, messages: userMessages, sourceMessages: history.messages, inputs: native.messages, sourceHostId, reference, conversationHostId,
    inputMailboxRead: originalReading?.inputMailbox, setMailboxOpen, requestRecall, cancelRecall, onSelectionChange }
}
