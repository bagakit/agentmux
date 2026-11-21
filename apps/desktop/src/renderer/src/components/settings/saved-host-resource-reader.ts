import type { NodeResources, NodeResourceSample } from '@agentmux/core/node-publishing'
import type { DesktopNodePublishingPort, NodeOwnerTarget } from '../../../../shared/node-publishing'

type ResourceRevision = Pick<NodeResourceSample, 'node' | 'policyRevision'>
type HostResourceSource = { access: 'private'; privateIssue?: never } | { access: 'published'; privateIssue: string }
export type HostResourceRead = HostResourceSource & { reply: NodeResources }

export function sameNodeResourceRevision(a: ResourceRevision, b: ResourceRevision) {
  return a.node.runtimeId === b.node.runtimeId && a.node.ownerInstanceId === b.node.ownerInstanceId && a.policyRevision === b.policyRevision
}

export function confirmNodeResources(reply: NodeResources, runtimeId: string) {
  if (reply.node.runtimeId !== runtimeId || reply.status === 'available' && !sameNodeResourceRevision(reply, reply.sample)) {
    throw new Error('Measurements belong to another original Runtime or resource revision. This saved connection is retained.')
  }
  return reply
}

/** A new observation prefers the private owner. An existing interval keeps its source. */
export async function readSavedHostResources(port: DesktopNodePublishingPort, target: NodeOwnerTarget,
  signal: AbortSignal, interval?: HostResourceSource): Promise<HostResourceRead> {
  const readPublished = async (privateIssue: string): Promise<HostResourceRead> => {
    let reply: NodeResources
    try {
      reply = await port.call('node.resources', target, signal)
    } catch (cause) {
      signal.throwIfAborted()
      const issue = cause instanceof Error ? cause.message : String(cause)
      throw new Error(`Private service read unavailable: ${privateIssue}. Published resources unavailable: ${issue}`, { cause })
    }
    signal.throwIfAborted()
    return { access: 'published', privateIssue, reply: confirmNodeResources(reply, target.expectedRuntimeId) }
  }
  if (interval?.access === 'published') return readPublished(interval.privateIssue)
  let reply: NodeResources
  try {
    reply = await port.owner(target, 'settings.node.resources', {}, signal)
  } catch (cause) {
    signal.throwIfAborted()
    if (interval) throw cause
    return readPublished(cause instanceof Error ? cause.message : String(cause))
  }
  signal.throwIfAborted()
  return { access: 'private', reply: confirmNodeResources(reply, target.expectedRuntimeId) }
}
