import {
  parseAutomationParams as decodeParams, parseAutomationResult as decodeResult,
  type AutomationMethod, type AutomationParamsMap, type AutomationResultMap,
} from '@agentmux/automation'
import { AgentMuxError } from './errors.js'
import type { AgentMuxRpcCallContext } from './public-rpc-service.js'
import { rpcRecord } from './rpc-data.js'

export { isAutomationMethod, type AutomationMethod, type AutomationParamsMap, type AutomationResultMap } from '@agentmux/automation'

export type AutomationPort = {
  call<M extends AutomationMethod>(method: M, params: AutomationParamsMap[M],
    context: AgentMuxRpcCallContext): Promise<AutomationResultMap[M]>
}

export const AUTOMATION_METHODS = {
  'automation.list': 'short',
  'automation.batch.preview': 'short',
  'automation.batch.apply': 'long',
  'automation.batch.inspect': 'short',
} as const satisfies Record<AutomationMethod, 'short' | 'long'>

export function parseAutomationParams<M extends AutomationMethod>(method: M, value: unknown): AutomationParamsMap[M] {
  try {
    return decodeParams(method, rpcRecord(value))
  } catch {
    throw new AgentMuxError('Use an exact Automation scope or one bounded batch of distinct original items and operation IDs.', 'INVALID_CONTROL_REQUEST')
  }
}

export function parseAutomationResult<M extends AutomationMethod>(method: M, result: unknown, params: AutomationParamsMap[M]): AutomationResultMap[M] {
  try {
    return decodeResult(method, result, params, 'local')
  } catch {
    throw new AgentMuxError('Automation response did not match the original request. Check the original batch before taking further action.', 'CONTROL_PROTOCOL_ERROR')
  }
}
