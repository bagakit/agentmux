import { createContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { conversationPresentationKey } from '../lib/conversation-record-sequence.js'
import type { ConversationRecord } from '../lib/conversation-records.js'
import { COLLECTED_REPLY_TITLE } from '../lib/conversation-sources.js'
import { SemanticIcon } from '../theme/icons.js'

export const ConversationReplyObservationPosition = createContext<number | undefined>(undefined)

function snapshotSource(record: ConversationRecord | undefined) {
  if (record?.role !== 'observation' || record.original.kind !== 'captured' ||
      record.original.item.status !== 'complete' || record.event?.diagnostics?.length || record.sources?.main.unread) return
  const { source, agentSessionId } = record.original.item
  return JSON.stringify([record.sourceHostId, agentSessionId, source])
}

/** Adjacent observations share a disclosure while each original stays in place. */
export function ConversationReplyObservationRows<T>({ entries, recordFor, renderEntry, isRecordVisible, locatedRecordId }: {
  entries: readonly T[]
  recordFor(entry: T): ConversationRecord | undefined
  renderEntry(entry: T): ReactNode
  isRecordVisible?: ((record: ConversationRecord) => boolean) | undefined
  locatedRecordId?: string | undefined
}) {
  const id = useId()
  const rememberedHeads = useRef<ReadonlyMap<string, string>>(new Map())
  const [openRecords, setOpenRecords] = useState<ReadonlySet<string>>(new Set())
  const snapshots = entries.map(entry => {
    const record = recordFor(entry), source = snapshotSource(record)
    return record && source ? { key: conversationPresentationKey(record), source, visible: isRecordVisible?.(record) !== false } : undefined
  })
  const current = new Set(snapshots.flatMap(snapshot => snapshot ? [snapshot.key] : []))
  const groups = new Map<string, { members: readonly string[]; position: number }>()
  const heads = new Map<string, string>()
  let run: string[] = [], source: string | undefined
  function finishRun() {
    if (run.length > 1) {
      const members = new Set(run)
      const head = run.map(key => rememberedHeads.current.get(key)).find(key => key !== undefined && members.has(key)) ?? run[0]!
      run.forEach((key, index) => { groups.set(key, { members: run, position: index + 1 }); heads.set(key, head) })
    }
    run = []
  }
  for (const snapshot of snapshots) {
    const next = snapshot?.visible ? snapshot.source : undefined
    if (source !== next) { finishRun(); source = next }
    if (snapshot?.visible) run.push(snapshot.key)
  }
  finishRun()
  useLayoutEffect(() => {
    rememberedHeads.current = heads
    if ([...openRecords].some(key => !current.has(key))) {
      setOpenRecords(previous => new Set([...previous].filter(key => current.has(key))))
    }
  }, [heads, current, openRecords])
  const locatedSnapshot = locatedRecordId && current.has(locatedRecordId) ? locatedRecordId : undefined
  useLayoutEffect(() => {
    if (locatedSnapshot) setOpenRecords(previous => previous.has(locatedSnapshot) ? previous : new Set([...previous, locatedSnapshot]))
  }, [locatedSnapshot])
  const setOpen = (keys: readonly string[], open: boolean) => setOpenRecords(previous => {
    if (keys.every(key => previous.has(key) === open)) return previous
    const next = new Set(previous)
    for (const key of keys) {
      if (open) next.add(key)
      else next.delete(key)
    }
    return next
  })
  const originalId = (key: string) => `${id}-${encodeURIComponent(key)}`
  return <>{entries.flatMap((entry, index) => {
    const snapshot = snapshots[index]
    if (!snapshot) return renderEntry(entry)
    const { key } = snapshot, group = groups.get(key), members = group?.members
    const expanded = members?.some(member => openRecords.has(member)) ?? true
    const original = <div key={key} id={originalId(key)} hidden={!expanded} inert={!expanded}
      data-conversation-snapshot-original={group ? '' : undefined} onFocusCapture={() => setOpen([key], true)}>
      <ConversationReplyObservationPosition.Provider value={group?.position}>{renderEntry(entry)}</ConversationReplyObservationPosition.Provider>
    </div>
    if (!members || members[0] !== key) return original
    return [<div key={`${heads.get(key)}:reply-observations`} className="conversation-reply-observation">
      <div className="conversation-reply-observation__controls">
        <button type="button" className="conversation-reply-observation__toggle" data-conversation-reply-snapshot-summary=""
          data-conversation-reading-action="" aria-expanded={expanded} aria-controls={members.map(originalId).join(' ')}
          onClick={() => setOpen(members, !expanded)}>
          <span className="conversation-reply-observation__node"><SemanticIcon name="navigation.disclosure" size={12} aria-hidden="true" /></span>
          <span>{COLLECTED_REPLY_TITLE}</span><span>{members.length} 条</span>
        </button>
      </div>
    </div>, original]
  })}</>
}
