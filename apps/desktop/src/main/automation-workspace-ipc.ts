import { AgentMuxError, type AgentMuxRuntimeFence } from '@agentmux/core'
import { isAutomationMethod, parseAutomationParams, parseAutomationResult } from '@agentmux/automation'
import type { AutomationConnection } from '../shared/contracts.js'
import type { RuntimeController } from './runtime-controller.js'

type CurrentOwner = (id: string, host: AutomationConnection['host']) => AgentMuxRuntimeFence | null

/** A page and all operations selected from it must reach the same authenticated Runtime. */
export async function automationRuntimeFence(call: RuntimeController['callOriginalCore'], hostId: string,
  original?: AutomationConnection, current?: CurrentOwner): Promise<AgentMuxRuntimeFence> {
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
  return { runtimeId: owner.runtimeId, ownerInstanceId: owner.ownerInstanceId }
}

/** The caller can restrict the existing route, never supply a principal or choose another client. */
export async function callAutomationWorkspace(call: RuntimeController['callOriginalCore'], hostId: unknown, method: unknown, value: unknown,
  original?: AutomationConnection, current?: CurrentOwner) {
  if (typeof hostId !== 'string' || !hostId.trim() || !isAutomationMethod(method)) {
    throw new AgentMuxError('Choose an Automation method and its original Host.', 'INVALID_CONTROL_REQUEST')
  }
  const params = parseAutomationParams(method, value)
  const runtimeFence = hostId === 'local' ? undefined : await automationRuntimeFence(call, hostId, original, current)
  const result = await call(hostId, method, params, { transport: 'unix', ...(runtimeFence && { runtimeFence }) })
  const parsed = parseAutomationResult(method, result, params, 'local')
  return runtimeFence && parsed && 'rows' in parsed ? { ...parsed, ownerRuntimeId: runtimeFence.runtimeId } : parsed
}
