import { AgentMuxError } from '@agentmux/core'
import { isAutomationMethod, parseAutomationParams, parseAutomationResult } from '@agentmux/automation'
import type { RuntimeController } from './runtime-controller.js'

/** The transport supplies the original principal. Renderer input cannot provide a caller or a second route. */
export async function callAutomationWorkspace(call: RuntimeController['callOriginalCore'], hostId: unknown, method: unknown, value: unknown) {
  if (typeof hostId !== 'string' || !hostId.trim() || !isAutomationMethod(method)) {
    throw new AgentMuxError('Choose an Automation method and its original Host.', 'INVALID_CONTROL_REQUEST')
  }
  const params = parseAutomationParams(method, value)
  const result = await call(hostId, method, params, { transport: 'unix' })
  return parseAutomationResult(method, result, params, 'local')
}
