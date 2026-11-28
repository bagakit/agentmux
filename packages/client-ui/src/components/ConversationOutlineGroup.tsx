import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { conversationRecordId, type ConversationProcessGroup } from '@agentmux/core/conversation'
import type { ConversationGroupReader, ConversationGroupTargets, OpenConversationGroup, RegisterConversationGroup } from '../lib/read-conversation-group.js'
import { projectConversationWindow, type ConversationRecord } from '../lib/conversation-records.js'
import { conversationPresentationKey, type ConversationOutlinePeer } from '../lib/conversation-record-sequence.js'
import { processMembers } from '../lib/conversation-process-members.js'
import type { ConversationProcessProps, ConversationProcessRenderer, ConversationRecordRenderer } from './ConversationRecordSequence.js'

type Page = { revision: string; count: number; nextOffset: number; byPosition: ReadonlyMap<number, ConversationRecord>; hasLatest: boolean; older: string | null }
type Request = { cursor: string; revision: string; count: number; offset: number; append: boolean }

/** A disclosed group reads one admitted page of step headers per request, using its own frozen child view. */
export function ConversationOutlineGroup({ group, active, visible, indexExpanded, revealIndex, openReader, peers, targets, registerGroup, renderAnchor, renderBoundary, renderProcess, renderRecord, isRecordVisible, location }: {
  group: ConversationProcessGroup; active: boolean; visible: boolean; openReader?: OpenConversationGroup | undefined
  indexExpanded?: boolean | undefined; revealIndex?: ((groupId: string) => void) | undefined
  renderAnchor(key: string): ReactNode; renderBoundary(): ReactNode
  peers?: readonly ConversationOutlinePeer[] | undefined; targets?: ConversationGroupTargets | undefined
  registerGroup?: RegisterConversationGroup | undefined
  renderProcess: ConversationProcessRenderer; renderRecord: ConversationRecordRenderer
  isRecordVisible?: ConversationProcessProps['isRecordVisible']
  location?: ConversationProcessProps['location']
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
  const reveal = useCallback((record: ConversationRecord) => {
    const key = conversationPresentationKey(record)
    revealIndex?.(group.id)
    setLocated(key)
    setExpanded(true)
    setSteps(previous => previous.get(key) ? previous : new Map(previous).set(key, true))
  }, [group.id, revealIndex])
  useLayoutEffect(() => {
    if (!targets || !active) return
    targets.set(group.id, (revision, offset, record) => {
      if (revision !== group.revision || page && page.revision !== revision) return false
      setPage(previous => {
        const byPosition = new Map(previous?.byPosition)
        byPosition.set(group.count - 1 - offset, record)
        return { byPosition, revision, count: group.count, nextOffset: previous?.nextOffset ?? 0, hasLatest: previous?.hasLatest ?? false, older: previous?.older ?? null }
      })
      reveal(record)
      return true
    })
    return () => { targets.delete(group.id) }
  }, [targets, group.id, group.count, group.revision, page?.revision, active, reveal])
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
  const members = useMemo(() => {
    const ordered: { order: number; record: ConversationRecord; position?: number; peer?: ConversationOutlinePeer }[] =
      [...(page?.byPosition ?? [])].map(([position, record]) => ({ order: 2 * position + 1, position, record }))
    for (const peer of peers ?? []) ordered.push({ order: 2 * peer.after, record: peer.record, peer })
    return ordered.sort((left, right) => left.order - right.order)
  }, [page?.byPosition, peers])
  useLayoutEffect(() => {
    if (!registerGroup || !active || !page?.byPosition.size || page.revision !== group.revision || page.count !== group.count) return
    return registerGroup({ id: group.id, revision: page.revision, count: page.count, byPosition: page.byPosition, members, reveal(position, reference) {
      const record = page.byPosition.get(position)
      if (!record?.deferred?.records.some(member => member.id === conversationRecordId(reference))) return false
      reveal(record)
      return true
    } })
  }, [registerGroup, active, page, group.id, group.revision, group.count, members, reveal])
  type Entry = ConversationProcessProps['entries'][number]
  const entries = members.flatMap<Entry>(({ record, peer }) => [
    ...(peer?.before.map(key => ({ kind: 'anchor' as const, key, content: renderAnchor(key) })) ?? []),
    ...(peer?.boundary ? [{ kind: 'boundary' as const, content: renderBoundary() }] : []),
    { kind: 'record', record }
  ])
  const records = members.map(member => member.record)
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
    {renderProcess({ id: group.id, group, indexMember: indexExpanded !== undefined, hideGroupSummary: !showGroup, records, disclosure, controls, entries, location: located ? { recordId: located } : location,
      ...(isRecordVisible ? { isRecordVisible } : {}),
      renderRecord: (record, wrap, choice) => renderRecord(record, wrap, choice ?? disclosure) })}
  </div>
}
