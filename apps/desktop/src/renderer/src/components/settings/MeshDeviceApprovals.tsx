import { useEffect, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import type { MeshNetworkInspection, MeshNetworkSettings } from '@agentmux/core/mesh-network'
import { ConfirmationDialog } from '../ConfirmationDialog'

export type MeshDeviceAccessCandidate = NonNullable<NonNullable<MeshNetworkInspection['network']>['deviceAccessCandidates']>[number]

type Props = {
  settings: MeshNetworkSettings
  snapshot: MeshNetworkInspection | undefined
  deviceLabel: string
  busy: boolean
  inspect: (signal: AbortSignal) => Promise<MeshNetworkInspection>
  approve: (candidate: MeshDeviceAccessCandidate) => Promise<'reread' | void>
}

export function MeshDeviceApprovals({ settings, snapshot, deviceLabel, busy, inspect, approve }: Props) {
  const [observation, setObservation] = useState<MeshNetworkInspection>()
  const [issue, setIssue] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [selected, setSelected] = useState<MeshDeviceAccessCandidate>()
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
  const approved = new Set(endpointAccess.allowedClientKeys)
  const observed = snapshot && (!observation || snapshot.observedAt > observation.observedAt) ? snapshot : observation
  const endpoint = observed?.endpoint.state
  function status(candidate: MeshDeviceAccessCandidate) {
    if (!approved.has(candidate.clientPublicKey)) return 'Approval required'
    if (observed?.activeRevision === settings.revision && observed.apply.state === 'active') return 'Allowed · active'
    if (observed?.desiredRevision === settings.revision && observed.apply.state === 'starting') return 'Allowed · applying'
    return 'Allowed · adoption unconfirmed'
  }
  async function confirm(candidate: MeshDeviceAccessCandidate) {
    setSelected(undefined)
    if (await approve(candidate) === 'reread') {
      setObservation(undefined)
      setIssue('Verify the current device before approving.')
    }
  }
  return <div className="mesh-device-approvals">
    <header>
      <div><h4>Devices on {networkId}</h4><p className="field-hint">Approve devices that may open this Core’s work. The other direction needs a separate approval.</p></div>
      <Button type="button" disabled={checking || busy} onClick={() => setRefresh(value => value + 1)}>Read devices again</Button>
    </header>
    {checking ? <p role="status">Reading verified devices…</p> : issue ?
      <p role="status">Couldn’t verify devices in this observation. Read devices again. {issue}</p> : !candidates.length ?
      <p role="status">No verified devices are available in this observation. Read devices again to check for changes.</p> : null}
    {endpoint && endpoint !== 'available' ? <p role="status">{endpoint === 'not-provided'
      ? 'This Core does not currently provide a work endpoint.' : 'This Core’s work endpoint is not confirmed.'}</p> : null}
    {candidates.length ? <ul aria-label="Verified devices" className="mesh-device-approval-list">{candidates.map(candidate => {
      const name = candidate.displayName || 'Unnamed device'
      const isAllowed = approved.has(candidate.clientPublicKey)
      return <li key={candidate.peerId}>
        <div><strong>{name}</strong><span className="mesh-device-approval-status">{status(candidate)}</span></div>
        <span className="mesh-device-approval-key">Access fingerprint <code>{candidate.keyFingerprint.slice(0, 12)}…{candidate.keyFingerprint.slice(-8)}</code></span>
        {!isAllowed ? <Button type="button" disabled={busy} onClick={() => setSelected(candidate)}>Review access for {name}</Button> : null}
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
    {selected ? <ConfirmationDialog open title="Allow this device to access this Core?"
      subject={<>{selected.displayName || 'Unnamed device'} → {deviceLabel}
        <span className="mesh-device-approval-fingerprint">Mesh {selected.networkId}</span>
        <span className="mesh-device-approval-fingerprint">Access fingerprint<code>{selected.keyFingerprint}</code></span></>}
      description="This allows that device to open this Core’s work. Access in the other direction requires its own approval."
      confirmLabel="Allow access" intent="neutral"
      confirmDisabled={busy || approved.has(selected.clientPublicKey)}
      onCancel={() => setSelected(undefined)} onConfirm={() => void confirm(selected)} /> : null}
  </div>
}
