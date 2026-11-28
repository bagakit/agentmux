import { meshDeviceMapId, type SavedDeviceBinding } from '../../../shared/mesh-device-link'
import { meshSpaceSourceId } from '../../../shared/mesh-space-source'
import type { MeshDomainDirectory } from './settings/mesh-domain-observation'
import { meshRouteRelays, shortMeshIdentity } from './settings/mesh-topology'

type DevicePath = {
  id: string
  domain: string
  peerId: string
  unconfirmed: boolean
  observedAt: number
  name?: string
  route?: { hops: number; label: string }
  lastNeighbor?: string
}
export type MeshSpaceDevice = { runtimeId: string; label: string; paths: DevicePath[] }

/** A signed publisher identifies a device. Only a route supplies a path for opening its Spaces. */
export function directoryDevices(directory: MeshDomainDirectory, bindings?: Record<string, SavedDeviceBinding>, previous: MeshSpaceDevice[] = []) {
  const lastNames = new Map(previous.flatMap(device => device.paths.map(path => [path.id, path.name] as const)))
  const devices = new Map<string, MeshSpaceDevice>()
  for (const { summary, snapshot, issue } of directory.domains) {
    if (summary.mode !== 'signed' || !snapshot?.network?.membership) continue
    const network = snapshot.network
    const signed = new Set(snapshot.network.membership.members)
    const names = new Map<string, string>()
    for (const record of network.records) {
      const address = record.advertisedIngress[0]?.endpoint
      if (address) names.set(record.originPeerId, address)
    }
    for (const node of network.publishedNodes ?? []) if (node.displayName) names.set(node.peerId, node.displayName)
    const observedAt = snapshot.observedAt
    const profiles = new Map(network.publishedNodes?.map(node => [node.peerId, node]))
    const domain = summary.domain
    const routed = new Set<string>()
    const add = (peerId: string, publisher: Pick<(typeof network.routes)[number], 'serverId' | 'endpoint'>,
      detail: Pick<DevicePath, 'route' | 'lastNeighbor'>) => {
      const { serverId, endpoint } = publisher
      if (!endpoint || !signed.has(peerId) || peerId === network.identity?.peerId || endpoint.runtimeId === directory.owner.runtimeId) return
      const id = meshSpaceSourceId({ domain, peerId, serverId, ...endpoint })
      if (routed.has(id)) return
      if (detail.route) routed.add(id)
      const { runtimeId } = endpoint
      const profile = profiles.get(peerId)
      const binding = bindings?.[meshDeviceMapId({ serverId, daemonPublicKeyB64: endpoint.daemonPublicKeyB64 })]
      const name = profile?.runtimeId === runtimeId && profile.displayName ||
        binding?.runtimeId === runtimeId && (binding.displayName || binding.alias) ||
        !detail.route && lastNames.get(id)
      const device: MeshSpaceDevice = devices.get(runtimeId) ?? { runtimeId, label: '', paths: [] }
      device.paths.push({ id, domain, peerId, unconfirmed: Boolean(issue), observedAt, ...(name ? { name } : {}), ...detail })
      devices.set(runtimeId, device)
    }
    for (const route of network.routes) {
      const relays = meshRouteRelays(route.path, names)
      add(route.originPeerId, route, { route: { hops: route.path.length - 1, label: relays.length ? 'Via ' + relays.join(' → ') : 'Direct' } })
    }
    for (const record of network.records) {
      const neighbor = record.neighbors.length === 1 ? record.neighbors[0] : undefined
      const lastNeighbor = neighbor && signed.has(neighbor.peerId) ? names.get(neighbor.peerId) : undefined
      for (const publisher of record.publishers) add(record.originPeerId, publisher, lastNeighbor ? { lastNeighbor } : {})
    }
  }
  for (const device of devices.values()) {
    device.paths.sort((a, b) =>
      Number(!a.route) - Number(!b.route) || Number(a.unconfirmed) - Number(b.unconfirmed) ||
      (a.route?.hops ?? 0) - (b.route?.hops ?? 0) || a.id.localeCompare(b.id))
    device.label = device.paths.find(path => path.name)?.name ?? shortMeshIdentity(device.paths[0]!.peerId)
  }
  return [...devices.values()].sort((a, b) => a.label.localeCompare(b.label) || a.runtimeId.localeCompare(b.runtimeId))
}
