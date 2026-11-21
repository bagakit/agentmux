import type { LinkedMoteSource } from '../../../src/shared/linked-mote'
import type { HostTransportSnapshot } from '../../../src/shared/contracts'
import type { SpaceMountPort } from '../../../src/shared/space-mount'
import type { HostRouteIdentity } from '@agentmux/core/host-route'
import { linkedMoteGroupMemberId, type MoteGroupSummary } from '@agentmux/core/mote/group'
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
  const groupCalls: { method: string; input: unknown }[] = []
  const owner: HostRouteIdentity = { runtimeId: 'group-owner', publicKey: 'group-owner-key', fingerprint: 'group-owner-fingerprint' }
  const peer: HostRouteIdentity = { runtimeId, publicKey: 'studio-key', fingerprint: 'studio-fingerprint' }
  const route = api.hostRoutes.call
  api.hostRoutes.call = (async (target, method, input, signal) => {
    if (method !== 'route.choices') return route(target, method, input, signal)
    if (target.hostId !== 'local') throw Error('Read authorizing routes from the original Group owner.')
    return { identity: owner, actor: { kind: 'user', source: owner, id: 'private-reviewer' }, observedAt: 1,
      routes: ['工作室直连', '工作室中继'].map(id => ({ id, agentTarget: { hostId: id, runtimeId, adoptedRoute: { source: owner, hops: [{ edgeId: id, target: peer }] } } })) }
  }) as typeof route
  const linkedId = linkedMoteGroupMemberId(reference), threadId = 'studio-group-thread'
  let linkedGroup: MoteGroupSummary = { id: 'linked-groups-visual', name: '跨设备协作', revision: 1, members: [],
    avatarMoteIds: [], announcement: null, topic: null, lastMessage: null }
  const group = api.moteGroup.call
  api.moteGroup.call = (async (method, input) => {
    if (method === 'space.mote.direct.list') return { threads: [], nextBeforeSequence: null }
    if (method === 'space.mote.group.list' && !('moteId' in input && input.moteId)) return { groups: [linkedGroup], nextBeforeSequence: null }
    if ('groupId' in input && input.groupId === linkedGroup.id) {
      if (method === 'space.mote.group.inspect') return { group: linkedGroup, messages: [], nextBeforeSequence: null, viewerId: 'private-reviewer' }
      if (method === 'space.mote.group.members.add' && 'members' in input) {
        const member = input.members[0]
        if (input.members.length !== 1 || !member || !('reference' in member) || member.reference.runtimeId !== runtimeId ||
            member.reference.spaceId !== spaceId || member.routeId !== '工作室中继' || input.expectedRevision !== linkedGroup.revision) throw Error('Wrong original Group invitation.')
        groupCalls.push({ method, input })
        linkedGroup = { ...linkedGroup, revision: linkedGroup.revision + 1, avatarMoteIds: [linkedId], members: [{ moteId: linkedId, reference, name,
          role: 'member', state: 'active', thread: { runtimeId, agentSessionId: threadId } }] }
        return { group: linkedGroup }
      }
    }
    return await group(method, input)
  }) as typeof group
  api.conversation.atSource = target => {
    if (target.hostId !== hostId || target.expectedRuntimeId !== runtimeId) throw Error('Wrong original Thread Base.')
    return { ...api.conversation, readAgentConversation: async (input, options) => {
      if (input.hostId !== 'local' || input.agentSessionId !== threadId) throw Error('Wrong original Thread.')
      groupCalls.push({ method: 'conversation.read', input: { ...input, runtimeId } })
      return api.conversation.readAgentConversation(input, options)
    } }
  }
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
  Object.assign(window, { moteLinkedRemoteCapture: { calls, groupCalls, baseState, url: 'amux://mote/' + linkId + '?runtime=' + runtimeId } })
}
