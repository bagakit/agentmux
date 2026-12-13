import { parseConnectionActor, parseConnectionGrant, parseConnectionParams, type ConnectionActor, type ConnectionGrant, type RoomBinding } from '@agentmux/core/connections'

type Capabilities = ConnectionGrant['capabilities']
export type ConnectorMemberDraft = {
  bindingId: string
  bindingRevision: number
  actor: ConnectionActor
  /** Original UI edit baseline only; the Host still owns authorization and CAS. */
  baseline: ConnectionGrant | null | 'unconfirmed'
  inheritanceId?: string
  capabilities: Capabilities
  /** Desired source only; effective authorization is always read from the Host. */
  source?: 'room' | 'application'
  /** Terminal original requests explicitly reviewed against this UI baseline. */
  reviewedOperations?: string[]
}
export type ConnectorMemberDrafts = Record<string, ConnectorMemberDraft>
const capabilities = ['input', 'answer', 'permission'] as const
export const sameMemberCapabilities = (a: Capabilities, b: Capabilities) => capabilities.every(value => a.includes(value) === b.includes(value))
export const savedMemberCapabilities = (grant: Pick<ConnectionGrant, 'state' | 'capabilities'> | null | undefined): Capabilities => grant?.state === 'active' ? grant.capabilities : []
export const isMemberCapabilities = (value: unknown): value is Capabilities => Array.isArray(value) && value.length <= capabilities.length && new Set(value).size === value.length && value.every(item => capabilities.includes(item))
export const connectorMemberKey = (binding: Pick<RoomBinding, 'bindingId' | 'revision'>, actor: ConnectionActor) => JSON.stringify([binding.bindingId, binding.revision, actor.application.domain, actor.application.appId, actor.idType, actor.userId, ...(actor.application.issuer === undefined ? [] : [actor.application.issuer])])

export function editConnectorMemberDraft(drafts: ConnectorMemberDrafts, binding: RoomBinding, actor: ConnectionActor, current: ConnectionGrant | null | undefined, desired: Capabilities, source: 'room' | 'application' = 'room', inheritanceId?: string): ConnectorMemberDrafts {
  const key = connectorMemberKey(binding, actor), previous = drafts[key]
  if (previous) inheritanceId = previous.inheritanceId
  const baseline = previous ? previous.baseline : current === undefined ? 'unconfirmed' : current
  const next = { ...drafts }
  next[key] = { bindingId: binding.bindingId, bindingRevision: binding.revision, actor: structuredClone(actor), baseline: structuredClone(baseline), ...(inheritanceId ? { inheritanceId } : {}), source, capabilities: capabilities.filter(value => desired.includes(value)), ...(previous?.reviewedOperations ? { reviewedOperations: previous.reviewedOperations } : {}) }
  return next
}

export function reviewConnectorMemberDraft(drafts: ConnectorMemberDrafts, binding: RoomBinding, actor: ConnectionActor, current: ConnectionGrant | null, originalKey = connectorMemberKey(binding, actor), reviewedOperations: string[] = [], requested?: Capabilities, source: 'room' | 'application' = 'room', inheritanceId?: string): ConnectorMemberDrafts {
  const key = connectorMemberKey(binding, actor), previous = drafts[originalKey]
  if (!previous && !requested || originalKey !== key && drafts[key]) return drafts
  const desired = previous?.capabilities ?? requested!
  const next = { ...drafts }
  delete next[originalKey]
  next[key] = { bindingId: binding.bindingId, bindingRevision: binding.revision, actor: structuredClone(actor), capabilities: desired, source: previous?.source ?? source, baseline: structuredClone(current), ...(inheritanceId ? { inheritanceId } : {}), reviewedOperations }
  return next
}

/** A receipt retires only the UI draft that still matches its exact submitted choices. */
export function acknowledgeConnectorMemberDraft(drafts: ConnectorMemberDrafts, binding: RoomBinding, actor: ConnectionActor, submitted: Capabilities | null, source: 'room' | 'application' = 'room'): ConnectorMemberDrafts {
  const key = connectorMemberKey(binding, actor), draft = drafts[key]
  if (!draft || (draft.source ?? 'room') !== source || submitted && !sameMemberCapabilities(draft.capabilities, submitted)) return drafts
  const next = { ...drafts }; delete next[key]; return next
}

type GrantRevision = Pick<ConnectionGrant, 'grantId' | 'revision'>
export function connectorMemberBaselineCurrent(draft: { baseline: GrantRevision | null | 'unconfirmed'; inheritanceId?: string }, current: GrantRevision | null | undefined, inheritanceId?: string): boolean {
  if (current === undefined || draft.baseline === 'unconfirmed') return false
  return draft.baseline === null ? current === null && draft.inheritanceId === inheritanceId : current?.grantId === draft.baseline.grantId && current.revision === draft.baseline.revision
}
export function connectorMemberDirty(draft: ConnectorMemberDraft): boolean {
  if (draft.baseline === 'unconfirmed') return true
  if (draft.source === 'application') return draft.baseline !== null
  return draft.baseline === null || !sameMemberCapabilities(draft.capabilities, savedMemberCapabilities(draft.baseline))
}

export function restoredConnectorMemberDrafts(value: unknown): ConnectorMemberDrafts {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const result: ConnectorMemberDrafts = {}
  for (const [key, raw] of Object.entries(value)) {
    try {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
      const p = raw as Record<string, unknown>, actor = parseConnectionActor(p.actor)
      if (typeof p.bindingId !== 'string' || !p.bindingId || !Number.isSafeInteger(p.bindingRevision) || Number(p.bindingRevision) < 1 ||
          !isMemberCapabilities(p.capabilities)) continue
      const selected = p.capabilities
      if (p.source !== undefined && p.source !== 'room' && p.source !== 'application') continue
      const baseline = p.baseline === null || p.baseline === 'unconfirmed' ? p.baseline : parseConnectionGrant(p.baseline)
      if (p.reviewedOperations !== undefined && !Array.isArray(p.reviewedOperations)) continue
      const reviewedOperations = p.reviewedOperations === undefined ? undefined : p.reviewedOperations.map(operationId => parseConnectionParams('connection.binding.inspect', { operationId }).operationId!)
      const inheritanceId = p.inheritanceId === undefined ? undefined : parseConnectionParams('connection.binding.inspect', { operationId: p.inheritanceId }).operationId
      const draft: ConnectorMemberDraft = { bindingId: p.bindingId, bindingRevision: Number(p.bindingRevision), actor, baseline, ...(inheritanceId ? { inheritanceId } : {}), capabilities: capabilities.filter(value => selected.includes(value)), ...(p.source ? { source: p.source } : {}), ...(reviewedOperations ? { reviewedOperations } : {}) }
      if (key !== connectorMemberKey({ bindingId: draft.bindingId, revision: draft.bindingRevision }, actor) || baseline && baseline !== 'unconfirmed' && (baseline.bindingId !== draft.bindingId || JSON.stringify(baseline.actor) !== JSON.stringify(actor))) continue
      result[key] = draft
    } catch { /* Unreadable UI drafts never create or replace an authorization request. */ }
  }
  return result
}

export function memberRequestsByKey<T>(requests: readonly T[], key: (request: T) => string) {
  const result = new Map<string, T[]>()
  for (const request of requests) {
    const id = key(request), group = result.get(id)
    if (group) group.push(request)
    else result.set(id, [request])
  }
  return result
}

export function memberStatus(activity: 'saving' | 'checking' | undefined, pending: string | undefined,
  needsReview: boolean, dirty: boolean, unsaved: string) {
  if (activity) return activity === 'saving' ? 'Saving changes' : 'Checking original result'
  if (pending) return pending === 'not-dispatched' ? 'Original change not sent' : 'Original result unconfirmed'
  if (needsReview) return dirty ? 'Unsaved · review current access' : 'Saved access changed'
  return dirty ? unsaved : undefined
}

/** Disambiguate same-name accounts without comparing every pair of people. */
export function memberLabels(rows: Iterable<{ name: string; actor: ConnectionActor }>) {
  const names = new Map<string, number>(), suffixes = new Map<string, number>()
  const accountName = (name: string, actor: ConnectionActor) => name === actor.userId ? 'Account' : name
  const suffixKey = (name: string, actor: ConnectionActor) => JSON.stringify([accountName(name, actor), actor.userId.slice(-4)])
  for (const { name, actor } of rows) {
    names.set(name, (names.get(name) ?? 0) + 1)
    const key = suffixKey(name, actor)
    suffixes.set(key, (suffixes.get(key) ?? 0) + 1)
  }
  return (name: string, actor: ConnectionActor) => {
    if (name !== actor.userId && names.get(name) === 1) return name
    const suffix = suffixes.get(suffixKey(name, actor)) === 1 ? '…' + actor.userId.slice(-4) : actor.idType + ' ' + actor.userId
    return accountName(name, actor) + ' · ' + suffix
  }
}
