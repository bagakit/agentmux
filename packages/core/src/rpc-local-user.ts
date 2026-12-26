import { decodeHostedValue } from './hosted-value.js'
import type { AgentMuxRpcPrincipal } from './public-rpc.js'

export type RpcAuthority = {
  principal?: AgentMuxRpcPrincipal
  transport?: 'unix' | 'http' | 'relay'
  caller?: unknown
  routeDelegation?: unknown
}

export function isLocalUnixPrincipal(context: RpcAuthority) {
  return context.transport === 'unix' && !context.routeDelegation &&
    context.principal?.kind === 'user' && context.principal.id === `local-user:${process.getuid?.() ?? 'current'}`
}

export function isOriginalLocalUser(context: RpcAuthority) {
  return context.caller === undefined && isLocalUnixPrincipal(context)
}

// A single-message approval and the matching read both belong to the
// original local Unix connection, including calls with an Agent identity.
export function isLocalMessageLinkCall(method: string) {
  return method === 'context.share-link' || method === 'context.read-link'
}

/** A remote stdio connection terminates on a local Unix socket. Block both spellings
 * before they could acquire its authority, without decoding unrelated SDK payloads. */
export function isLocalStorageCall(method: string, params: unknown): boolean {
  if (method === 'storage.source.inspect' || method === 'storage.recovery.status' ||
      method === 'agent.recovery.activity' && Object.hasOwn(params ?? {}, 'caller') ||
      method === 'automation.list' && Object.hasOwn(params ?? {}, 'caller')) return true
  if (method === 'system.metrics.storage.inspect' || method === 'agent.history.record.tier') return true
  if (method !== 'runtime.invoke') return false
  const invocation = (params as { invocation?: unknown } | undefined)?.invocation
  if (!invocation || typeof invocation !== 'object') return false
  const input = Object.hasOwn(invocation, '$agentmuxValue') ? decodeHostedValue(invocation) : invocation
  return (input as { method?: unknown } | undefined)?.method === 'tierAgentSessionRecord'
}
