import { Button, type ButtonProps } from '@agentmux/client-ui/components/Button'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { NativeSelect, Switch } from '@agentmux/client-ui/input'
import type { ContextReadScope, ContextSource, ContextSubscription, HumanSource } from '@agentmux/core'
import { humanConnectorName, sourceCapabilities } from './HumanConnectorCatalog'
import { conversationLabel } from './ContextConversation'
import { levels, type defaultPolicy } from './grantPolicy'
import { ContextRange, RangeLabel } from './ContextRange'

const limits = {
  metadata: { summary: 'No message content.', detail: 'Shares sender, time, message ID and type.' },
  summary: { summary: 'Plain text previews only.', detail: 'No originals or attachments.' },
  full: { summary: 'Includes saved originals where available.', detail: 'Includes mentions and resource references when available.' }
}

export function GrantPolicy({ form, edit, available, archiveOnly, automation, documents }: {
  form: ReturnType<typeof defaultPolicy>
  edit(next: Partial<ReturnType<typeof defaultPolicy>>): void
  available: boolean
  archiveOnly: boolean
  automation: boolean
  documents: boolean
}) {
  const { read, draft, receiving } = form
  const history = archiveOnly || form.history
  const receivingLabel = history ? 'Allow archive reading now' : 'Start receiving now'
  const receivingHint = history ? 'Read saved records in the selected dates only.'
    : automation ? 'Allow reading, subscription sync and enabled hooks.' : 'Allow reading within this grant.'
  return <div className="grant-options">
    {documents ? <p>Reading level · Editor and modification time only</p> : <label><span><SemanticIcon name="toolkit.key" size={15} aria-hidden="true" />Reading level</span>
      <NativeSelect aria-label="Reading level" value={read} onChange={e => edit({ read: e.target.value as ContextReadScope['read'] })}>
        <option value="metadata">{levels.metadata}</option>
        <option value="summary">{levels.summary}</option>
        <option value="full">{levels.full}</option>
      </NativeSelect>
    </label>}
    {!documents && <p className="grant-scope-summary">{limits[read].summary}</p>}
    {!available ? <p role="status">Confirm connector capabilities to grant access.</p> : archiveOnly ? <p>Share only records you’ve collected locally, within the dates you choose.</p> : <label><span><SemanticIcon name="object.history" size={15} aria-hidden="true" />History access</span>
      <NativeSelect aria-label="History access" value={history ? 'range' : 'live'} onChange={e => edit({ history: e.target.value === 'range' })}>
        <option value="live">{documents ? 'Saved and new observations' : 'Shared history and new messages'}</option>
        <option value="range">Specific dates only</option>
      </NativeSelect>
    </label>}
    {history && <ContextRange value={draft} onChange={draft => edit({ draft })} />}
    <div className="grant-start">
      <h3><SemanticIcon name="object.notifications" size={15} aria-hidden="true" />{receivingLabel}</h3>
      <Switch aria-label={receivingLabel} checked={receiving} onChange={() => edit({ receiving: !receiving })} />
    </div>
    <p className="grant-scope-summary">{receiving ? receivingHint : history ? 'Resume to let this Mote read the selected dates.' : 'Reading, sync and hooks stay paused until you turn receiving on.'}</p>
  </div>
}

export function GrantLimits({ read, available, history, documents }: {
  read: ContextReadScope['read']; available: boolean; history: boolean; documents: boolean
}) {
  if (documents) return <p>{history ? 'Only saved edit details in this date range. No live sync or Hook runs.'
    : 'Shares saved edit details and the latest observed change. Multiple edits can appear as one.'}</p>
  return <>
    <p>{limits[read].detail}</p>
    {available && <p>{history ? 'Includes personal archives and shared messages dated within this range. No live sync or Hook runs.'
      : 'Includes shared history. The first live chat check starts 7 days back. Later checks resume from saved progress.'}</p>}
  </>
}

export function SourceRetention({ item, document }: { item: HumanSource; document: boolean }) {
  return <p className="grant-retention">Source retention · {document
    ? 'Latest observed edit' : levels[item.retention]}</p>
}

export function deliveryStatus({ receiving, scope }: ContextSubscription) {
  return receiving === false ? 'Paused' : scope?.range ? 'Archive reading on' : 'Receiving'
}

export function grantSubject(source: ContextSource, displayName: string | undefined, distinguish: boolean) {
  return distinguish
    ? [displayName, humanConnectorName(source.adapterId), source.accountId, source.channelId].filter(Boolean).join(' · ')
    : conversationLabel(source, displayName)
}

export function GrantAction({ subject, children, ...props }: ButtonProps & { subject: string; children: string }) {
  return <Button {...props} aria-label={children + ' · ' + subject}>{children}</Button>
}

export function ReadingScope({ item, label, document = sourceCapabilities(item.source.adapterId).document }: { item: ContextSubscription; label?: string; document?: boolean }) {
  const range = item.scope?.range
  const editDetails = document && item.scope?.read === 'metadata'
  const prefix = label && <>{label} · </>
  return <p className="reading-scope">{item.receiving === false && 'When resumed · '}{prefix}<span>{editDetails ? 'Editor and time only' : levels[item.scope?.read ?? 'full']}</span> · {range
    ? <>History only · <RangeLabel range={range} /></>
    : editDetails ? 'Saved and new observations' : 'Shared history and new messages'}</p>
}

export function GrantEffect({ receiving, history }: { receiving: boolean; history: boolean }) {
  return <strong className="grant-effect">{history
    ? receiving ? 'Archive reading on' : 'Archive reading paused'
    : receiving ? 'Receiving on' : 'Receiving paused'}</strong>
}
