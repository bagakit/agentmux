import { rpcRecord, rpcString } from './rpc-data.js'
import { AgentMuxError } from './errors.js'

/** Indexed by the ingress Core's operation. Only the recipient input journal owns content and dispatch. */
export type AgentTakeoverRoute = {
  operationId: string
  requestDigest: string
  sourceRuntimeId: string
  recipientRuntimeId: string
  promptDigest: string
}

export function parseAgentTakeoverRoute(value: unknown): AgentTakeoverRoute {
  const p = rpcRecord(value, ['operationId', 'requestDigest', 'sourceRuntimeId', 'recipientRuntimeId', 'promptDigest'])
  const digest = (value: unknown) => {
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value))
      throw new AgentMuxError('The original handoff digest cannot be verified.', 'CONTROL_PROTOCOL_ERROR')
    return value
  }
  return {
    operationId: rpcString(p.operationId, 'Original delivery'),
    requestDigest: digest(p.requestDigest),
    sourceRuntimeId: rpcString(p.sourceRuntimeId, 'Original source Runtime'),
    recipientRuntimeId: rpcString(p.recipientRuntimeId, 'Original receiving Runtime'),
    promptDigest: digest(p.promptDigest)
  }
}
