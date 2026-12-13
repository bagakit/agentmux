import { useMemo, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { restoreComposerInput } from '@agentmux/client-ui/composer-semantic-reference'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { SaveConversationLandmark } from '../components/ConversationLandmarks'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import type { inputHistoryContext } from './input-history-context'
import { useInputHistoryText } from './use-input-history-text'
import { blockableInputPhrase, describeInputHistoryRecord, type InputHistoryRecord } from './input-history-feed'

const AttachmentIcon = semanticIconComponent('object.file')
const ExpandIcon = semanticIconComponent('navigation.disclosure')
const ContinueIcon = semanticIconComponent('navigation.forward')
const CopyIcon = semanticIconComponent('action.copy')
const ConfirmIcon = semanticIconComponent('action.confirm')
const FolderIcon = semanticIconComponent('object.folder')
const AgentIcon = semanticIconComponent('object.agent')
const MoteIcon = semanticIconComponent('object.mote')
const BlockIcon = semanticIconComponent('action.dismiss')
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' })
const exactTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'long' })

export function InputHistoryCard({ record, context, onContinue, onBlock, active, previouslyRead, onTextRead }: {
  record: InputHistoryRecord
  context: ReturnType<typeof inputHistoryContext>
  onBlock(phrase: string): void
  onContinue?: (() => void) | undefined
  active: boolean
  previouslyRead: boolean
  onTextRead?: (original: InputHistoryRecord, text: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [copyIssue, setCopyIssue] = useState<string | null>(null)
  const body = useInputHistoryText(record, open && active, onTextRead)
  const presentation = useMemo(() => describeInputHistoryRecord(record), [record])
  const phrase = blockableInputPhrase(record, presentation)
  const time = record.at !== undefined && Number.isFinite(record.at) ? new Date(record.at) : null
  const route = record.route ? `${record.route.hostId} / ${record.route.agentSessionId}` : undefined
  const entry = record.local?.entry
  const original = useMemo(() => {
    if (!open) return ''
    if (body.deferred) return body.completed?.originalText ?? ''
    if (record.message?.source.kind === 'native') return record.originalText
    return restoreComposerInput(record.originalText, record.images)
  }, [open, body.deferred, body.completed, record.message, record.originalText, record.images])
  async function copy() {
    setCopyIssue(null)
    setCopied(await copyTextToClipboard(original, error => setCopyIssue(presentError(error))))
  }
  return <article className="focus-input-history__card">
    <header className="focus-input-history__card-head">
      <div className="focus-input-history__identity">
        {record.local?.kind === 'project' ? <>
          <span className="focus-input-history__agent-icon"><FolderIcon size={17} aria-hidden="true" /></span>
          <div className="focus-input-history__agent"><strong>Project draft</strong></div>
        </> : <>
          <span className="focus-input-history__agent-icon"><AgentIcon size={17} aria-hidden="true" /></span>
          <div>
            <div className="focus-input-history__agent" title={route}>
              <span>To Agent</span><strong dir="auto">{record.route ? context.agentName : 'Unknown'}</strong>
              {context.providerName ? <span>{context.providerName}</span> : null}
            </div>
            <span className="focus-input-history__mote" title={context.moteId}>
              <MoteIcon size={13} aria-hidden="true" /><span>From Mote</span><span dir="auto">{context.moteId ? context.moteName : 'Unknown'}</span>
            </span>
          </div>
        </>}
      </div>
      {time && Number.isFinite(time.getTime()) ? <time dateTime={time.toISOString()} title={exactTime.format(time)}>
        <strong>{clock.format(time)}</strong><span>{date.format(time)}</span>
      </time> : <span className="focus-input-history__time-unknown">Time unknown</span>}
    </header>
    <details className="focus-input-history__disclosure" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary><span dir="auto">{open ? 'Original input' : presentation.excerpt}</span><ExpandIcon size={13} aria-hidden="true" /></summary>
      {open ? <div className="focus-input-history__original">
        {original ? <pre dir="auto">{original}</pre> : body.deferred ? body.error ? <>
          <p role="status">{body.error}</p>
          <Button type="button" onClick={body.retry}>Retry complete text</Button>
        </> : <p role="status">Reading complete text…</p> : <p>No text in this original record.</p>}
        <Button type="button" onClick={() => void copy()} disabled={!original}>
          {copied ? <ConfirmIcon size={12} /> : <CopyIcon size={12} />}{copied ? 'Copied' : 'Copy original'}
        </Button>
        {copyIssue ? <p role="status">{copyIssue}</p> : null}
        <details className="focus-input-history__diagnostics"><summary>Source &amp; delivery details</summary>
          <dl className="session-record-details__facts">
            <div><dt>Source</dt><dd>{record.source}</dd></div>
            <div><dt>Session</dt><dd>{route ?? 'Unknown'}</dd></div>
            {record.sourceHostId && record.sourceHostId !== record.route?.hostId ? <div><dt>Original Host</dt><dd>{record.sourceHostId}</dd></div> : null}
            <div><dt>{record.moteSourceFrom === 'desktop' ? 'Mote at Desktop submission' : 'Mote'}</dt><dd>{record.moteSource ? [record.moteSource.spaceId, record.moteSource.zoneId, record.moteSource.tabId, record.moteSource.regionId].join(' / ') : context.moteId ?? 'Unknown'}</dd></div>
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
    {presentation.attachments.length ? <div className="focus-input-history__attachments">
      {presentation.attachments.slice(0, 2).map(name => <span key={name} title={name}><AttachmentIcon size={12} aria-hidden="true" />{name}</span>)}
      {presentation.attachments.length > 2 ? <span>+{presentation.attachments.length - 2}</span> : null}
    </div> : null}
    <footer className="focus-input-history__card-foot">
      <div className="focus-input-history__facts">
        <span className="focus-input-history__status" data-status={record.status.filter}>{record.status.label}</span>
        {previouslyRead ? <span className="focus-input-history__prior">Previously read</span> : null}
      </div>
      {onContinue || record.original || phrase ? <div className="focus-input-history__actions">
        {onContinue ? <Button className="focus-input-history__continue" type="button" onClick={onContinue}>Continue writing <ContinueIcon size={13} /></Button> : null}
        {phrase ? <Button type="button" aria-label="Block matching messages" title="Hide this and other messages with the same full text"
          onClick={() => onBlock(phrase)}><BlockIcon size={13} aria-hidden="true" /> Block phrase</Button> : null}
        {record.original ? <div className="focus-input-history__recall">
          <SaveConversationLandmark reference={record.original} routeHostId={record.route?.hostId} active={active} />
        </div> : null}
      </div> : null}
    </footer>
  </article>
}
