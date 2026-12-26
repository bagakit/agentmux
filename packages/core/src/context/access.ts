import { AgentMuxError } from '../errors.js'
import { rpcRecord } from '../rpc-data.js'
import { isOriginalLocalUser, type RpcAuthority } from '../rpc-local-user.js'
import { contextAudience, isUserContextMethod, type UserContextMethod } from './amux.js'

/** No object identity, grant, URL, message or platform account can be probed here. */
export type ContextAccessQuery =
  | { method: 'context.events'; withContext: true }
  | { method: UserContextMethod | 'context.watch'; withContext?: never }

type Caller = 'agent' | 'local-user'
export type ContextAccessResult = ContextAccessQuery & {
  caller: Caller
  required: ReturnType<typeof contextAudience>
  decision: 'denied' | 'unverified' | 'eligible'
  next: 'use-original-local-user' | 'use-current-private-main' | 'check-private-main-and-grant' | 'check-operation' | 'check-message-grant' | 'use-authorized-agent'
}

export const accessFields = ['method', 'withContext'] as const

export function parseContextAccessQuery(value: unknown): ContextAccessQuery {
  const p = rpcRecord(value, accessFields)
  if (!isUserContextMethod(p.method) && p.method !== 'context.watch' ||
    'withContext' in p && (p.method !== 'context.events' || p.withContext !== true))
    throw new AgentMuxError('Specify a Context operation such as context.sources. Only context.events accepts withContext:true.', 'INVALID_CONTROL_REQUEST')
  return 'withContext' in p ? { method: 'context.events', withContext: true } : { method: p.method }
}

export function contextCaller(context: RpcAuthority, authenticated: { hostId: string } | undefined): Caller {
  if (authenticated ? context.transport !== 'unix' || context.routeDelegation || authenticated.hostId !== 'local' : !isOriginalLocalUser(context))
    throw new AgentMuxError('Use the original Host’s local Unix connection as its local user or local Agent. Context cannot be delegated through a route.', 'CONTROL_PERMISSION_DENIED')
  return authenticated ? 'agent' : 'local-user'
}

/** Passing the caller check cannot establish Main role, audience, grants or approval. */
export function contextAccess(input: ContextAccessQuery, caller: Caller): ContextAccessResult {
  const required = contextAudience(input.method, input.withContext)
  const check = { ...input, caller, required } as const
  if (required === 'local-agent') return caller === 'agent'
    ? { ...check, decision: 'unverified', next: 'check-message-grant' }
    : { ...check, decision: 'denied', next: 'use-authorized-agent' }
  if (caller === 'agent') return required === 'local-user'
    ? { ...check, decision: 'denied', next: 'use-original-local-user' }
    : { ...check, decision: 'unverified', next: 'check-private-main-and-grant' }
  return required === 'private-main'
    ? { ...check, decision: 'denied', next: 'use-current-private-main' }
    : { ...check, decision: 'eligible', next: 'check-operation' }
}

export function parseContextAccessResult(value: unknown, input: ContextAccessQuery): ContextAccessResult {
  const p = rpcRecord(value, [...accessFields, 'caller', 'required', 'decision', 'next'], 'CONTROL_PROTOCOL_ERROR')
  if (p.caller === 'local-user' || p.caller === 'agent') {
    const expected = contextAccess(input, p.caller)
    if (p.method === expected.method && ('withContext' in p) === ('withContext' in input) && p.withContext === expected.withContext &&
      p.required === expected.required && p.decision === expected.decision && p.next === expected.next) return expected
  }
  throw new AgentMuxError('Context access does not match the requested operation and caller policy.', 'CONTROL_PROTOCOL_ERROR')
}
