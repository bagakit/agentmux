import type { HostConfig } from '../../../shared/contracts'
import { meshSpaceSourcePrefix } from '../../../shared/mesh-space-source'
import { clusterMachines } from './settings/cluster-resource-observation'
import type { MeshSpaceDevice } from './mesh-space-directory'
import type { useSourceFolderNavigation } from './SourceFolderNavigation'

export type SpaceDevice = {
  key: string
  label: string
  hostIds: string[]
  runtimeId?: string
  mesh?: MeshSpaceDevice
  opened: string[]
  groupedRoute?: string
  context: string
  qualifier?: string
  connection?: string
}

/** Try readable ID fragments first. If every fragment collides, deterministic
 * numbers distinguish this list only. The original IDs stay on the headings. */
function sourceHints(peers: SpaceDevice[]) {
  const parts = peers.map(row => row.qualifier!.split(/[-._:]/).filter(Boolean))
  for (const index of [-1, -2, 0]) {
    const labels = parts.map(tokens => Array.from(tokens.at(index) ?? '').slice(-4).join(''))
    if (labels.every(Boolean) && new Set(labels).size === labels.length) return labels
  }
  return peers.map((_, index) => '#' + (index + 1))
}

/** The same saved Host bindings as Devices. A source locator never becomes a Host. */
export function spaceDeviceDirectory(hosts: readonly HostConfig[], hostIds: string[], observed: MeshSpaceDevice[],
  retained: Pick<ReturnType<typeof useSourceFolderNavigation>, 'byHost' | 'originals' | 'memberships'>) {
  const rows: SpaceDevice[] = []
  const bound = new Map<string, SpaceDevice>()
  const configured = new Map(hosts.map(host => [host.id, host]))
  for (const machine of clusterMachines(hosts, [])) {
    const row: SpaceDevice = { key: machine.id, label: machine.label, hostIds: machine.hosts.map(host => host.id),
      opened: [], context: '' }
    if (machine.runtimeId) {
      row.runtimeId = machine.runtimeId
      bound.set(machine.runtimeId, row)
    }
    rows.push(row)
  }
  for (const id of hostIds) {
    if (!configured.has(id)) rows.push({ key: JSON.stringify(['host', id]), label: id, hostIds: [id], opened: [], context: '' })
  }
  function original(runtimeId: string) {
    let row = bound.get(runtimeId)
    if (!row) {
      row = { key: JSON.stringify(['runtime', runtimeId]), label: 'Mesh · ' + runtimeId.slice(0, 8), runtimeId, hostIds: [], opened: [], context: '' }
      bound.set(runtimeId, row)
      rows.push(row)
    }
    return row
  }
  // Hidden directories remain group members. Only an observed route for
  // their original runtime may provide path formatting, never a new row.
  const grouped = new Map<string, string>()
  for (const project of retained.originals.values()) {
    const target = project.original?.target
    if (target && retained.memberships.has(project.id)) grouped.set(target.hostId, target.reference.runtimeId)
  }
  for (const mesh of observed) {
    const row = original(mesh.runtimeId)
    row.mesh = mesh
    const route = mesh.paths.find(path => path.route && grouped.get(path.id) === mesh.runtimeId)
    if (route) row.groupedRoute = route.id
    if (row.hostIds.length !== 1) row.label = mesh.label
  }
  for (const [source, projects] of retained.byHost) {
    if (!source.startsWith(meshSpaceSourcePrefix)) continue
    const fact = projects.values().next().value?.folders[0]
    if (fact) original(fact.runtimeId).opened.push(source)
  }
  const counts = new Map<string, number>()
  const routes = new Map<string, SpaceDevice[]>()
  function connection(row: SpaceDevice) {
    return row.hostIds.length === 0 ? 'Mesh'
      : row.hostIds.every(id => configured.get(id)?.kind === 'ssh') ? 'SSH' : 'Host'
  }
  for (const row of rows) {
    counts.set(row.label, (counts.get(row.label) ?? 0) + 1)
    const key = connection(row) + row.label
    if (!routes.has(key)) routes.set(key, [])
    routes.get(key)!.push(row)
    row.context = ['Folders', row.label, row.runtimeId, ...row.hostIds.flatMap(id => [id, configured.get(id)?.label]),
      ...(row.mesh ? ['Mesh', row.mesh.label, ...row.mesh.paths.flatMap(path => [path.name, path.domain])] : [])].join(' ')
  }
  for (const peers of routes.values()) {
    if (counts.get(peers[0]!.label) === 1) continue
    peers.sort((a, b) => a.key.localeCompare(b.key))
    const route = connection(peers[0]!)
    for (const row of peers) row.qualifier = row.hostIds[0] ?? row.runtimeId!
    const hints = peers.length > 1 ? sourceHints(peers) : []
    peers.forEach((row, index) => {
      row.connection = hints[index] ? route + ' · ' + hints[index] : route
    })
  }
  return rows.sort((a, b) => Number(b.hostIds.includes('local')) - Number(a.hostIds.includes('local')) ||
    a.label.localeCompare(b.label) || a.key.localeCompare(b.key))
}
