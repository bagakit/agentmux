import type { InputMailboxDisplayRow } from './InputMailboxRecords.js'
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { conversationRecordId } from '@agentmux/core/conversation'
import type { AgentSessionUserMessage } from '@agentmux/core'
import { describeConversationInputSource } from '../lib/conversation-input-source.js'
import { isImeOwnedKeyboardEvent } from '../lib/ime-keyboard-event.js'
import { semanticIconComponent } from '../theme/icons.js'
import type { useAgentInputHistory } from '../lib/use-agent-input-history.js'

const SearchIcon = semanticIconComponent('action.search')
const RefreshIcon = semanticIconComponent('action.refresh')
const FillIcon = semanticIconComponent('action.paste')
const CopyIcon = semanticIconComponent('action.copy')
const DoneIcon = semanticIconComponent('status.selected')
const WarningIcon = semanticIconComponent('status.warning')
const HistoryIcon = semanticIconComponent('object.history')
const ChevronIcon = semanticIconComponent('navigation.disclosure')

export function sameOriginalReading(a: AgentSessionUserMessage, b: AgentSessionUserMessage): boolean {
  return a === b || Boolean(a.sourceRecord && b.sourceRecord && a.sourceRecord.revision === b.sourceRecord.revision &&
    conversationRecordId(a.sourceRecord.record) === conversationRecordId(b.sourceRecord.record))
}

export type InputHistoryView = Omit<ReturnType<typeof useAgentInputHistory>, 'messages'> & { messages: readonly AgentSessionUserMessage[] }
export type InputHistoryLocalEntry = { id: string; text: string; inputOrigin?: { hostId: string; key: import('@agentmux/core/prompt-condition').AgentPromptInputKey } }

/** Pure presentation: query and actions are injected from the original read/draft owners. */
export function InputHistoryList({ history, localEntries = [], onRead, onFill, onCopy, onFillLocal, onCopyLocal, beforeRecords, children, additionalRecords = [], onRefresh, refreshing, coverage, relatedMessages, nativeAdmitted, relatedContent, onReadingChange }: {
  history: InputHistoryView; localEntries?: readonly InputHistoryLocalEntry[]
  additionalRecords?: readonly InputMailboxDisplayRow[]
  /** Core-confirmed contributions to a primary input, preserving each original action target. */
  relatedMessages?: ReadonlyMap<string, readonly AgentSessionUserMessage[]>
  nativeAdmitted?: ReadonlySet<AgentSessionUserMessage>
  relatedContent?: ReadonlyMap<string, ReactNode>
  onReadingChange?(message: AgentSessionUserMessage | null): void
  beforeRecords?: ReactNode
  onRefresh?(): void
  refreshing?: boolean
  /** Combined source coverage belongs to the containing reader. */
  coverage?: ReactNode
  children?: ReactNode
  onRead?(message: AgentSessionUserMessage): ReactNode
  onFill?(message: AgentSessionUserMessage): Promise<string | void>
  onCopy(message: AgentSessionUserMessage): Promise<boolean>
  onFillLocal?(entry: InputHistoryLocalEntry): void | Promise<void>
  onCopyLocal?(entry: InputHistoryLocalEntry): Promise<boolean>
}) {
  const customRecords = children !== undefined
  const [action, setAction] = useState<{ id: string; pending: boolean; message: string } | null>(null)
  const [readingId, setReadingId] = useState<string | null>(null)
  const generation = useRef(0)
  useEffect(() => { ++generation.current; setAction(null); setReadingId(null); onReadingChange?.(null); return () => { ++generation.current } }, [history.scope])
  const perform = async (message: AgentSessionUserMessage, copy: boolean) => {
    if (action?.pending) return
    const original = generation.current
    setAction({ id: message.id, pending: true, message: copy ? '读取完整正文…' : '准备正文…' })
    try {
      if (copy) {
        const copied = await onCopy(message)
        if (original !== generation.current) return
        setAction({ id: message.id, pending: false, message: copied ? '已复制正文' : '复制未完成，原记录保留' })
      } else {
        const notice = await onFill?.(message)
        if (original !== generation.current) return
        setAction({ id: message.id, pending: false, message: notice ?? '已填入草稿，尚未发送' })
      }
    } catch (error) { if (original === generation.current) setAction({ id: message.id, pending: false, message: error instanceof Error ? error.message : String(error) }) }
  }
  const local = localEntries.filter(entry => !history.query || entry.text.includes(history.query))
  const copyLocal = async (entry: InputHistoryLocalEntry) => {
    const original = generation.current
    setAction({ id: entry.id, pending: true, message: '' })
    try {
      const copied = await onCopyLocal?.(entry)
      if (original === generation.current) setAction({ id: entry.id, pending: false, message: copied ? '已复制正文' : '复制未完成，原记录保留' })
    } catch (error) { if (original === generation.current) setAction({ id: entry.id, pending: false, message: error instanceof Error ? error.message : String(error) }) }
  }
  const fillLocal = async (entry: InputHistoryLocalEntry) => {
    const original = generation.current
    setAction({ id: entry.id, pending: true, message: '' })
    try {
      await onFillLocal?.(entry)
      if (original === generation.current) setAction({ id: entry.id, pending: false, message: '已填入草稿，尚未发送' })
    } catch (error) { if (original === generation.current) setAction({ id: entry.id, pending: false, message: error instanceof Error ? error.message : String(error) }) }
  }
  const records: Array<{ key: string; time: number | undefined } & ({ message: AgentSessionUserMessage } | { message: null; node: ReactNode })> = customRecords ? [] : [
    ...history.messages.map(message => ({ key: `history:${message.id}`, time: message.recordedAt, message })),
    ...additionalRecords.map(row => ({ ...row, message: null }))
  ].sort((a,b) => a.time === undefined ? b.time === undefined ? 0 : 1 : b.time === undefined ? -1 : b.time-a.time)
  return <div className="input-history" data-custom-records={customRecords ? true : undefined}>
    <form className="input-history__search" onSubmit={event => { event.preventDefault(); history.search() }}>
      <input type="search" aria-label="查询当前 Agent 输入历史" placeholder="查询输入历史" value={history.draftQuery}
        onChange={event => history.setDraftQuery(event.target.value)} onKeyDown={event => {
          if (event.key === 'Enter' && isImeOwnedKeyboardEvent(event)) event.preventDefault()
        }} />
      <button type="submit" className={customRecords ? 'composer-tool' : undefined} aria-label="查询当前 Agent 输入历史" title="查询当前 Agent 输入历史">{customRecords ? <SearchIcon size={14} /> : '查询'}</button>
      {onRefresh ? <button type="button" className={customRecords ? 'composer-tool' : undefined} aria-label="Refresh inputs" title="Refresh inputs" disabled={refreshing} onClick={onRefresh}><RefreshIcon size={14} /></button> : null}
    </form>
    <div className="input-history__coverage" role="status">{coverage ?? <>{history.loading ? '正在读取… ' : ''}
      {history.complete ? '已查完可用记录（本次读取）' : '当前为已读取范围'}{history.examined ? ` · 已检查 ${history.examined} 条` : ''}</>}</div>
    {beforeRecords}
    {customRecords ? children : records.length ? <ol className="input-history__records" aria-label="当前 Agent 输入历史">
      {records.map(record => {
        if (!record.message) return <Fragment key={record.key}>{record.node}</Fragment>
        const message = record.message
        return <li key={record.key} data-input-history-id={message.id}>
        <p className="input-history__excerpt">{message.content.slice(0, 320) || '包含资源的输入记录'}</p>
        <div className="input-history__meta"><span title={describeConversationInputSource(message.source).title}>{describeConversationInputSource(message.source).caption}</span>
          {nativeAdmitted?.has(message) && <span>原对话已接收</span>}
          {message.recordedAt !== undefined && Number.isFinite(message.recordedAt) && Math.abs(message.recordedAt) <= 8.64e15 ? <time dateTime={new Date(message.recordedAt).toISOString()}>{new Date(message.recordedAt).toLocaleString()}</time> : <span>时间未记录</span>}</div>
        {onRead ? <details open={readingId === message.id} onToggle={event => {
          if (event.currentTarget.open) { setReadingId(message.id); onReadingChange?.(message) }
          else if (readingId === message.id) { setReadingId(null); onReadingChange?.(null) }
        }}><summary>查看原文</summary>{readingId === message.id ? <>{onRead(message)}
          <InputHistoryOriginalRecords messages={(relatedMessages?.get(message.id) ?? []).filter(original => original !== message)}
            onRead={onRead} onCopy={onCopy} {...(onFill ? { onFill } : {})} />
          {relatedContent?.get(message.id)}
        </> : null}</details> : null}
        <div className="input-history__actions"><button type="button" disabled={action?.pending} onClick={() => void perform(message, true)}>复制正文</button>
          {onFill ? <button type="button" disabled={action?.pending} onClick={() => void perform(message, false)}>填入草稿</button> : null}</div>
        {action?.id === message.id ? <p className="input-history__notice" role="status">{action.message}</p> : null}
      </li>})}
    </ol> : <p className="input-history__empty">{history.loading ? '正在查找记录…' : history.complete ? '可用记录中没有匹配项' : '已读取范围内没有匹配项，可继续查找更早记录'}</p>}
    <div className="input-history__sources">{history.pages.map(page => <div key={page.source}>
      {page.error ? <p role="status">{page.source === 'native' ? '原生记录' : '发送记录'}：{page.error}</p> : null}
      {page.cursor || page.error ? <button type="button" disabled={page.loading} onClick={() => history.loadMore(page.source)}>
        {page.error ? '重试读取' : `继续查找${page.source === 'native' ? '原生' : '发送'}记录`}</button> : null}
    </div>)}</div>
    {local.length ? <details className="input-history__local"><summary><span>编辑回忆 · {local.length}</span><ChevronIcon size={12} className="input-history__chevron" aria-hidden="true" /></summary><p>仅保存了输入正文，不代表已经发送；时间和入口未记录。</p>
      {local.map(entry => <div key={entry.id} className="input-history__local-item"><p>{entry.text.slice(0, 320)}</p><div className="input-history__local-actions">{onCopyLocal ? <button type="button" className={customRecords ? 'composer-tool' : undefined} disabled={action?.pending} aria-label="复制全文" title="复制保存的输入正文" onClick={() => void copyLocal(entry)}>{customRecords ? <CopyIcon size={14} aria-hidden="true" /> : '复制正文'}</button> : null}{onFillLocal ? <button type="button" className={customRecords ? 'composer-tool' : undefined} disabled={action?.pending} aria-label="填入草稿" title="插入到 Message Tool（保留已有草稿，不会发送）" onClick={() => void fillLocal(entry)}>{customRecords ? <FillIcon size={14} aria-hidden="true" /> : '填入草稿'}</button> : null}</div>
        {action?.id === entry.id ? <p role="status">{action.message}</p> : null}</div>)}</details> : null}
  </div>
}

/** Disclosure only. Every body/resource and action still belongs to its original record. */
export function InputHistoryOriginalRecords({ messages, compact = false, primaryText, renderSourceActions, ...actions }: {
  messages: readonly AgentSessionUserMessage[]; onRead(message: AgentSessionUserMessage, sourceActions?: ReactNode): ReactNode
  onCopy(message: AgentSessionUserMessage): Promise<boolean>
  onFill?(message: AgentSessionUserMessage): Promise<string | void>
  /** Compact desktop mailbox detail uses grouped cards and icon+tooltip source controls. */
  compact?: boolean
  /** Parent record body for a quiet match/diff hint on each source header. */
  primaryText?: string | null | undefined
  /** Optional host-provided source action (such as locating in conversation). */
  renderSourceActions?: ((message: AgentSessionUserMessage) => ReactNode) | undefined
}) {
  const [reading, setReading] = useState<{ messages: ReadonlyMap<string, AgentSessionUserMessage>; order: readonly string[] }>(
    () => ({ messages: new Map(), order: [] }))
  const originals = new Map(messages.map(message => [message.id, message]))
  // This is the open reading selection, not a second history window. New versions
  // and withdrawn relations apply after the reader releases the original body.
  for (const [id, message] of reading.messages) originals.set(id, message)
  // Moving a retained DOM node can empty a browser Range. Keep every open row
  // in its displayed order; opening a new row captures its current position too.
  const retained = new Set(reading.order)
  const order = [...reading.order.filter(id => originals.has(id)), ...[...originals.keys()].filter(id => !retained.has(id))]
  if (!order.length) return null
  const items = order.map(id => {
    const message = originals.get(id)!
    return <OriginalHistoryContribution key={message.id} message={message} compact={compact} primaryText={primaryText}
      renderSourceActions={renderSourceActions}
      open={reading.messages.has(message.id)} onOpenChange={open => setReading(current => {
        if (current.messages.has(message.id) === open) return current
        const next = new Map(current.messages)
        if (open) next.set(message.id, message)
        else next.delete(message.id)
        return { messages: next, order: next.size ? order : [] }
      })} {...actions} />
  })
  if (!compact) return <>{items}</>
  return <section className="input-history__originals" aria-label="来源记录">
    <header className="input-history__originals-heading"><span>来源记录</span><span>{order.length}</span></header>
    <div className="input-history__originals-list">{items}</div>
  </section>
}

function OriginalHistoryContribution({ message, open, onOpenChange, onRead, onFill, onCopy, compact = false, primaryText, renderSourceActions }: {
  message: AgentSessionUserMessage; onRead(message: AgentSessionUserMessage, sourceActions?: ReactNode): ReactNode
  open: boolean; onOpenChange(open: boolean): void
  onCopy(message: AgentSessionUserMessage): Promise<boolean>
  onFill?(message: AgentSessionUserMessage): Promise<string | void>
  compact?: boolean
  primaryText?: string | null | undefined
  renderSourceActions?: ((message: AgentSessionUserMessage) => ReactNode) | undefined
}) {
  const [action, setAction] = useState<{ kind: 'copy' | 'fill'; pending: boolean; ok?: boolean; message: string } | null>(null)
  const generation = useRef(0), timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => { ++generation.current; clearTimeout(timer.current); setAction(null); return () => { ++generation.current; clearTimeout(timer.current) } }, [open])
  async function perform(copy: boolean) {
    if (action?.pending) return
    const current = ++generation.current
    clearTimeout(timer.current)
    const kind = copy ? 'copy' : 'fill'
    setAction({ kind, pending: true, message: copy ? '读取完整正文…' : '准备正文…' })
    try {
      const result = copy ? await onCopy(message) : await onFill?.(message)
      if (generation.current === current) {
        const ok = copy ? result === true : true
        setAction({ kind, pending: false, ok, message: copy
          ? ok ? '已复制正文' : '复制未完成，原记录保留' : typeof result === 'string' ? result : '已填入草稿，尚未发送' })
        if (compact && ok) timer.current = setTimeout(() => { if (generation.current === current) setAction(null) }, 1600)
      }
    } catch (error) {
      if (generation.current === current) setAction({ kind, pending: false, ok: false, message: error instanceof Error ? error.message : String(error) })
    }
  }
  const sourceCaption = describeConversationInputSource(message.source).caption
  const sameBody = primaryText != null ? message.content === primaryText : undefined
  const recorded = message.recordedAt !== undefined && Number.isFinite(message.recordedAt) && Math.abs(message.recordedAt) <= 8.64e15
    ? new Date(message.recordedAt) : undefined
  if (compact) {
    const copyState = action?.kind === 'copy' && !action.pending ? action.ok ? 'done' : 'failed' : 'idle'
    const fillState = action?.kind === 'fill' && !action.pending ? action.ok ? 'done' : 'failed' : 'idle'
    const sourceActions = <span className="input-history__original-toolbar" data-inline="true">
      <button type="button" className="composer-tool" data-action-state={copyState} disabled={action?.pending}
        aria-label="复制正文" title="复制此来源的完整正文" onClick={() => void perform(true)}>
        {copyState === 'done' ? <DoneIcon size={13} aria-hidden="true" /> : copyState === 'failed' ? <WarningIcon size={13} aria-hidden="true" /> : <CopyIcon size={13} aria-hidden="true" />}
      </button>
      {onFill ? <button type="button" className="composer-tool" data-action-state={fillState} disabled={action?.pending}
        aria-label="填入草稿" title="插入到 Message Tool（在光标处插入此来源正文，保留已有草稿；不会发送）" onClick={() => void perform(false)}>
        {fillState === 'done' ? <DoneIcon size={13} aria-hidden="true" /> : fillState === 'failed' ? <WarningIcon size={13} aria-hidden="true" /> : <FillIcon size={13} aria-hidden="true" />}
      </button> : null}
      {renderSourceActions?.(message)}
    </span>
    return <details className="input-history__original" data-compact="true" open={open} onToggle={event => onOpenChange(event.currentTarget.open)}>
      <summary>
        <HistoryIcon size={13} className="input-history__original-icon" aria-hidden="true" />
        <span className="input-history__original-title">{sourceCaption}</span>
        {sameBody !== undefined ? <span className="input-history__original-badge" data-match={sameBody ? 'same' : 'different'}>{sameBody ? '正文一致' : '正文不同'}</span> : null}
        {recorded ? <time className="input-history__original-time" dateTime={recorded.toISOString()} title={recorded.toLocaleString()}>{recorded.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time> : null}
        <ChevronIcon size={12} className="input-history__original-chevron" aria-hidden="true" />
      </summary>
      {open ? <div className="input-history__original-body">
        {onRead(message, sourceActions)}
        {action ? <p className="input-history__original-status" role="status">{action.message}</p> : null}
      </div> : null}
    </details>
  }
  return <details className="input-history__original" open={open} onToggle={event => onOpenChange(event.currentTarget.open)}>
    <summary>{sourceCaption} · 原记录</summary>
    {open ? <>{onRead(message)}<div className="input-history__actions">
      <button type="button" disabled={action?.pending} onClick={() => void perform(true)}>复制正文</button>
      {onFill ? <button type="button" disabled={action?.pending} onClick={() => void perform(false)}>填入草稿</button> : null}
    </div>{action ? <p role="status">{action.message}</p> : null}</> : null}
  </details>
}
