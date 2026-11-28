import type { NodeResources } from '@agentmux/core/node-publishing'
import type { HostRouteEdge } from '@agentmux/core/host-route'
import type { HostConfig } from '../../../../shared/contracts'
import type { DesktopNodePublishingPort } from '../../../../shared/node-publishing'
import { confirmNodeResources, readSavedHostResources, type HostResourceRead } from './saved-host-resource-reader'
import type { SavedDevice } from '../../lib/saved-mesh-devices'

type RelaySource = Pick<HostRouteEdge, 'edgeId' | 'label'> & { runtimeId: string }
export type ClusterMachine = { id: string; label: string; runtimeId?: string; separateMeshIdentity?: true; hosts: HostConfig[]; relays: RelaySource[]; devices: SavedDevice[] }
type ResourceCarrier = { kind: 'host' | 'relay' | 'device'; id: string }
export type ClusterResourceRead = { reply: NodeResources; access: 'private' | 'published'; carrier: ResourceCarrier; privateIssue?: string; earlierIssue?: string }
export function clusterHostKey({ label: _label, ...host }: HostConfig): string { return JSON.stringify(host) }
function pairedLinks(machine: ClusterMachine): string[] {
  if (!machine.runtimeId) return []
  return [...new Set(machine.devices.flatMap(device => device.routes.map(route => route.url)))]
}
export function clusterMachineKey(machine: ClusterMachine): string {
  return JSON.stringify([machine.hosts.map(clusterHostKey), machine.relays.map(relay => relay.edgeId), pairedLinks(machine), machine.separateMeshIdentity])
}

/** Associate only unique, already pinned routes. An unbound Host keeps its own row. */
export function clusterMachines(hosts: readonly HostConfig[], edges: readonly HostRouteEdge[], devices: readonly SavedDevice[] = [], separateMeshRuntime?: string | null): ClusterMachine[] {
  const rows = new Map<string, ClusterMachine>()
  function row(runtimeId: string | undefined, kind: string, key: string, label: string) {
    const id = JSON.stringify(runtimeId ? ['runtime', runtimeId] : [kind, key])
    let item = rows.get(id)
    if (!item) {
      item = { id, label, ...(runtimeId ? { runtimeId } : {}), hosts: [], relays: [], devices: [] }
      rows.set(id, item)
    }
    return item
  }
  for (const host of hosts) {
    const item = row(host.kind === 'ssh' ? host.runtimeId : undefined, 'host', host.id, host.label)
    item.hosts.push(host)
    if (host.kind === 'local' && separateMeshRuntime)
      row(separateMeshRuntime, 'local-mesh', separateMeshRuntime, 'Separate Mesh identity').separateMeshIdentity = true
  }
  for (const edge of edges) {
    if (edge.kind !== 'relay' || edge.runtimeId === undefined) continue
    const relay = { edgeId: edge.edgeId, label: edge.label, runtimeId: edge.runtimeId }
    const item = row(relay.runtimeId, 'relay', relay.edgeId, relay.label)
    item.relays.push(relay)
  }
  for (const device of devices) row(device.runtimeId, 'device', device.id, device.displayName || device.alias || 'Relay access link').devices.push(device)
  return [...rows.values()]
}
const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause)
const interval = (signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  signal.throwIfAborted()
  const abort = () => { clearTimeout(timer); reject(signal.reason) }
  const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, 600)
  signal.addEventListener('abort', abort, { once: true })
})

async function readSavedHost(host: HostConfig, port: DesktopNodePublishingPort, signal: AbortSignal, originalRuntimeId?: string) {
  const runtimeId = (host.kind === 'ssh' ? host.runtimeId : undefined) ?? originalRuntimeId
    ?? (await port.call('node.inspect', { hostId: host.id }, signal)).node.runtimeId
  let previous: HostResourceRead | undefined
  return async (): Promise<ClusterResourceRead> => {
    previous = await readSavedHostResources(port, { hostId: host.id, expectedRuntimeId: runtimeId }, signal, previous)
    return { ...previous, carrier: { kind: 'host', id: host.id } }
  }
}

/** The interval stays on the carrier that produced its first sample. */
export async function observeClusterResources(machine: ClusterMachine, port: DesktopNodePublishingPort, signal: AbortSignal,
  publish: (read: ClusterResourceRead) => void, originalRuntimeId?: string): Promise<void> {
  type Read = () => Promise<ClusterResourceRead>
  const candidates: Read[] = machine.hosts.map(host => {
    let read: Read | undefined
    return async () => {
      read ??= await readSavedHost(host, port, signal, originalRuntimeId)
      return await read()
    }
  })
  function published(carrier: ResourceCarrier, runtimeId: string, read: () => Promise<NodeResources | null>): Read {
    return async () => {
      signal.throwIfAborted()
      const reply = await read()
      signal.throwIfAborted()
      if (!reply) throw new Error('This saved device link still needs pairing.')
      confirmNodeResources(reply, runtimeId)
      return { reply, access: 'published', carrier }
    }
  }
  for (const relay of machine.relays) {
    candidates.push(published({ kind: 'relay', id: relay.edgeId }, relay.runtimeId, () =>
      port.call('node.resources', { relayEdgeId: relay.edgeId, expectedRuntimeId: relay.runtimeId }, signal)))
  }
  const runtimeId = machine.runtimeId
  if (machine.separateMeshIdentity && runtimeId) candidates.unshift(async () => {
    const reply = await port.owner({ hostId: 'local', expectedRuntimeId: runtimeId, separateMeshIdentity: true }, 'settings.node.resources', {}, signal)
    return { reply: confirmNodeResources(reply, runtimeId), access: 'private', carrier: { kind: 'host', id: machine.id } }
  })
  if (runtimeId) for (const link of pairedLinks(machine)) {
    candidates.push(published({ kind: 'device', id: link }, runtimeId, () =>
      port.readDevice({ link, method: 'node.resources', expectedRuntimeId: runtimeId }, signal)))
  }
  let earlierIssue: string | undefined
  for (const read of candidates) {
    let first: ClusterResourceRead
    try {
      first = await read()
    } catch (cause) {
      signal.throwIfAborted()
      earlierIssue ??= message(cause)
      continue
    }
    publish({ ...first, ...(earlierIssue ? { earlierIssue } : {}) })
    // The interval belongs to this read and stays on the adopted carrier.
    if (first.reply.status === 'available') {
      await interval(signal)
      publish({ ...await read(), ...(earlierIssue ? { earlierIssue } : {}) })
    }
    return
  }
  if (earlierIssue) throw new Error(earlierIssue)
}
