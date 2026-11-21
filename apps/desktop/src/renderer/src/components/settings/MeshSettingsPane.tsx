import { Button } from '@agentmux/client-ui/components/Button'
import { useEffect, useMemo, useState } from 'react'
import type { HostRouteEdge } from '@agentmux/core/host-route'
import { api } from '../../lib/api'
import { MeshPathsPane } from './MeshPathsPane'
import { MeshDeviceAccess } from './MeshDeviceAccess'
import { savedMeshDevices } from './MeshSavedDevices'
import { ClusterMachinesPane } from './ClusterMachinesPane'
import type { SettingsPaneProps } from './settings-catalog'
import { useAppStore } from '../../store'
import './cluster-settings.css'

/** One overview for the visible network, with links to each original owner. */
export function MeshSettingsPane({ config, active, onNavigate }: SettingsPaneProps) {
  const separateRuntimeId = useAppStore(state => state.meshGatewayRuntimeId) ?? undefined
  const links = useAppStore(state => state.meshDeviceLinks)
  const devices = useMemo(() => savedMeshDevices(links.saved, links.bindings), [links.saved, links.bindings])
  const [adding, setAdding] = useState(false)
  const [relayLink, setRelayLink] = useState(false)
  const [relayEdges, setRelayEdges] = useState<HostRouteEdge[]>([])
  const [relayIssue, setRelayIssue] = useState('')
  const [reachableRelay, setReachableRelay] = useState(false)
  const [routeRefresh, setRouteRefresh] = useState(0)
  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    void api.hostRoutes.call({ hostId: 'local' }, 'route.edges', {}, controller.signal).then(({ edges }) => {
      if (!controller.signal.aborted) { setRelayEdges(edges.filter(edge => edge.kind === 'relay')); setRelayIssue('') }
    }).catch(cause => {
      if (!controller.signal.aborted) setRelayIssue(cause instanceof Error ? cause.message : String(cause))
    })
    return () => controller.abort()
  }, [active, routeRefresh])
  const openConnection = (hostId: string) => onNavigate('network-node', 'connection', hostId)
  return <div className="cluster-workspace cluster-overview" data-cluster-page="mesh">
    <ClusterMachinesPane hosts={config.hosts} devices={devices} active={active} relayEdges={relayEdges}
      relayIssue={reachableRelay || relayEdges.length ? relayIssue : ''}
      reachableRelay={!separateRuntimeId && reachableRelay} onRefreshRoutes={() => setRouteRefresh(refresh => refresh + 1)}
      onShareDevice={() => onNavigate('remote-execution', 'mesh-share')}
      onAddDevice={() => { setAdding(!adding); setRelayLink(false) }}
      addDeviceContent={adding ? <div className="cluster-add-device-options">
        <div className="cluster-actions" role="group" aria-label="Connection method">
          <Button type="button" data-mesh-add="relay" aria-pressed={relayLink} aria-expanded={relayLink} onClick={() => setRelayLink(!relayLink)}>Relay access link</Button>
          <Button type="button" data-mesh-add="ssh" onClick={() => onNavigate('network-node', 'add-ssh')}>SSH</Button>
          <Button type="button" data-mesh-add="tailcat" onClick={() => onNavigate('network-node', 'add-tailcat')}>Tailcat</Button>
        </div>
        {relayLink ? <MeshDeviceAccess embedded /> : null}
      </div> : null}
      onConnections={openConnection} />
    <div className="cluster-actions cluster-overview-header cluster-mesh-gateway-actions">
      <Button type="button" className="mesh-gateway-join-action" onClick={() => onNavigate('remote-execution', 'mesh-join')}>Connect to a Relay Gateway</Button>
    </div>
    <MeshPathsPane key={separateRuntimeId ?? 'original'} separateRuntimeId={separateRuntimeId} active={active}
      hosts={config.hosts} locations={config.meshMapLocations} onDevice={openConnection} onReachableRelayChange={setReachableRelay}
      onGateway={() => onNavigate('network-node', separateRuntimeId ? 'mesh-separate-gateway' : 'mesh-configuration')} />
  </div>
}
