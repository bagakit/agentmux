import { NativeSelect, Switch } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ContextReadScope, ContextSubscription, UserContextParamsMap } from '@agentmux/core'
import { larkDocument } from './HumanConnectorCatalog'
import { api } from '../../../lib/api'
import { ContextRange, RangeLabel } from './ContextRange'

export const levels = { metadata: 'Metadata only', summary: 'Text previews', full: 'Full messages' }
const limits = {
  metadata: 'Shares sender, time, message ID and type. No message content.',
  summary: 'Adds a short preview for plain text messages. No originals or attachments.',
  full: 'Includes saved originals, mentions and resource references when available.'
}

export function defaultPolicy() {
  return { read: 'metadata' as ContextReadScope['read'], history: false, draft: { from: '', to: '' }, receiving: false }
}

export async function subscribe(input: UserContextParamsMap['context.subscribe']): Promise<
  { item: ContextSubscription; error?: never } | { error: string; item?: never }
> {
  try {
    const item = await api.userContext.call('context.subscribe', input)
    return item.active ? { item } : { error: 'This grant was revoked. Check the current access list.' }
  } catch (cause) { return { error: presentError(cause) } }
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
  const receivingHint = history
    ? receiving ? 'Read saved records in the selected dates only.' : 'Save with archive reading paused. Enable it later in Subscriptions.'
    : !receiving ? 'Save the grant paused. Turn it on later in Subscriptions.'
    : automation ? 'Allow reading, subscription sync and enabled hooks.' : 'Allow reading within this grant.'
  return <>
    <div className="context-policy">
      {documents ? <p>Reading level · Editor and modification time only</p> : <label>Reading level
        <NativeSelect aria-label="Reading level" value={read} onChange={e => edit({ read: e.target.value as ContextReadScope['read'] })}>
          <option value="metadata">{levels.metadata}</option>
          <option value="summary">{levels.summary}</option>
          <option value="full">{levels.full}</option>
        </NativeSelect>
      </label>}
      {!available ? <p role="status">Confirm connector capabilities to grant access.</p> : archiveOnly ? <p>Share only records you’ve collected locally, within the dates you choose.</p> : <label>History access
        <NativeSelect aria-label="History access" value={history ? 'range' : 'live'} onChange={e => edit({ history: e.target.value === 'range' })}>
          <option value="live">{documents ? 'Saved and new observations' : 'Shared history and new messages'}</option>
          <option value="range">Specific dates only</option>
        </NativeSelect>
      </label>}
    </div>
    {history && <ContextRange value={draft} onChange={draft => edit({ draft })} />}
    <div className="context-line">
      <div><h3>{receivingLabel}</h3><p>{receivingHint}</p></div>
      <Switch aria-label={receivingLabel} checked={receiving} onChange={() => edit({ receiving: !receiving })} />
    </div>
  </>
}

export function GrantLimits({ read, available, history, documents }: {
  read: ContextReadScope['read']; available: boolean; history: boolean; documents: boolean
}) {
  if (documents) return <p>{history ? 'Only saved edit details in this date range. No live sync or Hook runs.'
    : 'Shares saved edit details and the latest observed change. Multiple edits can appear as one.'}</p>
  return <>
    <p>{limits[read]}</p>
    {available && <p>{history ? 'Includes personal archives and shared messages dated within this range. No live sync or Hook runs.'
      : 'Includes shared history. The first live chat check starts 7 days back. Later checks resume from saved progress.'}</p>}
  </>
}

export function ReadingScope({ item, label }: { item: ContextSubscription; label?: string }) {
  const range = item.scope?.range
  const prefix = label && <>{label} · </>
  if (item.source.adapterId === larkDocument.id) return <p>{prefix}Editor and time only · {range
    ? <>History only · <RangeLabel range={range} /></> : 'Saved and new observations'}</p>
  return <p>{prefix}{levels[item.scope?.read ?? 'full']} · {range
    ? <>History only · <RangeLabel range={range} /></>
    : 'Shared history and new messages'}</p>
}
