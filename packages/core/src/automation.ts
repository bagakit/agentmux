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
  'automation.rename': 'long',
  'automation.naming.preview': 'short',
  'automation.naming.apply': 'long',
  'automation.naming.undo': 'long',
  'automation.batch.preview': 'short',
  'automation.batch.apply': 'long',
  'automation.batch.inspect': 'short',
} as const satisfies Record<AutomationMethod, 'short' | 'long'>

export function parseAutomationParams<M extends AutomationMethod>(method: M, value: unknown): AutomationParamsMap[M] {
  try {
    return decodeParams(method, rpcRecord(value))
  } catch {
    if (method === 'automation.list')
      throw new AgentMuxError('Check the Automation scope, view and filters. Optional window requires UTC Unix milliseconds [from,to) spanning at most 50 days.', 'INVALID_CONTROL_REQUEST')
    if (method === 'automation.rename')
      throw new AgentMuxError('Use the original ref, basis, expectedTitle and operationId with a public single-line title of 1–80 characters.', 'INVALID_CONTROL_REQUEST')
    if (method.startsWith('automation.naming.'))
      throw new AgentMuxError('Check the original Host, rule references, title fields and operation IDs for 1–100 distinct rules.', 'INVALID_CONTROL_REQUEST')
    throw new AgentMuxError('Use an exact Automation scope or one bounded batch of distinct original items and operation IDs.', 'INVALID_CONTROL_REQUEST')
  }
}

export function parseAutomationResult<M extends AutomationMethod>(method: M, result: unknown, params: AutomationParamsMap[M]): AutomationResultMap[M] {
  try {
    return decodeResult(method, result, params, 'local')
  } catch {
    if (method === 'automation.list')
      throw new AgentMuxError('Automation inventory did not match the request. Refresh the same view on the original Host.', 'CONTROL_PROTOCOL_ERROR')
    if (method === 'automation.rename')
      throw new AgentMuxError('The rename receipt does not match this rule. Check its title on the original Host.', 'CONTROL_PROTOCOL_ERROR')
    if (method.startsWith('automation.naming.'))
      throw new AgentMuxError('The naming response did not match the selected rules. Review the original items before retrying.', 'CONTROL_PROTOCOL_ERROR')
    throw new AgentMuxError('Automation response did not match the original request. Check the original batch before taking further action.', 'CONTROL_PROTOCOL_ERROR')
  }
}
