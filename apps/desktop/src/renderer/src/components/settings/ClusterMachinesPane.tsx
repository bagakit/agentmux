import { sameNodeResourceRevision } from './saved-host-resource-reader'
import type { SettingsNavigationRequest } from '../SettingsNavigation'
import { Fragment, useEffect, useLayoutEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { SemanticIcon, type SemanticIconId } from '@agentmux/client-ui/icons'
import { SearchInput } from '@agentmux/client-ui/input'
import devicesArt from '@agentmux/client-ui/brand/illustrations/concepts/mesh-relay.jpg'
import type { NodeResourceSample } from '@agentmux/core/node-publishing'
import type { HostRouteEdge } from '@agentmux/core/host-route'
import { Button } from '@agentmux/client-ui/components/Button'
import { SegmentedControl } from '@agentmux/client-ui/components/SegmentedControl'
import type { HostConfig } from '../../../../shared/contracts'
import { savedDeviceLinkTarget, type RemoteViewCandidate, type RemoteViewOpeningResult, type RemoteViewTarget } from '../../../../shared/mesh-device-link'
import { api } from '../../lib/api'
import { connectionFailureLabel, hostConnectionSummary, hostTransportLabel } from '../../lib/host-transport'
import { HostIcon } from '../HostBadge'
import { appendNodeSample, nodeTrendPoints, type NodeSampleFrame } from './node-resource-view'
import { clusterMachineKey, clusterMachines, observeClusterResources, type ClusterMachine, type ClusterResourceRead } from './cluster-resource-observation'
import { recordSavedDeviceIdentity, savedDeviceSettingsField, type SavedDevice } from '../../lib/saved-mesh-devices'
import { SettingsRefreshButton, useSettingsObservationActive } from './SettingsObservation'
import './cluster-machines.css'

type Row = { key: string; phase: 'queued' | 'reading' | 'observed' | 'unavailable' | 'idle'; read?: ClusterResourceRead; lastSample?: NodeResourceSample | undefined; frames: NodeSampleFrame[]; issue?: string | undefined; completedAt?: number }
type OpeningObservation = { operation: symbol; candidateSet: string; routeLabels: readonly string[]; pending: boolean; result?: RemoteViewOpeningResult; issue?: string }
const bytes = (n: number) => { const unit = n >= 1024 ** 4 ? 'TiB' : 'GiB'; return `${(n / (unit === 'TiB' ? 1024 ** 4 : 1024 ** 3)).toFixed(1)} ${unit}` }
const partialSample = (sample: NodeResourceSample) => [sample.cpu, sample.memory, sample.filesystem, sample.system].some(metric => metric.state === 'unavailable')
const when = (at: number) => new Date(at).toLocaleTimeString()
const uptime = (n: number) => n >= 86400 ? `${Math.floor(n / 86400)}d ${Math.floor(n % 86400 / 3600)}h` : `${Math.floor(n / 3600)}h ${Math.floor(n % 3600 / 60)}m`
const noRelayEdges: readonly HostRouteEdge[] = []
const noDevices: readonly SavedDevice[] = []
const deviceStatusFilters = [
  { value: 'all', label: 'All devices' },
  { value: 'observed', label: 'With samples' },
  { value: 'attention', label: 'Needs attention' },
] as const
type DeviceStatusFilter = typeof deviceStatusFilters[number]['value']
function uniqueDeviceRoutes(device: SavedDevice) {
  return [...new Map(device.routes.map(route => [route.url, route])).values()]
}
function MeterTrack({ ratio }: { ratio: number }) {
  return <span className="cluster-machine-meter__track" aria-hidden="true">
    <i style={{ width: `${Math.max(0, Math.min(100, ratio))}%` }} />
  </span>
}
function Measurement({ id, label, ratio, value }: { id: string; label: string; ratio: number | undefined; value: string }) {
  return <span id={id} className="cluster-machine-meter" data-observed={ratio !== undefined}>
    <span className="cluster-machine-meter__label">{label}</span><strong>{value}</strong>
    {ratio === undefined ? null : <MeterTrack ratio={ratio} />}
  </span>
}
function ResourceMetric({ label, ratio, precision = 0, detail }: { label: string; ratio: number | undefined; precision?: number; detail: string | undefined }) {
  return <div className="cluster-machine-resource-metric">
    <dt>{label}</dt>
    <dd>
      {ratio === undefined ? null : <>
        <strong>{ratio.toFixed(precision)}<span>%</span></strong>
        <MeterTrack ratio={ratio} />
      </>}
      {detail ? <span className="cluster-machine-resource-detail">{detail}</span> : null}
    </dd>
  </div>
}
function ConnectionLabel({ icon, title, detail }: { icon: SemanticIconId; title: string; detail: string }) {
  return <span className="cluster-machine-path-label">
    <span className="cluster-machine-path-icon"><SemanticIcon name={icon} size={15} aria-hidden="true" /></span>
    <span><strong>{title}</strong><small>{detail}</small></span>
  </span>
}

export function ClusterMachinesPane({ hosts, relayEdges = noRelayEdges, devices = noDevices, relayIssue, active, pairedChecks, onAddDevice, onShareDevice, addDeviceContent, onConnections, directoryReading, onRefreshDirectory, refreshRevision, reveal, separateMeshRuntime, onSeparateNode }: {
  hosts: HostConfig[]; active: boolean
  relayEdges?: readonly HostRouteEdge[]
  relayIssue?: string
  devices?: readonly SavedDevice[]
  reveal?: SettingsNavigationRequest | undefined
  pairedChecks?: ReadonlySet<string> | undefined
  addDeviceContent?: ReactNode
  directoryReading?: boolean
  onRefreshDirectory?: () => void
  refreshRevision?: number
  separateMeshRuntime?: string | null
  onSeparateNode?: (() => void) | undefined
  onShareDevice?: () => void
  onAddDevice?: () => void; onConnections?: (hostId: string) => void
}) {
  const [rows, setRows] = useState<Record<string, Row>>({}), latest = useRef(rows); latest.current = rows
  const request = useRef<(hostId?: string) => void>(() => {})
  const [expandedKey, setExpandedKey] = useState<string>()
  const [query, setQuery] = useState(''), [filter, setFilter] = useState<DeviceStatusFilter>('all')
  const [openingResults, setOpeningResults] = useState<Record<string, OpeningObservation | undefined>>({})
  const observingPage = useSettingsObservationActive(active)
  const section = useRef<HTMLElement>(null)
  const [reading, setReading] = useState(false)
  const machines = useMemo(() => clusterMachines(hosts, relayEdges, devices, separateMeshRuntime), [hosts, relayEdges, devices, separateMeshRuntime])
  const requestedDeviceId = reveal?.field ? devices.find(device => savedDeviceSettingsField(device.id) === reveal.field)?.id : undefined
  const requestedMachineId = requestedDeviceId ? machines.find(machine => machine.devices.some(device => device.id === requestedDeviceId))?.id : undefined
  const expandedMachineId = expandedKey ? machines.find(machine => machine.id === expandedKey || machine.devices.some(device => device.id === expandedKey))?.id : undefined
  useLayoutEffect(() => {
    if (active && requestedDeviceId) setExpandedKey(requestedDeviceId)
  }, [active, requestedDeviceId, reveal])
  const fingerprint = JSON.stringify(machines.map(machine => [machine.id, clusterMachineKey(machine)]))
  const currentMachines = useRef(machines)
  currentMachines.current = machines
  const syncMachines = useRef<() => void>(() => {})
  useEffect(() => {
    if (!observingPage) return
    type Job = { machine: ClusterMachine; key: string; controller: AbortController }
    let catalog = new Map(currentMachines.current.map(machine => [machine.id, machine]))
    const pending = new Map<string, Job>()
    let queue: Job[] = [], running = 0, observing = false, closed = false
    const pump = () => {
      while (!closed && running < 3 && queue.length) {
        const job = queue.shift()!, { machine, key } = job, id = machine.id
        const { signal } = job.controller
        if (signal.aborted) continue
        const before = latest.current[id]
        const held = before?.key === key ? before : undefined
        running++
        setRows(current => ({ ...current, [id]: { ...(held ?? { key, frames: [] }), phase: 'reading', issue: undefined } }))
        void observeClusterResources(machine, api.nodePublishing, signal, read => {
          if (signal.aborted) return
          setRows(current => {
            const previous = current[id]?.key === key ? current[id] : undefined
            const same = previous?.read?.access === read.access && previous.read.carrier.kind === read.carrier.kind && previous.read.carrier.id === read.carrier.id
              && sameNodeResourceRevision(previous.read.reply, read.reply)
            const lastSample = read.reply.status === 'available' ? read.reply.sample : read.reply.status === 'unavailable' && same ? previous?.lastSample : undefined
            const frames = read.reply.status === 'available' ? appendNodeSample(same ? previous!.frames : [], read.reply.sample) : read.reply.status === 'unavailable' && same ? previous!.frames : []
            return { ...current, [id]: { key, phase: 'reading', read, lastSample, frames, completedAt: Date.now() } }
          })
        }, held?.read?.reply.node.runtimeId).then(() => {
          if (!signal.aborted) setRows(current => ({ ...current, [id]: { ...current[id]!, phase: 'observed' } }))
        }, cause => {
          if (!signal.aborted) setRows(current => ({ ...current, [id]: {
            ...(current[id]?.key === key ? current[id]! : { key, frames: [] }),
            phase: 'unavailable', issue: cause instanceof Error ? cause.message : String(cause)
          } }))
        }).finally(() => {
          running--
          if (pending.get(id) === job) pending.delete(id)
          if (!closed) { pump(); setReading(pending.size > 0) }
        })
      }
    }
    const schedule = (items: Iterable<ClusterMachine>) => {
      if (closed) return
      for (const machine of items) if (!pending.has(machine.id)) {
        const id = machine.id, key = clusterMachineKey(machine)
        const job = { machine, key, controller: new AbortController() }
        pending.set(id, job); queue.push(job)
        setRows(current => ({ ...current, [id]: { ...(current[id]?.key === key ? current[id]! : { key, frames: [] }), phase: 'queued' } }))
      }
      setReading(pending.size > 0); pump()
    }
    request.current = id => {
      if (!observing) return
      const selected = id ? catalog.get(id) : undefined
      if (!id || selected) schedule(selected ? [selected] : catalog.values())
    }
    syncMachines.current = () => {
      const next = new Map(currentMachines.current.map(machine => [machine.id, machine]))
      const changed = [...next.values()].filter(machine => {
        const old = catalog.get(machine.id)
        return !old || clusterMachineKey(old) !== clusterMachineKey(machine)
      })
      for (const [id, job] of pending) {
        const machine = next.get(id)
        if (machine && clusterMachineKey(machine) === job.key) continue
        job.controller.abort(); pending.delete(id)
      }
      queue = queue.filter(job => !job.controller.signal.aborted)
      catalog = next
      setRows(rows => Object.fromEntries(Object.entries(rows).filter(([id, row]) => {
        const machine = next.get(id)
        return machine && clusterMachineKey(machine) === row.key
      })))
      if (observing) schedule(changed)
    }
    const observe = () => {
      observing = true
      schedule(catalog.values())
    }
    let observer: IntersectionObserver | undefined
    if (section.current && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) { observer?.disconnect(); observe() }
      })
      observer.observe(section.current)
    }
    else observe()
    return () => {
      closed = true
      observer?.disconnect()
      for (const job of pending.values()) job.controller.abort()
      request.current = () => {}; syncMachines.current = () => {}; setReading(false)
      setRows(current => Object.fromEntries(Object.entries(current).map(([id, row]) => [id, pending.has(id) ? { ...row, phase: 'idle' as const } : row])))
    }
  }, [observingPage])
  useEffect(() => { syncMachines.current() }, [fingerprint])
  useEffect(() => { if (refreshRevision !== undefined) request.current() }, [refreshRevision])
  const originals = machines.map(machine => ({ machine, row: rows[machine.id]?.key === clusterMachineKey(machine) ? rows[machine.id] : undefined }))
  const unconfirmed = machines.filter(machine => !machine.runtimeId && machine.hosts.length === 0)
  const unconfirmedLinks = unconfirmed.reduce((count, machine) =>
    count + machine.devices.reduce((links, device) => links + uniqueDeviceRoutes(device).length, 0), 0)
  const separateSource = originals.find(({ machine }) => machine.separateMeshIdentity)
  const deviceCount = machines.length - unconfirmed.length - Number(Boolean(separateSource))
  const observed = originals.filter(item => item !== separateSource && (
    item.row?.read?.reply.status === 'available' ||
    item.machine.hosts.some(host => host.kind === 'local') && separateSource?.row?.read?.reply.status === 'available'
  )).length
  const attention = ({ row }: { row?: Row | undefined }) => row?.phase === 'unavailable' || row?.read?.reply.status === 'withheld' || row?.read?.reply.status === 'unavailable' || row?.read?.reply.status === 'available' && partialSample(row.read.reply.sample)
  const inFilter = (item: typeof originals[number]) => filter === 'all' || (filter === 'attention' ? attention(item) : item.row?.read?.reply.status === 'available')
  const needle = query.trim().toLocaleLowerCase()
  const shown = originals.filter(item => {
    const { machine, row } = item
    if (machine.id === requestedMachineId && expandedMachineId === machine.id) return true
    const fields = [machine.label, row?.read?.reply.node.runtimeId ?? '', row?.read?.reply.node.displayName ?? '']
    for (const host of machine.hosts) {
      fields.push(host.id, hostConnectionSummary(host))
      if (host.kind === 'ssh') fields.push(host.runtimeId ?? '', ...(host.transport === 'tailcat' ? [] : [host.hostname, host.port?.toString() ?? '']))
    }
    for (const relay of machine.relays) fields.push('Relay', relay.label, relay.edgeId, relay.runtimeId)
    for (const device of machine.devices) fields.push(device.serverId, device.displayName ?? '', device.alias ?? '', device.runtimeId ?? '')
    return fields.some(field => field.toLocaleLowerCase().includes(needle)) && inFilter(item)
  })
  return <section ref={section} className="cluster-machines" id="cluster-machine-resources" tabIndex={-1} aria-label="Cluster machine resources" data-settings-field="mesh-machines">
    <header className="cluster-machines-hero">
      <img src={devicesArt} alt="" width="1100" height="619" draggable={false} />
      <div className="cluster-machines-hero__content">
        <strong>{deviceCount} {deviceCount === 1 ? 'local or saved device' : 'local and saved devices'}{unconfirmedLinks ? ` · ${unconfirmedLinks} unconfirmed ${unconfirmedLinks === 1 ? 'link' : 'links'}` : null}</strong>
        <span className="cluster-machines-coverage" role="status">Resources · {observed} / {deviceCount} sampled{separateSource ? ' · 1 separate identity on this Mac' : ''}</span>
        {onAddDevice || onShareDevice ? <div className="cluster-machines-hero__actions">
          {onAddDevice ? <Button variant="primary" className="cluster-add-device" data-settings-field="add-device" aria-expanded={Boolean(addDeviceContent)} onClick={onAddDevice}>
            <SemanticIcon name="action.add-item" size={14} /> Add device
          </Button> : null}
          {onShareDevice ? <Button onClick={onShareDevice}>Share this device</Button> : null}
        </div> : null}
      </div>
    </header>
    {addDeviceContent}
    {relayIssue ? <details className="cluster-machines-route-issue field-hint"><summary>Saved Relay routes could not be read.</summary>{relayIssue}</details> : null}
    <div className="cluster-machines-directory">
      <div className="cluster-machines-tools">
        <SegmentedControl className="cluster-machines-toolbar" aria-label="Machine status filter"
          options={deviceStatusFilters} value={filter} onValueChange={setFilter} />
        <div className="cluster-machines-actions">
          <SearchInput aria-label="Filter saved devices" clearLabel="Clear device search" value={query} onValueChange={setQuery} placeholder="Find a device" />
          <SettingsRefreshButton label="Refresh resources" reading={reading || directoryReading === true}
            onRefresh={() => { if (onRefreshDirectory) onRefreshDirectory(); else request.current() }} />
        </div>
      </div>
      <div className="cluster-machines-grid">
      {shown.length ? <div className="cluster-machines-column-headings settings-data-column-headings" aria-hidden="true"><span>Device</span><span>CPU</span><span>Memory</span><span>Storage</span><span>Resource status</span></div> : null}
      {shown.map(({ machine, row }) => <MachineCard key={machine.id} machine={machine} row={row}
        settingsField={machine.id === requestedMachineId ? reveal?.field : undefined}
        pairingVerified={machine.devices.some(device => pairedChecks?.has(device.id))}
        expanded={expandedMachineId === machine.id} onToggle={() => setExpandedKey(
          expandedMachineId === machine.id ? undefined : machine.runtimeId ? machine.id : machine.devices[0]?.id ?? machine.id)}
        openingResult={openingResults[machine.id]} updateOpening={update => setOpeningResults(current => ({ ...current, [machine.id]: update(current[machine.id]) }))}
        onRefresh={() => request.current(machine.id)} onConnections={onConnections} onSeparateNode={onSeparateNode} />)}</div>
      {!shown.length ? <p className="cluster-machines-empty">{machines.length ? `No saved devices match this filter. ${machines.length} saved connections remain available.` : 'No saved connections yet.'}{needle ? <> <Button type="button" onClick={() => setQuery('')}>Clear filter</Button></> : null}</p> : null}
    </div>
  </section>
}
function MachineCard({ machine, row, expanded, settingsField, pairingVerified, openingResult, updateOpening, onToggle, onRefresh, onConnections, onSeparateNode }: {
  machine: ClusterMachine; row?: Row | undefined; expanded: boolean; onToggle(): void; onRefresh(): void
  settingsField?: string | undefined
  pairingVerified: boolean
  openingResult: OpeningObservation | undefined
  updateOpening(update: (current: OpeningObservation | undefined) => OpeningObservation | undefined): void
  onConnections?: ((hostId: string) => void) | undefined
  onSeparateNode?: (() => void) | undefined
}) {
  const label = row?.read?.reply.node.displayName || machine.label
  const host = machine.hosts[0], relay = machine.relays[0]
  const detailsId = useId()
  const device = machine.devices[0]
  const deviceRoutes = device ? uniqueDeviceRoutes(device) : []
  const primaryLink = deviceRoutes[0]?.url
  const deviceLinks = deviceRoutes.map(route => route.url)
  function hostTarget(connection: Extract<HostConfig, { kind: 'ssh' }>) {
    return { hostId: connection.id, ...(connection.runtimeId ? { expectedRuntimeId: connection.runtimeId } : {}) }
  }
  const carriers: { target: RemoteViewCandidate; label: string }[] = [
    ...machine.hosts.flatMap(connection => connection.kind === 'ssh'
      ? [{ target: { hostId: connection.id }, label: hostTransportLabel(connection) }] : []),
    ...machine.relays.map(connection => ({ target: { relayEdgeId: connection.edgeId }, label: connection.label + ' · Relay' })),
    ...machine.devices.map(saved => {
      const routes = uniqueDeviceRoutes(saved)
      return { target: { deviceLinks: routes.map(route => route.url) },
        label: routes.length === 1 ? routes[0]!.gateway : 'Saved device access links' }
    }).filter(entry => entry.target.deviceLinks.length > 0),
  ]
  const mixed = Boolean(machine.runtimeId && carriers.length > 1)
  const target: RemoteViewTarget | undefined = mixed && machine.runtimeId
    ? { expectedRuntimeId: machine.runtimeId, candidates: carriers.map(entry => entry.target) }
    : device && primaryLink
    ? { deviceLinks, ...(device.runtimeId ? { expectedRuntimeId: device.runtimeId } : {}) }
    : host?.kind === 'ssh'
    ? hostTarget(host)
    : relay ? { relayEdgeId: relay.edgeId, expectedRuntimeId: relay.runtimeId } : undefined
  const candidateSet = JSON.stringify(target)
  const currentOpening = openingResult?.candidateSet === candidateSet ? openingResult : undefined
  const opening = currentOpening?.pending === true
  const openIssue = currentOpening?.issue
  const observation = currentOpening?.result
  const failedOpening = observation && 'unavailable' in observation ? observation : undefined
  const observedOpening = observation && 'runtimeId' in observation && (!machine.runtimeId || machine.runtimeId === observation.runtimeId)
    ? observation : undefined
  const routeLabels = currentOpening?.routeLabels ?? []
  const defaultRouteLabels = mixed || !deviceRoutes.length ? carriers.map(entry => entry.label) : deviceRoutes.map(route => route.gateway)
  const deviceLinkLabel = (link: string | undefined) => link && machine.devices.flatMap(saved => saved.routes).find(route => route.url === link)?.gateway
  const usedCarrier = observedOpening && (deviceLinkLabel(observedOpening.link)
    ?? ('candidate' in observedOpening ? (observedOpening.transport === 'ssh' ? 'SSH' : observedOpening.transport === 'tailcat'
      ? 'Tailcat' : routeLabels[observedOpening.candidate]) : undefined))
  async function openRemoteView(original: RemoteViewTarget, routeLabels: readonly string[] = defaultRouteLabels) {
    const attempt = { operation: Symbol(), candidateSet, routeLabels }
    const finish = (result?: RemoteViewOpeningResult, issue?: string) => updateOpening(current => current?.operation === attempt.operation
      ? { ...attempt, pending: false, ...(result ? { result } : {}), ...(issue ? { issue } : {}) } : current)
    updateOpening(() => ({ ...attempt, pending: true }))
    try {
      const receipt = await api.ui.openMeshDevice(original)
      finish(receipt)
      if (receipt && 'runtimeId' in receipt && receipt.link) recordSavedDeviceIdentity(receipt.link, receipt)
    }
    catch (cause) { finish(undefined, cause instanceof Error ? cause.message : String(cause)) }
  }
  const reply = row?.read?.reply, sample = reply?.status === 'available' ? reply.sample : reply?.status === 'unavailable' ? row?.lastSample : undefined
  const point = nodeTrendPoints(row?.frames ?? []).at(-1)
  const stale = row?.phase === 'unavailable' || row?.phase === 'reading' || row?.phase === 'idle' || row?.phase === 'queued' || reply?.status === 'unavailable'
  const partial = sample && partialSample(sample)
  const state = row?.phase === 'queued' ? 'Queued' : row?.phase === 'idle' && sample ? 'Last sampled' : row?.phase === 'unavailable' ? 'Resources unavailable' : row?.phase === 'reading' ? 'Reading' : reply?.status === 'withheld' ? 'Not shared' : reply?.status === 'unavailable' ? 'Sample unavailable' : sample ? partial ? 'Partial sample' : 'Sampled' : 'Not observed'
  const resourceCarrier = row?.phase === 'observed' ? row.read?.carrier : undefined
  const memory = sample?.memory.state === 'available' && sample.memory.value.totalBytes > 0 ? sample.memory.value : undefined
  const volume = sample?.filesystem.state === 'available' ? sample.filesystem.value : undefined
  const cpu = point?.hostCpu
  const details = sample ? [sample.cpu, sample.memory, sample.filesystem, sample.system, sample.process].filter(value => value.state === 'unavailable') : []
  const memoryUsed = memory ? 100 * (1 - memory.freeBytes / memory.totalBytes) : undefined
  const storageUsed = volume && volume.totalBytes > 0 ? 100 * (1 - volume.availableBytes / volume.totalBytes) : undefined
  const hostIssue = row?.issue ?? (reply?.status === 'unavailable' ? reply.message : undefined)
  const attention = Boolean(hostIssue || reply?.status === 'withheld' || partial)
  const source = row?.read?.access === 'private' ? 'Private owner view' : row?.read?.access === 'published' ? 'Published resources' : 'Not observed'
  const reading = row?.phase === 'reading' || row?.phase === 'queued'
  const connection = machine.separateMeshIdentity ? 'Separate Mesh identity · This device' : host?.kind === 'local' ? 'This device' : pairingVerified ? 'Relay verified'
    : row?.phase === 'observed' && reply ? 'Connection verified' : device && !device.runtimeId ? 'Identity unconfirmed' : 'Saved device'
  return <article className="cluster-machine" data-cluster-host={host?.id ?? machine.id} data-expanded={expanded}>
    <div className="cluster-machine-row">
      <button type="button" className="cluster-machine-disclosure" aria-label={`Details for ${label}`}
        data-settings-field={settingsField} aria-expanded={expanded} aria-controls={detailsId}
        aria-describedby={`${detailsId}-cpu ${detailsId}-memory ${detailsId}-storage ${detailsId}-status`} onClick={onToggle}>
        <span className="cluster-machine-identity">
          <span className="cluster-machine-icon" data-local={host?.kind === 'local' || machine.separateMeshIdentity === true}><HostIcon kind={machine.separateMeshIdentity ? 'local' : host?.kind ?? 'ssh'} size={17} /></span>
          <span><strong>{label}</strong><small>{connection}</small></span>
        </span>
        <Measurement id={detailsId + '-cpu'} label="CPU" value={cpu == null ? '—' : `${cpu.toFixed(1)}%`} ratio={cpu ?? undefined} />
        <Measurement id={detailsId + '-memory'} label="Memory" value={memoryUsed === undefined ? '—' : `${Math.round(memoryUsed)}%`} ratio={memoryUsed} />
        <Measurement id={detailsId + '-storage'} label="Storage" value={storageUsed === undefined ? '—' : `${Math.round(storageUsed)}%`} ratio={storageUsed} />
        <span id={detailsId + '-status'} className="cluster-machine-sample">
          <strong className="cluster-machine-state" data-state={row?.phase ?? 'unknown'} data-tone={attention ? 'attention' : sample && !stale ? 'confirmed' : 'neutral'}>{state}</strong>
          {sample ? <small>{stale ? 'Last confirmed ' : ''}{when(sample.observedAt)}</small> : null}
          {resourceCarrier && reply?.status === 'withheld' && row?.completedAt ? <small>Checked {when(row.completedAt)}</small> : null}
        </span>
        <SemanticIcon className="cluster-machine-chevron" name="navigation.disclosure" size={14} aria-hidden="true" />
      </button>
      <div className="cluster-machine-action">
        {target ? <Button className="cluster-machine-manage" aria-label={`Remote View for ${label}`} disabled={opening} onClick={() => void openRemoteView(target)}>{opening ? 'Opening…' : 'Remote View'}</Button>
          : machine.separateMeshIdentity && onSeparateNode ? <Button className="cluster-machine-manage" aria-label={`Manage ${label}`} onClick={onSeparateNode}>Manage</Button>
          : host && onConnections ? <Button className="cluster-machine-manage" aria-label={`Manage ${label}`} onClick={() => onConnections(host.id)}>Manage</Button> : null}
      </div>
    </div>
    {(openIssue || failedOpening) && <div className="settings-inline-error cluster-machine-error" role="status">
      <strong>{label}</strong> · {failedOpening?.unavailable ?? openIssue}
      {failedOpening && <dl aria-label="Remote View connection stages" className="cluster-machine-facts">
        {routeLabels.map((route, index) => {
          const phases = failedOpening.failures.filter(failure => failure.candidate === index)
          return <Fragment key={index}>
            <dt>{route}</dt>
            <dd>{phases.length ? phases.map(failure => [deviceLinkLabel(failure.deviceLink), connectionFailureLabel(failure)].filter(Boolean).join(' · ')).join(' · ')
              : 'Stage unconfirmed'}</dd>
          </Fragment>
        })}
      </dl>}
    </div>}
    <div id={detailsId} className="cluster-machine-details" hidden={!expanded}>
      {expanded && <div className="cluster-machine-detail-surface">
        <div className="cluster-machine-detail-grid">
          <section aria-label="Connections">
            <header className="cluster-machine-detail-heading">
              <h4><SemanticIcon name="object.network" size={15} aria-hidden="true" />Connections</h4>
            </header>
            {observedOpening && usedCarrier ? <dl aria-label="Remote View opening" className="cluster-machine-opening">
              <div className="cluster-machine-opening-used">
                <dt><SemanticIcon name="status.completed" size={19} aria-hidden="true" />Remote View used</dt>
                <dd>{usedCarrier}</dd>
              </div>
              {observedOpening.failures?.map(failure => {
                const route = failure.deviceLink ? deviceLinkLabel(failure.deviceLink) : routeLabels[failure.candidate]
                return route && <div className="cluster-machine-opening-stage" key={JSON.stringify([failure.candidate, failure.deviceLink, failure.phase])}>
                  <dt>{route}</dt><dd>{connectionFailureLabel(failure)}</dd>
                </div>
              })}
            </dl> : null}
            <ul className="cluster-machine-paths">
              {machine.hosts.map(connection => <li className="cluster-machine-path" key={connection.id}>
                <ConnectionLabel icon={connection.kind === 'local' ? 'object.display' : connection.transport === 'tailcat' ? 'object.link' : 'object.terminal'}
                  title={hostTransportLabel(connection)} detail={hostConnectionSummary(connection)} />
                <div className="cluster-machine-path-actions">
                  {onConnections ? <Button className="cluster-machine-detail-quiet" data-manage-connection={connection.id} aria-label={`Manage ${connection.label}`} onClick={() => onConnections(connection.id)}>Manage</Button> : null}
                  {connection.kind === 'ssh' && (mixed || connection !== host || primaryLink) ? <Button disabled={opening}
                    onClick={() => void openRemoteView(hostTarget(connection), [hostTransportLabel(connection)])}>Remote View via {hostTransportLabel(connection)}</Button> : null}
                </div>
              </li>)}
              {machine.relays.map(connection => <li className="cluster-machine-path" key={connection.edgeId}>
                <ConnectionLabel icon="object.hosts" title="Relay"
                  detail={connection.label + (resourceCarrier?.kind === 'relay' && resourceCarrier.id === connection.edgeId ? ' · Relay connected' : '')} />
                {mixed || connection !== relay || host || primaryLink ? <Button disabled={opening} aria-label={`Remote View via ${connection.label} (Relay)`}
                  onClick={() => void openRemoteView({ relayEdgeId: connection.edgeId, expectedRuntimeId: connection.runtimeId }, [connection.label])}>Remote View via Relay</Button> : null}
              </li>)}
              {machine.devices.flatMap(device => uniqueDeviceRoutes(device).map(route => <li key={route.url} className="cluster-machine-path">
                <ConnectionLabel icon="object.link" title="Relay access link"
                  detail={route.gateway + (resourceCarrier?.kind === 'device' && resourceCarrier.id === route.url ? ' · Resources checked' : '')} />
                {mixed || deviceLinks.length > 1 || route.url !== primaryLink ? <Button disabled={opening}
                  aria-label={`Remote View via ${route.gateway}`} onClick={() => void openRemoteView(savedDeviceLinkTarget(route.url, device.runtimeId), [route.gateway])}>Remote View via link</Button> : null}
              </li>))}
            </ul>
          </section>
          <section aria-label="Resources">
            <header className="cluster-machine-detail-heading"><h4><SemanticIcon name="object.performance" size={15} aria-hidden="true" />Resources</h4>
              <SettingsRefreshButton className="cluster-machine-detail-quiet" label="Refresh" reading={reading}
                onRefresh={onRefresh} accessibleLabel={`Refresh ${label}`} /></header>
            {reply?.status === 'withheld' ? <p>This device does not publish system resources.</p> : null}
            {hostIssue ? <p className="cluster-machine-detail-issue">{hostIssue}</p> : null}
            {sample ? <>
              <dl className="cluster-machine-resource-metrics">
                <ResourceMetric label="CPU" ratio={cpu ?? undefined} precision={1}
                  detail={cpu == null ? (sample.cpu.state === 'unavailable' ? 'CPU source unavailable' : 'Waiting for a compatible CPU interval') : undefined} />
                <ResourceMetric label="Memory used" ratio={memoryUsed}
                  detail={memory ? `${bytes(memory.totalBytes - memory.freeBytes)} of ${bytes(memory.totalBytes)} used` : 'Memory source unavailable'} />
                <ResourceMetric label="Storage used" ratio={storageUsed}
                  detail={volume ? `${bytes(volume.availableBytes)} available of ${bytes(volume.totalBytes)}` : 'Volume source unavailable'} />
              </dl>
              <dl className="cluster-machine-facts cluster-machine-resource-facts">
                <dt>System</dt><dd>{sample.system.state === 'available' ? `${sample.system.value.platform} · ${sample.system.value.architecture} · Up ${uptime(sample.system.value.uptimeSeconds)}` : 'System source unavailable'}</dd>
                <dt>Sample</dt><dd>{when(sample.observedAt)} · {source}</dd>
              </dl>
            </> : reply?.status !== 'withheld' && !hostIssue ? <p>No resource sample available yet.</p> : null}
          </section>
        </div>
        <details className="cluster-machine-diagnostics">
          <summary>Technical details</summary>
          <dl className="cluster-machine-facts">
            {host ? <><dt>Saved Host</dt><dd><code>{host.id}</code></dd></> : null}
            <dt>Runtime</dt><dd><code>{reply?.node.runtimeId ?? 'Not confirmed'}</code></dd>
            <dt>Owner instance</dt><dd><code>{reply?.node.ownerInstanceId ?? 'Not confirmed'}</code></dd>
            <dt>Source</dt><dd>{source}</dd>
            <dt>Core process</dt><dd>{sample?.processId ?? 'Not observed'}</dd>
            <dt>Core memory</dt><dd>{sample?.process.state === 'available' ? `${(sample.process.value.rssBytes / 1024 ** 2).toFixed(1)} MiB RSS` : 'Not observed'}</dd>
            <dt>Checked</dt><dd>{row?.completedAt ? when(row.completedAt) : 'Not observed'}</dd>
          </dl>
          {row?.read?.privateIssue ? <p>Private read: {row.read.privateIssue}</p> : null}
          {row?.read?.earlierIssue ? <p>Earlier resource route: {row.read.earlierIssue}</p> : null}
          {details.map((value, index) => <p key={index}>{value.state === 'unavailable' ? value.message : ''}</p>)}
        </details>
      </div>}
    </div>
  </article>
}
