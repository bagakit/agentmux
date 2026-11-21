import { Button } from '@agentmux/client-ui/components/Button'
import { useEffect, useState } from 'react'
import type { HostRouteEdge } from '@agentmux/core/host-route'
import { api } from '../../lib/api'
import { MeshPathsPane } from './MeshPathsPane'
import { ClusterMachinesPane } from './ClusterMachinesPane'
import type { SettingsPaneProps } from './settings-catalog'
import { useAppStore } from '../../store'
import './cluster-settings.css'

/** One overview for the visible network, with links to each original owner. */
export function MeshSettingsPane({ config, active, onNavigate }: SettingsPaneProps) {
  const separateRuntimeId = useAppStore(state => state.meshGatewayRuntimeId) ?? undefined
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
    <header className="cluster-overview-header">
      <div><h2>Network overview</h2><p>Explore your network, the paths it uses, and the machines you’ve saved.</p></div>
      <div className="cluster-actions">
        <Button type="button" variant="primary" onClick={() => onNavigate('remote-execution', 'mesh-join')}>Connect to a Relay Gateway</Button>
        <Button type="button" onClick={() => onNavigate('remote-execution', 'mesh-access-work')}>Open a device</Button>
        <a className="cluster-inline-link" href="#cluster-machine-resources" onClick={event => {
          event.preventDefault()
          const machines = event.currentTarget.closest('.cluster-workspace')?.querySelector<HTMLElement>('[data-settings-field="mesh-machines"]')
          machines?.scrollIntoView?.({ block: 'start' })
          machines?.focus({ preventScroll: true })
        }}>Machines <span aria-hidden="true">↓</span></a>
      </div>
    </header>
    <MeshPathsPane key={separateRuntimeId ?? 'original'} separateRuntimeId={separateRuntimeId} active={active}
      hosts={config.hosts} locations={config.meshMapLocations} onDevice={openConnection} onReachableRelayChange={setReachableRelay}
      onGateway={() => onNavigate('network-node', separateRuntimeId ? 'mesh-separate-gateway' : 'mesh-configuration')} />
    <ClusterMachinesPane hosts={config.hosts} active={active} relayEdges={relayEdges} relayIssue={reachableRelay || relayEdges.length ? relayIssue : ''}
      reachableRelay={!separateRuntimeId && reachableRelay} onRefreshRoutes={() => setRouteRefresh(refresh => refresh + 1)}
      onAddDevice={() => onNavigate('network-node', 'add-ssh')}
      onConnections={openConnection} />
  </div>
}
