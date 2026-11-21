import { AgentMuxError, parseSpaceLinkResult, readSpaceSnapshot, type AgentMuxRpcClient } from '@agentmux/core'
import { parseMoteDialogueResult } from '@agentmux/core/mote-dialogue'
import type { LinkedMoteAddress, LinkedMoteSource } from '../shared/linked-mote'
import { homeZoneId } from '../shared/space-addresses'

/** Compose existing reads on one authenticated carrier and one Core instance. */
export async function readLinkedMoteSource(input: LinkedMoteAddress, baseName: string,
  rpc: Pick<AgentMuxRpcClient, 'call' | 'subscribe'>, signal?: AbortSignal): Promise<LinkedMoteSource> {
  const { hostId, address } = input
  const context = signal ? { signal } : {}
  const { owner } = await rpc.call('runtime.owner.identity', { expectedRuntimeId: address.runtimeId }, context)
  if (owner.runtimeId !== address.runtimeId) throw new AgentMuxError('链接属于另一台 Base 的 Runtime。', 'RUNTIME_OWNER_MISMATCH')
  const fence = { ...context, runtimeFence: { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId } }
  const request = { address }
  const { target: reference, source } = parseSpaceLinkResult('space.link.resolve', await rpc.call('space.link.resolve', request, fence), request)
  if (!reference || reference.eventId !== undefined) throw new AgentMuxError('请使用原 Mote 的主对话链接。', 'SPACE_LINK_UNAVAILABLE')
  if (source.ownerInstanceId !== owner.ownerInstanceId) throw new AgentMuxError('原 Runtime 在读取期间更换了实例。请重新读取同一链接。', 'RUNTIME_OWNER_MISMATCH')
  const scopeRef = { runtimeId: reference.runtimeId, spaceId: reference.spaceId }
  const snapshot = await readSpaceSnapshot(rpc, scopeRef, context)
  if (snapshot.source.ownerInstanceId !== owner.ownerInstanceId) throw new AgentMuxError('原 Runtime 在读取期间更换了实例。请重新读取同一链接。', 'RUNTIME_OWNER_MISMATCH')
  const { space, zones, bindings } = snapshot.scope
  const zoneId = homeZoneId(reference.spaceId)
  const zone = zones.find(candidate => candidate.zoneId === zoneId && candidate.kind === 'home' && candidate.hostId === space?.hostId)
  if (space?.kind !== 'mote' || space.spaceId !== reference.spaceId || !zone?.directoryPath || !bindings.some(binding => binding.spaceId === space.spaceId && binding.zoneId === zoneId))
    throw new AgentMuxError('原设备尚未确认这位 Mote 的归属。', 'SPACE_LINK_UNAVAILABLE')
  const { workspaces } = await rpc.call('app.snapshot', { include: ['workspaces'] }, fence)
  const workspace = workspaces.find(candidate => candidate.workspaceId === zone.workspaceId && candidate.hostId === zone.hostId)
  if (!workspace) throw new AgentMuxError('原设备尚未确认这位 Mote 的工作空间。', 'SPACE_LINK_UNAVAILABLE')

  const location = { hostId, reference: scopeRef, zoneId, workspaceId: workspace.workspaceId }
  const target = { spaceId: space.spaceId, zoneId, expectedResource: { hostId: workspace.hostId, workspaceId: workspace.workspaceId, workspacePath: workspace.path } }
  const resource = { id: workspace.workspaceId, hostId: workspace.hostId, path: zone.directoryPath, name: space.name, kind: 'folder' }
  // The directory and its original address remain usable if the Main read alone is unavailable.
  let current: LinkedMoteSource['current'] = null, issue: string | null = null
  try {
    const query = { target, kind: 'main', limit: 1 } as const
    const result = parseMoteDialogueResult('space.mote.dialogue.read', await rpc.call('space.mote.dialogue.read', query, fence), query)
    if (result.main.status === 'ready') current = result.main.current
    else issue = result.main.issue ?? '原主对话仍待确认。'
  } catch (error) {
    signal?.throwIfAborted()
    issue = error instanceof Error ? error.message : String(error)
  }
  return { entry: { ...input, reference: scopeRef, name: space.name, baseName, workspaceName: workspace.name,
      ...(space.topicId ? { avatar: { workspaceId: workspace.workspaceId, topicId: space.topicId } } : {}) },
    location, snapshot, resource, target, current, issue }
}
