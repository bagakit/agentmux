import type { AgentMuxRpcParams } from '@agentmux/core'

type MeshGroupLink = AgentMuxRpcParams<'mesh.group.link'>
export type MeshSpaceSource = Required<Pick<MeshGroupLink, 'domain' | 'peerId' | 'runtimeId' | 'serverId' | 'daemonPublicKeyB64'>>

export const meshSpaceSourcePrefix = 'mesh-space:'

/** A source locator, independent of the current Relay address and the Space identity. */
export function meshSpaceSourceId(source: MeshSpaceSource): string {
  return meshSpaceSourcePrefix + JSON.stringify([source.domain, source.peerId, source.runtimeId, source.serverId, source.daemonPublicKeyB64])
}
