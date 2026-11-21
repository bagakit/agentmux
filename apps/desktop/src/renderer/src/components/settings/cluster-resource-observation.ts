import type { NodeResources } from '@agentmux/core/node-publishing'
import type { HostRouteEdge } from '@agentmux/core/host-route'
import type { HostConfig } from '../../../../shared/contracts'
import type { DesktopNodePublishingPort } from '../../../../shared/node-publishing'
import type { SavedDevice } from './saved-mesh-devices'

type RelaySource = Pick<HostRouteEdge, 'edgeId' | 'label'> & { runtimeId: string }
export type ClusterMachine = { id: string; label: string; runtimeId?: string; host?: HostConfig; relay?: RelaySource; hosts: HostConfig[]; relays: RelaySource[]; devices: SavedDevice[] }
export type ClusterResourceRead = { reply: NodeResources; access: 'private' | 'published'; relayEdgeId?: string; privateIssue?: string; hostIssue?: string }
export function clusterHostKey({ label: _label, ...host }: HostConfig): string { return JSON.stringify(host) }
export function clusterMachineKey({ host, relay }: ClusterMachine): string {
  return JSON.stringify([host && clusterHostKey(host), relay?.edgeId, relay?.runtimeId])
}

/** Associate only unique, already pinned routes. An unbound Host keeps its own row. */
export function clusterMachines(hosts: readonly HostConfig[], edges: readonly HostRouteEdge[], devices: readonly SavedDevice[] = []): ClusterMachine[] {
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
    item.host ??= host
  }
  for (const edge of edges) {
    if (edge.kind !== 'relay' || edge.runtimeId === undefined) continue
    const relay = { edgeId: edge.edgeId, label: edge.label, runtimeId: edge.runtimeId }
    const item = row(relay.runtimeId, 'relay', relay.edgeId, relay.label)
    item.relays.push(relay)
    item.relay ??= relay
  }
  for (const device of devices) row(device.runtimeId, 'device', device.id, device.alias || 'Relay access link').devices.push(device)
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
  let runtimeId = host.kind === 'ssh' ? host.runtimeId : undefined
  runtimeId ??= originalRuntimeId
  if (!runtimeId) {
    const original = await port.call('node.inspect', { hostId: host.id }, signal)
    signal.throwIfAborted()
    runtimeId = original.node.runtimeId
  }
  let access: 'private' | 'published' = 'private', privateIssue: string | undefined
  return async (): Promise<ClusterResourceRead> => {
    signal.throwIfAborted()
    let reply: NodeResources
    if (access === 'private') {
      try { reply = await port.owner({ hostId: host.id, expectedRuntimeId: runtimeId! }, 'settings.node.resources', {}, signal) }
      catch (cause) { signal.throwIfAborted(); privateIssue = message(cause); access = 'published'; reply = await port.call('node.resources', { hostId: host.id, expectedRuntimeId: runtimeId! }, signal) }
    } else reply = await port.call('node.resources', { hostId: host.id, expectedRuntimeId: runtimeId! }, signal)
    signal.throwIfAborted()
    checkSample(reply, runtimeId!)
    return { reply, access, ...(privateIssue ? { privateIssue } : {}) }
  }
}

function checkSample(reply: NodeResources, runtimeId: string) {
  if (reply.node.runtimeId !== runtimeId || reply.status === 'available' && (reply.sample.node.runtimeId !== reply.node.runtimeId || reply.sample.node.ownerInstanceId !== reply.node.ownerInstanceId || reply.sample.policyRevision !== reply.policyRevision)) {
    throw new Error('Measurements belong to another original Runtime or resource revision. This saved connection is retained.')
  }
}

/** The interval stays on the carrier that produced its first sample. */
export async function observeClusterResources(machine: ClusterMachine, port: DesktopNodePublishingPort, signal: AbortSignal,
  publish: (read: ClusterResourceRead) => void, originalRuntimeId?: string): Promise<void> {
  let hostIssue: string | undefined
  const { host, relay } = machine
  const readRelay = async (relay: RelaySource): Promise<ClusterResourceRead> => {
    const reply = await port.call('node.resources', { relayEdgeId: relay.edgeId, expectedRuntimeId: relay.runtimeId }, signal)
    signal.throwIfAborted()
    checkSample(reply, relay.runtimeId)
    return { reply, access: 'published', relayEdgeId: relay.edgeId, ...(hostIssue ? { hostIssue } : {}) }
  }
  let read: () => Promise<ClusterResourceRead>
  let first: ClusterResourceRead
  if (host) {
    try {
      read = await readSavedHost(host, port, signal, originalRuntimeId)
      first = await read()
    } catch (cause) {
      if (!relay) throw cause
      signal.throwIfAborted()
      hostIssue = message(cause)
      read = () => readRelay(relay)
      first = await read()
    }
  } else if (relay) {
    read = () => readRelay(relay)
    first = await read()
  } else {
    return
  }
  publish(first)
  // Cumulative CPU counters need an actual interval. This finite second sample
  // belongs to the same explicit read, not a recurring monitoring clock.
  if (first.reply.status !== 'available') return
  await interval(signal)
  publish(await read())
}
