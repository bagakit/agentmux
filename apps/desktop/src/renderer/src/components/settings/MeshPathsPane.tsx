import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MeshNetworkInspection, MeshNetworkSettings } from '@agentmux/core/mesh-network'
import { Button } from '@agentmux/client-ui/components/Button'
import type { HostConfig } from '../../../../shared/contracts'
import { meshLocationValue, meshPeerLocationKey, type MeshMapLocations } from '../../../../shared/mesh-map-locations'
import { api } from '../../lib/api'
import { useMeshDeviceLocations } from './use-mesh-device-locations'
import { savedDeviceLabel, savedMeshDevices } from '../../lib/saved-mesh-devices'
import { MeshNetworkMap } from './MeshNetworkMap'
import { MeshLocationsPanel, type MapAnnotationTarget } from './MeshLocationsPanel'
import { meshPeerLabel, meshTopologyModel } from './mesh-topology'
import { SettingsRefreshButton, useSettingsObservation, useSettingsObservationActive } from './SettingsObservation'
import { useAppStore } from '../../store'
import type { MeshDomainObservation } from './mesh-domain-observation'
import './mesh-paths.css'

/** The mesh-paths discovery address opens the continuous Mesh overview, never a second network owner. */
export function MeshPathsPane({ active, hosts, locations, separateRuntimeId, observed, initialPeerId, directoryReading, directoryStale, onRefreshDirectory, onGateway, onDevice, onSavedDevice }: {
  active: boolean
  hosts: readonly HostConfig[]
  locations?: MeshMapLocations | undefined
  separateRuntimeId?: string | undefined
  observed?: MeshDomainObservation | undefined
  initialPeerId?: string | undefined
  directoryStale?: boolean | undefined
  directoryReading?: boolean | undefined
  onRefreshDirectory?: (() => void) | undefined
  onGateway: () => void
  onDevice: (hostId: string) => void
  onSavedDevice: (id: string) => void
}) {
  const [editingLocation, editLocation] = useState<MapAnnotationTarget>()
  const peerLocations = useAppStore(state => state.config?.meshNetworkMapLocations)
  const links = useAppStore(state => state.meshDeviceLinks)
  const devices = useMemo(() => savedMeshDevices(links.saved, links.bindings), [links.saved, links.bindings])
  const locationEditor = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (active && editingLocation !== undefined) locationEditor.current?.scrollIntoView({ block: 'nearest' })
  }, [active, editingLocation])
  const [originalSnapshot, setSnapshot] = useState<MeshNetworkInspection>(), source = useRef<MeshNetworkInspection | undefined>(undefined)
  const [settings, setSettings] = useState<MeshNetworkSettings>()
  const [settingsIssue, setSettingsIssue] = useState('')
  const observing = useSettingsObservationActive(active)
  const [originalIssue, setIssue] = useState(''), [revision, setRevision] = useState(0)
  const snapshot = observed ? observed.snapshot : originalSnapshot
  const issue = directoryStale ? 'The network directory could not be refreshed.' : observed ? observed.issue : originalIssue
  const domain = observed?.summary.domain
  const observe = useCallback(async (signal: AbortSignal) => {
    const options = { signal, ...(separateRuntimeId ? { separateRuntimeId } : {}) }
    const network = domain ? undefined : api.mesh.call('mesh.inspect', {}, options).then(next => {
      if (signal.aborted) return
      if (source.current && source.current.owner.runtimeId !== next.owner.runtimeId) throw Error('Another Core answered this network read. The original network view is retained.')
      if (source.current) setRevision(value => value + 1)
      source.current = next; setSnapshot(next); setIssue('')
    }).catch(cause => {
      if (signal.aborted) return
      setIssue(cause instanceof Error ? cause.message : String(cause))
    })
    const configuration = api.mesh.call('settings.mesh.inspect', domain ? { domain } : {}, options).then(next => {
      if (!signal.aborted) { setSettings(next); setSettingsIssue('') }
    }).catch(cause => { if (!signal.aborted) setSettingsIssue(cause instanceof Error ? cause.message : String(cause)) })
    await Promise.all([network, configuration])
  }, [domain, separateRuntimeId])
  const { reading: busy, refresh } = useSettingsObservation(observing, observe)
  const [geographicVisible, setGeographicVisible] = useState(true)
  const observedLocations = useMeshDeviceLocations(hosts, observing && geographicVisible, observed ? snapshot?.observedAt ?? 0 : revision,
    !meshLocationValue(locations, 'local'), snapshot?.network?.networkId)
  const sameOwner = !snapshot || snapshot.owner.runtimeId === settings?.owner.runtimeId
    && snapshot.owner.ownerInstanceId === settings.owner.ownerInstanceId
  const savedTargets = sameOwner ? settings?.configuration.peers : undefined
  const savedIssue = settingsIssue || (settings && !sameOwner ? 'The saved settings belong to another Core instance.' : '')
  const savedHosts = useMemo(() => hosts.filter(host => host.kind === 'ssh'), [hosts])
  const networkId = snapshot?.network?.networkId
  const targets = useMemo((): MapAnnotationTarget[] => [
    ...devices.map(device => ({ field: 'meshNetworkMapLocations' as const, key: device.id, label: savedDeviceLabel(device) })),
    ...hosts.map(host => ({ field: 'meshMapLocations' as const, key: host.id, label: host.label, local: host.kind === 'local' })),
    ...(networkId ? meshTopologyModel(snapshot).peers.filter(peer => !peer.own).map(peer => ({
      field: 'meshNetworkMapLocations' as const, key: meshPeerLocationKey(networkId, peer.id), label: meshPeerLabel(peer),
    })) : []),
  ], [devices, hosts, snapshot, networkId])
  const editHost = (id: string) => editLocation(targets.find(t => t.field === 'meshMapLocations' && t.key === id))
  const editPeer = (id: string) => editLocation(targets.find(t => t.field === 'meshNetworkMapLocations' && networkId && t.key === meshPeerLocationKey(networkId, id)))
  const actions = <><Button type="button" aria-expanded={editingLocation !== undefined} onClick={() => { const local = hosts.find(host => host.kind === 'local'); if (local) editHost(local.id) }}>My map annotations</Button>
    <SettingsRefreshButton label="Refresh network" reading={busy || directoryReading === true} onRefresh={() => { onRefreshDirectory?.(); refresh() }} /></>
  const network = issue || !snapshot ? 'Unknown' : { active: 'Active', disabled: 'Disabled', starting: 'Starting', unavailable: 'Unavailable' }[snapshot.apply.state]
  const currentNetwork = issue ? undefined : snapshot?.network
  const connected = currentNetwork?.peers.filter(peer => peer.state === 'connected').length
  const membership = currentNetwork?.membership
  const memberCount = membership?.members.length ?? 0
  return <section className="mesh-paths-pane" aria-label="Mesh network overview" data-settings-field="mesh-paths">
    <dl className="cluster-network-facts" aria-label="Current network participation">
      <div><dt>Network identity</dt><dd>{separateRuntimeId ? 'Separate Mesh identity' : 'This Mac'}</dd></div>
      <div><dt>Participation</dt><dd>{network}{currentNetwork?.networkId ? <small title={currentNetwork.networkId}>{currentNetwork.networkId}</small> : null}</dd></div>
      <div><dt>Direct neighbors</dt><dd>{connected ?? 'Unobserved'}</dd></div>
      <div><dt>{issue && snapshot ? 'Last confirmed' : 'Last check'}</dt><dd>{snapshot
        ? <time dateTime={new Date(snapshot.observedAt).toISOString()}>{new Date(snapshot.observedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>
        : busy ? 'Reading…' : 'Unavailable'}</dd></div>
    </dl>
    {currentNetwork?.state === 'active' ? <p className="mesh-paths-scope">{membership
      ? <><strong>{memberCount} signed group {memberCount === 1 ? 'member' : 'members'}.</strong> Open members from Devices when a route is available.</>
      : <><strong>Manual peer network.</strong> This Mac verifies paths using its saved peer approvals. The map may list other peers.</>}</p> : null}
    {issue ? <div className="mesh-paths-issue" role="status"><strong>Network observation unavailable.</strong><p>{snapshot ? 'Showing the last confirmed network. Refresh to check again.' : 'Use Refresh network to check again.'}</p><details><summary>Read details</summary><p>{issue}</p></details></div> : null}
    <div ref={locationEditor} hidden={editingLocation === undefined}>
      <MeshLocationsPanel targets={targets} peerLocations={peerLocations} locations={locations} active={active} editing={editingLocation} onEdit={editLocation} />
    </div>
    <MeshNetworkMap devices={devices} initialPeerId={initialPeerId} onSavedDevice={onSavedDevice} onEndpointLocation={id => editLocation(targets.find(t => t.field === 'meshNetworkMapLocations' && t.key === id))}
      onGeographicViewChange={setGeographicVisible} observedLocations={observedLocations} snapshot={snapshot} active={observing} actions={actions} localClient
      hosts={savedHosts} locations={locations} onLocation={editHost} onPeerLocation={editPeer} peerLocations={peerLocations} onDevice={onDevice} onGateway={onGateway} savedTargets={savedTargets} savedIssue={savedIssue} reading={busy && !snapshot} stale={Boolean(issue && snapshot)} />
  </section>
}
