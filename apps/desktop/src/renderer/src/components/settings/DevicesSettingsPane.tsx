import { Button } from '@agentmux/client-ui/components/Button'
import { useCallback, useMemo, useState } from 'react'
import type { HostRouteEdge } from '@agentmux/core/host-route'
import type { MeshNetworkInspection } from '@agentmux/core/mesh-network'
import { api } from '../../lib/api'
import { MeshDeviceAccess } from './MeshDeviceAccess'
import { savedMeshDevices, verifySavedDeviceIdentity, visitSavedDeviceRoutes } from '../../lib/saved-mesh-devices'
import { ClusterMachinesPane } from './ClusterMachinesPane'
import { useSettingsObservation, useSettingsObservationActive } from './SettingsObservation'
import { meshPeerLabel, meshPeerState, meshTopologyModel } from './mesh-topology'
import type { SettingsPaneProps } from './settings-catalog'
import { useAppStore } from '../../store'
import { separateNodePublicationPrefix } from '../SettingsNavigation'
import './cluster-settings.css'

export function DevicesSettingsPane({ config, active, onNavigate, navigationRequest }: SettingsPaneProps) {
  const links = useAppStore(state => state.meshDeviceLinks)
  const separateMeshRuntime = useAppStore(state => state.meshGatewayRuntimeId)
  const devices = useMemo(() => savedMeshDevices(links.saved, links.bindings), [links.saved, links.bindings])
  const unreadableLinks = links.saved.length - devices.reduce((total, device) => total + device.routes.length, 0)
  const [adding, setAdding] = useState(false)
  const [relayLink, setRelayLink] = useState(false)
  const [relayEdges, setRelayEdges] = useState<HostRouteEdge[]>([])
  const [relayIssue, setRelayIssue] = useState('')
  const [resourceRefresh, setResourceRefresh] = useState(0)
  const [mesh, setMesh] = useState<{ separateRuntime: string | null; snapshot: MeshNetworkInspection }>()
  const [meshIssue, setMeshIssue] = useState('')
  const [pairedChecks, setPairedChecks] = useState<ReadonlySet<string>>()
  const observing = useSettingsObservationActive(active)
  const observe = useCallback(async (signal: AbortSignal) => {
    setResourceRefresh(refresh => refresh + 1)
    const network = api.mesh.call('mesh.inspect', {}, { signal, ...(separateMeshRuntime ? { separateRuntimeId: separateMeshRuntime } : {}) })
      .then(snapshot => {
        if (signal.aborted) return
        setMesh({ separateRuntime: separateMeshRuntime, snapshot })
        setMeshIssue('')
      }, cause => { if (!signal.aborted) setMeshIssue(cause instanceof Error ? cause.message : String(cause)) })
    const routes = api.hostRoutes.call({ hostId: 'local' }, 'route.edges', {}, signal).then(({ edges }) => {
      if (!signal.aborted) { setRelayEdges(edges.filter(edge => edge.kind === 'relay')); setRelayIssue('') }
    }).catch(cause => {
      if (!signal.aborted) setRelayIssue(cause instanceof Error ? cause.message : String(cause))
    })
    const verified = new Set<string>()
    const pairing = visitSavedDeviceRoutes(links.saved, signal, async (_device, link) => {
      try {
        const id = await verifySavedDeviceIdentity(link, signal)
        if (!id) return false
        verified.add(id)
        return true
      } catch { return false }
    }).then(() => {
      if (!signal.aborted) setPairedChecks(verified)
    })
    await Promise.all([network, routes, pairing])
  }, [links.saved, separateMeshRuntime])
  const { reading, refresh } = useSettingsObservation(observing, observe)
  const matchingMesh = mesh?.separateRuntime === separateMeshRuntime &&
    (!separateMeshRuntime || mesh.snapshot.owner.runtimeId === separateMeshRuntime) ? mesh.snapshot : undefined
  const discovered = useMemo(() => meshTopologyModel(matchingMesh), [matchingMesh])
  const remotePeers = discovered.peers.filter(peer => !peer.own)
  const reachablePeers = new Set(discovered.routes.map(route => route.originPeerId))
  return <div className="cluster-workspace cluster-devices" data-cluster-page="devices">
    <ClusterMachinesPane hosts={config.hosts} devices={devices} active={observing} reveal={navigationRequest} relayEdges={relayEdges} pairedChecks={pairedChecks}
      relayIssue={relayIssue} directoryReading={reading} refreshRevision={resourceRefresh} onRefreshDirectory={refresh}
      separateMeshRuntime={separateMeshRuntime} onSeparateNode={separateMeshRuntime ? () => onNavigate('network-node', separateNodePublicationPrefix + separateMeshRuntime) : undefined}
      onShareDevice={() => onNavigate('remote-execution', 'mesh-share')}
      onAddDevice={() => { setAdding(!adding); setRelayLink(false) }}
      addDeviceContent={adding ? <div className="cluster-add-device-options">
        <div className="cluster-actions" role="group" aria-label="Connection method">
          <Button type="button" data-mesh-add="relay" className={relayLink ? 'small-button--active' : undefined}
            aria-pressed={relayLink} aria-expanded={relayLink} onClick={() => setRelayLink(!relayLink)}>Relay access link</Button>
          <Button type="button" data-mesh-add="ssh" onClick={() => onNavigate('network-node', 'add-ssh')}>SSH</Button>
          <Button type="button" data-mesh-add="tailcat" onClick={() => onNavigate('network-node', 'add-tailcat')}>Tailcat</Button>
        </div>
        {relayLink ? <MeshDeviceAccess /> : null}
      </div> : null}
      onConnections={hostId => onNavigate('network-node', 'connection', hostId)} />
    {remotePeers.length || meshIssue ? <section className="cluster-machine-details" aria-label="Discovered Mesh nodes">
      <header className="cluster-machine-detail-heading"><h4>Discovered on {matchingMesh?.network?.networkId ?? 'Mesh'}</h4>
        {remotePeers.length ? <Button onClick={() => onNavigate('hosts')}>View in Mesh</Button> : null}
      </header>
      {meshIssue ? <details className="field-hint"><summary>Mesh discovery unavailable</summary>{meshIssue}</details> : null}
      <ul className="cluster-machine-paths">
        {remotePeers.map(peer => <li key={peer.id} className="cluster-machine-path">
          <span className="cluster-machine-path-label"><strong>{meshPeerLabel(peer)}</strong><small>{meshPeerState(peer)}</small></span>
          <small>{reachablePeers.has(peer.id) ? 'Endpoint path observed' : 'No endpoint path observed'}</small>
        </li>)}
      </ul>
    </section> : null}
    {unreadableLinks > 0 ? <p role="status" className="field-hint">{unreadableLinks === 1
      ? 'A saved device link needs its original complete address.'
      : `${unreadableLinks} saved device links need their original complete addresses.`}</p> : null}
  </div>
}
