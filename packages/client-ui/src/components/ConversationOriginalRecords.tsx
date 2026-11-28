import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { ConversationRecord } from '../lib/conversation-records.js'
import { conversationMessageSourceKey } from '../lib/conversation-message-location.js'
import { ConversationToolPayload } from './ConversationToolPayload.js'
import { ConversationRetainedDetails } from './ConversationRetainedDetails.js'
import { SemanticIcon } from '../theme/icons.js'

/** Original contributors stay at their own source identity even after an event coalesces. */
export function ConversationOriginalRecords({ records, sessionId, locatedMessageKey, renderRecord, expandedRecords, onOpenChange }: {
  records: readonly ConversationRecord[]; sessionId: string; locatedMessageKey?: string | null; renderRecord(record: ConversationRecord): ReactNode
  expandedRecords?: ReadonlySet<string>
  onOpenChange?(id: string, open: boolean): void
}) {
  return <>{records.map(record => <Original key={record.id} record={record} expanded={expandedRecords?.has(record.records?.[0]?.id ?? record.id) ?? false} sessionId={sessionId} locatedMessageKey={locatedMessageKey} renderRecord={renderRecord}
    {...(onOpenChange ? { onOpenChange: (open: boolean) => onOpenChange(record.records?.[0]?.id ?? record.id, open) } : {})} />)}</>
}
function Original({ record, sessionId, locatedMessageKey, renderRecord, expanded, onOpenChange }: { record: ConversationRecord; sessionId: string; locatedMessageKey: string | null | undefined; expanded: boolean; renderRecord(record: ConversationRecord): ReactNode; onOpenChange?(open: boolean): void }) {
  const key = conversationMessageSourceKey(sessionId, record.source)
  const contentDiffers = record.original.kind === 'native' && record.original.item.conversation?.inputContentDifference
  const [open, setOpen] = useState(expanded), [presented, setPresented] = useState(expanded)
  useEffect(() => { if (expanded || key && key === locatedMessageKey) { setOpen(true); setPresented(true); if (key === locatedMessageKey) onOpenChange?.(true) } }, [key, locatedMessageKey, expanded])
  return <details className="conversation-original-record" data-content-difference={contentDiffers ? true : undefined}
    data-message-source-key={key} data-original-contribution={record.id} tabIndex={-1}
    open={open} onToggle={event => { const next = event.currentTarget.open; if (next === open) return; setOpen(next); if (next) setPresented(true); onOpenChange?.(next) }}>
    <summary>{contentDiffers ? '原生记录与发送内容有差异' : <>Original {record.original.kind} record · {record.rawId}</>}</summary>
    {open || presented ? <ConversationOriginalRecordContent record={record} renderRecord={renderRecord} /> : null}
  </details>
}

/** Used only inside an opened original disclosure; full reading and raw facts keep one owner. */
export function ConversationOriginalRecordContent({ record, renderRecord }: { record: ConversationRecord; renderRecord(record: ConversationRecord): ReactNode }) {
  return <>{renderRecord(record)}<ConversationOriginalJsonDisclosure item={record.original.item} /></>
}

export function ConversationOriginalJsonDisclosure({ item }: { item: ConversationRecord['original']['item'] }) {
  return <ConversationRetainedDetails className="conversation-original-json" summary={<>
    <SemanticIcon name="navigation.disclosure" size={12} aria-hidden="true" />原始记录 JSON</>}>
    {() => <OriginalRecordJson item={item} />}
  </ConversationRetainedDetails>
}

function OriginalRecordJson({ item }: { item: ConversationRecord['original']['item'] }) {
  const text = useMemo(() => JSON.stringify(item, null, 2), [item])
  return <ConversationToolPayload text={text} identity={item} sourceIdentity={item} copyLabel="Copy original record" />
}
