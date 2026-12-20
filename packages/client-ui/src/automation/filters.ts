import type { Row } from '@agentmux/automation'
import { targetKey } from './Targets.js'
import type { AutomationFilters, AutomationHostView } from './index.js'

// This Mac uses the local profile. A remote alias must be pinned by its authenticated runtime.
export function filterOwner(host: AutomationHostView) {
  return host.ownerRuntimeId ?? (host.hostId === 'local' ? 'local' : undefined)
}

/** Pin both the currently authorized owner and its short-lived connection, including when a label is reused. */
export function liveFilterOwner(host: AutomationHostView) {
  return JSON.stringify([host.connectionKey, filterOwner(host)])
}

// Saved predicates outlive the window. The directory's connection generation
// still owns open details and actions, even when an owner reconnects.
const category = (value: string) => ['', 'mote', 'agent', 'thread', 'legacy'].includes(value)

export type FilterRole = Exclude<AutomationFilters['role'], ''>
export type FilterKeys = ReadonlyMap<string, string | undefined>

export function savedScope(hosts: readonly AutomationHostView[]) {
  const owners = new Map<string, string>()
  const current = new Map<string, { key: string; owner: string }>()
  const stable = new Map<string, string>()
  for (const host of hosts) {
    const owner = filterOwner(host)
    if (!owner || !host.page || host.issue) continue
    owners.set(host.hostId, owner)
    const connection = liveFilterOwner(host)
    for (const row of host.page.rows) {
      const key = targetKey(row, connection)
      const id = targetKey(row, owner)
      stable.set(key, id)
      current.set(id, { key, owner: host.hostId })
    }
  }
  function resolve({ hostId, owner, target, kind, role, more }: AutomationFilters) {
    const selectedHosts = new Map<string, string>()
    for (const item of [...(hostId ? [{ hostId, owner }] : []), ...(more?.hosts ?? [])]) {
      if (!item.owner || owners.get(item.hostId) !== item.owner) return
      selectedHosts.set(item.hostId, item.owner)
    }
    const targets = new Map<string, string | undefined>()
    for (const id of [...(target ? [target] : []), ...(more?.targets ?? [])]) {
      if (category(id)) targets.set(id, undefined)
      else {
        const match = current.get(id)
        if (!match) return
        targets.set(match.key, match.owner)
      }
    }
    return { selectedHosts, targets, kinds: [...(kind ? [kind] : []), ...(more?.kinds ?? [])],
      roles: [...(role ? [role] : []), ...(more?.roles ?? [])] }
  }
  function capture(query: string, selectedHosts: FilterKeys, targets: FilterKeys,
    kinds: readonly string[], roles: readonly FilterRole[]): AutomationFilters {
    const [first, ...rest] = Array.from(selectedHosts, ([hostId, owner]) => ({ hostId, owner: owner ?? owners.get(hostId) }))
    const [target = '', ...others] = Array.from(targets.keys(), key => category(key) ? key : stable.get(key) ?? 'unavailable')
    const more = { hosts: rest, kinds: kinds.slice(1), roles: roles.slice(1), targets: others }
    return { query, hostId: first?.hostId ?? '', owner: first?.owner, target, kind: kinds[0] ?? '', role: roles[0] ?? '',
      ...(Object.values(more).some(values => values.length) && { more }) }
  }
  return { capture, resolve }
}

/** A rules-only Host response omits the entire Mote assignment projection. */
export function automationTargetRole(row: Row) {
  if (row.assignment) return 'assigned'
  if (row.target.kind === 'legacy' ||
      (row.target.kind === 'mote' && row.ref.kind === 'schedule' && row.forecastBlocked === undefined)) return
  return 'receiver'
}
