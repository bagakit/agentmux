import { useEffect, useMemo, useRef, useState } from 'react'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { TextInput } from '@agentmux/client-ui/input'
import type { NodeResourceSample } from '@agentmux/core/node-publishing'
import type { HostRouteEdge } from '@agentmux/core/host-route'
import { Button } from '@agentmux/client-ui/components/Button'
import type { HostConfig } from '../../../../shared/contracts'
import { api } from '../../lib/api'
import { hostConnectionSummary, hostTransportLabel } from '../../lib/host-transport'
import { HostIcon } from '../HostBadge'
import { appendNodeSample, nodeTrendPoints, type NodeSampleFrame } from './node-resource-view'
import { clusterMachineKey, clusterMachines, observeClusterResources, type ClusterMachine, type ClusterResourceRead } from './cluster-resource-observation'
import './cluster-machines.css'

type Row = { key: string; phase: 'queued' | 'reading' | 'observed' | 'unavailable' | 'idle'; read?: ClusterResourceRead; lastSample?: NodeResourceSample | undefined; frames: NodeSampleFrame[]; issue?: string | undefined; completedAt?: number }
const bytes = (n: number) => { const unit = n >= 1024 ** 4 ? 'TiB' : 'GiB'; return `${(n / (unit === 'TiB' ? 1024 ** 4 : 1024 ** 3)).toFixed(1)} ${unit}` }
const partialSample = (sample: NodeResourceSample) => [sample.cpu, sample.memory, sample.filesystem, sample.system].some(metric => metric.state === 'unavailable')
const when = (at: number) => new Date(at).toLocaleTimeString()
const uptime = (n: number) => n >= 86400 ? `${Math.floor(n / 86400)}d ${Math.floor(n % 86400 / 3600)}h` : `${Math.floor(n / 3600)}h ${Math.floor(n % 3600 / 60)}m`
const noRelayEdges: readonly HostRouteEdge[] = []
function Measurement({ label, value, ratio, note }: { label: string; value: string; ratio?: number | undefined; note?: string | undefined }) {
  return <div className="cluster-machine-meter"><span>{label}</span><div className="cluster-machine-meter__track" aria-hidden="true">{ratio !== undefined ? <i style={{ width: `${Math.max(0, Math.min(100, ratio))}%` }} /> : null}</div><strong>{value}</strong>{note ? <small>{note}</small> : null}</div>
}

export function ClusterMachinesPane({ hosts, relayEdges = noRelayEdges, reachableRelay = false, relayIssue, active, onAddDevice, onConnections, onRefreshRoutes }: {
  hosts: HostConfig[]; active: boolean
  relayEdges?: readonly HostRouteEdge[]
  reachableRelay?: boolean
  relayIssue?: string
  onRefreshRoutes?: () => void
  onAddDevice?: () => void; onConnections?: (hostId: string) => void
}) {
  const [rows, setRows] = useState<Record<string, Row>>({}), latest = useRef(rows); latest.current = rows
  const request = useRef<(hostId?: string) => void>(() => {})
  const [query, setQuery] = useState(''), [filter, setFilter] = useState<'all' | 'observed' | 'attention'>('all')
  const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden')
  const section = useRef<HTMLElement>(null)
  const [reading, setReading] = useState(false)
  const machines = useMemo(() => clusterMachines(hosts, relayEdges), [hosts, relayEdges])
  const fingerprint = JSON.stringify(machines.map(machine => [machine.id, clusterMachineKey(machine)]))
  useEffect(() => { const changed = () => setVisible(document.visibilityState !== 'hidden'); document.addEventListener('visibilitychange', changed); return () => document.removeEventListener('visibilitychange', changed) }, [])
  const currentMachines = useRef(machines)
  currentMachines.current = machines
  const syncMachines = useRef<() => void>(() => {})
  useEffect(() => {
    if (!active || !visible) return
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
            const same = previous?.read?.access === read.access && previous.read.relayEdgeId === read.relayEdgeId
              && previous.read.reply.node.runtimeId === read.reply.node.runtimeId && previous.read.reply.node.ownerInstanceId === read.reply.node.ownerInstanceId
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
  }, [active, visible])
  useEffect(() => { syncMachines.current() }, [fingerprint])
  const originals = machines.map(machine => ({ machine, row: rows[machine.id]?.key === clusterMachineKey(machine) ? rows[machine.id] : undefined }))
  const observed = originals.filter(({ row }) => row?.phase === 'observed' && row.read?.reply.status === 'available').length
  const attention = ({ row }: { row?: Row | undefined }) => row?.phase === 'unavailable' || row?.read?.reply.status === 'withheld' || row?.read?.reply.status === 'unavailable' || row?.read?.reply.status === 'available' && partialSample(row.read.reply.sample)
  const inFilter = (item: typeof originals[number]) => filter === 'all' || (filter === 'attention' ? attention(item) : item.row?.read?.reply.status === 'available')
  const needle = query.trim().toLocaleLowerCase()
  const shown = originals.filter(item => {
    const { machine, row } = item
    const { host, relay } = machine
    const fields = [machine.label, row?.read?.reply.node.runtimeId ?? '']
    if (host) fields.push(host.id, hostConnectionSummary(host))
    if (host?.kind === 'ssh') fields.push(host.runtimeId ?? '', ...(host.transport === 'tailcat' ? [] : [host.hostname, host.port?.toString() ?? '']))
    if (relay) fields.push('Relay', relay.label, relay.edgeId, relay.runtimeId)
    return fields.some(field => field.toLocaleLowerCase().includes(needle)) && inFilter(item)
  })
  return <section ref={section} className="cluster-machines" id="cluster-machine-resources" tabIndex={-1} aria-label="Cluster machine resources" data-settings-field="mesh-machines">
    <header className="cluster-machines-heading">
      <div><h3>Machines</h3><div className="cluster-machines-coverage" role="status">{observed} / {machines.length} sampled <span>· Saved connections</span></div></div>
      <div className="cluster-machines-actions">
        <TextInput type="search" aria-label="Filter saved devices" value={query} onChange={event => setQuery(event.target.value)} placeholder="Find a machine" />
        <Button type="button" disabled={reading} onClick={() => { onRefreshRoutes?.(); request.current() }}>{reading ? 'Reading resources…' : 'Refresh resources'}</Button>
        {onAddDevice ? <Button type="button" className="cluster-add-device" onClick={onAddDevice}>Add SSH connection</Button> : null}
      </div>
    </header>
    {relayIssue ? <details className="field-hint"><summary>Saved Relay connections could not be read.</summary>{relayIssue}</details>
      : reachableRelay && !machines.some(machine => machine.relay) ? <p className="field-hint">Mesh endpoints were found. Resource sampling needs a saved, approved Relay connection.</p> : null}
    <div className="cluster-machines-toolbar" role="group" aria-label="Machine status filter">{(['all', 'observed', 'attention'] as const).map(value => <button type="button" className="small-button" key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{value === 'all' ? 'All hosts' : value === 'observed' ? 'With samples' : 'Needs attention'}</button>)}</div>
    {shown.length ? <div className="cluster-machines-column-headings" aria-hidden="true"><span>Device / saved connection</span><span>CPU</span><span>Memory</span><span>Storage</span><span>Sample</span><span /></div> : null}
    <div className="cluster-machines-grid">{shown.map(({ machine, row }) => <MachineCard key={machine.id} machine={machine} row={row} onRefresh={() => request.current(machine.id)} onConnections={onConnections} />)}</div>
    {!shown.length ? <p className="cluster-machines-empty">{machines.length ? `No saved devices match this filter. ${machines.length} saved connections remain available.` : 'No saved connections yet.'}{needle ? <> <Button type="button" onClick={() => setQuery('')}>Clear filter</Button></> : null}</p> : null}
  </section>
}
function MachineCard({ machine, row, onRefresh, onConnections }: { machine: ClusterMachine; row?: Row | undefined; onRefresh: () => void; onConnections?: ((hostId: string) => void) | undefined }) {
  const { host, relay, label } = machine
  const reply = row?.read?.reply, sample = reply?.status === 'available' ? reply.sample : reply?.status === 'unavailable' ? row?.lastSample : undefined
  const point = nodeTrendPoints(row?.frames ?? []).at(-1)
  const stale = row?.phase === 'unavailable' || row?.phase === 'reading' || row?.phase === 'idle' || row?.phase === 'queued' || reply?.status === 'unavailable'
  const partial = sample && partialSample(sample)
  const state = row?.phase === 'queued' ? 'Queued' : row?.phase === 'idle' && sample ? 'Last sampled' : row?.phase === 'unavailable' ? relay ? 'Connection check failed' : 'Read unavailable' : row?.phase === 'reading' ? 'Reading' : reply?.status === 'withheld' ? 'Not shared' : reply?.status === 'unavailable' ? 'Sample unavailable' : sample ? partial ? 'Partial sample' : 'Sampled' : 'Not observed'
  const path = !host ? 'Relay' : host.kind === 'local' ? 'Local' : host.transport === 'tailcat' ? 'Tailcat · private address' : `${hostTransportLabel(host)} · ${host.hostname || 'Hostname required'}`
  const connected = row?.phase === 'observed' && row.read?.relayEdgeId
  const memory = sample?.memory.state === 'available' && sample.memory.value.totalBytes > 0 ? sample.memory.value : undefined
  const volume = sample?.filesystem.state === 'available' ? sample.filesystem.value : undefined
  const cpu = point?.hostCpu
  const details = sample ? [sample.cpu, sample.memory, sample.filesystem, sample.system, sample.process].filter(value => value.state === 'unavailable') : []
  return <article className="cluster-machine" data-cluster-host={host?.id ?? machine.id}>
    <div className="cluster-machine-row">
      <div className="cluster-machine-identity"><HostIcon kind={host?.kind ?? 'ssh'} size={17} /><div><h4>{label}</h4><span>{connected ? 'Relay connected' : host && relay ? path + ' · Relay saved' : path}</span></div></div>
      <Measurement label="Host CPU" value={cpu == null ? '—' : `${cpu.toFixed(1)}%`} ratio={cpu ?? undefined} note={sample?.cpu.state === 'unavailable' ? 'CPU source unavailable' : sample && cpu == null ? 'Waiting for a compatible CPU interval' : undefined} />
      <Measurement label="Memory" value={memory ? `${Math.round(100 * (1 - memory.freeBytes / memory.totalBytes))}%` : '—'} ratio={memory ? 100 * (1 - memory.freeBytes / memory.totalBytes) : undefined} note={memory ? `${bytes(memory.totalBytes - memory.freeBytes)} / ${bytes(memory.totalBytes)}` : sample?.memory.state === 'unavailable' ? 'Memory source unavailable' : undefined} />
      <Measurement label="Storage volume" value={volume && volume.totalBytes > 0 ? `${Math.round(100 * (1 - volume.availableBytes / volume.totalBytes))}%` : '—'} ratio={volume && volume.totalBytes > 0 ? 100 * (1 - volume.availableBytes / volume.totalBytes) : undefined} note={volume ? `${bytes(volume.availableBytes)} available / ${bytes(volume.totalBytes)}` : sample?.filesystem.state === 'unavailable' ? 'Volume source unavailable' : undefined} />
      <div className="cluster-machine-sample"><strong className="cluster-machine-state" data-state={row?.phase ?? 'unknown'}>{state}</strong>
        {sample ? <small>{stale ? 'Last confirmed ' : ''}{when(sample.observedAt)}{sample.system.state === 'available' ? ` · Up ${uptime(sample.system.value.uptimeSeconds)}` : ''}</small> : null}
        {connected && reply?.status === 'withheld' && row?.completedAt ? <small>Checked {when(row.completedAt)}</small> : null}
      </div>
      {host && onConnections ? <Button type="button" className="cluster-machine-manage" aria-label={`Manage ${label}`} onClick={() => onConnections(host.id)}>Manage</Button> : <span />}
    </div>
    <details className="cluster-machine-details"><summary title="Sample details" aria-label={`Sample details for ${label}`}><SemanticIcon name="navigation.disclosure" size={13} aria-hidden="true" /></summary>
      {reply?.status === 'withheld' ? <p>This node does not publish system resources.</p> : null}
      {row?.issue || reply?.status === 'unavailable' ? <p>{row?.issue ?? (reply?.status === 'unavailable' ? reply.message : '')}</p> : null}
      <dl>{host ? <><dt>Saved Host</dt><dd>{host.id}</dd></> : null}{relay ? <><dt>Relay edge</dt><dd>{relay.label}</dd></> : null}<dt>Runtime</dt><dd>{reply?.node.runtimeId ?? 'Not confirmed'}</dd><dt>Owner instance</dt><dd>{reply?.node.ownerInstanceId ?? 'Not confirmed'}</dd><dt>Source</dt><dd>{row?.read?.access === 'private' ? 'Private owner view' : row?.read?.access === 'published' ? 'Published resources' : 'Not observed'}</dd>
        <dt>Core process</dt><dd>{sample?.processId ?? 'Not observed'}</dd><dt>Core memory</dt><dd>{sample?.process.state === 'available' ? `${(sample.process.value.rssBytes / 1024 ** 2).toFixed(1)} MiB RSS` : 'Not observed'}</dd>
        <dt>System</dt><dd>{sample?.system.state === 'available' ? `${sample.system.value.platform} · ${sample.system.value.architecture}` : 'Not observed'}</dd>
        <dt>Checked</dt><dd>{row?.completedAt ? when(row.completedAt) : 'Not observed'}</dd></dl>
      {row?.read?.privateIssue ? <p>Private read: {row.read.privateIssue}</p> : null}
      {row?.read?.hostIssue ? <p>Saved Host read: {row.read.hostIssue}</p> : null}
      {details.map((value, index) => <p key={index}>{value.state === 'unavailable' ? value.message : ''}</p>)}
      <div className="cluster-machine-footer"><Button type="button" disabled={row?.phase === 'reading' || row?.phase === 'queued'} onClick={onRefresh} aria-label={`Refresh ${label}`}>Refresh this machine</Button></div>
    </details>
  </article>
}
