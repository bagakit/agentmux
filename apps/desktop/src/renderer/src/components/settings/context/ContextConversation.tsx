import type { ContextSignal, ContextSource } from '@agentmux/core'
import { HumanConnectorIcon, humanConnectorName } from './HumanConnectorCatalog'

export function sourceKey({ adapterId, accountId, channelId }: ContextSource) {
  return JSON.stringify([adapterId, accountId, channelId])
}

export function ConversationTitle({ source, displayName }: { source: ContextSource; displayName?: string | undefined }) {
  return <h3><HumanConnectorIcon adapterId={source.adapterId} />{displayName && <><bdi>{displayName}</bdi> · </>}{humanConnectorName(source.adapterId)} · <code>{source.channelId}</code></h3>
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
