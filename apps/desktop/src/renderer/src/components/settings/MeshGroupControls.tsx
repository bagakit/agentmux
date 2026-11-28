import { Button } from '@agentmux/client-ui/components/Button'
import { Textarea, TextInput } from '@agentmux/client-ui/input'
import { mintObjectId } from '@agentmux/core/object-id'
import type { MeshNetworkConfiguration, MeshNetworkResults, MeshNetworkSettings, MeshOwnerTarget } from '@agentmux/core/mesh-network'
import { useRef, useState } from 'react'
import { shortMeshIdentity } from './mesh-topology'
import { api } from '../../lib/api'

type Pending = NonNullable<MeshNetworkResults['mesh.group.inspect']['group']>['pending'][number]

export function MeshGroupControls({ settings, target, separateRuntimeId, configuration, refresh, joinOnly }: {
  settings: MeshNetworkSettings
  target: MeshOwnerTarget | undefined
  separateRuntimeId: string | undefined
  configuration(): MeshNetworkConfiguration
  refresh(): void
  joinOnly?: boolean
}) {
  const [observation, setObservation] = useState<MeshNetworkResults['mesh.group.inspect']>()
  const [invitation, setInvitation] = useState('')
  const [expires, setExpires] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [issue, setIssue] = useState('')
  const original = useRef<{ request: string; operationId: string }>(null)
  const selected = target ? { target } : {}
  const options = { expectedOwner: settings.owner, ...(separateRuntimeId ? { separateRuntimeId } : {}) }
  const group = observation?.group, localJoin = observation?.localJoin

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setIssue('')
    try { await action() } catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }

  async function read() {
    setObservation(await api.mesh.call('mesh.group.inspect', selected, options))
  }

  function operation(request: object) {
    const value = JSON.stringify(request)
    if (original.current && original.current.request !== value) throw new Error('Read the original application before changing its details.')
    return (original.current ??= { request: value, operationId: mintObjectId() }).operationId
  }

  async function join() {
    const invite = JSON.parse(invitation)
    const config = configuration()
    const request = { ...selected, expectedRevision: settings.revision,
      configuration: { ...config, networkId: invite.networkId, role: config.role === 'gateway' ? 'gateway' as const : 'participant' as const,
        members: [], peers: [] },
      invitation: { authorityPublicKey: invite.authorityPublicKey, entryPeerId: invite.entryPeerId, entry: invite.entry,
        ...(invite.issuer ? { issuer: invite.issuer } : {}) } }
    const reply = await api.mesh.call('mesh.group.join', { ...request, operationId: localJoin && localJoin.networkId === invite.networkId ? localJoin.operationId : operation(request) }, options)
    setNotice(reply.receipt.state === 'pending' ? 'Application received. The group manager can approve it.' :
      reply.receipt.state === 'revoked' ? 'The original application was withdrawn.' :
      reply.configuration === 'confirmed' ? 'Membership approved. Refresh to read the network.' : 'Membership approved. The original configuration is awaiting confirmation.')
    refresh()
    await read()
  }

  async function create() {
    const config = configuration()
    if (config.role !== 'gateway') throw new Error('Choose Provide a gateway and enter its reachable address before creating a group.')
    const request = { ...selected, expectedRevision: settings.revision, configuration: { ...config, members: [], peers: [] },
      validUntil: new Date(expires).getTime() }
    setObservation(await api.mesh.call('mesh.group.create', { ...request, operationId: operation(request) }, options))
    refresh()
  }

  async function decide(method: 'mesh.group.approve' | 'mesh.group.revoke', request: Pending) {
    setObservation(await api.mesh.call(method, { ...selected, operationId: request.operationId, peerId: request.peerId }, options))
    refresh()
  }

  async function copy() {
    const entry = settings.configuration.advertisedIngress?.[0], identity = observation?.identity
    if (!entry || !identity || !group) throw new Error('Publish a reachable gateway address before sharing this entry.')
    const issuer = group.issuer ? entry : settings.configuration.group?.issuer
    await api.ui.writeClipboardText(JSON.stringify({ networkId: group.directory.networkId, entryPeerId: identity.peerId,
      authorityPublicKey: group.authorityPublicKey, entry, ...(issuer ? { issuer } : {}) }))
    setNotice('Invitation copied.')
  }

  function applicants(title: string, members: Pending[], pending: boolean) {
    return <section className="mesh-group-members" aria-label={title}>
      <h5>{title}</h5>
      {members.length ? <ul>{members.map(request => <li key={request.operationId}>
        <details className="mesh-group-fingerprint"><summary>{shortMeshIdentity(request.peerId)}</summary>
          <code>{request.peerId}</code>
          <Button type="button" onClick={() => void run(() => api.ui.writeClipboardText(request.peerId))}>Copy fingerprint</Button>
        </details>
        <div className="mesh-group-member-actions">
          {pending ? <Button type="button" disabled={busy} onClick={() => void run(() => decide('mesh.group.approve', request))}>Approve</Button> : null}
          <Button type="button" disabled={busy} onClick={() => void run(() => decide('mesh.group.revoke', request))}>
            {pending ? 'Withdraw' : 'Remove member'}
          </Button>
        </div>
      </li>)}</ul> : <p>{pending ? 'No pending applications.' : 'No other approved members.'}</p>}
    </section>
  }

  return <details className="mesh-advanced" onToggle={event => { if (event.currentTarget.open) void run(read) }}>
    <summary>Mesh group</summary>
    {group ? <>
      <p>{group.directory.networkId} · {group.directory.members.length} members</p>
      <p>Current directory expires <time dateTime={new Date(group.directory.validUntil).toISOString()}>{new Date(group.directory.validUntil).toLocaleString()}</time></p>
      {settings.configuration.role === 'gateway' ? <Button type="button" disabled={busy} onClick={() => void run(copy)}>Copy invitation</Button> : null}
      {group.issuer ? <>
        {applicants('Pending applications', group.pending, true)}
        {applicants('Approved members', group.approved, false)}
      </> : null}
    </> : settings.configuration.role === 'disabled' ? <>
      <label className="mesh-form-field"><span>Group invitation</span><Textarea value={invitation} onChange={event => setInvitation(event.target.value)} rows={3} /></label>
      {localJoin && <p role="status">{localJoin.networkId} · {localJoin.status === 'revoked' ? 'Withdrawn' : 'Application in progress'}</p>}
      <Button type="button" disabled={busy || !invitation.trim()} onClick={() => void run(join)}>{localJoin ? 'Check application at this entry' : 'Join group'}</Button>
    </> : null}
    {!joinOnly && (group?.issuer || !group && settings.configuration.role === 'disabled') ? <>
      <label className="mesh-form-field"><span>{group ? 'New expiry' : 'Directory valid until'}</span><TextInput type="datetime-local" value={expires} onChange={event => setExpires(event.target.value)} /></label>
      <Button type="button" disabled={busy || !expires} onClick={() => void run(group ? async () => {
        setObservation(await api.mesh.call('mesh.group.renew', { ...selected, validUntil: new Date(expires).getTime() }, options))
        refresh()
      } : create)}>{group ? 'Renew directory' : 'Create group'}</Button>
    </> : null}
    <Button type="button" disabled={busy} onClick={() => void run(read)}>Refresh group</Button>
    {notice ? <p role="status">{notice}</p> : null}
    {issue ? <p role="alert">{issue}</p> : null}
  </details>
}
