import { Button } from '@agentmux/client-ui/components/Button'
import { Textarea, TextInput } from '@agentmux/client-ui/input'
import { mintObjectId } from '@agentmux/core/object-id'
import type { MeshNetworkConfiguration, MeshNetworkInspection, MeshNetworkResults, MeshNetworkSettings, MeshOwnerTarget } from '@agentmux/core/mesh-network'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { shortMeshIdentity } from './mesh-topology'
import { api } from '../../lib/api'

type Pending = NonNullable<MeshNetworkResults['mesh.group.inspect']['group']>['pending'][number]
type JoinView = {
  active: boolean
  snapshot: MeshNetworkInspection | undefined
  networkIssue: string
  manual: ReactNode
  onNetwork: (() => void) | undefined
  onDevices: (() => void) | undefined
  onOriginalIdentity: () => void
}

export function MeshGroupControls({ settings, target, separateRuntimeId, configuration, refresh, joinView }: {
  settings: MeshNetworkSettings
  target: MeshOwnerTarget | undefined
  separateRuntimeId: string | undefined
  configuration(): MeshNetworkConfiguration
  refresh(): void
  joinView?: JoinView
}) {
  const [observation, setObservation] = useState<MeshNetworkResults['mesh.group.inspect']>()
  const [invitation, setInvitation] = useState('')
  const [expires, setExpires] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [issue, setIssue] = useState('')
  const reader = useRef<AbortController>(null)
  const original = useRef<{ request: string; operationId: string }>(null)
  const selected = target ? { target } : {}
  const options = { expectedOwner: settings.owner, ...(separateRuntimeId ? { separateRuntimeId } : {}) }
  const { runtimeId, ownerInstanceId } = settings.owner
  const sameOwner = observation?.owner.runtimeId === runtimeId && observation.owner.ownerInstanceId === ownerInstanceId
  const group = sameOwner ? observation.group : undefined
  const localJoin = sameOwner ? observation.localJoin : undefined

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setIssue('')
    try { await action() } catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }

  const read = useCallback(async () => {
    reader.current?.abort()
    const controller = new AbortController()
    reader.current = controller
    try {
      const result = await api.mesh.call('mesh.group.inspect', target ? { target } : {}, {
        signal: controller.signal, expectedOwner: { runtimeId, ownerInstanceId }, ...(separateRuntimeId ? { separateRuntimeId } : {})
      })
      if (!controller.signal.aborted) {
        if (result.owner.runtimeId !== runtimeId || result.owner.ownerInstanceId !== ownerInstanceId) throw new Error('The original Mesh group could not be confirmed.')
        setObservation(result)
      }
    } catch (error) {
      if (!controller.signal.aborted) throw error
    }
  }, [runtimeId, ownerInstanceId, separateRuntimeId, target?.hostId, target?.expectedRuntimeId, target?.expectedOwnerInstanceId])

  useEffect(() => {
    if (!joinView?.active) return
    setIssue('')
    void read().catch(error => setIssue(error instanceof Error ? error.message : String(error)))
    return () => reader.current?.abort()
  }, [joinView?.active, read, settings.revision])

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

  const application = settings.configuration.role === 'disabled' && !group ? <>
    <label className="mesh-form-field"><span>Group invitation</span><Textarea value={invitation} onChange={event => setInvitation(event.target.value)} rows={3} /></label>
    {!joinView && localJoin ? <p role="status">{localJoin.networkId} · {localJoin.status === 'revoked' ? 'Withdrawn' : 'Application in progress'}</p> : null}
    <Button type="button" disabled={busy || !invitation.trim()} onClick={() => void run(join)}>{localJoin ? 'Check application at this entry' : 'Join group'}</Button>
  </> : null

  const snapshot = joinView?.snapshot
  const network = snapshot?.network
  const identity = settings.identity?.peerId
  const membership = network?.membership
  const observedMember = identity && network?.identity?.peerId === identity && membership?.members.includes(identity) ? membership : undefined
  const now = Date.now()
  const configured = settings.configuration.group
  const liveMembership = configured && !joinView?.networkIssue && snapshot?.apply.state === 'active' &&
    snapshot.activeRevision === settings.revision && snapshot.desiredRevision === settings.revision && network?.state === 'active' &&
    network.networkId === settings.configuration.networkId && observedMember && observedMember.validUntil > now ? network : undefined
  const signed = Boolean(configured || group || localJoin)
  if (joinView && (signed || !sameOwner || issue)) {
    const networkId = configured ? settings.configuration.networkId : group?.directory.networkId ?? localJoin?.networkId
    const directory = group && group.directory.networkId === networkId && (!configured || group.authorityPublicKey === configured.authorityPublicKey) ? group.directory : undefined
    const currentApplication = localJoin?.networkId === networkId ? localJoin : undefined
    const liveMembers = liveMembership?.membership?.members
    const memberCount = liveMembers?.length ?? directory?.members.length
    const listed = new Set(liveMembers)
    const authenticated = liveMembership?.peers.some(peer => peer.state === 'connected' && listed.has(peer.peerId)) ?? false
    const revoked = currentApplication?.status === 'revoked'
    const connected = !revoked && authenticated
    const listedMember = directory?.members.some(peer => peer.peerId === identity) ?? false
    const member = !revoked && Boolean(liveMembership || directory && listedMember && directory.validUntil > now)
    let status = signed || issue ? 'Mesh group status unconfirmed' : 'Checking Mesh group…', detail: string | undefined
    if (revoked) {
      status = 'Group application withdrawn'
      if (authenticated) detail = 'The last network observation still showed an authenticated group neighbor.'
    } else if (connected) status = 'Connected to Mesh group'
    else if (member) {
      status = 'Mesh group membership confirmed'
      detail = liveMembership ? 'No authenticated group neighbors are connected.' : 'The current Mesh connection is unconfirmed.'
    } else if (directory && listedMember && directory.validUntil <= now) status = 'Mesh group membership expired'
    else if (currentApplication?.status === 'pending') status = 'Waiting for group approval'
    else if (currentApplication?.status === 'approved') {
      status = 'Membership approved'
      detail = 'This device is waiting to apply the signed directory.'
    }

    return <section className="mesh-network-settings mesh-group-journey" data-settings-field="mesh-join" aria-label="Mesh group connection">
      <div className="mesh-network-section mesh-join-result" role="status">
        <h4>{status}</h4>
        {networkId ? <p>{networkId}{memberCount === undefined ? null : ` · ${memberCount} ${memberCount === 1 ? 'member' : 'members'}`}</p> : null}
        {separateRuntimeId ? <p>Separate Mesh identity</p> : null}
        {detail ? <p>{detail}</p> : null}
        <div className="mesh-recovery-actions">
          {member && joinView.onNetwork ? <Button type="button" variant="primary" onClick={joinView.onNetwork}>View network</Button> : null}
          {member && joinView.onDevices ? <Button type="button" onClick={joinView.onDevices}>View devices</Button> : null}
          {!connected ? <Button type="button" disabled={busy} onClick={() => void run(async () => { refresh(); await read() })}>Refresh group status</Button> : null}
          {separateRuntimeId ? <Button type="button" onClick={joinView.onOriginalIdentity}>Use original identity</Button> : null}
        </div>
      </div>
      {!member && application && (signed || issue) ? <details className="mesh-advanced">
        <summary>{currentApplication ? 'Check using a group invitation' : 'Enter a group invitation'}</summary>
        <div className="mesh-network-section mesh-group-entry">{application}</div>
      </details> : null}
      {notice && !member ? <p role="status">{notice}</p> : null}
      {issue ? <p role="alert">{issue}</p> : null}
      {!signed ? <details className="mesh-advanced"><summary>Manual gateway connection</summary>{joinView.manual}</details> : null}
    </section>
  }

  return <>
  <details className="mesh-advanced" onToggle={event => { if (event.currentTarget.open && (!joinView || !sameOwner)) void run(read) }}>
    <summary>Mesh group</summary>
    {group ? <>
      <p>{group.directory.networkId} · {group.directory.members.length} members</p>
      <p>Current directory expires <time dateTime={new Date(group.directory.validUntil).toISOString()}>{new Date(group.directory.validUntil).toLocaleString()}</time></p>
      {settings.configuration.role === 'gateway' ? <Button type="button" disabled={busy} onClick={() => void run(copy)}>Copy invitation</Button> : null}
      {group.issuer ? <>
        {applicants('Pending applications', group.pending, true)}
        {applicants('Approved members', group.approved, false)}
      </> : null}
    </> : application}
    {!joinView && (group?.issuer || !group && settings.configuration.role === 'disabled') ? <>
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
  {joinView?.manual}
  </>
}
