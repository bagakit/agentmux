import { inlineTextDiff } from '@agentmux/client-ui/conversation-tool-diff'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import type { ContextSource, UserContextResultMap } from '@agentmux/core'
import { useMemo, useState } from 'react'
import { sourceKey } from '../../lib/context-source'
import { useContextRead } from '../settings/context/useContextRead'

type Version = UserContextResultMap['context.versions']['versions'][number]

function EditComparison({ older, newer, latest }: { older: Version; newer: Version; latest: boolean }) {
  const partial = older.truncated || newer.truncated
  const unchanged = !partial && older.text === newer.text
  const parts = useMemo(() => partial || unchanged ? undefined : inlineTextDiff(older.text, newer.text),
    [older.text, newer.text, partial, unchanged])
  function version(row: Version, before: boolean) {
    const date = new Date(row.updatedAt ?? row.at)
    return <div className="hi-edit-version">
      <div>
        <strong>{before ? 'Before' : latest ? 'Current' : 'After'}</strong>
        <time dateTime={Number.isFinite(date.getTime()) ? date.toISOString() : undefined}>{date.toLocaleString()}</time>
        {row.truncated && <span>{row.text ? 'Partial text' : 'Text unavailable'}</span>}
      </div>
      {row.text && <div dir="auto">{parts ? parts.map((part, index) => {
        if (part.kind === 'removed') return before && <del key={index}>{part.text}</del>
        if (part.kind === 'added') return !before && <ins key={index}>{part.text}</ins>
        return part.text
      }) : row.text}</div>}
    </div>
  }
  return <>
    {unchanged && <div role="status">No text changes.</div>}
    {!partial && !unchanged && !parts && <div role="status">Long edit. Showing both versions without highlights.</div>}
    {version(older, true)}
    {version(newer, false)}
  </>
}

export function MessageEdits({ id, source, sequence, close }: {
  id: string; source: ContextSource; sequence: number; close(): void
}) {
  // Overlap by one record for adjacent comparisons. Only keep cursors when stepping back.
  const [positions, move] = useState<number[]>([])
  const before = positions.at(-1)
  const { page, error, reload } = useContextRead(true, 'context.versions', {
    source, sequence, limit: 2, ...(before !== undefined && { before })
  })
  const [newer, older] = page?.versions ?? []
  const mismatch = page && (sourceKey(page.source) !== sourceKey(source) || page.sequence !== sequence ||
    newer && (before === undefined ? newer.sequence !== sequence : newer.sequence >= before) ||
    older && newer && older.sequence >= newer.sequence)
  const earlier = page && !mismatch && older && newer && page.next !== null ? newer.sequence : undefined
  return <section className="hi-edits" role="region" aria-label="Edit history" id={id}
    onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); close() } }}>
    <div className="hi-edit-bar">
      <strong>Edit history</strong>
      {(positions.length > 0 || earlier !== undefined) && <>
        <button type="button" title="Older edit" aria-label="Older edit" aria-disabled={earlier === undefined}
          onClick={() => { if (earlier !== undefined) move([...positions, earlier]) }}>
          <SemanticIcon name="navigation.back" size={14} />
        </button>
        <button type="button" title="Newer edit" aria-label="Newer edit" aria-disabled={!positions.length}
          onClick={() => { if (positions.length) move(positions.slice(0, -1)) }}>
          <SemanticIcon name="navigation.forward" size={14} />
        </button>
      </>}
      <button type="button" title="Close edit history" aria-label="Close edit history" onClick={close}>
        <SemanticIcon name="action.close" size={14} />
      </button>
    </div>
    <div key={before ?? 'latest'} className="hi-edit-content" aria-live="polite">
      {error || mismatch ? <div role="alert">{error || 'Could not verify the message.'} <button type="button" className="hi-link" onClick={reload}>Retry</button></div>
        : !page ? <div role="status">Reading edit history…</div>
        : !older || !newer ? <div role="status">No earlier text was saved on this device.</div>
        : <EditComparison older={older} newer={newer} latest={!positions.length} />}
    </div>
  </section>
}
