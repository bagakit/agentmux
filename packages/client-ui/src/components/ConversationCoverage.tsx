import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { conversationRecordId, isCapturedProcessDetailGap, type ConversationItemRef, type ConversationSourceRef, type ConversationTimeline, type ConversationWindowSnapshot } from '@agentmux/core/conversation'
import type { ConversationRecord } from '../lib/conversation-records.js'
import type { ConversationProcessDetailReader } from '../lib/read-conversation-process-detail.js'
import { Button } from './Button.js'
import { ConversationDetailPopover } from './ConversationDetailPopover.js'
import { ConversationBodyWorkContext } from './ConversationProgressiveBody.js'

type Locate = (reference: ConversationItemRef) => Promise<{ kind: 'located' } | { kind: 'cancelled' } | { kind: 'unavailable'; message: string }>
type OriginalReader = { read: ConversationProcessDetailReader; render(snapshot: ConversationWindowSnapshot): ReactNode }
export type ConversationCoverageNotice = { message: string; action: { label: string; disabled: boolean; run(): void } }

function sourceLabel(source: ConversationSourceRef): string {
  switch (source.kind) {
    case 'native': return `${source.providerId} · ${source.nativeSessionId}`
    case 'native-unavailable': return `${source.providerId} · Native source unconfirmed`
    case 'captured': return 'Captured history'
  }
}

/** Original Core coverage, once per reading scope; per-record previews show only exact record gaps. */
export function ConversationCoverage({ coverage, record, summary, notice, onLocate, original, children }: {
  coverage: ConversationTimeline['coverage']; record?: ConversationRecord; summary?: string | undefined; onLocate?: Locate;
  original?: OriginalReader | undefined; notice?: ConversationCoverageNotice | undefined; children?: ReactNode
}) {
  const [feedback, setFeedback] = useState<string | null>(null)
  const keys = record ? new Set([record.event?.anchorId, ...(record.records?.map(source => source.id) ?? [])]) : null
  const rows = coverage.map(row => ({ ...row, gaps: keys ? row.gaps.filter(gap => gap.record && keys.has(conversationRecordId(gap.record))) : row.gaps }))
    .filter(row => keys ? row.gaps.length : row.gaps.length || row.origin !== 'beginning' || row.earlier !== 'complete' || row.current !== 'complete-through-cut')
  if (!rows.length && !notice && !children) return null
  return <details className="conversation-metrics__notice conversation-coverage" data-conversation-coverage>
    <summary>{summary ?? (record ? 'Original record reading details' : 'Current reading window · source coverage')}</summary>
    {rows.map((row, index) => <div key={index} data-coverage-source={JSON.stringify(row.source)}>
      {!record ? <p>{sourceLabel(row.source)} · Origin: {row.origin} · Earlier: {row.earlier} · Current: {row.current}</p> : null}
      {row.gaps.map((gap, n) => {
        const detail = isCapturedProcessDetailGap(gap) ? gap : undefined
        return <div key={detail ? JSON.stringify([detail.record, detail.continuation]) : n} data-conversation-gap={gap.code}>
          {detail && original
            ? <ProcessGapOriginal reader={original} record={detail.record} continuation={detail.continuation} />
            : <p><code>{gap.code}</code> · {gap.message}</p>}
          {gap.record && (!detail || !original) ? <><code data-conversation-gap-reference>{JSON.stringify(gap.record)}</code>{onLocate && !detail ? <button type="button" onClick={() => {
            void onLocate(gap.record!).then(result => setFeedback(result.kind === 'located' ? 'Original record located.' : result.kind === 'unavailable' ? result.message : null))
          }}>Locate original record</button> : null}</> : null}
        </div>
      })}
    </div>)}
    {notice ? <div>
      <p>{notice.message}</p>
      <button type="button" className="small-button" disabled={notice.action.disabled}
        onMouseDown={event => event.preventDefault()} onClick={notice.action.run}>{notice.action.label}</button>
    </div> : null}
    {children}
    {feedback ? <p role="status">{feedback}</p> : null}
  </details>
}

function ProcessGapOriginal({ reader, record, continuation }: { reader: OriginalReader; record: ConversationItemRef; continuation: string }) {
  const id = useId()
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null)
  const [result, setResult] = useState<{ snapshot: ConversationWindowSnapshot } | { error: string } | null>(null)
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  function close() {
    request.current?.abort()
    request.current = null
    setAnchor(null)
    setResult(null)
  }
  function read() {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setResult(null)
    void reader.read({ record, continuation }, controller.signal).then(snapshot => {
      if (!controller.signal.aborted) setResult({ snapshot })
    }, error => {
      if (!controller.signal.aborted) setResult({ error: error instanceof Error ? error.message : String(error) })
    })
  }
  return <>
    <code data-conversation-gap-reference>{record.source.recordId}</code>{' '}
    <Button aria-haspopup="dialog" aria-controls={anchor ? id : undefined} aria-expanded={Boolean(anchor)} aria-label={`查看原文 · ${record.source.recordId}`}
      onClick={event => { if (anchor) close(); else { setAnchor(event.currentTarget); read() } }}>
      查看原文
    </Button>
    {anchor ? <ConversationDetailPopover anchor={anchor} id={id} title="原文" onClose={close}>
      {result ? 'snapshot' in result ? <ConversationBodyWorkContext.Provider value={null}>{reader.render(result.snapshot)}</ConversationBodyWorkContext.Provider> : <>
        <p role="status">{result.error}</p><Button onClick={read}>重试读取</Button>
      </> : <p role="status">正在读取原文…</p>}
    </ConversationDetailPopover> : null}
  </>
}
