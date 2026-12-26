import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'

export type AuthorityHistoryInput = { limit?: number; before?: number }
export type AuthorityHistoryEvent = {
  sequence: number
  observedAt: number
  purpose: 'signer' | 'mesh-peer' | 'agent-creation' | 'agent-message'
  kind: 'approved' | 'updated' | 'disabled' | 'enabled' | 'observed' | 'missing' | 'changed' | 'reappeared'
  sourceRuntimeId: string | null
  previousFingerprint: string | null
  fingerprint: string | null
  registeredAt: number | null
}
type Observation = 'confirmed' | 'unavailable'
export type AuthorityHistory = {
  runtimeId: string
  /** Availability of retained evidence never implies a complete historical record. */
  history: 'available' | 'absent' | 'unavailable'
  observations: { signer: Observation; meshPeer: Observation; creation: Observation; messages: Observation }
  comparison: { added: number; missing: number; changed: number } | null
  events: AuthorityHistoryEvent[]
  nextBefore: number | null
}

function invalid(): never {
  throw new AgentMuxError('Invalid authority history data.', 'INVALID_CONTROL_REQUEST')
}
function number(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) invalid()
  return value
}
function runtime(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 256 || value !== value.trim() || /[\u0000-\u001f\u007f/\\]/u.test(value)) invalid()
  return value
}
function fingerprint(value: unknown): string | null {
  if (value === null) return null
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/u.test(value)) invalid()
  return value
}
function observation(value: unknown): Observation {
  if (value !== 'confirmed' && value !== 'unavailable') invalid()
  return value
}

export function parseAuthorityHistoryInput(value: unknown): AuthorityHistoryInput {
  const input = rpcRecord(value, ['limit', 'before'])
  return { ...(Object.hasOwn(input, 'limit') ? { limit: number(input.limit, 1, 200) } : {}),
    ...(Object.hasOwn(input, 'before') ? { before: number(input.before, 1) } : {}) }
}

export function parseAuthorityHistoryEvent(value: unknown): AuthorityHistoryEvent {
  const p = rpcRecord(value, ['sequence', 'observedAt', 'purpose', 'kind', 'sourceRuntimeId', 'previousFingerprint', 'fingerprint', 'registeredAt'])
  const { purpose, kind } = p
  if (purpose !== 'signer' && purpose !== 'mesh-peer' && purpose !== 'agent-creation' && purpose !== 'agent-message') invalid()
  const permission = kind === 'disabled' || kind === 'enabled'
  if (!permission && kind !== 'approved' && kind !== 'updated' && kind !== 'observed' && kind !== 'missing' && kind !== 'changed' && kind !== 'reappeared') invalid()
  const pin = purpose === 'agent-creation' || purpose === 'agent-message'
  const previous = fingerprint(p.previousFingerprint), current = fingerprint(p.fingerprint)
  if ((kind === 'missing') !== (current === null) ||
      (permission ? purpose !== 'agent-message' || kind === 'enabled' && previous === null
        : (kind === 'observed' || kind === 'approved') !== (previous === null)) ||
      (kind === 'approved' && !pin) || (kind === 'updated' && (purpose === 'mesh-peer' || previous === current)) ||
      (kind === 'changed' && !pin && previous === current) ||
      pin !== (p.sourceRuntimeId !== null) || (pin && current !== null) !== (p.registeredAt !== null)) invalid()
  return { sequence: number(p.sequence, 1), observedAt: number(p.observedAt), purpose, kind,
    sourceRuntimeId: pin ? runtime(p.sourceRuntimeId) : null, previousFingerprint: previous, fingerprint: current,
    registeredAt: p.registeredAt === null ? null : number(p.registeredAt) }
}

export function parseAuthorityHistory(value: unknown): AuthorityHistory {
  const result = rpcRecord(value, ['runtimeId', 'history', 'observations', 'comparison', 'events', 'nextBefore'])
  const { history } = result
  if (history !== 'available' && history !== 'absent' && history !== 'unavailable') invalid()
  const facts = rpcRecord(result.observations, ['signer', 'meshPeer', 'creation', 'messages'])
  const observations = { signer: observation(facts.signer), meshPeer: observation(facts.meshPeer),
    creation: observation(facts.creation), messages: observation(facts.messages) }
  const comparable = history === 'available' && Object.values(observations).every(state => state === 'confirmed')
  if (comparable !== (result.comparison !== null)) invalid()
  const delta = comparable ? rpcRecord(result.comparison, ['added', 'missing', 'changed']) : null
  const comparison = delta && { added: number(delta.added), missing: number(delta.missing), changed: number(delta.changed) }
  if (!Array.isArray(result.events) || result.events.length > 200 || history !== 'available' && result.events.length) invalid()
  const events = Array.from(result.events, parseAuthorityHistoryEvent)
  const nextBefore = result.nextBefore === null ? null : number(result.nextBefore, 1)
  if (events.some((event, index) => index > 0 && event.sequence >= events[index - 1]!.sequence) ||
      nextBefore !== null && nextBefore !== events.at(-1)?.sequence) invalid()
  return { runtimeId: runtime(result.runtimeId), history, observations, comparison, events, nextBefore }
}
