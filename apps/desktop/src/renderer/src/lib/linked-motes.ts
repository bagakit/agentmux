import type { HostConfig, HostTransportSnapshot } from '../../../shared/contracts'
import type { LinkedMote, LinkedMoteAddress, LinkedMoteSource } from '../../../shared/linked-mote'
import { api } from './api'
import { linkedMoteKey } from './linked-mote-contract'
import { updateMoteFloatingPreference } from './pmo-teams-topic-floating'
import { originalSourceDisplayGroup, originalSourceInputOwnerKey, originalSourceWorkspaceId } from './original-space-navigation'
import { useAppStore } from '../store'

export { linkedMoteKey, parseLinkedMoteAddress } from './linked-mote-contract'
export type { LinkedMote } from '../../../shared/linked-mote'
const empty: readonly LinkedMote[] = []

export function saveLinkedMote(entry: LinkedMote): void {
  const key = linkedMoteKey(entry)
  updateMoteFloatingPreference(current => ({ linkedMotes: [...(current.linkedMotes ?? empty)
    .filter(original => linkedMoteKey(original) !== key), entry] }))
}
export function removeLinkedMote(entry: LinkedMote): void {
  const key = linkedMoteKey(entry)
  updateMoteFloatingPreference(current => ({ linkedMotes: (current.linkedMotes ?? empty).filter(original => linkedMoteKey(original) !== key) }))
}

export function linkedMoteConnection(entry: { reference: LinkedMote['reference']; hostId?: string }, host: HostConfig | undefined, transport: HostTransportSnapshot | null | undefined):
  Exclude<HostTransportSnapshot['state'], 'unopened'> | 'unconfirmed' {
  const runtimeId = host?.kind === 'ssh' ? transport?.runtimeId ?? host.runtimeId : undefined
  const exact = host?.kind === 'ssh' && host.id === entry.hostId &&
    (host.runtimeId === undefined || host.runtimeId === runtimeId) && runtimeId === entry.reference.runtimeId
  return exact && transport && transport.state !== 'unopened' ? transport.state : 'unconfirmed'
}

export async function loadLinkedMote(input: LinkedMoteAddress, expected?: LinkedMote, signal?: AbortSignal): Promise<LinkedMoteSource> {
  const source = await api.spaceMounts.call('linkedMote', { hostId: input.hostId, address: input.address }, signal)
  const { entry, location } = source
  if (entry.hostId !== input.hostId || location.hostId !== input.hostId ||
      entry.address.linkId !== input.address.linkId || entry.address.runtimeId !== input.address.runtimeId ||
      entry.reference.runtimeId !== input.address.runtimeId || location.reference.runtimeId !== entry.reference.runtimeId ||
      location.reference.spaceId !== entry.reference.spaceId || expected && linkedMoteKey(entry) !== linkedMoteKey(expected))
    throw Error('原 Mote 链接返回了不同的对象。已保存的入口保留。')
  return source
}

export function linkedMoteMainPosition(source: LinkedMoteSource) {
  const { current, location, snapshot } = source
  if (!current) return undefined
  const tab = snapshot.scope.tabs.find(item => item.tabId === current.tabId && item.zoneId === location.zoneId &&
    item.workspaceId === location.workspaceId && item.regionIds.includes(current.regionId))
  const member = snapshot.scope.regions.find(region => region.regionId === current.regionId && region.tabId === current.tabId)
  if (!tab || member?.kind !== 'agent' || member.agentSessionId !== current.sessionId || member.execution?.hostId !== current.hostId)
    throw Error('原主对话的位置仍待确认。原入口、已读内容和草稿保留。')
  return { ...current, spaceId: location.reference.spaceId, zoneId: location.zoneId, workspaceId: location.workspaceId,
    executionRuntimeId: member.execution.runtimeId ?? (member.execution.hostId === 'local' ? location.reference.runtimeId : undefined) }
}

/** Use the Source workbench and its original Session input owner. */
export function openLinkedMote(source: LinkedMoteSource): void {
  if (source.issue) throw Error(source.issue)
  const { location, resource, snapshot } = source, position = linkedMoteMainPosition(source)
  if (!position) throw Error('这位 Mote 还没有主对话。请在原 Base 的 Mote 页面开启。')
  const store = useAppStore.getState()
  store.observeSpaceMount(location, { snapshot, reading: false }, position)
  if (position.executionRuntimeId) {
    const owner = originalSourceInputOwnerKey(position.executionRuntimeId, position.sessionId)
    store.setViewMode(owner, 'activity', { focus: false })
  }
  store.openOriginalSpaceLocation({ target: location, resource, occurrence: {
    tabId: position.tabId, regionId: position.regionId, displayWorkspaceId: originalSourceWorkspaceId(location),
    groupId: originalSourceDisplayGroup(position)
  } })
}
