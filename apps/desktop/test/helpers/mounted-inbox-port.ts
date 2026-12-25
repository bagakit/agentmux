import type { SpaceSnapshot } from '@agentmux/core'
import type { RuntimeController } from '../../src/main/runtime-controller'
import type { SpaceMountRecord } from '../../src/shared/space-mount'
import { DesktopControlIpcBridge } from '../../src/main/control-ipc-bridge'
import { projectedMessagePort } from '../../src/main/projected-message'
import { spaceMountKey } from '../../src/shared/space-mount'
import { reconcileOriginalSourceProjection } from '../../src/renderer/src/lib/original-space-navigation'
import { observeMessageProjection, observeSourceTabProjections } from '../../src/renderer/src/lib/mounted-space-observation'

/** Only the Electron event delivery is in-process. The view and its addresses
 * come from the same observed original Space as app inspect. */
export function mountedInboxPort(runtime: RuntimeController, target: SpaceMountRecord, snapshot: SpaceSnapshot,
  cleanup: Array<() => unknown | Promise<unknown>>) {
  const key = spaceMountKey(target.reference)
  const state = { config: null, activeWorkspaceId: null, tabs: {}, layouts: {},
    mountedSpaceInputs: { [key]: { target, drafts: {} } }, mountedSpaceObservations: { [key]: { snapshot, reading: false } } }
  Object.assign(state, reconcileOriginalSourceProjection(state, target, snapshot))
  const [projection] = observeSourceTabProjections(state).sourceTabProjections
  if (!projection?.regions.length) throw Error('Missing mounted Agent projection')
  const region = projection.regions[0]!.regionId
  const tab = projection.tabId
  const bridge = new DesktopControlIpcBridge({ isAvailable: () => true, sendCancellation() {},
    sendRequest(request) {
      if (request.operation !== 'workbench.message.target') throw Error('Unexpected IPC')
      bridge.accept({ requestId: request.requestId, ok: true, result: {
        operation: request.operation, projection: observeMessageProjection(state, request.target) } })
    } })
  cleanup.push(() => bridge.dispose())
  const port = projectedMessagePort(bridge, runtime)
  return { port, tab, region, projection }
}
