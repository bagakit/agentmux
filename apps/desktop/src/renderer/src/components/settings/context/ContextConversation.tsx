import type { ContextSignal, ContextSource } from '@agentmux/core'
import { HumanConnectorIcon, humanConnectorName } from './HumanConnectorCatalog'

// Only compact unambiguous personal labels. Never use the shortened text as an identity.
export function repeatedNames(names: Iterable<string | undefined>) {
  const seen = new Set<string>()
  const repeated = new Set<string>()
  for (const name of names) {
    if (!name) continue
    if (seen.has(name)) repeated.add(name)
    seen.add(name)
  }
  return repeated
}

export function ConversationTitle({ source, displayName, distinguish }: {
  source: ContextSource; displayName?: string | undefined; distinguish?: boolean
}) {
  const { accountId, adapterId, channelId } = source
  const short = (id: string) => !distinguish && id.length > 14 ? '…' + id.slice(-9) : id
  return <div className="conversation-identity">
    <HumanConnectorIcon adapterId={adapterId} />
    <div>
      <h3><bdi>{displayName || channelId}</bdi></h3>
      <details key={accountId + '/' + channelId}>
        <summary>{humanConnectorName(adapterId)} · {short(accountId)}{displayName && ' · ' + short(channelId)}</summary>
        <div>ID <code>{channelId}</code><br />Account <code>{accountId}</code></div>
      </details>
    </div>
  </div>
}

export function GrantTarget({ name, source, displayName }: { name: string; source: ContextSource; displayName?: string | undefined }) {
  return <p className="context-grant-target"><strong>{name}</strong> · {displayName && <><bdi>{displayName}</bdi> · </>}{humanConnectorName(source.adapterId)} · <code>{source.channelId}</code>
    <br />Account <code>{source.accountId}</code></p>
}

export function MessageBody({ event, truncated }: { event: ContextSignal; truncated?: boolean }) {
  return <div className="context-message">
    <p><code>{event.senderId}</code> · {event.kind} · {new Date(event.at).toLocaleString()}
      {event.updatedAt !== undefined && <> · Edited {new Date(event.updatedAt).toLocaleString()}</>}</p>
    <p dir="auto">{event.deleted ? 'Deleted message' : event.retained ? 'Metadata only' :
      event.text ? event.text + (truncated ? '…' : '') : 'No text content'}</p>
  </div>
}
