import { useId, useState, type ReactNode } from 'react'
import { ContentCopyButton } from '@agentmux/client-ui/components/ContentCopyButton'
import { Button } from '@agentmux/client-ui/components/Button'
import type { ConnectionActor, ConnectionGrant } from '@agentmux/core/connections'
import type { ConnectorEntityProfileRead } from '../lib/use-connector-room-name'
import { ConnectorEntityIdentity, ConnectorIdentityField } from './ConnectorEntityIdentity'

export const capabilitySummary = (values: ConnectionGrant['capabilities']) => values.map(value =>
  value === 'input' ? 'Send requests' : value === 'answer' ? 'Answer questions' : 'Permission decisions'
).join(' · ') || 'No Agent access'

type Props = {
  scope: 'group' | 'application'
  identityKey: string
  actor: ConnectionActor
  name: string | null | undefined
  label: string
  avatarUrl: string | undefined
  profileRead: ConnectorEntityProfileRead | undefined
  creator: boolean
  offPage?: boolean
  state: 'saved' | 'dirty' | 'pending' | 'paused' | 'unconfirmed'
  summary: string
  status: string | undefined
  needsAttention: boolean
  children: ReactNode
}

/** Only disclosure is local. The owning surface supplies the confirmed access and the original editor. */
export function ConnectorMemberRow({ scope, identityKey, actor, name, label, avatarUrl, profileRead, creator,
  offPage, state, summary, status, needsAttention, children }: Props) {
  const [editing, setEditing] = useState(false)
  const expanded = editing || needsAttention
  const controls = useId()
  const showSummary = !expanded || needsAttention || state === 'unconfirmed'
  const identity = JSON.stringify([actor.idType, actor.userId])
  return <div className="connector-member-row" data-member-state={state}
    data-member-row={scope === 'group' ? identity : undefined}
    data-application-member-row={scope === 'application' ? identity : undefined}>
    <ConnectorEntityIdentity identityKey={identityKey} kind="person" copyNameInline={false} profileRead={profileRead} name={name}
      label={label} missingName="Account" avatarUrl={avatarUrl}
      secondary={<span className="connector-member-row__saved">{creator && <span>Bot creator{showSummary && ' · '}</span>}<span hidden={!showSummary}>{summary}</span></span>}
      status={status && <span role="status">{status}</span>} />
    <details className="agent-connector-disclosure">
      <summary aria-label={`Account details for ${label}`}>Account</summary>
      {name && <div className="connector-identity-field">
        <span className="connector-identity-field__label">Name</span><span className="connector-identity-field__value">{name}</span>
        <ContentCopyButton text={name} identity={identityKey + ':name'} label="Copy person name" className="connector-entity__copy connector-identity-field__copy" />
      </div>}
      <ConnectorIdentityField identityKey={identityKey} label={actor.idType} value={actor.userId} />
      <ConnectorIdentityField identityKey={identityKey} label="App ID" value={actor.application.appId} />
      {offPage && <small>Not in the current member page</small>}
    </details>
    {!needsAttention && <Button type="button" className="connector-member-row__edit" data-member-edit
      aria-label={`${expanded ? 'Done editing' : 'Edit access for'} ${label}`} aria-expanded={expanded}
      aria-controls={expanded ? controls : undefined} onClick={() => setEditing(!editing)}>{expanded ? 'Done' : 'Edit'}</Button>}
    {expanded && <div id={controls} className="connector-member-row__editor" data-member-editor>{children}</div>}
  </div>
}
