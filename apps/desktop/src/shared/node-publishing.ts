import { parseNodeOwnerTarget as parseCoreTarget, type NodeOwnerTarget as CoreNodeOwnerTarget, type NodePublishingMethod, type NodePublishingParams, type NodePublishingResults } from '@agentmux/core/node-publishing'

/** Desktop selects an existing carrier; Core owner methods remain endpoint-local. */
export type NodeOwnerTarget = CoreNodeOwnerTarget & { separateMeshIdentity?: true }
export function parseNodeOwnerTarget(value: unknown): NodeOwnerTarget {
  if (value && typeof value === 'object' && 'separateMeshIdentity' in value) {
    const { separateMeshIdentity, ...target } = value
    const original = parseCoreTarget(target)
    if (separateMeshIdentity !== true || original.hostId !== 'local') throw new Error('Select the original local Mesh identity.')
    return { ...original, separateMeshIdentity: true }
  }
  return parseCoreTarget(value)
}
export const NODE_OWNER_METHODS = ['settings.node.inspect', 'settings.node.configure', 'settings.node.resources'] as const
export type NodeOwnerMethod = typeof NODE_OWNER_METHODS[number]
export type NodePublicMethod = Exclude<NodePublishingMethod, NodeOwnerMethod>
export type NodeDeviceLocationRead = NodePublishingResults['node.location'] | null
export type DeviceNodeRequest = { link: string } & (
  { method: 'node.inspect' } | { method: 'node.resources'; expectedRuntimeId: string }
)
export type DeviceNodeReply<T extends DeviceNodeRequest> = NodePublishingResults[T['method']] | null
export type DesktopNodePublishingPort = {
  deviceLocation(link: string, signal?: AbortSignal): Promise<NodeDeviceLocationRead>
  readDevice<T extends DeviceNodeRequest>(request: T, signal?: AbortSignal): Promise<DeviceNodeReply<T>>
  call<M extends NodePublicMethod>(method: M, params: NodePublishingParams[M], signal?: AbortSignal): Promise<NodePublishingResults[M]>
  owner<M extends NodeOwnerMethod>(target: NodeOwnerTarget, method: M, params: NodePublishingParams[M], signal?: AbortSignal): Promise<NodePublishingResults[M]>
}
