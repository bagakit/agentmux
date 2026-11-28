import { SemanticIcon, semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useState } from 'react'
import { meshSpaceSourcePrefix } from '../../../shared/mesh-space-source'
import type { OriginalFolderSpace } from '../../../shared/space-mount'
import { api } from '../lib/api'
import { useAppStore } from '../store'
import { SpaceDisclosure } from './SpaceSectionHeader'
import { SourceFolderNavigation, type useSourceFolderNavigation } from './SourceFolderNavigation'
import { observeMeshDomains, retainDomainObservations, type MeshDomainDirectory } from './settings/mesh-domain-observation'
import { directoryDevices, type MeshSpaceDevice } from './mesh-space-directory'

const MeshIcon = semanticIconComponent('object.network')
const FolderIcon = semanticIconComponent('object.folder')
const DeviceIcon = semanticIconComponent('object.display')
const SelectedIcon = semanticIconComponent('status.selected')
const rootNavigationId = 'space:mesh-devices'

function describeError(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function MeshDeviceSpaces({ device, query, stale, refresh, reading }: {
  device: MeshSpaceDevice; query: string; stale: boolean; refresh(): void; reading: boolean
}) {
  const [chosen, setChosen] = useState<string>()
  const { paths } = device
  const selected = paths.find(path => path.id === chosen) ?? paths[0]!
  const expanded = selected.id === chosen
  const navId = JSON.stringify([rootNavigationId, device.runtimeId])
  const toggle = () => setChosen(expanded ? undefined : selected.id)
  const unconfirmed = stale || selected.unconfirmed
  const status = (path: typeof selected) => stale || path.unconfirmed ? 'Unconfirmed' : path.route?.label ?? 'No path'
  const detail = status(selected) + ' · ' + selected.domain
  return <li className="workspace-folders mesh-space-device">
    <div className="space-section-heading" data-space-entry>
      <SpaceDisclosure expanded={expanded} onToggle={toggle} label={`${expanded ? 'Collapse' : 'Expand'} ${device.label}`} icon={<DeviceIcon size={14} />} />
      <button type="button" className="space-section-label" onClick={toggle} aria-expanded={expanded} data-space-nav={navId} data-space-parent={rootNavigationId} data-space-expanded={expanded}
        title={device.label + ' · ' + detail + '\n' + selected.peerId}>
        <strong>{device.label}</strong>
        <small data-path={unconfirmed ? 'unknown' : selected.route ? 'available' : 'missing'}>{expanded ? status(selected) : detail}</small>
      </button>
    </div>
    {expanded ? <>
      {paths.length > 1 ? <div className="mesh-space-paths" role="group" aria-label={`Mesh paths to ${device.label}`}>
        {paths.map(path => <button key={path.id} type="button" className="small-button" aria-pressed={path.id === selected.id}
          title={path.domain + ' · ' + status(path)}
          onClick={() => setChosen(path.id)}>{path.id === selected.id ? <SelectedIcon size={11} aria-hidden="true" /> : null}{path.domain}</button>)}
      </div> : <small className="mesh-space-domain">{selected.domain}</small>}
      {selected.route ? <MeshFolderList key={selected.id} hostId={selected.id} deviceLabel={device.label} navId={navId} query={query} />
        : <div className="mesh-space-status">
          <span>{unconfirmed ? 'Check the current path again.' : 'Still a member. Check AgentMux and the network on the other device.'}</span>
          {selected.lastNeighbor ? <span>Last reported neighbor · {selected.lastNeighbor}</span> : null}
          <small role="status" title={'Peer · ' + selected.peerId}>{unconfirmed ? 'Last checked' : 'Checked'} {new Date(selected.observedAt).toLocaleTimeString()}</small>
          <button type="button" className="small-button" onClick={refresh} aria-busy={reading} aria-disabled={reading}>{reading ? 'Checking…' : 'Check again'}</button>
        </div>}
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
  const [observation, setObservation] = useState<{ directory: MeshDomainDirectory; devices: MeshSpaceDevice[] }>()
  const [reading, setReading] = useState(false)
  const refresh = () => { if (!reading) setAttempt(value => value + 1) }
  const [error, setError] = useState<string>()
  useEffect(() => {
    if (!visible || !expanded) return
    const controller = new AbortController()
    setReading(true)
    void observeMeshDomains(controller.signal).then(result => {
      if (controller.signal.aborted) return
      const { bindings } = useAppStore.getState().meshDeviceLinks
      setObservation(previous => {
        const directory = retainDomainObservations(previous?.directory, result)
        const owner = previous?.directory.owner
        const sameSource = owner?.runtimeId === result.owner.runtimeId && owner.ownerInstanceId === result.owner.ownerInstanceId
        return { directory, devices: directoryDevices(directory, bindings, sameSource ? previous?.devices : undefined) }
      })
      setError(undefined)
    }, cause => { if (!controller.signal.aborted) setError(describeError(cause)) }).finally(() => {
      if (!controller.signal.aborted) setReading(false)
    })
    return () => controller.abort()
  }, [expanded, visible, attempt])
  const filter = query.trim().toLowerCase()
  const { directory, devices = [] } = observation ?? {}
  const issue = error ?? directory?.issues?.[0] ?? directory?.domains.find(item => item.summary.mode === 'signed' && item.issue)?.issue
  const savedSources = new Set((retained?.projects ?? []).flatMap(project => project.folders.flatMap(folder =>
    folder.carrierHostId?.startsWith(meshSpaceSourcePrefix) ? [folder.carrierHostId] : [])))
  const toggle = () => setExpanded(value => !value)
  return <nav className="project-list host-folders mesh-space-navigation" aria-label="Mesh devices">
    <div className="space-section-heading" data-space-entry>
      <SpaceDisclosure expanded={expanded} onToggle={toggle} label={`${expanded ? 'Collapse' : 'Expand'} Mesh devices`} icon={<MeshIcon size={14} />} />
      <button type="button" className="space-section-label" onClick={toggle} aria-expanded={expanded} data-space-nav={rootNavigationId} data-space-expanded={expanded}>
        <strong>Mesh devices</strong>{expanded && directory ? <small>{devices.length}</small> : null}
      </button>
      {expanded && visible ? <button className="icon-button space-section-add" type="button" aria-label="Refresh Mesh devices"
        title={reading ? 'Checking paths…' : 'Refresh Mesh devices'} aria-busy={reading} aria-disabled={reading} onClick={refresh}>
        <SemanticIcon name={reading ? 'status.loading' : 'action.refresh'} animation={reading ? 'spin' : 'none'} size={13} aria-hidden="true" />
      </button> : null}
    </div>
    {expanded && visible ? <>
      {retained && savedSources.size ? <div className="mesh-space-folders" aria-label="Opened Mesh Spaces">
        <small className="mesh-space-subheading">Opened Spaces</small>
        {[...savedSources].map(hostId => <SourceFolderNavigation key={hostId} navigation={retained} hostId={hostId} />)}
      </div> : null}
      {issue ? <details className="mesh-space-status"><summary>Mesh check incomplete</summary>{issue}</details> : null}
      {!directory && !issue ? <p className="space-tree-empty" role="status">Reading Mesh devices…</p> : null}
      {directory && !devices.length && !issue ? <p className="space-tree-empty">No devices observed in a signed Mesh group.</p> : null}
      <ul className="mesh-space-devices">{devices.map(device => <MeshDeviceSpaces key={device.runtimeId} device={device} query={filter} stale={Boolean(error)} refresh={refresh} reading={reading} />)}</ul>
    </> : null}
  </nav>
}
