import { defineConfig } from 'vitest/config'
import { aliases, installedDependency, root } from '../scripts/fixtures/settings-resource-library/environment.mjs'
import { appendFileSync, mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { relative, resolve } from 'node:path'
const evidence = resolve(process.env.AGENTMUX_MESH_HOME_EVIDENCE ?? '.local/state/mesh-home-redesign/home-tests')
mkdirSync(evidence, { recursive: true })
process.env.AGENTMUX_RESOURCE_LIBRARY_SECTION = 'hosts'
const mutant = process.env.AGENTMUX_MESH_HOME_MUTANT
const mutations: Record<string, [string, string, string]> = {
  'count-group-as-neighbors': ['MeshPathsPane.tsx', "currentNetwork?.peers.filter(peer => peer.state === 'connected').length", 'currentNetwork?.membership?.members.length ?? 0'],
  'hide-group-device-directory': ['DevicesSettingsPane.tsx', '{group ? (multipleDomains ? null : meshDevices) : null}', '{null}'],
  'block-default-paths': ['MeshSettingsPane.tsx', 'standalone !== separateRuntimeId', 'true'],
  'early-path-reader': ['MeshSettingsPane.tsx', '!pending && (!multiple || inspected)', '(!multiple || inspected)'],
  'erase-peer-source': ['MeshDomainsDiagram.tsx', "'Published device name · ' + named", "'Peer ID'"],
  'hide-domain-carrier': ['MeshDomainsDiagram.tsx', 'carriers.size === 1', 'carriers.size === 1000'],
  'hide-multi-domain-diagram': ['MeshSettingsPane.tsx', 'const multiple = domains.length > 1', 'const multiple = false'],
  'hide-manual-link-purpose': ['MeshAccessLinks.tsx', 'Create an access link manually', 'Share a device access link'],
  'drop-gateway-target': ['ClusterNodeSettingsPane.tsx', 'operatorRequest={request}', 'operatorRequest={undefined}'],
  'substitute-separate-gateway': ['MeshNetworkSettings.tsx', 'requestedRuntimeId !== undefined && requestedRuntimeId !== separateRuntimeId', 'false'],
  'drop-local-diagnostics-report': ['MeshLocalDiagnosticsButton.tsx', 'copyTextToClipboard(report,', "copyTextToClipboard('Report unavailable',"],
  'no-observation-timer': ['SettingsObservation.tsx', 'timer = setTimeout(start, settingsObservationIntervalMs)', 'timer = undefined'],
  'retarget-node-publication': ['NetworkNodeSettingsPane.tsx', '`mesh:${requestedMesh}`', 'separateChoice'],
  'drop-saved-node-name': ['MeshPathsPane.tsx', 'savedMeshDevices(links.saved, links.bindings)', 'savedMeshDevices(links.saved)'],
  'lose-saved-device-address': ['MeshSettingsPane.tsx', "onNavigate('devices', savedDeviceSettingsField(id))", "onNavigate('devices', 'unrelated-device')"],
  'wrong-quick-task': ['MeshSettingsPane.tsx', "onNavigate('remote-execution', 'mesh-join')", "onNavigate('remote-execution', 'mesh-share')"],
  'wrong-remote-view': ['ClusterMachinesPane.tsx', 'api.ui.openMeshDevice(original)', "api.ui.openMeshDevice({ hostId: 'unrelated' })"],
  'drop-alternate-carrier': ['ClusterMachinesPane.tsx', 'candidates: carriers.map(entry => entry.target)', 'candidates: carriers.slice(0, 1).map(entry => entry.target)'],
  'devices-link-stays-in-mesh': ['MeshSettingsPane.tsx', "onNavigate('devices')", "onNavigate('hosts')"],
  'wrong-device-disclosure': ['ClusterMachinesPane.tsx', 'expandedMachineId === machine.id ? undefined : machine.runtimeId ? machine.id : machine.devices[0]?.id ?? machine.id', "expandedMachineId === machine.id ? undefined : 'other-device'"],
  'wrong-host': ['DevicesSettingsPane.tsx', "onNavigate('network-node', 'connection', hostId)", "onNavigate('network-node', 'connection', config.hosts[0]!.id)"],
  'unmount-editor': ['ClusterNodeSettingsPane.tsx', 'shown || visited.has(value) ?', 'shown ?'],
  'duplicate-add': ['HostSettingsPane.tsx', ' || appliedAddRequest.current === addHostRequest.intentId', ''],
  'filter-all': ['ClusterMachinesPane.tsx', 'fields.some(field => field.toLocaleLowerCase().includes(needle))', 'true'],
  'empty-saved-map': ['MeshNetworkMap.tsx', "...savedNodes.filter(node => node.type !== 'savedClient' || !sharedPeerId)", '...[]'],
  'hide-saved-on-relay': ['MeshNetworkMap.tsx', 'const savedNodes = savedConnectionNodes(hosts,', 'const savedNodes = savedConnectionNodes(hasRelayPeers ? NO_HOSTS : hosts,'],
  'separate-local-origins': ['MeshNetworkMap.tsx', 'const sharedPeerId = localClient ? ownPeerId : undefined', 'const sharedPeerId = undefined'],
  'guess-local-peer': ['MeshNetworkMap.tsx', 'model.peers.find(peer => peer.own)?.id', 'model.peers[0]?.id'],
  'hide-saved-on-focus': ['MeshNetworkMap.tsx', 'const savedNodes = savedConnectionNodes(hosts,', 'const savedNodes = savedConnectionNodes(focused ? NO_HOSTS : hosts,'],
  'missing-empty-atlas': ['MeshNetworkMap.tsx', "const geographic = view === 'geography'", "const geographic = view === 'geography' && points.size > 0"],
  'join-unlocated-edges': ['MeshNetworkMap.tsx', 'points.has(source) && points.has(target)', 'true'],
  'flat-location-projection': ['MeshGeography.tsx', '(90 - latitude) * WORLD_HEIGHT / 180', 'WORLD_HEIGHT / 2'],
  'mirrored-location-picker': ['MeshGeography.tsx', 'longitude: x * 360 / WORLD_WIDTH - 180', 'longitude: 180 - x * 360 / WORLD_WIDTH'],
  'stale-mac-location': ['MeshLocationsPanel.tsx', 'if (request.current !== original) return', ''],
  'no-local-ip-estimate': ['use-mesh-device-locations.ts', 'if (!needsEstimate) return', 'return'],
  'reload-remote-on-local-edit': ['use-mesh-device-locations.ts', '[active, key, refresh]', '[active, key, refresh, estimateLocal]'],
  'drop-local-during-refresh': ['use-mesh-device-locations.ts', 'previousLocal && !snapshot.has(SAVED_CLIENT_ID)', 'false'],
  'wrong-map-device': ['MeshSavedConnections.tsx', 'onClick={() => onDevice(host.id)}', 'onClick={() => onDevice("selected-farm")}'],
  'hidden-saved-gateways': ['MeshPathsPane.tsx', 'savedTargets={savedTargets}', 'savedTargets={undefined}'],
  'stale-add-after-navigation': ['ClusterNodeSettingsPane.tsx', '      setAddHost(undefined)', '      void addHost'],
}
if (mutant && !mutations[mutant]) throw Error('Unknown Mesh homepage mutant')
export default defineConfig({ root, define: { __AGENTMUX_WEB_PREVIEW__: 'true' }, resolve: { alias: aliases }, plugins: [{ name: 'mesh-home-consumed', enforce: 'pre', resolveId: installedDependency,
  transform(input, id) {
    if (!id.startsWith(root + '/') || id.includes('/node_modules/') || id.includes('?') || !/\.[cm]?[jt]sx?$/u.test(id)) return
    const path = relative(root, id), sha = (value: string) => createHash('sha256').update(value).digest('hex')
    appendFileSync(resolve(evidence, 'consumed.jsonl'), JSON.stringify({ path, sha256: sha(input) }) + '\n')
    if (!mutant || !id.endsWith('/settings/' + mutations[mutant]![0])) return
    const [, from, to] = mutations[mutant]!
    if (input.split(from).length !== 2) throw Error('Homepage mutation must bind once in actual loaded source')
    let output = input.replace(from, to)
    if (mutant === 'stale-add-after-navigation') {
      const originalNavigation = 'addHostRequest={applied.current === request ? addHost : undefined}'
      if (output.split(originalNavigation).length !== 2) throw Error('Original navigation Add boundary must bind once')
      output = output.replace(originalNavigation, 'addHostRequest={addHost}')
    }
    appendFileSync(resolve(evidence, 'mutation.jsonl'), JSON.stringify({ mutant, path, before: sha(input), after: sha(output) }) + '\n')
    return { code: output, map: null }
  } }], test: { include: ['apps/desktop/test/mesh-home.test.tsx'], environment: 'happy-dom', pool: 'forks', maxWorkers: 1, fileParallelism: false, testTimeout: 90000, hookTimeout: 90000, passWithNoTests: false } })
