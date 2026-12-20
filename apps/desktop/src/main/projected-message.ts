import { mintObjectId } from '@agentmux/core/object-id'
import { AgentMuxError, type AgentMessageProjectionPort } from '@agentmux/core'
import { isSourceProjectionTarget, originalSourceRegionProjectionId, originalSourceTabProjectionId } from '../shared/original-source-address.js'
import type { DesktopControlIpcBridge } from './control-ipc-bridge.js'
import type { RuntimeController } from './runtime-controller.js'

/** Renderer sees only spatial selectors. The mounted device receives the signed
 * packet under its existing device connection, never the managed capability. */
export function projectedMessagePort(bridge: Pick<DesktopControlIpcBridge, 'execute'>,
  runtime: Pick<RuntimeController, 'connectMessageProjection'>): AgentMessageProjectionPort {
  return {
    async read(target, signal) {
      if (!isSourceProjectionTarget(target)) return undefined
      const result = await bridge.execute({ operation: 'workbench.message.target', requestId: mintObjectId(), target }, signal)
      if (result.operation !== 'workbench.message.target' || !result.projection) throw new AgentMuxError(
        'The mounted target is unavailable or ambiguous. Refresh the original Space and copy the exact projection from app inspect. No message was submitted.', 'MESSAGE_RECIPIENT_MISMATCH')
      const { fence, spaceId, zoneId, workspaceId, tabId, regions } = result.projection
      const location = { reference: { runtimeId: fence.runtimeId, spaceId }, zoneId, workspaceId }
      if (regions.some(region => region.displayRegionId !== originalSourceRegionProjectionId(location, region.regionId)) ||
          (target.kind === 'tab' ? target.tabId !== originalSourceTabProjectionId(location, tabId)
            : regions.length !== 1 || target.regionId !== regions[0]?.displayRegionId))
        throw new AgentMuxError('The observed projection does not match the requested address. Refresh the original Space.', 'MESSAGE_RECIPIENT_MISMATCH')
      return result.projection
    },
    connect: (hostId, runtimeId, signal) => runtime.connectMessageProjection(hostId, runtimeId, signal)
  }
}
