import { Button } from '@agentmux/client-ui/components/Button'
import { useCallback, useMemo, useState } from 'react'
import type { HostRouteEdge } from '@agentmux/core/host-route'
import { savedDeviceLinkTarget } from '../../../../shared/mesh-device-link'
import type { MeshNetworkInspection } from '@agentmux/core/mesh-network'
import { api } from '../../lib/api'
import { MeshDeviceAccess } from './MeshDeviceAccess'
import { savedMeshDevices, verifySavedDeviceIdentity, visitSavedDeviceRoutes } from '../../lib/saved-mesh-devices'
import { ClusterMachinesPane } from './ClusterMachinesPane'
import { useSettingsObservation, useSettingsObservationActive } from './SettingsObservation'
import { meshRouteId, meshPeerLabel, meshPeerState, meshTopologyModel, shortMeshIdentity } from './mesh-topology'
import { observeMeshDomains, retainDomainObservations, type MeshDomainDirectory } from './mesh-domain-observation'
import type { SettingsPaneProps } from './settings-catalog'
import { useAppStore } from '../../store'
import { separateNodePublicationPrefix } from '../SettingsNavigation'
import './cluster-settings.css'

type DomainDeviceRoute = ReturnType<typeof meshTopologyModel>['routes'][number]

function meshDomainDeviceRows(directory: MeshDomainDirectory) {
  const rows = new Map<string, { label: string; connections: { domain: string; state: string; route?: DomainDeviceRoute; owner: MeshNetworkInspection['owner'] }[] }>()
  for (const { summary, snapshot, issue } of directory.domains) {
    if (!snapshot) continue
    const model = meshTopologyModel(snapshot)
    const names = new Map(model.peers.map(peer => [peer.id, meshPeerLabel(peer)]))
    const routes = new Map<string, DomainDeviceRoute[]>()
    for (const route of model.routes) {
      if (!route.endpoint) continue
      const local = routes.get(route.originPeerId) ?? []
      local.push(route)
      routes.set(route.originPeerId, local)
    }
    for (const peer of model.peers) {
      if (peer.own) continue
      const endpoints = routes.get(peer.id)
      for (const route of endpoints ?? [undefined]) {
        const identity = route?.endpoint
        const id = route && identity ? JSON.stringify([identity.runtimeId, route.serverId, identity.daemonPublicKeyB64]) : JSON.stringify([summary.domain, peer.id])
        const relays = route?.path.slice(1, -1).map(id => names.get(id) ?? shortMeshIdentity(id)) ?? []
        const path = route ? relays.length ? `Mesh via ${relays.join(' → ')}` : 'Mesh direct' : 'No endpoint path observed'
        const state = issue && route ? 'Last observed · ' + path : issue ? 'Observation unavailable' : path
        const row = rows.get(id) ?? { label: meshPeerLabel(peer), connections: [] }
        row.connections.push({ domain: summary.domain, state, owner: snapshot.owner,
          ...(route && snapshot.network?.membership ? { route } : {}) })
        rows.set(id, row)
      }
    }
  }
  return rows
}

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
  const [mesh, setMesh] = useState<{ separateRuntime: string | null; original?: MeshNetworkInspection; separate?: MeshNetworkInspection }>()
  const [meshSource, setMeshSource] = useState<'original' | 'separate'>('separate')
  const [meshIssue, setMeshIssue] = useState('')
  const [domainDirectory, setDomainDirectory] = useState<MeshDomainDirectory>()
  const [domainIssue, setDomainIssue] = useState('')
  const [meshOpening, setMeshOpening] = useState<{ routeId: string; pending: boolean; issue?: string }>()
  const [pairedChecks, setPairedChecks] = useState<ReadonlySet<string>>()
  const observing = useSettingsObservationActive(active)
  const observe = useCallback(async (signal: AbortSignal) => {
    setResourceRefresh(refresh => refresh + 1)
    const network = (async () => {
      const read = (runtimeId?: string) => api.mesh.call('mesh.inspect', {}, { signal, ...(runtimeId ? { separateRuntimeId: runtimeId } : {}) })
      const original = read()
      const separate = separateMeshRuntime ? read(separateMeshRuntime) : Promise.resolve(undefined)
      const [local, alternate] = await Promise.allSettled([original, separate])
      if (signal.aborted) return
      const localSnapshot = local.status === 'fulfilled' ? local.value : undefined
      const separateSnapshot = alternate.status === 'fulfilled' && alternate.value?.owner.runtimeId === separateMeshRuntime ? alternate.value : undefined
      setMesh({ separateRuntime: separateMeshRuntime, ...(localSnapshot ? { original: localSnapshot } : {}),
        ...(separateSnapshot ? { separate: separateSnapshot } : {}) })
      const failure = separateMeshRuntime ? alternate : local
      setMeshIssue(failure.status === 'rejected' ? failure.reason instanceof Error ? failure.reason.message : String(failure.reason) : '')
    })()
    const domains = observeMeshDomains(signal).then(next => {
      if (!signal.aborted) { setDomainDirectory(previous => retainDomainObservations(previous, next)); setDomainIssue('') }
    }).catch(cause => {
      if (!signal.aborted) setDomainIssue(cause instanceof Error ? cause.message : String(cause))
    })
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
    await Promise.all([network, domains, routes, pairing])
  }, [links.saved, separateMeshRuntime])
  const { reading, refresh } = useSettingsObservation(observing, observe)
  const currentSources = mesh?.separateRuntime === separateMeshRuntime ? mesh : undefined
  const original = currentSources?.original, separate = currentSources?.separate
  const activeGroup = (snapshot?: MeshNetworkInspection) =>
    snapshot?.apply.state === 'active' && (snapshot.network?.membership?.validUntil ?? 0) > Date.now()
  const mainGroup = activeGroup(original), separateGroup = activeGroup(separate)
  const samePeer = Boolean(original?.identity && original.identity.peerId === separate?.identity?.peerId)
  const hasIndependentSources = Boolean(mainGroup && separateGroup && !samePeer)
  const observeSeparate = Boolean(separateMeshRuntime && (
    mainGroup !== separateGroup ? separateGroup :
    hasIndependentSources ? meshSource === 'separate' :
    separate && (!samePeer || original?.network?.state !== 'active')
  ))
  const matchingMesh = observeSeparate ? separate : original
  const discovered = useMemo(() => meshTopologyModel(matchingMesh), [matchingMesh])
  const remotePeers = discovered.peers.filter(peer => !peer.own)
  const reachablePeers = new Set(discovered.routes.map(route => route.originPeerId))
  const group = matchingMesh?.network?.membership
  const groupMembers = new Set(group?.members)
  const groupRoutes = new Map<string, typeof discovered.routes>()
  for (const route of discovered.routes) {
    if (!route.endpoint) continue
    const routes = groupRoutes.get(route.originPeerId) ?? []
    routes.push(route)
    groupRoutes.set(route.originPeerId, routes)
  }
  async function openGroupDevice(route: DomainDeviceRoute, scope?: { domain: string; owner: MeshNetworkInspection['owner'] }) {
    const target = route.endpoint, networkId = scope?.domain ?? matchingMesh?.network?.networkId
    const owner = scope?.owner ?? matchingMesh?.owner
    if (!target || !networkId || !owner) return
    const routeId = scope ? JSON.stringify([scope.domain, meshRouteId(route)]) : meshRouteId(route)
    setMeshOpening({ routeId, pending: true })
    try {
      const receipt = await api.mesh.call('mesh.group.link', { networkId, ...(scope ? { domain: scope.domain } : {}), peerId: route.originPeerId, serverId: route.serverId, ...target }, {
        expectedOwner: owner, ...(!scope && observeSeparate && separateMeshRuntime ? { separateRuntimeId: separateMeshRuntime } : {}),
      })
      const result = await api.ui.openMeshDevice(savedDeviceLinkTarget(receipt.url, target.runtimeId))
      if (result && 'unavailable' in result) throw new Error(result.unavailable)
      setMeshOpening(undefined)
    } catch (cause) {
      setMeshOpening({ routeId, pending: false, issue: cause instanceof Error ? cause.message : String(cause) })
    }
  }
  const meshDevices = remotePeers.length || meshIssue || mainGroup || separateGroup ? <section className={group ? 'cluster-machine-details cluster-mesh-group' : 'cluster-machine-details'} aria-label={group ? 'Mesh group devices' : 'Discovered Mesh nodes'}>
    <header className="cluster-machine-detail-heading"><h4>{group ? 'Mesh group devices' : `Discovered on ${matchingMesh?.network?.networkId ?? 'Mesh'}`}</h4>
      {remotePeers.length ? <Button onClick={() => onNavigate('hosts')}>View in Mesh</Button> : null}
    </header>
    {mainGroup || separateGroup ? <small className="field-hint">
      {matchingMesh?.network?.networkId} · {observeSeparate ? 'Separate Mesh identity' : 'This Mac'}
    </small> : null}
    {hasIndependentSources ? <div role="group" aria-label="Mesh observation source">
      <Button type="button" aria-pressed={!observeSeparate} onClick={() => setMeshSource('original')}>This Mac</Button>
      <Button type="button" aria-pressed={observeSeparate} onClick={() => setMeshSource('separate')}>Separate Mesh identity</Button>
    </div> : null}
    {meshIssue ? <details className="field-hint"><summary>Mesh discovery unavailable</summary>{meshIssue}</details> : null}
    {group && groupRoutes.size > 0 ? <p className="field-hint">The target device checks your access when you connect.</p> : null}
    {group && !remotePeers.length ? <p className="field-hint">No other group members.</p> : null}
    <ul className="cluster-machine-paths">
      {remotePeers.map(peer => {
        const routes = groupRoutes.get(peer.id) ?? []
        const opening = routes.some(route => meshRouteId(route) === meshOpening?.routeId) ? meshOpening : undefined
        const pathState = !reachablePeers.has(peer.id) ? 'No endpoint path observed' :
          !group ? 'Endpoint path observed' : routes.length ? 'Route available' : 'Endpoint identity unconfirmed'
        return <li key={peer.id} className="cluster-machine-path cluster-discovered-device">
          <div className="cluster-discovered-device__identity">
            <strong>{meshPeerLabel(peer)}</strong>
            <small>{groupMembers.has(peer.id) ? 'Group member' : meshPeerState(peer)} · {pathState}</small>
            {opening?.issue ? <small role="status">{opening.issue}</small> : null}
          </div>
          {group && routes.length ? <div className="cluster-machine-path-actions">{routes.map(route => <Button key={meshRouteId(route)} type="button" disabled={meshOpening?.pending}
            onClick={() => void openGroupDevice(route)} aria-label={routes.length > 1 ? 'Remote View for ' + route.endpoint!.runtimeId : undefined}>
            {opening?.pending && opening.routeId === meshRouteId(route) ? 'Opening…' :
              routes.length > 1 ? 'Remote View · ' + route.endpoint!.runtimeId : 'Remote View'}
          </Button>)}</div> : null}
        </li>
      })}
    </ul>
  </section> : null
  const multipleDomains = domainDirectory && domainDirectory.domains.length > 1 ? domainDirectory : undefined
  const domainRows = useMemo(() => multipleDomains ? [...meshDomainDeviceRows(multipleDomains)] : [], [multipleDomains])
  return <div className="cluster-workspace cluster-devices" data-cluster-page="devices">
    {multipleDomains ? <section className="cluster-machine-details cluster-mesh-group" aria-label="Devices across Mesh networks">
      <header className="cluster-machine-detail-heading"><h4>Mesh devices</h4><Button onClick={() => onNavigate('hosts')}>View in Mesh</Button></header>
      {domainIssue ? <details className="field-hint"><summary>Showing the last confirmed Mesh networks</summary>{domainIssue}</details> : null}
      <ul className="cluster-machine-paths">{domainRows.map(([id, row]) => <li key={id} className="cluster-machine-path cluster-discovered-device">
        <div className="cluster-discovered-device__identity"><strong>{row.label}</strong>
          {row.connections.map(({ domain, state, route, owner }) => {
            const key = JSON.stringify([domain, route && meshRouteId(route)])
            const opening = meshOpening?.routeId === key ? meshOpening : undefined
            return <div key={key} className="cluster-machine-path-actions"><small>{domain} · {state}</small>
              {route ? <Button type="button" onClick={() => void openGroupDevice(route, { domain, owner })} disabled={meshOpening?.pending}
                aria-label={`Remote View ${row.label} on ${domain}`}>{opening?.pending ? 'Opening…' : 'Remote View'}</Button> : null}
              {opening?.issue ? <small role="status">{opening.issue}</small> : null}
            </div>
          })}
        </div>
      </li>)}</ul>
    </section> : null}
    {group ? (multipleDomains ? null : meshDevices) : null}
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
    {!group && !multipleDomains ? meshDevices : null}
    {unreadableLinks > 0 ? <p role="status" className="field-hint">{unreadableLinks === 1
      ? 'A saved device link needs its original complete address.'
      : `${unreadableLinks} saved device links need their original complete addresses.`}</p> : null}
  </div>
}
