import type { MeshNetworkInspection, MeshNetworkSummary, MeshOwner } from '@agentmux/core/mesh-network'
import { api } from '../../lib/api'

export type MeshDomainObservation = {
  summary: MeshNetworkSummary
  snapshot?: MeshNetworkInspection
  issue?: string
}

export type MeshDomainDirectory = { owner: MeshOwner; originalDomain?: string; domains: MeshDomainObservation[]; issues?: readonly string[] }

/** Each read is bound to the directory owner and the exact domain it names. */
export async function observeMeshDomains(signal: AbortSignal, separateRuntimeId?: string, scope: 'all' | 'signed' = 'all'): Promise<MeshDomainDirectory> {
  const options = { signal, ...(separateRuntimeId ? { separateRuntimeId } : {}) }
  const { owner, networks, originalDomain, issues } = await api.mesh.call('mesh.networks', {}, options)
  signal.throwIfAborted()
  const domains = await Promise.all(networks.filter(summary => scope === 'all' || summary.mode === 'signed').map(async summary => {
    try {
      const snapshot = await api.mesh.call('mesh.inspect', { domain: summary.domain }, { ...options, expectedOwner: owner })
      if (snapshot.owner.runtimeId !== owner.runtimeId || snapshot.owner.ownerInstanceId !== owner.ownerInstanceId || snapshot.domain !== summary.domain) {
        return { summary, issue: 'The selected domain returned another observation source.' }
      }
      return { summary, snapshot }
    } catch (cause) {
      return { summary, issue: cause instanceof Error ? cause.message : String(cause) }
    }
  }))
  return { owner, ...(originalDomain ? { originalDomain } : {}), domains,
    ...(issues?.length ? { issues: issues.map(issue => issue.message) } : {}) }
}

export function retainDomainObservations(previous: MeshDomainDirectory | undefined, next: MeshDomainDirectory): MeshDomainDirectory {
  if (previous?.owner.runtimeId !== next.owner.runtimeId || previous.owner.ownerInstanceId !== next.owner.ownerInstanceId) return next
  const confirmed = new Map(previous.domains.map(item => [item.summary.domain, item.snapshot]))
  const domains = next.domains.map(item => {
    const last = confirmed.get(item.summary.domain)
    confirmed.delete(item.summary.domain)
    return item.issue && last ? { ...item, snapshot: last } : item
  })
  if (next.issues?.length) for (const item of previous.domains) {
    if (confirmed.has(item.summary.domain)) domains.push({ ...item, issue: 'The current domain state is unconfirmed.' })
  }
  return { ...next, domains }
}
