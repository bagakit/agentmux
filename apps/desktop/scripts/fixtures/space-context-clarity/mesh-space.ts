import { api } from '../../../src/renderer/src/lib/api'
import { useAppStore } from '../../../src/renderer/src/store'
import { meshSpaceSourceId } from '../../../src/shared/mesh-space-source'

export function installMeshSpaceObservation() {
  const domain = 'sample-mesh'
  const peerId = 'a'.repeat(64), own = 'b'.repeat(64), other = 'c'.repeat(64)
  const owner = { runtimeId: 'observer-runtime', ownerInstanceId: 'observer-owner' }
  const endpoint = { runtimeId: 'studio-node-runtime', daemonPublicKeyB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' }
  const reference = { runtimeId: endpoint.runtimeId, spaceId: 'original-folder' }
  const hostId = meshSpaceSourceId({ ...endpoint, domain, peerId, serverId: 'studio-node-endpoint' })
  const zoneId = 'original-zone', workspaceId = 'original-workspace'
  const resource = { id: workspaceId, hostId: 'local', path: '/workspace/example/projects/studio', name: 'Studio workspace' }
  const snapshot = { reference, source: { runtimeId: reference.runtimeId, ownerInstanceId: 'original-owner' }, revision: 4,
    scope: { space: { spaceId: reference.spaceId, name: resource.name, kind: 'folder', hostId: 'local', directoryPath: resource.path, projectId: null },
      zones: [{ zoneId, workspaceId, kind: 'directory', hostId: 'local', directoryPath: resource.path, branch: null }],
      bindings: [{ spaceId: reference.spaceId, zoneId }],
      tabs: [{ tabId: 'studio-tab', zoneId, workspaceId, name: 'Original Studio Tab', regionIds: ['original-studio-launcher'] }],
      regions: [{ regionId: 'original-studio-launcher', tabId: 'studio-tab', kind: 'launcher', agentSessionId: null, runId: null }] } }
  api.mesh.call = async (method, params) => method === 'mesh.networks' ? { owner, networks: [domain, 'studio-mesh'].map(domain => ({ domain, mode: 'signed', apply: { state: 'active' } })) } as never : {
    owner, domain: 'domain' in params ? params.domain : domain, apply: { state: 'active' }, network: { identity: { peerId: own, epoch: 1 }, records: [], peers: [], circuits: [],
      membership: { members: [peerId, own, other] }, publishedNodes: [{ peerId, displayName: 'Studio Node' }, { peerId: other, displayName: 'Kara' }], routes: [
        { originPeerId: peerId, serverId: 'studio-node-endpoint', endpoint, path: [own, peerId] },
        { originPeerId: other, serverId: 'kara-endpoint', endpoint: { ...endpoint, runtimeId: 'kara-runtime' }, path: [own, other] }
      ] }
  } as never
  api.spaceMounts.call = async (method, input) => {
    if (method === 'meshFolders' && input.hostId === hostId) return [{ target: { hostId, reference, zoneId, workspaceId }, resource }] as never
    if (method === 'meshFolders') throw new Error('Kara has not approved this Mac for device access.')
    if (method === 'snapshot') return snapshot as never
    throw new Error('Live operation is outside the visual capture: ' + method)
  }
  api.spaceMounts.watch = async () => ({ initial: snapshot as never, dispose() {} })
  api.spaceMounts.sessions = async () => ({ initial: { reference, source: snapshot.source, revision: snapshot.revision }, dispose() {} })
  Object.assign(window, { readMeshSpaceSelection: () => useAppStore.getState().workbenchSpaceSelection })
}
