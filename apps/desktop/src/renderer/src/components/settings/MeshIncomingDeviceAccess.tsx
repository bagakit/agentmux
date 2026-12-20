import { useEffect, useId, useState } from 'react'
import { TextInput } from '@agentmux/client-ui/input'
import { Button } from '@agentmux/client-ui/components/Button'
import type { MeshNetworkInspection, MeshNetworkSettings } from '@agentmux/core/mesh-network'
import { ConfirmationDialog } from '../ConfirmationDialog'

type MeshDeviceAccessCandidate = NonNullable<NonNullable<MeshNetworkInspection['network']>['deviceAccessCandidates']>[number]
export type MeshDeviceAccessChange = { kind: 'approve' | 'revoke'; device: MeshDeviceAccessCandidate }

type Props = {
  settings: MeshNetworkSettings
  snapshot: MeshNetworkInspection | undefined
  deviceLabel: string
  reviewFingerprint?: string | undefined
  busy: boolean
  revokedKey: string | undefined
  pendingRevocationKey: string | undefined
  inspect: (signal: AbortSignal) => Promise<MeshNetworkInspection>
  onChange: (change: MeshDeviceAccessChange) => Promise<'reread' | void>
}

export function MeshIncomingDeviceAccess({ settings, snapshot, deviceLabel, reviewFingerprint, busy, revokedKey, pendingRevocationKey, inspect, onChange }: Props) {
  const keyLabel = useId()
  const [filter, setFilter] = useState('')
  const [observation, setObservation] = useState<MeshNetworkInspection>()
  const [issue, setIssue] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [selected, setSelected] = useState<MeshDeviceAccessChange>()
  const { networkId, group, endpointAccess } = settings.configuration
  const authority = group?.authorityPublicKey
  useEffect(() => {
    if (!authority) return
    const request = new AbortController()
    setObservation(undefined)
    setIssue('')
    void inspect(request.signal).then(result => {
      if (request.signal.aborted) return
      if (result.network?.networkId !== networkId || !result.network.membership ||
          result.network.deviceAccessCandidates?.some(candidate => candidate.authorityPublicKey !== authority)) {
        setIssue('The selected signed Mesh is not confirmed.')
        return
      }
      setObservation(result)
    }).catch(cause => {
      if (!request.signal.aborted) setIssue(cause instanceof Error ? cause.message : String(cause))
    })
    return () => request.abort()
  }, [authority, networkId, refresh, inspect])

  if (!authority) return null
  const candidates = observation?.network?.deviceAccessCandidates ?? []
  const checking = !observation && !issue
  const fingerprint = reviewFingerprint ?? filter.trim().toLowerCase()
  // Match only a whole access fingerprint. Names, Peer IDs and short labels are not proof.
  const matches = fingerprint ? candidates.filter(item => item.keyFingerprint === fingerprint) : candidates
  const approved = new Set(endpointAccess.allowedClientKeys)
  const observed = snapshot && (!observation || snapshot.observedAt > observation.observedAt) ? snapshot : observation
  const endpoint = observed?.endpoint.state
  const adopted = observed?.activeRevision === settings.revision && observed.apply.state === 'active'
  const adopting = observed?.desiredRevision === settings.revision && observed.apply.state === 'starting'
  function status(candidate: MeshDeviceAccessCandidate) {
    const { clientPublicKey } = candidate
    if (clientPublicKey === pendingRevocationKey) return 'Checking revocation…'
    if (!approved.has(clientPublicKey)) {
      if (clientPublicKey !== revokedKey) return 'Approval required'
      return adopted ? 'Access revoked' : adopting ? 'Revocation saved · applying' : 'Revocation saved · adoption unconfirmed'
    }
    if (adopted) return 'Allowed · active'
    if (adopting) return 'Allowed · applying'
    return 'Allowed · adoption unconfirmed'
  }
  function matchStatus() {
    const [match] = matches
    if (!match) return 'No match. Check the full access fingerprint and network, then read devices again.'
    if (matches.length > 1) return 'Several devices share this key. Verify the original Runtime before reviewing access.'
    if (!approved.has(match.clientPublicKey)) return 'Access fingerprint matches. Check the device before confirming.'
    return adopted && endpoint === 'available' ? 'Access is active. Retry in Space.' : 'Access is saved. Check again before retrying.'
  }
  async function confirm(change: MeshDeviceAccessChange) {
    setSelected(undefined)
    if (await onChange(change) === 'reread') {
      setObservation(undefined)
      setIssue(change.kind === 'revoke' ? 'Verify the original device and access key before revoking.' : 'Verify the current device before approving.')
    }
  }
  const revoking = selected?.kind === 'revoke'
  const selectedName = selected?.device.displayName
  return <div className="mesh-device-approvals">
    <header>
      {reviewFingerprint ? <h4>Requesting device</h4> : <div><h4>Devices on {networkId}</h4><p className="field-hint">Manage which devices can open this Core’s work.</p></div>}
      <Button type="button" disabled={checking || busy} onClick={() => setRefresh(value => value + 1)}>Read devices again</Button>
    </header>
    {!reviewFingerprint ? <div className="mesh-approval-filter">
      <TextInput aria-label="Find by access fingerprint" placeholder="Paste an access fingerprint" value={filter}
        spellCheck={false} autoComplete="off" onChange={event => setFilter(event.target.value)} />
      {filter ? <Button type="button" onClick={() => setFilter('')}>Show all</Button> : null}
    </div> : null}
    {checking ? <p role="status">Reading verified devices…</p> : issue ?
      <p role="status">Couldn’t verify devices in this observation. Read devices again. {issue}</p> : !candidates.length ?
      <p role="status">No verified devices are available in this observation. Read devices again to check for changes.</p> : null}
    {endpoint && endpoint !== 'available' ? <p role="status">{endpoint === 'not-provided'
      ? 'This Core does not currently provide a work endpoint.' : 'This Core’s work endpoint is not confirmed.'}</p> : null}
    {fingerprint && candidates.length ? <p role="status">{matchStatus()}</p> : null}
    {matches.length ? <ul aria-label="Verified devices" className="mesh-device-approval-list">{matches.map(candidate => {
      const name = candidate.displayName || 'Unnamed device'
      const isAllowed = approved.has(candidate.clientPublicKey)
      const fingerprintId = `${keyLabel}-${candidate.peerId}`
      return <li key={candidate.peerId}>
        <div><strong>{name}</strong><span className="mesh-device-approval-status">{status(candidate)}</span></div>
        <span id={fingerprintId} className="mesh-device-approval-key">Access fingerprint <code>{candidate.keyFingerprint.slice(0, 12)}…{candidate.keyFingerprint.slice(-8)}</code></span>
        {!isAllowed ? <Button type="button" aria-describedby={fingerprintId} disabled={busy} onClick={() => setSelected({ kind: 'approve', device: candidate })}>Review access for {name}</Button>
          : <Button type="button" aria-describedby={fingerprintId} disabled={busy} onClick={() => setSelected({ kind: 'revoke', device: candidate })}>Revoke access for {name}</Button>}
        <details>
          <summary>Technical details</summary>
          <dl className="mesh-peer-preview">
            <dt>Peer</dt><dd><code>{candidate.peerId}</code></dd>
            <dt>Runtime</dt><dd><code>{candidate.runtimeId}</code></dd>
            <dt>Access fingerprint</dt><dd><code>{candidate.keyFingerprint}</code></dd>
            <dt>Public key</dt><dd><code>{candidate.clientPublicKey}</code></dd>
          </dl>
        </details>
      </li>
    })}</ul> : null}
    {selected ? <ConfirmationDialog open title={revoking ? `Revoke access to this Core for ${selectedName || 'the selected device'}?` : 'Allow this device to access this Core?'}
      subject={<>{selectedName || 'Unnamed device'} → {deviceLabel}
        <span className="mesh-device-approval-fingerprint">Mesh {selected.device.networkId} · Receiving Core<code>{settings.owner.runtimeId}</code></span>
        <span className="mesh-device-approval-fingerprint">Access fingerprint<code>{selected.device.keyFingerprint}</code></span></>}
      description={revoking ? `${selectedName || 'The selected device'} will lose access to this Core’s work. Any access this Core has to that device remains in effect.`
        : 'This allows that device to open this Core’s work. Access in the other direction requires its own approval.'}
      confirmLabel={revoking ? 'Revoke access' : 'Allow access'} intent={revoking ? 'danger' : 'neutral'}
      confirmDisabled={busy || approved.has(selected.device.clientPublicKey) !== revoking}
      onCancel={() => setSelected(undefined)} onConfirm={() => void confirm(selected)} /> : null}
  </div>
}
