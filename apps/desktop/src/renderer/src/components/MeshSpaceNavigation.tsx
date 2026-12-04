import { useOriginalFolderLabels } from '../lib/use-original-folder-labels'
import { SemanticIcon, semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useState, type ReactNode } from 'react'
import { matchesSpaceQuery } from '../lib/space-tree-navigation'
import type { SpaceDevice } from './space-device-directory'
import { useSettingsObservationActive } from './settings/SettingsObservation'
import { spaceMountKey } from '../../../shared/space-mount'
import { originalFolderSpaces, type OriginalFolderSpace, type OriginalFolderIndexEntry } from '../../../shared/space-mount'
import { api } from '../lib/api'
import { useAppStore } from '../store'
import { SpaceDisclosure } from './SpaceSectionHeader'
import { useWorkbenchNameTooltip } from './WorkbenchNameTooltip'
import { SourceFolderNavigation, type useSourceFolderNavigation } from './SourceFolderNavigation'
import { observeMeshDomains, retainDomainObservations, type MeshDomainDirectory } from './settings/mesh-domain-observation'
import { directoryDevices, type MeshSpaceDevice } from './mesh-space-directory'

const MeshIcon = semanticIconComponent('object.network')
const FolderIcon = semanticIconComponent('object.folder')
const DeviceIcon = semanticIconComponent('object.display')
const SelectedIcon = semanticIconComponent('status.selected')

function describeError(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/** Only the local signed directory is observed on visibility. No background device probes. */
export function useSpaceMesh(visible: boolean) {
  const active = useSettingsObservationActive(visible)
  const [attempt, setAttempt] = useState(0)
  const [observation, setObservation] = useState<{ directory: MeshDomainDirectory; devices: MeshSpaceDevice[] }>()
  const [reading, setReading] = useState(false)
  const refresh = () => { if (!reading) setAttempt(value => value + 1) }
  const [error, setError] = useState<string>()
  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    setReading(true)
    void observeMeshDomains(controller.signal, undefined, 'signed').then(result => {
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
  }, [active, attempt])
  const issue = error ?? observation?.directory.issues?.[0] ?? observation?.directory.domains.find(item => item.issue)?.issue
  return { active, devices: observation?.devices, hasDomains: Boolean(observation?.directory.domains.length), issue, stale: Boolean(error), reading, refresh }
}

type Observation = ReturnType<typeof useSpaceMesh>
type FolderEntry = OriginalFolderSpace | OriginalFolderIndexEntry
type ReadFailure = { message: string; code?: string }
type Retained = ReturnType<typeof useSourceFolderNavigation>

export function DeviceDirectoryHeader({ count, observation }: { count: number; observation: Observation }) {
  const { reading, refresh, issue } = observation
  return <>
    <div className="space-devices-title">
      <strong>Devices</strong><small>{count}</small>
      <button className="icon-button space-section-add" type="button" aria-label="Refresh Mesh devices"
        title={reading ? 'Checking paths…' : 'Refresh Mesh devices'} aria-busy={reading} aria-disabled={reading} onClick={refresh}>
        <SemanticIcon name={reading ? 'status.loading' : 'action.refresh'} animation={reading ? 'spin' : 'none'} size={13} aria-hidden="true" />
      </button>
    </div>
    {issue ? <details className="mesh-space-status"><summary>Mesh check incomplete</summary>{issue}</details> : null}
  </>
}

export function SpaceDeviceSection({ device, observation, retained, query, matches, renderHost }: {
  device: SpaceDevice; observation: Observation; retained: Retained; query: string; matches: boolean
  renderHost(hostId: string, paths: ReactNode, meshAction?: ReactNode): ReactNode
}) {
  const { active, refresh, stale, reading } = observation
  const { mesh, hostIds, opened, label, context } = device
  const [chosen, setChosen] = useState<string>()
  const paths = mesh?.paths ?? []
  const selected = paths.find(path => path.id === chosen) ?? paths[0]
  const expanded = Boolean(selected && selected.id === chosen)
  const navId = JSON.stringify(['space:device', device.key])
  const hostId = active && expanded && selected?.route ? selected.id : undefined
  const [attempt, setAttempt] = useState(0)
  const [read, setRead] = useState<{ hostId: string; folders?: FolderEntry[]; error?: ReadFailure; directoryIssue?: string }>()
  useEffect(() => {
    if (!hostId) return
    const controller = new AbortController()
    const { signal } = controller
    const load = async () => {
      try {
        const folders = await api.spaceMounts.call('meshFolders', { hostId }, signal)
        return { hostId, folders }
      } catch (cause) {
        // Only a rejected directory parameter warrants another scoped read.
        if (signal.aborted || (cause as { code?: string } | null)?.code !== 'INVALID_CONTROL_REQUEST') throw cause
        const folders = await api.spaceMounts.call('meshSpaceIndex', { hostId }, signal)
        return { hostId, folders, directoryIssue: describeError(cause) }
      }
    }
    void load().then(result => {
      if (!signal.aborted) setRead(result)
    }, cause => {
      if (signal.aborted) return
      const code = cause?.code
      setRead(previous => ({ ...(previous?.hostId === hostId ? previous : {}), hostId, error: { message: describeError(cause), code } }))
      if (code === 'CONTROL_UNAVAILABLE' || code === 'MESH_LINK_UNAVAILABLE') refresh()
    })
    return () => controller.abort()
  }, [attempt, hostId])

  const current = hostId && read?.hostId === hostId ? read : undefined
  const folders = current?.folders?.filter(({ resource }) => matchesSpaceQuery(query, context, resource.name, resource.path))
  const [choices, setChoices] = useState<{ entry: FolderEntry; folders: OriginalFolderSpace[] }>()
  const entries = folders?.flatMap<FolderEntry>(entry => choices?.entry === entry ? choices.folders : [entry])
  const labels = useOriginalFolderLabels(entries)
  if (!matches && !folders?.length) return null

  const singleHost = hostIds.length === 1
  const qualifier = device.qualifier && <small className="device-qualifier" title={device.qualifier}>{device.qualifier}</small>
  const toggle = () => setChosen(expanded ? undefined : selected?.id)
  const status = (path: (typeof paths)[number]) => stale || path.unconfirmed ? 'Unconfirmed' : path.route?.label ?? 'No path'
  const unconfirmed = stale || selected?.unconfirmed
  const published = selected?.name ?? mesh?.label ?? label
  const originalFolders = opened.length ? <div className="mesh-space-folders" aria-label="Opened Mesh Spaces">
    {opened.map(source => <SourceFolderNavigation key={source} navigation={retained} hostId={source} labels={hostId === source ? labels : undefined} parentId={navId} context={context} />)}
  </div> : null
  const routeLabel = selected ? status(selected) : ''
  const browse = selected && mesh ? <MeshBrowseButton merged={singleHost} label={label} published={published}
    route={routeLabel} domain={selected.domain} runtime={mesh.runtimeId} peer={selected.peerId}
    expanded={expanded} toggle={toggle} navId={navId} /> : null
  const meshAction = singleHost && browse ? <span className="mesh-space-device mesh-inline" data-space-entry>{browse}</span> : null
  const meshEntry = selected && mesh && (!singleHost || expanded) ? <div className={singleHost ? 'mesh-expanded' : 'mesh-space-device'}>
    {!singleHost ? <div className="space-section-heading" data-space-entry>
      <SpaceDisclosure expanded={expanded} onToggle={toggle} label={`${expanded ? 'Collapse' : 'Expand'} Mesh Spaces on ${label}`} icon={<MeshIcon size={14} />} />
      {browse}
      {qualifier}
    </div> : null}
    {expanded ? <div className="mesh-space-content">
      {singleHost ? <small className="mesh-space-caption">{published !== label ? published + ' · ' : null}{routeLabel}</small> : null}
      {paths.length > 1 ? <div className="mesh-space-paths" role="group" aria-label={`Mesh paths to ${label}`}>
        {paths.map(path => <button key={path.id} type="button" aria-pressed={path.id === selected.id}
          title={path.domain + ' · ' + status(path)}
          onClick={() => setChosen(path.id)}>{path.id === selected.id ? <SelectedIcon size={11} aria-hidden="true" /> : null}{path.domain}</button>)}
      </div> : null}
      {selected.route ? hostId && <MeshFolderList key={hostId} hostId={hostId} deviceLabel={mesh.label} domain={selected.domain} navId={navId}
        folders={entries} labels={labels} setChoices={setChoices} empty={current?.folders?.length === 0} readError={current?.error}
        directoryIssue={current?.directoryIssue}
        retry={() => { setRead(undefined); setAttempt(value => value + 1) }} retained={retained} />
        : <MeshNotice summary="Details" action={reading ? 'Checking…' : 'Check again'} busy={reading} onClick={refresh}>
          {read?.hostId === selected.id && read.error ? <span>{read.error.message}</span> : null}
          <span>{unconfirmed ? 'Check the current path again.' : 'Still a member. Check AgentMux and the network on the other device.'}</span>
          {selected.lastNeighbor ? <span>Last reported neighbor · {selected.lastNeighbor}</span> : null}
          <small title={'Peer · ' + selected.peerId}>{selected.domain} · {unconfirmed ? 'Last checked' : 'Checked'} {new Date(selected.observedAt).toLocaleTimeString()}</small>
        </MeshNotice>}
    </div> : null}
  </div> : null

  const sources = <>
    {singleHost ? qualifier : null}
    {meshEntry}
    {opened.length && !mesh ? <small className="mesh-saved-status">Saved Spaces · Path unconfirmed</small> : null}
    {originalFolders}
  </>
  return <div className="space-device host-folders" data-space-device={device.key} data-device-runtime={device.runtimeId}>
    {singleHost ? renderHost(hostIds[0]!, sources, meshAction) : <>
      {!mesh ? <div className="space-device-caption" title={device.runtimeId}><DeviceIcon size={14} /><strong>{label}</strong>{qualifier}</div> : null}
      {sources}
      {hostIds.map(id => renderHost(id, null))}
    </>}
  </div>
}

function MeshBrowseButton({ merged, label, published, route, domain, runtime, peer, expanded, toggle, navId }: {
  merged: boolean; label: string; published: string; route: string; domain: string; runtime: string; peer: string
  expanded: boolean; toggle(): void; navId: string
}) {
  const hint = useWorkbenchNameTooltip(published, [route, domain, runtime, peer].join('\n'), false, { pointerPassThrough: true })
  return <>
    <button type="button" className={merged ? 'mesh-trigger' : 'space-section-label'} {...hint.props}
      aria-label={`Browse Mesh Spaces on ${label} · ${published} · ${route} · ${domain}`} onClick={toggle} aria-expanded={expanded}
      data-space-nav={navId} data-space-expanded={expanded} data-space-disclosure={merged || undefined}>
      {merged ? <><MeshIcon size={13} aria-hidden="true" /><span>Mesh</span></> : <><strong>{label}</strong><small>{route}</small></>}
    </button>
    {hint.content}
  </>
}

function MeshNotice({ summary, action, label, busy, onClick, children }: {
  summary: string; action: string; label?: string; busy?: boolean; onClick(): void; children: ReactNode
}) {
  return <div className="mesh-space-notice">
    <details>
      <summary>
        <SemanticIcon name="status.warning" size={12} aria-hidden="true" />
        <span role="status">{summary}</span>
        <SemanticIcon name="navigation.disclosure" size={10} aria-hidden="true" />
      </summary>
      <div>{children}</div>
    </details>
    <button type="button" aria-label={label} aria-busy={busy} aria-disabled={busy} onClick={onClick}>{action}</button>
  </div>
}

function MeshFolderList({ hostId, deviceLabel, domain, navId, folders, labels, setChoices, empty, readError, directoryIssue, retry, retained }: {
  hostId: string; deviceLabel: string; domain: string; navId: string; folders: FolderEntry[] | undefined
  labels: ReturnType<typeof useOriginalFolderLabels>
  setChoices(value: { entry: FolderEntry; folders: OriginalFolderSpace[] }): void
  empty: boolean; readError: ReadFailure | undefined; directoryIssue: string | undefined; retry(): void; retained: Retained
}) {
  const [error, setError] = useState<string>()
  const [selected, setSelected] = useState<FolderEntry>()
  useEffect(() => {
    if (!selected) return
    const entry = selected.target
    const original = useAppStore.getState()
    const controller = new AbortController()
    setError(undefined)
    void api.spaceMounts.call('snapshot', { hostId: entry.hostId, reference: entry.reference }, controller.signal).then(snapshot => {
      if (controller.signal.aborted) return
      const { space, zones, bindings } = snapshot.scope
      if (!space || space.spaceId !== entry.reference.spaceId || snapshot.reference.runtimeId !== entry.reference.runtimeId) {
        throw new Error('The original Space changed. Refresh this device’s Spaces.')
      }
      const bound = originalFolderSpaces(hostId, entry.reference.runtimeId, { spaces: [space], zones, bindings })
      const matches = 'zoneId' in entry
        ? bound.filter(folder => folder.target.zoneId === entry.zoneId && folder.target.workspaceId === entry.workspaceId)
        : bound
      if (!matches.length) throw new Error('No matching folder is bound to this Space. Refresh this device’s Spaces.')
      if (!('zoneId' in entry)) setChoices({ entry: selected, folders: matches })
      if (matches.length > 1) return
      const { target, resource } = matches[0]!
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

  const opened = retained.byHost.get(hostId)
  const available = folders?.filter(({ target }) => !('zoneId' in target) || !opened?.get(spaceMountKey(target.reference))?.folders.some(
      fact => fact.zoneId === target.zoneId && fact.resource.id === target.workspaceId))
  return <div className="mesh-space-folders" aria-label={`Spaces on ${deviceLabel}`}>
      {error || readError ? <MeshNotice summary={error ? 'Open failed' : 'Read failed'} action={error ? 'Refresh' : 'Retry'}
        label={`Refresh Spaces on ${deviceLabel}`} onClick={() => { setError(undefined); retry() }}>
        <span>{domain} · {error ?? readError?.message}</span>
      </MeshNotice> : null}
      {directoryIssue && !readError ? <details className="mesh-space-status mesh-space-origin">
        <summary>Space list details</summary>
        <div>Showing saved Spaces. This device declined the directory request.</div>
        <div>{domain} · {directoryIssue}</div>
        <button type="button" onClick={retry}>Refresh directory</button>
      </details> : null}
      {!folders && !readError ? <p className="space-tree-empty" role="status">Reading original Spaces…</p> : null}
      {folders && !folders.length ? <p className="space-tree-empty">{empty ? 'No folder Spaces registered on this device.' : 'No matching folder Spaces.'}</p> : null}
      {available?.map(entry => {
        const { target, resource } = entry
        const label = 'zoneId' in target ? labels.get(target.zoneId) : undefined
        const choose = !('zoneId' in target) && opened?.has(spaceMountKey(target.reference))
        const key = JSON.stringify([target.reference.spaceId, 'zoneId' in target ? target.zoneId : null])
        return <button key={key} type="button" data-space-entry data-space-nav={JSON.stringify([navId, key])} data-space-parent={navId}
          className="project-rail-row" aria-busy={selected === entry || undefined} title={label?.detail ?? resource.path} onClick={() => setSelected(entry)}>
          <FolderIcon size={14} aria-hidden="true"/><span className="project-rail-row__identity"><strong>{label ? label.text + ' · ' : null}{choose ? 'Choose workspace…' : resource.name}</strong><small>{resource.path}</small></span>
        </button>
      })}
    </div>
}
