import { api } from '../../../src/renderer/src/lib/api'
import { useAppStore } from '../../../src/renderer/src/store'
import { meshSpaceSourceId } from '../../../src/shared/mesh-space-source'
import { originalSourceLauncherTabId, originalSourceLauncherRegionId, originalSourceRegionProjectionId, originalSourceWorkspaceId } from '../../../src/renderer/src/lib/original-space-navigation'
import { mountedOperationKey } from '../../../src/renderer/src/lib/space-mount-launch'
import { openSourceFolderInput } from '../../../src/renderer/src/lib/space-mount-view'

export function installMeshSpaceObservation() {
  const remote = { id: 'studio-ssh', kind: 'ssh' as const, label: 'Studio Mac', runtimeId: 'kara-runtime', hostname: 'studio.invalid' }
  const project = 'dev-environment-wiki'
  useAppStore.setState(({ config, mountedSpaceInputs }) => ({
    config: { ...config!, hosts: [...config!.hosts, remote] },
    mountedSpaceInputs: openSourceFolderInput(mountedSpaceInputs, {
      hostId: remote.id, reference: { runtimeId: 'kara-runtime', spaceId: 'docs' }, zoneId: 'docs-zone', workspaceId: 'docs-workspace'
    }, { id: 'docs-workspace', hostId: 'local', name: project, path: '/Volumes/projects/engineering/developer-tools/documentation/' + project })
  }))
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
      zones: [{ zoneId: 'saved', workspaceId: 'saved-workspace', kind: 'directory', hostId: 'local', directoryPath: resource.path, branch: null },
        { zoneId, workspaceId, kind: 'directory', hostId: 'local', directoryPath: resource.path, branch: null }],
      bindings: [{ spaceId: reference.spaceId, zoneId: 'saved' }, { spaceId: reference.spaceId, zoneId }],
      tabs: [{ tabId: 'studio-tab', zoneId: 'saved', workspaceId: 'saved-workspace', regionIds: ['original-studio-region'] }],
      regions: [{ regionId: 'original-studio-region', tabId: 'studio-tab', kind: 'agent', agentSessionId: 'studio-agent', runId: null, creationOperationId: 'saved-launch', execution: { hostId: 'local', cwd: resource.path } }] } }
  const gateway = 'd'.repeat(64)
  let disconnected = false, firstRead = true
  let availability = 'available', partial = false
  function failedLaunch(saved: boolean, submitted = true) {
    const target = { hostId, reference, zoneId: saved ? 'saved' : zoneId, workspaceId: saved ? 'saved-workspace' : workspaceId }
    const slot = { kind: 'region' as const, tabId: originalSourceLauncherTabId(target),
      regionId: originalSourceRegionProjectionId(target, originalSourceLauncherRegionId) }
    const operationId = saved ? 'saved-launch' : 'example-launch'
    const content = { kind: 'new-agent' as const, executorId: 'studio-cli', agentTarget: { hostId: 'local', runtimeId: endpoint.runtimeId } }
    const destination = { spaceId: reference.spaceId, zoneId: target.zoneId, newTab: true as const }
    const receipt = { operationId, outcome: 'unknown', from: null, agent: null, resource: null,
      to: { ...destination, workspaceId: target.workspaceId, tabId: saved ? 'studio-tab' : 'attempt-tab', regionId: saved ? 'original-studio-region' : 'attempt-region' },
      issues: [{ step: 'creation', code: 'AGENT_NOT_FOUND', message: 'Studio CLI was not found on Studio Node. Check the command path on that device.' }] }
    useAppStore.getState().retainSpaceMountAgentOpen(mountedOperationKey(target, operationId), () => ({ target, slot, kind: 'agent-open', submitted,
      origin: { kind: 'ordinary-launcher', launcherId: 'region:' + slot.regionId, project: { id: originalSourceWorkspaceId(target), path: resource.path, hostId },
        names: { agentName: '', tabName: '' } }, request: { operationId, content, destination, focus: false }, ...(submitted ? { receipt: receipt as never } : { issue: 'Draft could not be saved.' }) }))
  }
  api.mesh.call = async (method, params) => method === 'mesh.networks' ? { owner, networks: (firstRead ? [domain] : [domain, 'studio-mesh']).map(domain => ({ domain, mode: 'signed', apply: { state: 'active' } })) } as never : {
    owner, observedAt: Date.now(), domain: 'domain' in params ? params.domain : domain, apply: { state: 'active' }, network: { identity: { peerId: own, epoch: 1 }, peers: [], circuits: [],
      records: [{ originPeerId: peerId, neighbors: [{ peerId: gateway }], publishers: [{ serverId: 'studio-node-endpoint', endpoint }], advertisedIngress: [] }],
      membership: { members: [peerId, own, other, gateway] }, publishedNodes: [
        ...disconnected ? [] : [{ peerId, runtimeId: endpoint.runtimeId, displayName: 'Studio Node' }],
        { peerId: gateway, displayName: 'Relay West' }, { peerId: other, runtimeId: 'kara-runtime', displayName: 'Kara' }
      ], routes: [
        ...disconnected ? [] : [{ originPeerId: peerId, serverId: 'studio-node-endpoint', endpoint, path: [own, gateway, peerId] }],
        { originPeerId: other, serverId: 'kara-endpoint', endpoint: { ...endpoint, runtimeId: 'kara-runtime' }, path: [own, other] }
      ] }
  } as never
  api.spaceMounts.call = async (method, input) => {
    if (method === 'meshFolders' && input.hostId === hostId && firstRead) {
      firstRead = false
      throw new Error('Relay disconnected (4001); original Sessions retained.')
    }
    if (method === 'meshFolders' && input.hostId === hostId) throw Object.assign(new Error('Directory parameter not recognized.'), { code: 'INVALID_CONTROL_REQUEST' })
    if (method === 'meshSpaceIndex' && input.hostId === hostId) return [{ target: { hostId, reference }, resource: { name: resource.name, path: resource.path } }] as never
    if (method === 'meshFolders') throw new Error('Kara has not approved this Mac for device access.')
    if (method === 'resources') return { hostId, runtimeId: reference.runtimeId, workspaces: [{ hostId: 'local', workspaceId, path: resource.path }] } as never
    if (method === 'snapshot') return snapshot as never
    if (method === 'describe') return {source: snapshot.source, contracts: { ordinaryLaunch: { revision: 1, destination: 'source-zone-background' }, externalAssociation: null, takeover: null } } as never
    if (method === 'executors' && partial && !input.executorId && input.checkAvailability) throw Error('Could not check the other configurations.')
    if (method === 'executors') return { runtimeId: reference.runtimeId, executors: ['Codex','Claude','Local tools','Review','Build','Release','Notes'].map((label, i) => ({
      executorId: 'agent-' + i, label, providerId: i === 1 ? 'claude' : 'codex', source: 'configured', command: 'preview',
      configRevision: 'preview-1', availability: input.checkAvailability ? availability : 'unknown',
      ...(input.checkAvailability && availability !== 'available' ? { cause: { code: availability === 'missing' ? 'EXECUTABLE_NOT_FOUND' : 'EXECUTOR_CHECK_FAILED', message: 'The Agent device returned the command check details.' } } : {}), creationContract: {ordinaryLaunch: 1}, launchOptions: []
    })) } as never
    throw new Error('Live operation is outside the visual capture: ' + method)
  }
  api.spaceMounts.watch = async () => ({ initial: snapshot as never, dispose() {} })
  api.spaceMounts.sessions = async (_, listener) => {
    const initial = { reference, source: snapshot.source, revision: snapshot.revision }
    listener({ type: 'observation', observation: { ...initial, type: 'member',
      member: { hostId: 'local', runtimeId: reference.runtimeId, agentSessionId: 'studio-agent' },
      state: { status: 'missing', authority: snapshot.source } } } as never)
    return { initial, dispose() {} }
  }
  api.spaceMounts.member = async () => { throw new Error('Session was not returned by the original owner.') }
  const root = { workspaceId, workspacePath: resource.path, hostId: 'local', zoneId, zonePath: resource.path, path: '.' }
  const resolve = api.sourceFiles.resolve
  api.sourceFiles.resolve = async (target, selection) => (selection.kind === 'mount' ? selection.mount : selection.registration)?.zoneId === 'saved'
    ? { status: 'unconfirmed', issue: { code: 'SPACE_RESOURCE_CHANGED', message: 'Workspace no longer listed.' } } as never
    : target.hostId === hostId
    ? { status: 'located', locator: { mount: { hostId, reference, zoneId, workspaceId }, resource: root } } as never
    : resolve(target, selection)
  api.sourceFiles.watch = async () => ({ initial: {}, start: async () => {}, dispose() {} }) as never
  api.sourceFiles.call = async (_, method) => {
    if (method !== 'file.list') throw Error('This capture only lists original entries.')
    return { carrierCurrent: true, result: { resource: root, result: { status: 'directory-listed', complete: true, omitted: 'none', partialReason: null,
      entries: ['assets', 'src', 'README.md', 'studio.json'].map(name => ({ name, path: name, isDirectory: !name.includes('.'), isSymlink: false })) } } } as never
  }
  Object.assign(window, { partialRoster: (value: boolean) => { partial = value }, checkPreview: (next: string) => { availability = next }, failedLaunch, disconnectMeshDevice: () => { disconnected = true }, readMeshSpaceSelection: () => useAppStore.getState().workbenchSpaceSelection })
}
