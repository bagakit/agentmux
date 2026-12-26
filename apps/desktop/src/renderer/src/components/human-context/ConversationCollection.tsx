import { useState } from 'react'
import { hasPendingCollection } from '../../lib/context-source'
import type { Conversation } from './inboxPages'
import type { ContextRange, HumanSource } from '@agentmux/core'
import { Button } from '@agentmux/client-ui/components/Button'
import { CollectionRange, recentDates, SavedSpan } from '../settings/context/CollectionRange'
import { localDateTime, parseRange, RangeLabel, type RangeDraft } from '../settings/context/ContextRange'
import { humanConnectorName, sourceCapabilities } from '../settings/context/HumanConnectorCatalog'
import '../settings/context/context-settings.css'

export type DateDraft = { revision: string; dates: RangeDraft }
export type CollectionChoice = { keepText?: boolean; range?: ContextRange; restartWindow?: true; cancelRange?: ContextRange }

// A day is a local calendar day. Include the last saved instant even for a
// single message, and avoid asking for future hours when the last day is today.
function savedDates(span: NonNullable<HumanSource['savedSpan']>): RangeDraft {
  const start = new Date(span.earliestAt).setHours(0, 0, 0, 0)
  const end = new Date(span.latestAt).setHours(24, 0, 0, 0)
  return {
    from: localDateTime(Math.max(0, start)),
    to: localDateTime(Math.min(end, Math.max(span.latestAt + 1, Date.now())))
  }
}

/** Returning from another chat may restore dates, but never approval of a different source revision. */
export function ConversationCollection({ item, busy, collect, draft, onEdit, automaticDetails }: {
  item: Conversation; busy: boolean; collect(choice: CollectionChoice): void
  automaticDetails?: string | undefined
  draft: DateDraft | undefined; onEdit(next: DateDraft): void
}) {
  const { enabled, source, revision, retention, range, savedSpan } = item
  const [original, review] = useState(draft?.revision ?? revision)
  const [dates, edit] = useState(() => draft?.dates ?? recentDates(7))
  const requested = parseRange(dates)
  const { document, canBackfill } = sourceCapabilities(source.adapterId, item.capabilities)
  const keepText = retention === 'metadata' && !document
  const pending = hasPendingCollection(item)
  const changed = revision !== original
  function update(next: RangeDraft) {
    edit(next)
    onEdit({ revision, dates: next })
  }

  return <div className="hi-import context-settings" role="region" aria-label="Collection settings">
    <div className="hi-import-title">
      <h3>{!enabled ? 'Collection paused' : document ? 'Document updates' :
        pending ? 'Unfinished collection' : !canBackfill ? 'Collection settings' : keepText ? 'Save message text' : 'Collect by date'}</h3>
    </div>
    {automaticDetails && <p className="hi-checked">{automaticDetails}</p>}
    {document ? <p>Only the latest edit time and editor are available.</p> : <>
      <SavedSpan span={item.savedSpan} />
      {enabled && (pending || canBackfill) && keepText && <p className="hi-notice">This chat currently saves details only. Importing saves available message text on this Host for this and future checks. Existing Mote permissions still apply.</p>}
    </>}
    {changed ? <p role="alert">This source changed. Review the account and collection settings before continuing.
      <Button onClick={() => { review(revision); update(dates) }}>Keep dates for this version</Button>
    </p> : !enabled ? <p>Turn collection back on in Manage sources to read new messages.</p>
      : !document && <fieldset disabled={busy}>
        {pending ? <>
          <p>{range ? <>Pending dates · <RangeLabel range={range} /></> : 'A regular check is unfinished.'}</p>
          <div className="context-actions hi-actions">
            <Button variant="primary" onClick={() => collect({ keepText })}>
              {keepText ? 'Enable full messages and continue' : item.issue ? 'Retry this page' : 'Continue collection'}
            </Button>
          </div>
          {range && <div className="hi-stop">
            <p>Stop this backfill to choose different dates. Saved messages and regular collection progress stay in place.</p>
            <Button onClick={() => collect({ cancelRange: range })}>Stop this backfill</Button>
          </div>}
        </> : !canBackfill ? <p>This connector supports regular checks only. It can’t collect a new date range.</p> : <>
          <p>{item.issue
            ? 'Import these dates separately. This won’t retry the failed regular check or move its position.'
            : 'Collect all pages for these dates. You can pause after any page. Regular checks keep their place.'}</p>
          <CollectionRange value={dates} onChange={update}>
            {savedSpan && <Button onClick={() => update(savedDates(savedSpan))}
              title="Fill the local dates from the earliest to the latest saved record, including any gaps.">Use saved dates</Button>}
          </CollectionRange>
          <div className="context-actions hi-actions">
            <Button variant="primary" disabled={!requested}
              onClick={() => { if (requested) { update(dates); collect({ keepText, range: requested }) } }}>
              {keepText ? 'Enable full messages and import' : 'Collect date range'}
            </Button>
          </div>
        </>}
      </fieldset>}
    <details className="hi-source-keys">
      <summary>{humanConnectorName(source.adapterId)} · Account and {document ? 'document' : 'chat'} IDs</summary>
      <p>Account · <bdi>{source.accountId}</bdi></p>
      <p>{document ? 'Document' : 'Chat'} · <bdi>{source.channelId}</bdi></p>
    </details>
    {item.collectedAt !== null && item.collectedAt > (item.checkStatus?.lastSuccessAt ?? -1) &&
      <p className="hi-checked">Last successful check {new Date(item.collectedAt).toLocaleString()}</p>}
  </div>
}
