import { useEffect, useMemo, useState } from 'react'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import { Button } from '@agentmux/client-ui/components/Button'
import { TextInput } from '@agentmux/client-ui/input'
import type { AgentMuxRpcResult } from '@agentmux/core'
import type { MeshNetworkInspection, MeshNetworkSettings } from '@agentmux/core/mesh-network'
import { api } from '../../lib/api'
import { lastDeviceActivity } from './device-activity'
import { ConfirmationDialog } from '../ConfirmationDialog'

type Device = AgentMuxRpcResult<'device.ls'>['devices'][number]
type Activity = { name: string; status: string }
type Records = { hostId: string; observedAt: number; byFingerprint: Map<string, Activity> }
type Props = {
  settings: MeshNetworkSettings
  snapshot?: MeshNetworkInspection | undefined
  local: boolean
  busy: boolean
  pendingKey: string | undefined
  removedKey: string | undefined
  onRemove: (key: string) => Promise<unknown>
}

// device.ls fingerprints the canonical base64 text. A name or a shortened key never identifies a grant.
function indexDevices(devices: readonly Device[]) {
  const index = new Map<string, Activity>()
  for (const device of devices) {
    const fingerprint = device.keyFingerprint
    if (!fingerprint) continue
    if (index.has(fingerprint)) throw Error('Ambiguous device fingerprint')
    index.set(fingerprint, { name: device.name, status: activity(device) })
  }
  return index
}

function activity(device: Device) {
  if (device.revokedAt !== undefined) return 'Revoked on this Mac'
  if (device.online) return 'Connected to this Mac'
  const at = lastDeviceActivity(device)
  return at !== undefined ? 'Last seen on this Mac · ' + new Date(at).toLocaleString() : 'Last seen unknown'
}

export function MeshSavedAccessKeys({ settings, snapshot, local, busy, pendingKey, removedKey, onRemove }: Props) {
  const { networkId, endpointAccess } = settings.configuration
  const keys = endpointAccess.allowedClientKeys
  const hostId = local && snapshot?.endpoint.state === 'available' ? snapshot.endpoint.offer.serverId : undefined
  const adopted = snapshot?.activeRevision === settings.revision && snapshot.apply.state === 'active'
  const [records, setRecords] = useState<Records>()
  const [failed, setFailed] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string>()
  const hasKeys = keys.length > 0
  useEffect(() => {
    if (!hostId || !hasKeys) return
    let current = true
    setFailed(false)
    setRecords(undefined)
    void api.deviceManagement.ls({}).then(result => {
      if (!current) return
      if (result.hostId !== hostId) throw Error('Another Host answered')
      setRecords({ hostId, observedAt: Date.now(), byFingerprint: indexDevices(result.devices) })
    }).catch(() => { if (current) setFailed(true) })
    return () => { current = false }
  }, [hostId, hasKeys, refresh])

  const devices = records?.hostId === hostId ? records?.byFingerprint : undefined
  const rows = useMemo(() => keys.map(key => {
    const fingerprint = 'sha256:' + bytesToHex(sha256(utf8ToBytes(key)))
    return { key, fingerprint, device: devices?.get(fingerprint) }
  }), [keys, devices])
  const text = query.trim()
  const visible = rows.filter(({ key, fingerprint, device }) => key.includes(text) ||
    fingerprint.includes(text.toLowerCase()) || device?.name.toLowerCase().includes(text.toLowerCase()))
  const choice = rows.find(row => row.key === selected)
  const removed = removedKey && !keys.includes(removedKey)
  if (!hasKeys && !removed) return null

  return <div className="mesh-device-approvals">
    <header>
      <div><h4>Saved access keys · {keys.length}</h4>
        <p className="field-hint">{networkId} · {adopted ? 'Settings active' : 'Activation unconfirmed'}
          {records && devices && <> · Checked {new Date(records.observedAt).toLocaleTimeString()}</>}</p>
      </div>
      {hostId && hasKeys && <Button type="button" disabled={!devices && !failed} onClick={() => setRefresh(n => n + 1)}>Refresh activity</Button>}
    </header>
    {removed && <p role="status">{adopted ? 'Key removed from this network.' : 'Removal saved. Activation unconfirmed.'}</p>}
    {hasKeys && <>
      {local && !devices && <p role="status">{hostId && !failed ? 'Reading device activity…' : 'Device activity unavailable. Verify the full public key before removing it.'}</p>}
      <TextInput type="search" aria-label="Find a saved access key" placeholder="Name, public key or fingerprint" value={query} onChange={event => setQuery(event.target.value)} />
      {!visible.length && <p role="status">No matching saved key.</p>}
      <ul className="mesh-saved-keys" aria-label="Saved access keys">{visible.map(({ key, fingerprint, device }) =>
        <li key={key}>
          <div>
            <strong><bdi>{device?.name ?? 'Access key'}</bdi></strong>
            <code>{fingerprint.slice(7, 15)}…{fingerprint.slice(-8)}</code>
            {device ? <span>{device.status}</span> : devices && <span>No matching device record</span>}
          </div>
          <Button type="button" disabled={busy} onClick={() => setSelected(key)}>{pendingKey === key ? 'Checking removal…' : 'Remove key…'}</Button>
          <details><summary>Verify key</summary>
            <dl className="mesh-peer-preview"><dt>Public key</dt><dd><code>{key}</code></dd>
              <dt>Fingerprint</dt><dd><code>{fingerprint}</code></dd></dl>
          </details>
        </li>)}</ul>
    </>}
    {choice && <ConfirmationDialog open title="Remove this access key?"
      subject={<><bdi>{choice.device?.name ?? 'Access key'}</bdi> · <code>{choice.fingerprint.slice(7, 15)}…{choice.fingerprint.slice(-8)}</code>
        <span className="mesh-device-approval-fingerprint">Network <bdi>{networkId}</bdi> · Core <code>{settings.owner.runtimeId}</code></span>
        <span className="mesh-device-approval-fingerprint">Public key<code>{choice.key}</code></span>
        <span className="mesh-device-approval-fingerprint">Fingerprint<code>{choice.fingerprint}</code></span></>}
      description="This key will lose access to this Core through this network. Other networks, paired device records and agent sessions are kept."
      confirmDisabled={busy} confirmLabel="Remove key" onCancel={() => setSelected(undefined)}
      onConfirm={() => { setSelected(undefined); void onRemove(choice.key) }} />}
  </div>
}
