import type { LinkedMoteSource } from '../../../src/shared/linked-mote'
import type { HostTransportSnapshot } from '../../../src/shared/contracts'
import type { SpaceMountPort } from '../../../src/shared/space-mount'
import { api } from '../../../src/renderer/src/lib/api'
import { useAppStore } from '../../../src/renderer/src/store'
import { homeZoneId } from '../../../src/shared/space-addresses'
import originalFace from '../../../resources/avatar-series/mote-silhouettes/klei.png'

export function connectLinkedMoteFixture() {
  const hostId = 'studio-base', runtimeId = 'studio-runtime', spaceId = 'studio-mote'
  const workspaceId = 'studio-workspace', zoneId = homeZoneId(spaceId), linkId = '123456789ABC'
  const reference = { runtimeId, spaceId }, location = { hostId, reference, zoneId, workspaceId }, address = { runtimeId, linkId }
  const baseName = 'Studio Base', workspaceName = '研究工作区', name = '远端资料搭档'
  const workspacePath = ['','fixture','studio'].join('/'), directoryPath = workspacePath + '/mote'
  const base = { kind: 'ssh' as const, id: hostId, runtimeId, label: baseName, hostname: 'studio.invalid' }
  const source: LinkedMoteSource = { entry: { reference, hostId, name, baseName, workspaceName, address, avatar: { workspaceId, topicId: 'linked-mote' } },
    location, current: null, issue: null, target: { spaceId, zoneId, expectedResource: { hostId: 'local', workspaceId, workspacePath } },
    resource: { id: workspaceId, hostId: 'local', name, path: directoryPath, kind: 'folder' },
    snapshot: { reference, revision: 1, source: { runtimeId, ownerInstanceId: 'studio-instance' },
      scope: { space: { kind: 'mote', spaceId, hostId: 'local', name, directoryPath, projectId: null }, tabs: [], regions: [],
        zones: [{ zoneId, workspaceId, kind: 'home', directoryPath, hostId: 'local', branch: null }], bindings: [{ zoneId, spaceId }] } } }
  const calls: string[] = [], call = api.spaceMounts.call
  const group = api.moteGroup.call
  api.moteGroup.call = ((method, input) => method === 'space.mote.direct.list'
    ? Promise.resolve({ threads: [], nextBeforeSequence: null }) : group(method, input)) as typeof group
  api.spaceMounts.call = (async (method, input, signal) => {
    if (method === 'linkedMote') {
      if (input.hostId !== hostId || input.address?.linkId !== linkId || input.address?.runtimeId !== runtimeId) throw Error('Fixture received another original object.')
      calls.push(method); return source
    }
    if (method === 'linkedMoteAvatar') {
      if (input.hostId !== hostId || input.reference?.spaceId !== spaceId || input.reference?.runtimeId !== runtimeId) throw Error('Fixture received another original avatar.')
      calls.push(method); return { width: 256, height: 256, dataUrl: originalFace }
    }
    return call(method, input, signal)
  }) as SpaceMountPort['call']
  function baseState(state: 'connected' | 'disconnected') {
    const observation: HostTransportSnapshot = { state, fallback: false, transport: 'ssh', establishedAt: 1, observedAt: 1 }
    useAppStore.setState(current => ({ hostTransports: { ...current.hostTransports, [hostId]: observation } }))
  }
  useAppStore.setState(current => ({ config: current.config ? { ...current.config, hosts: [...current.config.hosts, base] } : null }))
  baseState('connected')
  Object.assign(window, { moteLinkedRemoteCapture: { calls, baseState, url: 'amux://mote/' + linkId + '?runtime=' + runtimeId } })
}
