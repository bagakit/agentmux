import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { ConversationProcessGroup } from '@agentmux/core/conversation'
import type { ConversationGroupReader, ConversationGroupTargets, OpenConversationGroup } from '../lib/read-conversation-group.js'
import { projectConversationWindow, type ConversationRecord } from '../lib/conversation-records.js'
import { conversationPresentationKey, type ConversationOutlinePeer } from '../lib/conversation-record-sequence.js'
import { processMembers } from '../lib/conversation-process-members.js'
import type { ConversationProcessProps, ConversationProcessRenderer, ConversationRecordRenderer } from './ConversationRecordSequence.js'

type Page = { revision: string; count: number; nextOffset: number; byPosition: ReadonlyMap<number, ConversationRecord>; hasLatest: boolean; older: string | null }
type Request = { cursor: string; revision: string; count: number; offset: number; append: boolean }

/** A disclosed group reads one admitted page of step headers per request, using its own frozen child view. */
export function ConversationOutlineGroup({ group, active, visible, indexExpanded, revealIndex, openReader, peers, targets, renderAnchor, renderBoundary, renderProcess, renderRecord, isRecordVisible, locatedRecordId }: {
  group: ConversationProcessGroup; active: boolean; visible: boolean; openReader?: OpenConversationGroup | undefined
  indexExpanded?: boolean | undefined; revealIndex?: ((groupId: string) => void) | undefined
  renderAnchor(key: string): ReactNode; renderBoundary(): ReactNode
  peers?: readonly ConversationOutlinePeer[] | undefined; targets?: ConversationGroupTargets | undefined
  renderProcess: ConversationProcessRenderer; renderRecord: ConversationRecordRenderer
  isRecordVisible?: ConversationProcessProps['isRecordVisible']
  locatedRecordId?: string | undefined
}) {
  const [expanded, setExpanded] = useState(false)
  const [focused, setFocused] = useState(false)
  const [located, setLocated] = useState<string | null>(null)
  const [steps, setSteps] = useState<ReadonlyMap<string, boolean>>(new Map())
  const [page, setPage] = useState<Page | null>(null)
  const [request, setRequest] = useState<Request | null>(null)
  const [error, setError] = useState<string | null>(null)
  const reader = useRef<ConversationGroupReader | null>(null)
  useEffect(() => () => { reader.current?.close(); reader.current = null }, [openReader])
  useLayoutEffect(() => {
    if (!targets || !active) return
    targets.set(group.id, (revision, offset, record) => {
      if (revision !== group.revision || page && page.revision !== revision) return false
      revealIndex?.(group.id)
      setPage(previous => {
        const byPosition = new Map(previous?.byPosition)
        byPosition.set(group.count - 1 - offset, record)
        return { byPosition, revision, count: group.count, nextOffset: previous?.nextOffset ?? 0, hasLatest: previous?.hasLatest ?? false, older: previous?.older ?? null }
      })
      setLocated(conversationPresentationKey(record))
      setExpanded(true)
      setSteps(previous => new Map(previous).set(conversationPresentationKey(record), true))
      return true
    })
    return () => { targets.delete(group.id) }
  }, [targets, group.id, group.count, group.revision, page?.revision, active, visible, revealIndex])
  const cursor = request?.cursor ?? (!page ? group.read : null)
  const revision = request?.revision ?? group.revision
  const append = request?.append ?? false
  const count = request?.count ?? group.count, offset = request?.offset ?? 0
  const showGroup = visible && (indexExpanded !== false || expanded || focused) || located !== null
  useEffect(() => {
    if (!active || !showGroup || !expanded || !cursor || error) return
    if (!openReader) { setError('当前无法读取这个过程的原步骤。'); return }
    const controller = new AbortController()
    const retained = append ? reader.current : null
    const child = retained ?? openReader()
    let accepted = false
    void child.read(cursor, controller.signal).then(snapshot => {
      if (controller.signal.aborted) return
      const batch = projectConversationWindow(snapshot).records
      const position = snapshot.window.group
      if (!position || position.id !== group.id || position.revision !== revision || position.count !== count || position.offset !== offset || !batch.length || offset + batch.length > count) throw new Error('读取到的步骤与当前过程版本不匹配。')
      if (!retained) { reader.current?.close(); reader.current = child }
      accepted = true
      setPage(previous => {
        const byPosition = new Map(previous && previous.revision === revision ? previous.byPosition : [])
        const first = position.count - position.offset - batch.length
        batch.forEach((record, index) => byPosition.set(first + index, record))
        return { byPosition, revision, count, nextOffset: offset + batch.length, hasLatest: true, older: snapshot.window.navigation.older }
      })
      setRequest(null)
    }).catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason)) })
    return () => { controller.abort(); if (!retained && !accepted) child.close() }
  }, [active, showGroup, expanded, cursor, revision, count, offset, append, error, openReader, group.id])
  type Entry = ConversationProcessProps['entries'][number]
  const positioned: { order: number; entry: Entry }[] = [...(page?.byPosition ?? [])].map(([position, record]) => ({ order: 2 * position + 1, entry: { kind: 'record', record } }))
  for (const peer of peers ?? []) {
    const order = 2 * peer.after
    for (const key of peer.before) positioned.push({ order, entry: { kind: 'anchor', key, content: renderAnchor(key) } })
    if (peer.boundary) positioned.push({ order, entry: { kind: 'boundary', content: renderBoundary() } })
    positioned.push({ order, entry: { kind: 'record', record: peer.record } })
  }
  const entries = positioned.sort((left, right) => left.order - right.order).map(row => row.entry)
  const records = entries.flatMap(entry => entry.kind === 'record' ? [entry.record] : [])
  const disclosure = {
    expanded, onExpandedChange: (open: boolean) => { setExpanded(open); if (!open) setLocated(null) }, steps,
    onStepExpandedChange: (key: string, open: boolean) => setSteps(previous => new Map(previous).set(key, open))
  }
  const controls = expanded ? <>
    {cursor && !error ? <p role="status">正在读取步骤…</p> : null}
    {error ? <p role="status">{error} <button type="button" onClick={() => setError(null)}>重试读取步骤</button></p> : null}
    {!cursor && page && !page.hasLatest && page.revision === group.revision ? <button type="button" onClick={() => setRequest({ cursor: group.read, revision: group.revision, count: group.count, offset: 0, append: false })}>读取最新步骤</button> : null}
    {!cursor && page?.older ? <button type="button" onClick={() => setRequest({ cursor: page.older!, revision: page.revision, count: page.count, offset: page.nextOffset, append: true })}>读取更早步骤</button> : null}
    {page && page.revision !== group.revision && !cursor ? <button type="button" onClick={() => setRequest({ cursor: group.read, revision: group.revision, count: group.count, offset: 0, append: false })}>读取更新后的步骤</button> : null}
  </> : null
  const hidden = !showGroup && !peers?.some(peer => isRecordVisible?.(peer.record) !== false)
  return <div data-conversation-layout-key={JSON.stringify(['anchor', group.id])} data-conversation-process-key={group.id}
    data-conversation-process-group={group.id} data-conversation-process-members={JSON.stringify(processMembers(records))}
    data-conversation-process-index-member={indexExpanded === undefined ? undefined : ''} hidden={hidden} inert={hidden}
    onFocusCapture={() => setFocused(true)} onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false) }}>
    {renderProcess({ id: group.id, group, indexMember: indexExpanded !== undefined, hideGroupSummary: !showGroup, records, disclosure, controls, entries, locatedRecordId,
      ...(isRecordVisible ? { isRecordVisible } : {}),
      renderRecord: (record, wrap, choice) => renderRecord(record, wrap, choice ?? disclosure) })}
  </div>
}
