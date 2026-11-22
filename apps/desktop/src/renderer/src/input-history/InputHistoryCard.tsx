import { useMemo, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { restoreComposerInput } from '@agentmux/client-ui/composer-semantic-reference'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { SaveConversationLandmark } from '../components/ConversationLandmarks'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { describeInputHistoryRecord, type InputHistoryRecord } from './input-history-feed'

const AttachmentIcon = semanticIconComponent('object.file')
const ExpandIcon = semanticIconComponent('navigation.disclosure')
const ContinueIcon = semanticIconComponent('navigation.forward')
const CopyIcon = semanticIconComponent('action.copy')
const ConfirmIcon = semanticIconComponent('action.confirm')
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })

export function InputHistoryCard({ record, sessionLabel, onContinue, active, previouslyRead }: {
  record: InputHistoryRecord
  sessionLabel?: string | undefined
  onContinue?: (() => void) | undefined
  active: boolean
  previouslyRead: boolean
}) {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [copyIssue, setCopyIssue] = useState<string | null>(null)
  const presentation = useMemo(() => describeInputHistoryRecord(record), [record])
  const time = record.at === undefined ? null : new Date(record.at)
  const entry = record.local?.entry
  const original = useMemo(() => open ? restoreComposerInput(record.originalText, record.images) : '', [open, record.originalText, record.images])
  async function copy() {
    setCopyIssue(null)
    setCopied(await copyTextToClipboard(original, error => setCopyIssue(presentError(error))))
  }
  return <article className="focus-input-history__card">
    <div className="focus-input-history__card-head">
      <span className="focus-input-history__status" data-status={record.status.filter}>{record.status.label}</span>
      {previouslyRead ? <span className="focus-input-history__prior">Previously read</span> : null}
      <span className="focus-input-history__source" title={record.route ? `${record.route.hostId} / ${record.route.agentSessionId}` : undefined}>
        {sessionLabel ? sessionLabel + ' · ' + record.source : record.source}
      </span>
      {time && Number.isFinite(time.getTime()) ? <time dateTime={time.toISOString()}>{clock.format(time)}</time> : null}
    </div>
    <details className="focus-input-history__disclosure" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary><span dir="auto">{open ? 'Original input' : presentation.excerpt}</span><ExpandIcon size={13} aria-hidden="true" /></summary>
      {open ? <div className="focus-input-history__original">
        {original ? <pre dir="auto">{original}</pre> : <p>No text in this original record.</p>}
        <Button type="button" onClick={() => void copy()} disabled={!original}>
          {copied ? <ConfirmIcon size={12} /> : <CopyIcon size={12} />}{copied ? 'Copied' : 'Copy original'}
        </Button>
        {copyIssue ? <p role="status">{copyIssue}</p> : null}
        <details className="focus-input-history__diagnostics"><summary>Source &amp; delivery details</summary>
          <dl className="session-record-details__facts">
            <div><dt>Source</dt><dd>{record.source}</dd></div>
            <div><dt>Session</dt><dd>{record.route ? `${record.route.hostId} / ${record.route.agentSessionId}` : 'Unknown'}</dd></div>
            {record.original ? <div><dt>Record</dt><dd>{record.original.source.recordId}</dd></div> : null}
            {entry ? <><div><dt>Operation</dt><dd>{entry.operationId}</dd></div>
              <div><dt>Storage</dt><dd>{entry.archived ? 'Archived' : 'Retained'}</dd></div></> : null}
            <div><dt>Delivery</dt><dd>{record.status.label}</dd></div>
            {record.observation ? <div><dt>Observation</dt><dd>{record.observation}</dd></div> : null}
            {entry?.error ? <div><dt>Issue</dt><dd>{entry.error}</dd></div> : null}
          </dl>
        </details>
      </div> : null}
    </details>
    {presentation.attachments.length || onContinue || record.original ? <div className="focus-input-history__card-foot">
      <div className="focus-input-history__attachments">
        {presentation.attachments.slice(0, 2).map(name => <span key={name} title={name}><AttachmentIcon size={12} aria-hidden="true" />{name}</span>)}
        {presentation.attachments.length > 2 ? <span>+{presentation.attachments.length - 2}</span> : null}
      </div>
      {onContinue ? <Button className="focus-input-history__continue" type="button" onClick={onContinue}>Continue writing <ContinueIcon size={13} /></Button> : null}
      {record.original ? <div className="focus-input-history__recall">
        <SaveConversationLandmark reference={record.original} routeHostId={record.route?.hostId} active={active} />
      </div> : null}
    </div> : null}
  </article>
}
