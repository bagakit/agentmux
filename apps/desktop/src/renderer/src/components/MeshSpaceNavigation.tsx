import { currentFolder, folderGroups, folderKey, readFolderDirectory } from '../lib/use-original-folder-labels'
import { SemanticIcon, semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { originalPathHost, usePathDisplay } from '../hooks/usePathDisplay'
import { useSpaceDevicePaths } from '../hooks/useSpaceDevicePaths'
import { observeDeviceRead, transientDeviceRead } from '../lib/space-device-read'
import { matchesProjectQuery } from '../lib/space-tree-navigation'
import type { SpaceIconTarget } from '../lib/space-object-appearance'
import type { SpaceDevice } from './space-device-directory'
import { useSettingsObservationActive } from './settings/SettingsObservation'
import { acceptsMountedSnapshot } from '../lib/space-mount-view'
import { spaceMountKey } from '../../../shared/space-mount'
import { originalFolderSpaces, type OriginalFolderSpace } from '../../../shared/space-mount'
import { api } from '../lib/api'
import { beginDeviceNavigation, useAppStore, watchFileNavigation } from '../store'
import { OriginalDeviceHeader } from './OriginalDeviceHeader'
import { useWorkbenchNameTooltip } from './WorkbenchNameTooltip'
import { directorySearchContext } from '../lib/rail-directories'
import { SourceFolderNavigation, entryDirectory, isBound, originalGroupProject, type DirectoryEntry as FolderEntry, type DirectoryCatalog, type useSourceFolderNavigation } from './SourceFolderNavigation'
import { observeMeshDomains, retainDomainObservations, type MeshDomainDirectory } from './settings/mesh-domain-observation'
import { MeshAccessHelp } from './MeshAccessHelp'
import { shortMeshIdentity } from './settings/mesh-topology'
import { directoryDevices, type MeshSpaceDevice } from './mesh-space-directory'

const MeshIcon = semanticIconComponent('object.network')
const SelectedIcon = semanticIconComponent('status.selected')

function describeError(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/** Only the local signed directory is observed on visibility. No background device probes. */
export function useSpaceMesh(visible: boolean) {
  const active = useSettingsObservationActive(visible)
  const [opening, setOpening] = useState<FolderRequest>()
  const pending = useRef<FolderRequest | undefined>(undefined)
  function selectFolder(choice: FolderChoice | undefined) {
    // Claim navigation at the click, before React schedules the snapshot read.
    pending.current?.navigation.release()
    pending.current = choice && { ...choice, navigation: choice.group ? watchFileNavigation() : beginDeviceNavigation() }
    setOpening(pending.current)
  }
  function finishFolder(request: FolderRequest) {
    if (pending.current === request) selectFolder(undefined)
  }
  function cancelGrouping() {
    if (pending.current?.group) selectFolder(undefined)
  }
  useEffect(() => { if (!active) selectFolder(undefined) }, [active])
  useEffect(() => () => pending.current?.navigation.release(), [])
  const [attempt, setAttempt] = useState(0)
  const [observation, setObservation] = useState<{ directory: MeshDomainDirectory; devices: MeshSpaceDevice[] }>()
  const [reading, setReading] = useState(false)
  // Rechecking a failed route must not re-read homes and icons on every Host.
  const [revision, setRevision] = useState(0)
  const recheck = () => { if (!reading) setAttempt(value => value + 1) }
  const refresh = () => { if (!reading) { setRevision(value => value + 1); recheck() } }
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
      beginDeviceNavigation().release()
      useAppStore.getState().openOriginalSpaceLocation(folder)
    }
  }
  return { opening, selectFolder, finishFolder, cancelGrouping, openRetained, active, revision, recheck, devices: observation?.devices, hasDomains: Boolean(observation?.directory.domains.length), issue, stale: Boolean(error), reading, refresh }
}

type Observation = ReturnType<typeof useSpaceMesh>
type FolderChoice = { entry: FolderEntry; retained?: boolean; exact?: boolean; group?: boolean }
type FolderRequest = FolderChoice & { navigation: ReturnType<typeof beginDeviceNavigation> }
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
    linked?: { catalog: DirectoryCatalog | undefined; opened: string[]; runtimeId?: string | undefined; open(folder: OriginalFolderSpace): void }): ReactNode
}) {
  const { active, recheck, stale, reading } = observation
  const { mesh, hostIds, opened, label, context } = device
  const [chosen, setChosen] = useState<string>()
  const paths = mesh?.paths ?? []
  const chosenPath = paths.find(path => path.id === chosen)
  const selected = chosenPath ?? paths[0]
  const [browsing, setBrowsing] = useState(false)
  const expanded = Boolean(selected && selected.id === chosen && browsing)
  const navId = JSON.stringify(['space:device', device.key])
  const hostId = active && expanded && selected?.route ? selected.id : undefined
  const [attempt, setAttempt] = useState(0)
  const [read, setRead] = useState<{ hostId: string; folders?: FolderEntry[]; error?: ReadFailure; directoryIssue?: string }>()
  const current = hostId && read?.hostId === hostId ? read : undefined
  const displayPath = usePathDisplay()
  const pathIssue = useSpaceDevicePaths(device, active, configured, current?.folders?.length ? hostId : undefined, observation.revision)
  const pathFor = ({ target, resource }: FolderEntry) => displayPath(resource.path, originalPathHost(target.reference.runtimeId, resource.hostId))
  const [choices, setChoices] = useState<{ entry: FolderEntry; folders: OriginalFolderSpace[] }>()
  const entries = useMemo(() => {
    const seen = new Set<string>()
    const rows = current?.folders?.flatMap<FolderEntry>(entry => choices?.entry === entry ? choices.folders : [entry])
    return rows?.filter(folder => {
      if (!isBound(folder)) return true
      const key = folderKey(folder)
      if (seen.has(key)) return false
      seen.add(key)
      const { target, resource } = folder
      return !opened.some(route => retained.byHost.get(route)?.get(spaceMountKey(target.reference))?.folders.some(fact =>
        fact.resource.path === resource.path && fact.resource.hostId === resource.hostId))
    })
  }, [current?.folders, choices, opened, retained.byHost])
  const hasResult = !matches && entries?.some(entry => matchesProjectQuery(query,
    directorySearchContext(context, entryDirectory(entry, hostIds.length === 1 ? hostIds[0] : undefined, device.runtimeId), retained.settings),
    { name: entry.resource.name, repoPath: entry.resource.path }, [entry.resource], undefined, () => pathFor(entry)))
  const { opening, selectFolder, finishFolder, openRetained } = observation
  const request = opening?.entry.target.reference.runtimeId === device.runtimeId ? opening : undefined
  const [options, setOptions] = useState<{ folders: OriginalFolderSpace[]; group: boolean; issue?: string | undefined }>()
  const [openError, setOpenError] = useState<string>()
  const shown = matches || hasResult || !!options || !!openError
  // Filtering away an incomplete lookup cancels its retry. Searching an
  // already loaded directory must not start a fresh remote read on return.
  const suspended = !shown && (!current?.folders || !!current.error)
  const retryExhausted = useRef<(() => void) | undefined>(undefined)
  useEffect(() => { retryExhausted.current?.() }, [observation.revision])
  useEffect(() => {
    if (!hostId || suspended) return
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
    retryExhausted.current = observeDeviceRead(signal, load, setRead, (cause, code, retrying) => {
      const error = { message: describeError(cause), ...(code ? { code } : {}) }
      setRead(previous => ({ ...(previous?.hostId === hostId ? previous : {}), hostId, error }))
      if (retrying) recheck()
    })
    return () => { retryExhausted.current = undefined; controller.abort() }
  }, [attempt, hostId, suspended])

  useEffect(() => {
    if (!request || !active) return
    const { entry, retained: saved } = request
    const controller = new AbortController()
    const { signal } = controller
    const { reference, hostId } = entry.target
    const current = () => !signal.aborted && request.navigation.current(reference)
    if (!current()) { finishFolder(request); return }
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
        setOptions({ folders: matches, issue: directory?.issue, group: !!request.group })
        return
      }
      if (request.group) {
        // A verified catalog entry is only a candidate until the group is submitted.
        const project = originalGroupProject(folder)
        retained.actions?.group(project.id, { ...project, deviceLabel: label })
      } else {
        const store = useAppStore.getState()
        store.observeSpaceMount(folder.target, { snapshot, reading: false })
        store.openOriginalSpaceLocation(folder)
      }
    }
    void open().catch(cause => {
      if (!current()) return
      setOpenError(describeError(cause))
      if (saved && isBound(entry)) {
        try { useAppStore.getState().openOriginalSpaceLocation(entry) } catch (error) { setOpenError(describeError(error)) }
      }
    }).finally(() => { if (!signal.aborted) finishFolder(request) })
    return () => { controller.abort(); request.navigation.release() }
  }, [request, active])
  const filtering = Boolean(query.trim())
  const collapsed = useAppStore(state => !filtering && !!state.collapsedProjectGroups[navId])
  if (!shown) return null

  const singleHost = hostIds.length === 1
  const qualifier = device.qualifier && <small className="device-qualifier" title={device.qualifier}
    aria-label={device.connection + ' · ' + device.qualifier}>{device.connection}</small>
  const changePath = (id: string | undefined) => {
    if (request) selectFolder(undefined)
    setOptions(undefined)
    setOpenError(undefined)
    if (id) {
      setChosen(id)
      if (collapsed) useAppStore.getState().toggleProjectGroup(navId)
    }
    setBrowsing(!!id)
  }
  const toggle = () => changePath(expanded ? undefined : selected?.id)
  const status = (path: (typeof paths)[number]) => stale || path.unconfirmed ? 'Unconfirmed' : path.route?.label ?? 'No path'
  const unconfirmed = stale || selected?.unconfirmed
  const published = selected ? selected.name ?? shortMeshIdentity(selected.peerId) : label
  const catalog: DirectoryCatalog | undefined = entries && {
    entries, selected: request?.entry, choose: (entry, group = false) => selectFolder({ entry, group })
  }
  const count = opened.reduce((n, route) => n + (retained.byHost.get(route)?.size ?? 0), 0) + (entries?.length ?? 0)
  const originalFolders = !singleHost && count > 0 && !collapsed ? <SourceFolderNavigation
    navigation={retained} onChangeIcon={onChangeIcon} hostId={opened} catalog={catalog} deviceLabel={label}
    onOpen={openRetained} parentId={navId} context={context} /> : null
  const routeLabel = selected ? status(selected) : ''
  const browse = selected && mesh ? <MeshBrowseButton label={label} published={published}
    route={routeLabel} domain={selected.domain} runtime={mesh.runtimeId} peer={selected.peerId}
    expanded={expanded} toggle={toggle} navId={navId + ':browse'} /> : null
  const meshAction = <>
    {device.connection === 'Mesh' && browse ? null : qualifier}
    {browse && <span className="mesh-space-device mesh-inline" data-space-entry>{browse}</span>}
  </>
  const meshEntry = selected && mesh && expanded ? <div className="mesh-space-content">
      <small className="mesh-space-caption">{published !== label ? published + ' · ' : null}{routeLabel}</small>
      {paths.length > 1 ? <div className="mesh-space-paths" role="group" aria-label={`Mesh paths to ${label}`}>
        {paths.map(path => <button key={path.id} type="button" aria-pressed={path.id === selected.id}
          title={path.domain + ' · ' + status(path)}
          onClick={() => changePath(path.id)}>{path.id === selected.id ? <SelectedIcon size={11} aria-hidden="true" /> : null}{path.domain}</button>)}
      </div> : null}
      {selected.route ? hostId && <MeshFolderStatus key={selected.id} deviceLabel={published} domain={selected.domain}
        runtimeId={mesh.runtimeId} savedHost={singleHost ? hostIds[0] : undefined}
        reading={!current?.folders} empty={current?.folders?.length === 0} readError={current?.error}
        directoryIssue={current?.directoryIssue}
        retry={() => setAttempt(value => value + 1)} />
        : <MeshNotice summary="Details" action={reading ? 'Checking…' : 'Check again'} busy={reading} onClick={recheck}>
          {read?.hostId === selected.id && read.error ? <span>{read.error.message}</span> : null}
          <span>{unconfirmed ? 'Check the current path again.' : 'Still a member. Check AgentMux and the network on the other device.'}</span>
          {selected.lastNeighbor ? <span>Last reported neighbor · {selected.lastNeighbor}</span> : null}
          <small title={'Peer · ' + selected.peerId}>{selected.domain} · {unconfirmed ? 'Last checked' : 'Checked'} {new Date(selected.observedAt).toLocaleTimeString()}</small>
        </MeshNotice>}
  </div> : null

  const sources = <>
    {pathIssue ? <MeshNotice summary={pathIssue.code === 'CONTROL_PERMISSION_DENIED' ? 'Home access denied' : 'Home path unconfirmed'}
      action={pathIssue.retrying ? 'Retrying…' : 'Retry'} busy={pathIssue.retrying}
      label={'Retry path format on ' + label} onClick={pathIssue.retry}>
      {hostIds.includes(pathIssue.hostId) ? <>
        <span>SSH · {pathIssue.hostId}</span>
        {pathIssue.code === 'CONTROL_CONNECTION_FAILED'
          ? <span>Couldn’t reach AgentMux over SSH. Check this Host’s SSH connection, service command and socket path in Settings.</span> : null}
      </> : <span>Mesh · {label}</span>}
      <span>Showing original paths. Retry checks only this home directory.</span>
      <ReadDiagnostic message={pathIssue.message} />
    </MeshNotice> : null}
    {meshEntry}
    {opened.length && !mesh ? <small className="mesh-saved-status">Saved Spaces · Path unconfirmed</small> : null}
    {openError ? <MeshNotice summary="Open failed" action="Refresh" onClick={() => { setOpenError(undefined); setAttempt(n => n + 1) }}>{openError}</MeshNotice> : null}
    {options ? <div className="original-folder-choices" aria-label="Choose workspace">
      <span>{options.issue ?? 'Choose a workspace for this folder.'}</span>
      {options.folders.map(folder => <button key={folder.target.zoneId} title={pathFor(folder) + '\n' + folder.target.zoneId}
        onClick={() => selectFolder({ entry: folder, exact: true, group: options.group })}>{folder.resource.branch || folder.resource.name} · {folder.resource.id}</button>)}
      <button onClick={() => selectFolder({ entry: options.folders[0]!, group: options.group })}>Check again</button>
    </div> : null}
    {originalFolders}
  </>
  return <div className="space-device host-folders" data-space-device={device.key} data-device-runtime={device.runtimeId}>
    {singleHost ? renderHost(hostIds[0]!, sources, meshAction, { opened, catalog, runtimeId: device.runtimeId, open: openRetained }) : <>
      <nav className="project-list host-folders" aria-label={label + ' Folders'}>
        {device.runtimeId ? <OriginalDeviceHeader label={label} runtimeId={device.runtimeId}
          hostId={active && (!chosen || chosenPath) && selected?.route ? selected.id : undefined} navigationId={navId}
          actions={meshAction} count={count} filtering={filtering} expanded={!collapsed}
          hint={[routeLabel, selected?.domain, device.runtimeId].filter(Boolean).join('\n')}
          onUnavailable={() => { if (selected) changePath(selected.id); recheck() }} /> : null}
        {sources}
      </nav>
      {hostIds.map(id => renderHost(id, null))}
    </>}
  </div>
}

function MeshBrowseButton({ label, published, route, domain, runtime, peer, expanded, toggle, navId }: {
  label: string; published: string; route: string; domain: string; runtime: string; peer: string
  expanded: boolean; toggle(): void; navId: string
}) {
  const hint = useWorkbenchNameTooltip(published, [route, domain, runtime, peer].join('\n'), false, { pointerPassThrough: true })
  return <>
    <button type="button" className="mesh-trigger" {...hint.props}
      aria-label={`Browse Mesh Spaces on ${label} · ${published} · ${route} · ${domain}`} onClick={toggle} aria-expanded={expanded}
      data-space-nav={navId} data-space-expanded={expanded} data-space-disclosure>
      <MeshIcon size={13} aria-hidden="true" /><span>Mesh</span>
    </button>
    {hint.content}
  </>
}

function ReadDiagnostic({ message }: { message: string | undefined }) {
  return message ? <details className="mesh-read-diagnostic"><summary>Technical details</summary>{message}</details> : null
}

function MeshNotice({ summary, action, label, busy, onClick, children, expandedActions }: {
  summary: string; action: string; label?: string; busy?: boolean; onClick(): void; children: ReactNode; expandedActions?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  return <div className="mesh-space-notice">
    <details onToggle={expandedActions ? event => setOpen(event.currentTarget.open) : undefined}>
      <summary>
        <SemanticIcon name="status.warning" size={12} aria-hidden="true" />
        <span role="status">{summary}</span>
        <SemanticIcon name="navigation.disclosure" size={10} aria-hidden="true" />
      </summary>
      <div>{open && expandedActions}{children}</div>
    </details>
    <button type="button" aria-label={label} aria-busy={busy} onClick={onClick}>{action}</button>
  </div>
}

function MeshFolderStatus({ deviceLabel, domain, runtimeId, savedHost, reading, empty, readError, directoryIssue, retry }: {
  runtimeId: string; savedHost: string | undefined
  deviceLabel: string; domain: string; reading: boolean
  empty: boolean; readError: ReadFailure | undefined; directoryIssue: string | undefined; retry(): void
}) {
  const denied = readError?.code === 'CONTROL_PERMISSION_DENIED'
  if (!readError && !directoryIssue && !reading && !empty) return null
  return <div className="mesh-space-folders" aria-label={`Spaces on ${deviceLabel}`}>
      {readError ? <MeshNotice summary={denied ? 'Access denied' : 'Read failed'} action="Retry"
        label={`Refresh Spaces on ${deviceLabel}`} onClick={retry}
        expandedActions={denied && <MeshAccessHelp deviceLabel={deviceLabel} domain={domain} runtimeId={runtimeId} hostId={savedHost} />}>
        {denied ? <ReadDiagnostic message={readError.message} /> : <>
          <span>{domain} · {readError.message}</span>
          {transientDeviceRead(readError.code) ? <span>Check the connection and Mesh device access on {deviceLabel}.</span> : null}
        </>}
      </MeshNotice> : null}
      {directoryIssue && !readError ? <details className="mesh-space-status mesh-space-origin">
        <summary>Space list details</summary>
        <div>Showing saved Spaces. This device declined the directory request.</div>
        <div>{domain} · {directoryIssue}</div>
        <button type="button" onClick={retry}>Refresh directory</button>
      </details> : null}
      {reading && !readError ? <p className="space-tree-empty" role="status">Reading original Spaces…</p> : null}
      {empty && !readError && !directoryIssue ? <p className="space-tree-empty">No folder Spaces registered on this device.</p> : null}
    </div>
}
