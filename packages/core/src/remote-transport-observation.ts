import { AgentMuxError } from './errors.js'

const connectionPhases = ['transport', 'identity', 'workface-access', 'subscription', 'initial-state'] as const
export type ConnectionFailure<Candidate extends number | string> = {
  candidate: Candidate
  phase: typeof connectionPhases[number]
  outcome: 'failed' | 'unconfirmed'
}

/** Diagnostic metadata has no authority and carries no transport addresses or error messages. */
export function readConnectionFailures<Candidate extends number | string>(value: unknown,
  candidateIsValid: (candidate: unknown) => candidate is Candidate, maximumCandidates: number): ConnectionFailure<Candidate>[] | undefined {
  if (!Array.isArray(value) || value.length > maximumCandidates * connectionPhases.length) return undefined
  const failures: ConnectionFailure<Candidate>[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Object.keys(entry).length !== 3 ||
        !Object.hasOwn(entry, 'candidate') || !Object.hasOwn(entry, 'phase') || !Object.hasOwn(entry, 'outcome')) return undefined
    const { candidate, phase: rawPhase, outcome } = entry as Record<string, unknown>
    const phase = connectionPhases.find(value => value === rawPhase)
    if (!candidateIsValid(candidate) || !phase ||
        outcome !== 'failed' && outcome !== 'unconfirmed') return undefined
    const key = candidate + ':' + phase
    if (seen.has(key)) return undefined
    seen.add(key)
    failures.push({ candidate, phase, outcome })
  }
  return failures
}

/** The observer's existing Runtime RPC carrier, never configuration or Agent health. */
export type RemoteTransportObservation = {
  state: 'unopened' | 'connecting' | 'connected' | 'disconnected'
  /** Connected: current carrier. Disconnected: last used carrier, if confirmed. */
  transport: 'ssh' | 'tailcat' | 'mesh' | null
  /** True for a selected Tailcat backup or a paired Mesh connection. */
  fallback: boolean
  /** Successful endpoint probe time, retained as history after disconnect. */
  establishedAt: number | null
  /** Local getter read time; this does not perform or date a network probe. */
  observedAt: number
  failures?: ConnectionFailure<'ssh' | 'tailcat'>[]
}

/** Browser-safe strict projection: addresses, argv, keys and raw errors never enter it. */
export function parseRemoteTransportObservation(value: unknown): RemoteTransportObservation {
  const invalid = (): never => { throw new AgentMuxError('Remote transport observation is malformed.', 'CONTROL_PROTOCOL_ERROR') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid()
  const p = value as Record<string, unknown>
  const keys = ['state', 'transport', 'fallback', 'establishedAt', 'observedAt', 'failures']
  const failures = readConnectionFailures(p.failures, (value): value is 'ssh' | 'tailcat' => value === 'ssh' || value === 'tailcat', 2)
  if (Object.keys(p).some(key => !keys.includes(key)) || Object.hasOwn(p, 'failures') && !failures ||
      !['unopened', 'connecting', 'connected', 'disconnected'].includes(p.state as string) ||
      p.transport !== null && p.transport !== 'ssh' && p.transport !== 'tailcat' && p.transport !== 'mesh' || typeof p.fallback !== 'boolean' ||
      !Number.isSafeInteger(p.observedAt) || (p.observedAt as number) < 0 ||
      p.establishedAt !== null && (!Number.isSafeInteger(p.establishedAt) || (p.establishedAt as number) < 0)) invalid()
  if ((p.state === 'unopened' || p.state === 'connecting') && (p.transport !== null || p.establishedAt !== null || p.fallback) ||
      p.state === 'connected' && (p.transport === null || p.establishedAt === null) ||
      (p.transport === null) !== (p.establishedAt === null) || (p.transport === 'mesh' ? !p.fallback : p.fallback && p.transport !== 'tailcat')) invalid()
  return { state: p.state, transport: p.transport, fallback: p.fallback,
    establishedAt: p.establishedAt, observedAt: p.observedAt, ...(failures ? { failures } : {}) } as RemoteTransportObservation
}
