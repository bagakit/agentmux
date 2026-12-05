import { currentFolder, folderGroups, folderKey, readFolderDirectory } from '../lib/use-original-folder-labels'
import { SemanticIcon, semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useState, type ReactNode } from 'react'
import { originalPathHost, usePathDisplay } from '../hooks/usePathDisplay'
import { useSpaceDevicePaths } from '../hooks/useSpaceDevicePaths'
import { matchesSpaceQuery } from '../lib/space-tree-navigation'
import type { SpaceIconTarget } from '../lib/space-object-appearance'
import type { SpaceDevice } from './space-device-directory'
import { useSettingsObservationActive } from './settings/SettingsObservation'
import { acceptsMountedSnapshot, hiddenFromProjectRail } from '../lib/space-mount-view'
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
  const [opening, selectFolder] = useState<FolderRequest>()
  useEffect(() => { if (!active) selectFolder(undefined) }, [active])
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
  // Only publish names from the signed directory already in view. A display label is never a route.
  useEffect(() => {
    if (!observation) return
    const meshSourceNames = new Map<string, string>()
    for (const device of observation.devices) for (const path of device.paths) {
      if (path.name) meshSourceNames.set(path.id, path.name)
    }
    useAppStore.setState({ meshSourceNames })
  }, [observation])
  const issue = error ?? observation?.directory.issues?.[0] ?? observation?.directory.domains.find(item => item.issue)?.issue
  // Group members and visible directory rows share one selection, including
  // ambiguity handling. Offline reopening never probes another route.
  function openRetained(folder: OriginalFolderSpace) {
    const { hostId, reference } = folder.target
    const online = active && observation?.devices.some(device => device.runtimeId === reference.runtimeId &&
      device.paths.some(path => path.id === hostId && path.route))
    if (online) selectFolder({ entry: folder, retained: true })
    else {
      selectFolder(undefined)
      useAppStore.getState().openOriginalSpaceLocation(folder)
    }
  }
  return { opening, selectFolder, openRetained, active, revision: attempt, devices: observation?.devices, hasDomains: Boolean(observation?.directory.domains.length), issue, stale: Boolean(error), reading, refresh }
}

type Observation = ReturnType<typeof useSpaceMesh>
type FolderRequest = { entry: FolderEntry; retained?: boolean; exact?: boolean }
type FolderEntry = OriginalFolderSpace | OriginalFolderIndexEntry
const isBound = (entry: FolderEntry): entry is OriginalFolderSpace => 'zoneId' in entry.target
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

export function SpaceDeviceSection({ device, observation, retained, query, matches, renderHost, onChangeIcon, configured }: {
  configured: boolean
  onChangeIcon(target: SpaceIconTarget): void
  device: SpaceDevice; observation: Observation; retained: Retained; query: string; matches: boolean
  renderHost(hostId: string, paths: ReactNode, meshAction?: ReactNode,
    linked?: { opened: string[]; runtimeId?: string | undefined; open(folder: OriginalFolderSpace): void }): ReactNode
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
  const displayPath = usePathDisplay()
  useSpaceDevicePaths(device, active, configured, current?.folders?.length ? hostId : undefined, observation.revision)
  const pathFor = ({ target, resource }: FolderEntry) => displayPath(resource.path, originalPathHost(target.reference.runtimeId, resource.hostId))
  const folders = current?.folders?.filter(entry => matchesSpaceQuery(query, context, entry.resource.name, entry.resource.path, pathFor(entry)))
  const [choices, setChoices] = useState<{ entry: FolderEntry; folders: OriginalFolderSpace[] }>()
  const entries = folders?.flatMap<FolderEntry>(entry => choices?.entry === entry ? choices.folders : [entry])
  const { opening, selectFolder, openRetained } = observation
  const request = opening?.entry.target.reference.runtimeId === device.runtimeId ? opening : undefined
  const [options, setOptions] = useState<{ folders: OriginalFolderSpace[]; issue?: string | undefined }>()
  const [openError, setOpenError] = useState<string>()
  useEffect(() => {
    if (!request || !active) return
    const { entry, retained: saved } = request
    const original = useAppStore.getState(), controller = new AbortController()
    const { signal } = controller
    const { reference, hostId } = entry.target
    const key = spaceMountKey(reference)
    const hidden = hiddenFromProjectRail(original.mountedSpaceInputs, key)
    const current = () => {
      const store = useAppStore.getState()
      // Removing a directory deliberately leaves the selection intact. A pending
      // read loses its right to reveal that entry on both success and failure.
      return !signal.aborted && hiddenFromProjectRail(store.mountedSpaceInputs, key) === hidden &&
        store.activeWorkspaceId === original.activeWorkspaceId &&
        store.workbenchSpaceSelection === original.workbenchSpaceSelection && store.mainSurface === original.mainSurface
    }
    const open = async () => {
      setOpenError(undefined)
      setOptions(undefined)
      const snapshot = await api.spaceMounts.call('snapshot', { hostId, reference }, signal)
      if (!current()) return
      const { space, zones, bindings } = snapshot.scope
      if (!space || !acceptsMountedSnapshot(entry.target, snapshot)) {
        throw new Error('The original Space changed. Refresh this device’s Spaces.')
      }
      const bound = originalFolderSpaces(hostId, reference.runtimeId, { spaces: [space], zones, bindings })
      const target = entry.target
      const matches = isBound(entry) ? bound.filter(folder => folderKey(folder) === folderKey(entry)) : bound
      if (!matches.length || 'zoneId' in target && !matches.some(f => f.target.zoneId === target.zoneId && f.target.workspaceId === target.workspaceId)) {
        throw new Error('No matching folder is bound to this Space. Refresh this device’s Spaces.')
      }
      if (!('zoneId' in target)) setChoices({ entry, folders: matches })
      if (folderGroups(matches).length > 1) return
      const directory = !request.exact && matches.length > 1 ? await readFolderDirectory(matches[0]!.target, signal) : undefined
      if (!current()) return
      const folder = request.exact && 'zoneId' in target
        ? matches.find(f => f.target.zoneId === target.zoneId && f.target.workspaceId === target.workspaceId)
        : currentFolder(matches, directory)
      if (!folder) {
        setOptions({ folders: matches, issue: directory?.issue })
        return
      }
      const store = useAppStore.getState()
      store.observeSpaceMount(folder.target, { snapshot, reading: false })
      store.openOriginalSpaceLocation(folder)
    }
    void open().catch(cause => {
      if (!current()) return
      setOpenError(describeError(cause))
      if (saved && isBound(entry)) {
        try { useAppStore.getState().openOriginalSpaceLocation(entry) } catch (error) { setOpenError(describeError(error)) }
      }
    }).finally(() => { if (!signal.aborted) selectFolder(value => value === request ? undefined : value) })
    return () => controller.abort()
  }, [request, active])
  if (!matches && !folders?.length && !options && !openError) return null

  const singleHost = hostIds.length === 1
  const qualifier = device.qualifier && <small className="device-qualifier" title={device.qualifier}>{device.qualifier}</small>
  const changePath = (id: string | undefined) => {
    if (request) selectFolder(undefined)
    setOptions(undefined)
    setOpenError(undefined)
    setChosen(id)
  }
  const toggle = () => changePath(expanded ? undefined : selected?.id)
  const status = (path: (typeof paths)[number]) => stale || path.unconfirmed ? 'Unconfirmed' : path.route?.label ?? 'No path'
  const unconfirmed = stale || selected?.unconfirmed
  const published = selected?.name ?? mesh?.label ?? label
  const originalFolders = !singleHost && opened.length ? <div className="mesh-opened-projects" aria-label="Opened Mesh Spaces">
    <SourceFolderNavigation navigation={retained} onChangeIcon={onChangeIcon} hostId={opened}
      onOpen={openRetained} parentId={navId} context={context} />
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
          onClick={() => changePath(path.id)}>{path.id === selected.id ? <SelectedIcon size={11} aria-hidden="true" /> : null}{path.domain}</button>)}
      </div> : null}
      {selected.route ? hostId && <MeshFolderList pathFor={pathFor} key={hostId} hostId={hostId} deviceLabel={mesh.label} domain={selected.domain} navId={navId}
        folders={entries} selected={request?.entry} chooseFolder={entry => selectFolder({ entry })} empty={current?.folders?.length === 0} readError={current?.error}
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
    {openError ? <MeshNotice summary="Open failed" action="Refresh" onClick={() => { setOpenError(undefined); setAttempt(n => n + 1) }}>{openError}</MeshNotice> : null}
    {options ? <div className="original-folder-choices" aria-label="Choose workspace">
      <span>{options.issue ?? 'Choose a workspace for this folder.'}</span>
      {options.folders.map(folder => <button key={folder.target.zoneId} title={pathFor(folder) + '\n' + folder.target.zoneId}
        onClick={() => selectFolder({ entry: folder, exact: true })}>{folder.resource.branch || folder.resource.name} · {folder.resource.id}</button>)}
      <button onClick={() => selectFolder({ entry: options.folders[0]! })}>Check again</button>
    </div> : null}
    {originalFolders}
  </>
  return <div className="space-device host-folders" data-space-device={device.key} data-device-runtime={device.runtimeId}>
    {singleHost ? renderHost(hostIds[0]!, sources, meshAction, { opened, runtimeId: device.runtimeId, open: openRetained }) : <>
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

function MeshFolderList({ pathFor, hostId, deviceLabel, domain, navId, folders, selected, chooseFolder, empty, readError, directoryIssue, retry, retained }: {
  pathFor(entry: FolderEntry): string
  hostId: string; deviceLabel: string; domain: string; navId: string; folders: FolderEntry[] | undefined
  selected: FolderEntry | undefined; chooseFolder(folder: FolderEntry): void
  empty: boolean; readError: ReadFailure | undefined; directoryIssue: string | undefined; retry(): void; retained: Retained
}) {
  const opened = retained.byHost.get(hostId)
  const seen = new Set<string>()
  const available = folders?.filter(folder => {
    const { target, resource } = folder
    if (!isBound(folder)) return true
    const key = folderKey(folder)
    if (seen.has(key)) return false
    seen.add(key)
    return !opened?.get(spaceMountKey(target.reference))?.folders.some(fact =>
      fact.resource.path === resource.path && fact.resource.hostId === folder.resource.hostId)
  })
  return <div className="mesh-space-folders" aria-label={`Spaces on ${deviceLabel}`}>
      {readError ? <MeshNotice summary="Read failed" action="Retry"
        label={`Refresh Spaces on ${deviceLabel}`} onClick={retry}>
        <span>{domain} · {readError.message}</span>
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
        const path = pathFor(entry)
        const choose = !('zoneId' in target) && opened?.has(spaceMountKey(target.reference))
        const key = JSON.stringify([target.reference.spaceId, 'zoneId' in target ? target.zoneId : null])
        return <button key={key} type="button" data-space-entry data-space-nav={JSON.stringify([navId, key])} data-space-parent={navId}
          className="project-rail-row" aria-busy={selected === entry || undefined} title={path} onClick={() => chooseFolder(entry)}>
          <FolderIcon size={14} aria-hidden="true"/><span className="project-rail-row__identity"><strong>{choose ? 'Choose workspace…' : resource.name}</strong><small>{path}</small></span>
        </button>
      })}
    </div>
}
