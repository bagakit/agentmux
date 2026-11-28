import { createContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { conversationPresentationKey } from '../lib/conversation-record-sequence.js'
import type { ConversationLocateRequest, ConversationRecordLocation } from '../lib/conversation-message-location.js'
import type { ConversationRecord } from '../lib/conversation-records.js'
import { COLLECTED_REPLY_TITLE } from '../lib/conversation-sources.js'
import { SemanticIcon } from '../theme/icons.js'

export const ConversationReplyObservationDisclosure = createContext<{
  position: number | undefined
  request: ConversationLocateRequest | undefined
  onOriginalToggle(open: boolean): void
} | undefined>(undefined)

type SnapshotGroup = { members: readonly string[]; head: string; expanded: boolean }
type SnapshotPosition = { group?: SnapshotGroup; position?: number; mounted: boolean }

function snapshotSource(record: ConversationRecord | undefined) {
  if (record?.role !== 'observation' || record.original.kind !== 'captured' ||
      record.original.item.status !== 'complete' || record.event?.diagnostics?.length || record.sources?.main.unread) return
  const { source, agentSessionId } = record.original.item
  return JSON.stringify([record.sourceHostId, agentSessionId, source])
}

/** Adjacent observations share a disclosure while each original stays in place. */
export function ConversationReplyObservationRows<T>({ entries, recordFor, renderEntry, isRecordVisible, location }: {
  entries: readonly T[]
  recordFor(entry: T): ConversationRecord | undefined
  renderEntry(entry: T): ReactNode
  isRecordVisible?: ((record: ConversationRecord) => boolean) | undefined
  location?: ConversationRecordLocation | undefined
}) {
  const id = useId()
  const previousPositions = useRef<ReadonlyMap<string, SnapshotPosition>>(new Map())
  const [openRecords, setOpenRecords] = useState<ReadonlySet<string>>(new Set())
  const snapshots = new Map<number, string>()
  const positions = new Map<string, SnapshotPosition>()
  let run: string[] = [], source: string | undefined
  function finishRun() {
    if (run.length === 1) positions.set(run[0]!, { mounted: true })
    if (run.length > 1) {
      const members = new Set(run)
      const head = run.map(key => previousPositions.current.get(key)?.group?.head)
        .find(key => key !== undefined && members.has(key)) ?? run[0]!
      const group = { members: run, head, expanded: run.some(key => openRecords.has(key)) }
      // Keep visited controls in place, but never mount a folded append just because its group was read.
      run.forEach((key, index) => positions.set(key, {
        group, position: index + 1, mounted: group.expanded || previousPositions.current.get(key)?.mounted === true
      }))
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
      if (next) run.push(key)
      else positions.set(key, { mounted: true })
    }
  })
  finishRun()
  useLayoutEffect(() => {
    previousPositions.current = positions
    if ([...openRecords].some(key => !positions.has(key))) {
      setOpenRecords(previous => new Set([...previous].filter(key => positions.has(key))))
    }
  }, [positions, openRecords])
  const locatedSnapshot = location && positions.has(location.recordId) ? location.recordId : undefined
  const request = locatedSnapshot ? location?.request : undefined
  useLayoutEffect(() => {
    if (locatedSnapshot) setOpenRecords(previous => previous.has(locatedSnapshot) ? previous : new Set([...previous, locatedSnapshot]))
  }, [locatedSnapshot, request])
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
    const position = positions.get(key)!, group = position.group
    const expanded = group?.expanded ?? true
    const onOriginalOpen = () => setOpen([key], true)
    const original = !position.mounted ? null : <div key={key} id={originalId(key)} hidden={!expanded} inert={!expanded}
      data-conversation-snapshot-original={group ? '' : undefined} onFocusCapture={onOriginalOpen}>
      <ConversationReplyObservationDisclosure.Provider value={{
        position: position.position,
        request: key === locatedSnapshot ? request ?? undefined : undefined,
        onOriginalToggle: open => { if (open || !group) setOpen([key], open) }
      }}>
        {renderEntry(entry)}
      </ConversationReplyObservationDisclosure.Provider>
    </div>
    if (!group || group.members[0] !== key) return original
    return [<div key={`${group.head}:reply-observations`} className="conversation-reply-observation">
      <div className="conversation-reply-observation__controls">
        <button type="button" className="conversation-reply-observation__toggle" data-conversation-reply-snapshot-summary=""
          data-conversation-reading-action="" aria-expanded={expanded} aria-controls={expanded ? group.members.map(originalId).join(' ') : undefined}
          onClick={() => setOpen(group.members, !expanded)}>
          <span className="conversation-reply-observation__node"><SemanticIcon name="navigation.disclosure" size={12} aria-hidden="true" /></span>
          <span>{COLLECTED_REPLY_TITLE}</span><span>{group.members.length} 条</span>
        </button>
      </div>
    </div>, original]
  })}</>
}
