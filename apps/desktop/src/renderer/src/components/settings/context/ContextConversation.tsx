import type { ContextSignal, ContextSource } from '@agentmux/core'
import { HumanConnectorIcon, humanConnectorName } from './HumanConnectorCatalog'

export function ConversationTitle({ source }: { source: ContextSource }) {
  return <h3><HumanConnectorIcon adapterId={source.adapterId} />{humanConnectorName(source.adapterId)} · <code>{source.channelId}</code></h3>
}

export function MessageBody({ event, truncated }: { event: ContextSignal; truncated?: boolean }) {
  return <div className="context-message">
    <p><code>{event.senderId}</code> · {event.kind} · {new Date(event.at).toLocaleString()}
      {event.updatedAt !== undefined && <> · Edited {new Date(event.updatedAt).toLocaleString()}</>}</p>
    <p dir="auto">{event.deleted ? 'Deleted message' : event.retained ? 'Metadata only' :
      event.text ? event.text + (truncated ? '…' : '') : 'No text content'}</p>
  </div>
}
