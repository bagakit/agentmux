import { AgentMuxError, type AgentMuxRuntimeFence } from '@agentmux/core'
import { isAutomationMethod, parseAutomationParams, parseAutomationResult } from '@agentmux/automation'
import type { AutomationConnection } from '../shared/contracts.js'
import type { RuntimeController } from './runtime-controller.js'

/** The caller can restrict the existing route, never supply a principal or choose another client. */
export async function callAutomationWorkspace(call: RuntimeController['callOriginalCore'], hostId: unknown, method: unknown, value: unknown,
  original?: AutomationConnection, current?: (id: string, host: AutomationConnection['host']) => AgentMuxRuntimeFence | null) {
  if (typeof hostId !== 'string' || !hostId.trim() || !isAutomationMethod(method)) {
    throw new AgentMuxError('Choose an Automation method and its original Host.', 'INVALID_CONTROL_REQUEST')
  }
  const params = parseAutomationParams(method, value)
  let runtimeFence: AgentMuxRuntimeFence | undefined
  if (hostId !== 'local') {
    const changed = () => new AgentMuxError('The original Automation Host changed. Refresh the original connection.', 'RUNTIME_OWNER_MISMATCH')
    if (!original || original.host?.id !== hostId || original.host.kind !== 'ssh' || !current) throw changed()
    const expected = original.runtimeId ?? original.host.runtimeId
    let owner = current(hostId, original.host)
    if (!owner) {
      owner = (await call(hostId, 'runtime.owner.identity', expected ? { expectedRuntimeId: expected } : {}, { transport: 'unix' })).owner
      current(hostId, original.host)
    }
    if ((expected !== undefined && owner.runtimeId !== expected) ||
        (original.host.runtimeId !== undefined && owner.runtimeId !== original.host.runtimeId)) throw changed()
    runtimeFence = { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }
  }
  const result = await call(hostId, method, params, { transport: 'unix', ...(runtimeFence && { runtimeFence }) })
  const parsed = parseAutomationResult(method, result, params, 'local')
  return runtimeFence && parsed && 'rows' in parsed ? { ...parsed, ownerRuntimeId: runtimeFence.runtimeId } : parsed
}
