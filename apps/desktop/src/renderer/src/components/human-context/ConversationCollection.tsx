import { useState } from 'react'
import type { ContextRange, HumanSource } from '@agentmux/core'
import { Button } from '@agentmux/client-ui/components/Button'
import { CollectionRange, recentDates, SavedSpan } from '../settings/context/CollectionRange'
import { parseRange, RangeLabel } from '../settings/context/ContextRange'
import { humanConnectorName, larkDocument } from '../settings/context/HumanConnectorCatalog'
import '../settings/context/context-settings.css'

export type CollectionChoice = { keepText?: boolean; range?: ContextRange }

/** A date request never displaces an unfinished page. Changing retention requires its own explicit action. */
export function ConversationCollection({ item, busy, collect, back }: {
  item: HumanSource; busy: boolean; collect(choice: CollectionChoice): void; back(): void
}) {
  const { enabled, source, revision, retention, coverage, range } = item
  const [original] = useState(revision)
  const [dates, edit] = useState(() => recentDates(7))
  const requested = parseRange(dates)
  const document = source.adapterId === larkDocument.id
  const keepText = retention === 'metadata' && !document
  const pending = coverage === 'partial'
  const changed = revision !== original
  return <div className="hi-import context-settings" role="region" aria-label="Collection settings">
    <h3>{!enabled ? 'Collection paused' : document ? 'Document updates' :
      keepText ? 'Save message text' : 'Collect by date'}</h3>
    <p>{humanConnectorName(source.adapterId)} · <bdi>{source.accountId}</bdi> · <bdi>{source.channelId}</bdi></p>
    {item.collectedAt !== null && <p>Last successful check {new Date(item.collectedAt).toLocaleString()}</p>}
    {document ? <p>Only the latest edit time and editor are available.</p> : <>
      <SavedSpan span={item.savedSpan} />
      {enabled && keepText && <p>Only message details were kept. Enabling full messages saves available text on this Host for this and future checks, including background checks. Existing Mote permissions still apply.</p>}
    </>}
    {changed ? <p role="alert">This source changed. Reopen these settings to review the current version.</p>
      : !enabled ? <p>Turn collection back on in Manage sources to read new messages.</p>
      : !document && <fieldset disabled={busy}>
        {pending ? <p>{range ? <>Pending dates · <RangeLabel range={range} /></> : 'A regular check is unfinished.'} Finish this check before choosing other dates.</p> :
        <>
          <p>Read one page from the platform. Choose Collect next page for more. Regular checks keep their place.</p>
          <CollectionRange value={dates} onChange={edit} />
        </>}
        {(!pending || keepText) && <div className="context-actions">
          <Button variant="primary" disabled={!pending && !requested}
            onClick={() => collect({ keepText, ...(!pending && requested && { range: requested }) })}>
            {keepText ? pending ? 'Enable full messages and continue' : 'Enable full messages and import' : 'Collect date range'}
          </Button>
        </div>}
      </fieldset>}
    <Button onClick={back}>Back to chat</Button>
  </div>
}
