import type { Row } from '@agentmux/automation'
import { targetKey } from './Targets.js'
import type { AutomationFilters, AutomationHostView } from './index.js'

// This Mac uses the local profile. A remote alias must be pinned by its authenticated runtime.
export function filterOwner(host: AutomationHostView) {
  return host.ownerRuntimeId ?? (host.hostId === 'local' ? 'local' : undefined)
}

// Saved predicates outlive the window. The directory's connection generation
// still owns open details and actions, even when an owner reconnects.
const category = (value: string) => ['', 'mote', 'agent', 'thread', 'legacy'].includes(value)

export function savedScope(hosts: readonly AutomationHostView[]) {
  const owners = new Map<string, string>()
  const current = new Map<string, { key: string; owner: string }>()
  const stable = new Map<string, string>()
  for (const host of hosts) {
    const owner = filterOwner(host)
    if (!owner || !host.page || host.issue) continue
    owners.set(host.hostId, owner)
    for (const row of host.page.rows) {
      const key = targetKey(row, host.connectionKey)
      const id = targetKey(row, owner)
      stable.set(key, id)
      current.set(id, { key, owner: host.hostId })
    }
  }
  function resolve({ hostId, target, owner }: AutomationFilters) {
    if (hostId && (!owner || owners.get(hostId) !== owner)) return
    if (category(target)) return { key: target, owner: undefined }
    const match = current.get(target)
    if (match && (!hostId || hostId === match.owner)) return match
  }
  const stableTarget = (key: string) => category(key) ? key : stable.get(key) ?? 'unavailable'
  return { owners, stableTarget, resolve }
}

/** A rules-only Host response omits the entire Mote assignment projection. */
export function automationTargetRole(row: Row) {
  if (row.assignment) return 'assigned'
  if (row.target.kind === 'legacy' ||
      (row.target.kind === 'mote' && row.ref.kind === 'schedule' && row.forecastBlocked === undefined)) return
  return 'receiver'
}
