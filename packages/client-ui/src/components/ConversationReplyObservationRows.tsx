import { createContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { conversationPresentationKey } from '../lib/conversation-record-sequence.js'
import type { ConversationRecord } from '../lib/conversation-records.js'
import { COLLECTED_REPLY_TITLE } from '../lib/conversation-sources.js'
import { SemanticIcon } from '../theme/icons.js'

export const ConversationReplyObservationDisclosure = createContext<{
  position: number | undefined
  onOriginalToggle(open: boolean): void
} | undefined>(undefined)

type SnapshotGroup = { members: readonly string[]; head: string; expanded: boolean }
type SnapshotPosition = { group: SnapshotGroup; position: number }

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
  const previousGroups = useRef<ReadonlyMap<string, SnapshotPosition>>(new Map())
  const [openRecords, setOpenRecords] = useState<ReadonlySet<string>>(new Set())
  const snapshots = new Map<number, string>()
  const current = new Set<string>()
  const groups = new Map<string, SnapshotPosition>()
  let run: string[] = [], source: string | undefined
  function finishRun() {
    if (run.length > 1) {
      const members = new Set(run)
      const head = run.map(key => previousGroups.current.get(key)?.group.head)
        .find(key => key !== undefined && members.has(key)) ?? run[0]!
      const group = { members: run, head, expanded: run.some(key => openRecords.has(key)) }
      run.forEach((key, index) => groups.set(key, { group, position: index + 1 }))
    }
    run = []
  }
  entries.forEach((entry, index) => {
    const record = recordFor(entry), candidateSource = snapshotSource(record)
    const next = record && candidateSource && isRecordVisible?.(record) !== false ? candidateSource : undefined
    if (source !== next) { finishRun(); source = next }
    if (record && candidateSource) {
      const key = conversationPresentationKey(record)
      snapshots.set(index, key)
      current.add(key)
      if (next) run.push(key)
    }
  })
  finishRun()
  useLayoutEffect(() => {
    previousGroups.current = groups
    if ([...openRecords].some(key => !current.has(key))) {
      setOpenRecords(previous => new Set([...previous].filter(key => current.has(key))))
    }
  }, [groups, current, openRecords])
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
    const key = snapshots.get(index)
    if (key === undefined) return renderEntry(entry)
    const position = groups.get(key), group = position?.group
    const expanded = group?.expanded ?? true
    const onOriginalOpen = () => setOpen([key], true)
    const original = <div key={key} id={originalId(key)} hidden={!expanded} inert={!expanded}
      data-conversation-snapshot-original={group ? '' : undefined} onFocusCapture={onOriginalOpen}>
      <ConversationReplyObservationDisclosure.Provider value={{
        position: position?.position,
        onOriginalToggle: open => { if (open || !group) setOpen([key], open) }
      }}>
        {renderEntry(entry)}
      </ConversationReplyObservationDisclosure.Provider>
    </div>
    if (!group || group.members[0] !== key) return original
    return [<div key={`${group.head}:reply-observations`} className="conversation-reply-observation">
      <div className="conversation-reply-observation__controls">
        <button type="button" className="conversation-reply-observation__toggle" data-conversation-reply-snapshot-summary=""
          data-conversation-reading-action="" aria-expanded={expanded} aria-controls={group.members.map(originalId).join(' ')}
          onClick={() => setOpen(group.members, !expanded)}>
          <span className="conversation-reply-observation__node"><SemanticIcon name="navigation.disclosure" size={12} aria-hidden="true" /></span>
          <span>{COLLECTED_REPLY_TITLE}</span><span>{group.members.length} 条</span>
        </button>
      </div>
    </div>, original]
  })}</>
}
