import { Button } from '@agentmux/client-ui/components/Button'
import { useEffect, useMemo, useState } from 'react'
import type { HostRouteEdge } from '@agentmux/core/host-route'
import { api } from '../../lib/api'
import { MeshDeviceAccess } from './MeshDeviceAccess'
import { savedMeshDevices, verifySavedDeviceIdentity, visitSavedDeviceRoutes } from '../../lib/saved-mesh-devices'
import { ClusterMachinesPane } from './ClusterMachinesPane'
import type { SettingsPaneProps } from './settings-catalog'
import { useAppStore } from '../../store'
import './cluster-settings.css'

export function DevicesSettingsPane({ config, active, onNavigate, navigationRequest }: SettingsPaneProps) {
  const links = useAppStore(state => state.meshDeviceLinks)
  const devices = useMemo(() => savedMeshDevices(links.saved, links.bindings), [links.saved, links.bindings])
  const unreadableLinks = links.saved.length - devices.reduce((total, device) => total + device.routes.length, 0)
  const [adding, setAdding] = useState(false)
  const [relayLink, setRelayLink] = useState(false)
  const [relayEdges, setRelayEdges] = useState<HostRouteEdge[]>([])
  const [relayIssue, setRelayIssue] = useState('')
  const [routeRefresh, setRouteRefresh] = useState(0)
  const [pairedChecks, setPairedChecks] = useState<ReadonlySet<string>>()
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
  useEffect(() => {
    if (!active || links.saved.length === 0) return
    const controller = new AbortController()
    setPairedChecks(undefined)
    void visitSavedDeviceRoutes(links.saved, controller.signal, async (_device, link) => {
      try {
        const id = await verifySavedDeviceIdentity(link, controller.signal)
        if (!id) return false
        setPairedChecks(current => new Set(current).add(id))
        return true
      } catch { return false }
    })
    return () => controller.abort()
  }, [active, links.saved, routeRefresh])
  return <div className="cluster-workspace cluster-devices" data-cluster-page="devices">
    <ClusterMachinesPane hosts={config.hosts} devices={devices} active={active} reveal={navigationRequest} relayEdges={relayEdges} pairedChecks={pairedChecks}
      relayIssue={relayIssue} onRefreshRoutes={() => setRouteRefresh(refresh => refresh + 1)}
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
    {unreadableLinks > 0 ? <p role="status" className="field-hint">{unreadableLinks === 1
      ? 'A saved device link needs its original complete address.'
      : `${unreadableLinks} saved device links need their original complete addresses.`}</p> : null}
  </div>
}
