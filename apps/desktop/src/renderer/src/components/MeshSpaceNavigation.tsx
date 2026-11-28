import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useMemo, useState } from 'react'
import { meshSpaceSourceId, meshSpaceSourcePrefix, type MeshSpaceSource } from '../../../shared/mesh-space-source'
import type { OriginalFolderSpace } from '../../../shared/space-mount'
import { api } from '../lib/api'
import { useAppStore } from '../store'
import { SpaceDisclosure } from './SpaceSectionHeader'
import { SourceFolderNavigation, type useSourceFolderNavigation } from './SourceFolderNavigation'
import { observeMeshDomains, retainDomainObservations, type MeshDomainDirectory } from './settings/mesh-domain-observation'
import { meshPeerLabel, meshTopologyModel } from './settings/mesh-topology'

const MeshIcon = semanticIconComponent('object.network')
const FolderIcon = semanticIconComponent('object.folder')
const DeviceIcon = semanticIconComponent('object.network-wired')
const rootNavigationId = 'space:mesh-devices'

type DevicePath = { source: MeshSpaceSource; hops: number }
type Device = { runtimeId: string; label: string; paths: DevicePath[] }

function directoryDevices(directory: MeshDomainDirectory): Device[] {
  const devices = new Map<string, Device>()
  for (const { summary, snapshot } of directory.domains) {
    if (summary.mode !== 'signed' || !snapshot?.network?.membership) continue
    const model = meshTopologyModel(snapshot)
    const peers = new Map(model.peers.filter(peer => !peer.own).map(peer => [peer.id, peer]))
    const signed = new Set(snapshot.network.membership.members)
    for (const route of model.routes) {
      const peer = peers.get(route.originPeerId), endpoint = route.endpoint
      if (!peer || !endpoint || !signed.has(peer.id) || endpoint.runtimeId === directory.owner.runtimeId) continue
      const device = devices.get(endpoint.runtimeId) ?? { runtimeId: endpoint.runtimeId, label: meshPeerLabel(peer), paths: [] }
      device.paths.push({ source: { domain: summary.domain, peerId: peer.id, serverId: route.serverId, ...endpoint }, hops: route.path.length })
      devices.set(endpoint.runtimeId, device)
    }
  }
  for (const device of devices.values()) device.paths.sort((a, b) => a.hops - b.hops || meshSpaceSourceId(a.source).localeCompare(meshSpaceSourceId(b.source)))
  return [...devices.values()].sort((a, b) => a.label.localeCompare(b.label) || a.runtimeId.localeCompare(b.runtimeId))
}

function describeError(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function MeshDeviceSpaces({ device, query }: { device: Device; query: string }) {
  const [expanded, setExpanded] = useState(false)
  const [chosen, setChosen] = useState<string>()
  const paths = device.paths.map(({ source }) => ({ id: meshSpaceSourceId(source), domain: source.domain }))
  const selected = paths.find(path => path.id === chosen) ?? paths[0]!
  const navId = JSON.stringify([rootNavigationId, device.runtimeId])
  const toggle = () => setExpanded(value => !value)
  return <li className="workspace-folders mesh-space-device">
    <div className="space-section-heading" data-space-entry>
      <SpaceDisclosure expanded={expanded} onToggle={toggle} label={`${expanded ? 'Collapse' : 'Expand'} ${device.label}`} icon={<DeviceIcon size={14} />} />
      <button type="button" className="space-section-label" onClick={toggle} aria-expanded={expanded} data-space-nav={navId} data-space-parent={rootNavigationId} data-space-expanded={expanded}>
        <strong>{device.label}</strong>{!expanded || paths.length === 1 ? <small title={selected.domain}>{selected.domain}</small> : null}
      </button>
    </div>
    {expanded ? <>
      {paths.length > 1 ? <div className="mesh-space-paths" role="group" aria-label={`Mesh paths to ${device.label}`}>
        {paths.map(path => <button key={path.id} type="button" className="small-button" aria-pressed={path.id === selected.id}
          onClick={() => setChosen(path.id)}>{path.domain}</button>)}
      </div> : null}
      <MeshFolderList key={selected.id} hostId={selected.id} deviceLabel={device.label} navId={navId} query={query} />
    </> : null}
  </li>
}

function MeshFolderList({ hostId, deviceLabel, navId, query }: { hostId: string; deviceLabel: string; navId: string; query: string }) {
  const [attempt, setAttempt] = useState(0)
  const [folders, setFolders] = useState<OriginalFolderSpace[]>()
  const [error, setError] = useState<string>()
  const [selected, setSelected] = useState<OriginalFolderSpace>()

  useEffect(() => {
    const controller = new AbortController()
    setError(undefined)
    void api.spaceMounts.call('meshFolders', { hostId }, controller.signal).then(result => {
      if (!controller.signal.aborted) setFolders(result)
    }, cause => { if (!controller.signal.aborted) setError(describeError(cause)) })
    return () => controller.abort()
  }, [attempt, hostId])

  useEffect(() => {
    if (!selected) return
    const { target, resource } = selected
    const original = useAppStore.getState()
    const controller = new AbortController()
    setError(undefined)
    void api.spaceMounts.call('snapshot', { hostId: target.hostId, reference: target.reference }, controller.signal).then(snapshot => {
      if (controller.signal.aborted) return
      if (!snapshot.scope.space || !snapshot.scope.zones.some(zone => zone.zoneId === target.zoneId && zone.workspaceId === target.workspaceId) ||
          !snapshot.scope.bindings.some(binding => binding.zoneId === target.zoneId && binding.spaceId === target.reference.spaceId)) {
        throw new Error('The original workspace changed. Refresh this device’s Spaces.')
      }
      const store = useAppStore.getState()
      if (store.activeWorkspaceId !== original.activeWorkspaceId || store.workbenchSpaceSelection !== original.workbenchSpaceSelection ||
          store.mainSurface !== original.mainSurface) return
      store.observeSpaceMount(target, { snapshot, reading: false })
      store.openOriginalSpaceLocation({ target, resource })
    }).catch(cause => { if (!controller.signal.aborted) setError(describeError(cause)) }).finally(() => {
      if (!controller.signal.aborted) setSelected(undefined)
    })
    return () => controller.abort()
  }, [selected])

  const visibleFolders = folders?.filter(({ resource }) => !query || [deviceLabel, resource.name, resource.path].some(text => text.toLowerCase().includes(query)))
  return <div className="mesh-space-folders" aria-label={`Spaces on ${deviceLabel}`}>
      {error ? <div className="mesh-space-status"><span role="status">{error}</span><button className="small-button" type="button" onClick={() => setAttempt(value => value + 1)}>Refresh Spaces</button></div> : null}
      {!folders && !error ? <p className="space-tree-empty" role="status">Reading original Spaces…</p> : null}
      {folders && !folders.length ? <p className="space-tree-empty">No folder Spaces registered on this device.</p> : null}
      {visibleFolders?.map(({ target, resource }) => {
        const key = JSON.stringify([target.reference.spaceId, target.zoneId])
        return <button key={key} type="button" data-space-entry data-space-nav={JSON.stringify([navId, key])} data-space-parent={navId}
          className="project-rail-row" aria-busy={selected?.target.zoneId === target.zoneId || undefined} title={resource.path} onClick={() => setSelected({ target, resource })}>
          <FolderIcon size={14} aria-hidden="true"/><span className="project-rail-row__identity"><strong>{resource.name}</strong><small>{resource.path}</small></span>
        </button>
      })}
    </div>
}

export function MeshSpaceNavigation({ visible, query, retained }: { visible: boolean; query: string; retained?: ReturnType<typeof useSourceFolderNavigation> }) {
  const [expanded, setExpanded] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [directory, setDirectory] = useState<MeshDomainDirectory>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    if (!visible || !expanded) return
    const controller = new AbortController()
    setError(undefined)
    void observeMeshDomains(controller.signal).then(result => {
      if (!controller.signal.aborted) setDirectory(previous => retainDomainObservations(previous, result))
    }, cause => { if (!controller.signal.aborted) setError(describeError(cause)) })
    return () => controller.abort()
  }, [expanded, visible, attempt])
  const filter = query.trim().toLowerCase()
  const devices = useMemo(() => directory ? directoryDevices(directory) : [], [directory])
  const issue = error ?? directory?.issues?.[0] ?? directory?.domains.find(item => item.summary.mode === 'signed' && item.issue)?.issue
  const savedSources = new Set((retained?.projects ?? []).flatMap(project => project.folders.flatMap(folder =>
    folder.carrierHostId?.startsWith(meshSpaceSourcePrefix) ? [folder.carrierHostId] : [])))
  const toggle = () => setExpanded(value => !value)
  return <nav className="project-list host-folders mesh-space-navigation" aria-label="Mesh devices">
    <div className="space-section-heading" data-space-entry>
      <SpaceDisclosure expanded={expanded} onToggle={toggle} label={`${expanded ? 'Collapse' : 'Expand'} Mesh devices`} icon={<MeshIcon size={14} />} />
      <button type="button" className="space-section-label" onClick={toggle} aria-expanded={expanded} data-space-nav={rootNavigationId} data-space-expanded={expanded}>
        <strong>Mesh devices</strong>
      </button>
    </div>
    {expanded && visible ? <>
      {retained && savedSources.size ? <div className="mesh-space-folders" aria-label="Opened Mesh Spaces">
        <small className="mesh-space-subheading">Opened Spaces</small>
        {[...savedSources].map(hostId => <SourceFolderNavigation key={hostId} navigation={retained} hostId={hostId} />)}
      </div> : null}
      {issue ? <div className="mesh-space-status"><span role="status">{issue}</span><button className="small-button" type="button" onClick={() => setAttempt(value => value + 1)}>Refresh devices</button></div> : null}
      {!directory && !issue ? <p className="space-tree-empty" role="status">Reading Mesh devices…</p> : null}
      {directory && !devices.length && !issue ? <p className="space-tree-empty">No devices observed in a signed Mesh group. <button className="small-button" type="button" onClick={() => setAttempt(value => value + 1)}>Refresh devices</button></p> : null}
      <ul className="mesh-space-devices">{devices.map(device => <MeshDeviceSpaces key={device.runtimeId} device={device} query={filter} />)}</ul>
    </> : null}
  </nav>
}
