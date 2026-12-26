import { useState } from 'react'
import { TextInput } from '@agentmux/client-ui/input'
import { channelMetadataSubjectKey, type ConnectionApplication } from '@agentmux/core/connections'
import type { ConnectorEntityProfileRead } from '../lib/use-connector-room-name'

/** Raw IDs remain editable and restorable. A request to display a profile is local to one edit. */
export function useExactMemberAccount(idType = '', userId = '') {
  const [value, setValue] = useState({ idType, userId })
  const [requested, setRequested] = useState(false)
  function change(idType: string, userId: string) {
    setValue({ idType, userId })
    setRequested(false)
  }
  const complete = Boolean(value.idType && value.userId)
  return { value, complete, requested, change, request: () => { if (complete) setRequested(true) } }
}

export type MemberAccount = ReturnType<typeof useExactMemberAccount>
export function ExactMemberAccount({ account, application, profiles, scope }: {
  account: MemberAccount
  application: ConnectionApplication
  profiles: ReadonlyMap<string, ConnectorEntityProfileRead>
  scope: 'application' | 'group'
}) {
  const { idType, userId } = account.value
  const prefix = scope === 'group' ? 'Member access' : 'Application member'
  const read = account.complete ? profiles.get(channelMetadataSubjectKey({ kind: 'actor', actor: { application, idType, userId } })) : undefined
  return <details className="agent-connector-disclosure">
    <summary>Exact account details</summary>
    <div className="agent-connector-fields">
      <label className="agent-connector-field">ID type<TextInput aria-label={prefix + ' ID type'} value={idType} onChange={event => account.change(event.target.value, userId)} /></label>
      <label className="agent-connector-field">Member ID<TextInput aria-label={prefix + ' ID'} value={userId} onChange={event => account.change(idType, event.target.value)} /></label>
    </div>
    {read ? <span className="agent-connector-note" role="status">{read.observation?.profile?.name ??
      (read.loading ? 'Checking profile…' : 'No name available for this ID.')}</span>
      : <button type="button" className="agent-connector-text-action" disabled={!account.complete} onClick={account.request}>Show profile</button>}
  </details>
}
