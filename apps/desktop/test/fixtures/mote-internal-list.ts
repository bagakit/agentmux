import { vi } from 'vitest'
import { admitSpatialAgentOpen } from '../../../../packages/core/src/spatial-agent-open'
import { desktopSpatialGraph } from '../../src/renderer/src/lib/desktop-spatial-state'
import { moteConnectionTarget } from '../../src/renderer/src/lib/mote-connection-default'
import * as appStore from '../../src/renderer/src/store'
import { moteTopics, scratchWorkspace } from './mote-workface'

export const moteScope = { workspace: scratchWorkspace, topic: moteTopics[0]!, rootPath: moteTopics[0]!.directoryPath }
export const moteRuntimeId = 'original-mote-runtime'

/** Publish the original Core placement cut alongside the separately rendered workbench. */
export function installMotePlacement() {
  const state = appStore.useAppStore.getState()
  const target = moteConnectionTarget(moteScope, state.spaceZoneBindings)!
  const original = desktopSpatialGraph(state, moteTopics)
  const zone = original.zones.find(item => item.zoneId === target.zoneId)!
  const hostId = scratchWorkspace.hostId, workspaceId = zone.workspaceId, workspacePath = zone.directoryPath!
  const { graph } = admitSpatialAgentOpen(original, {
    agentSessionId: 'original-placement-agent',
    request: { schemaVersion: 5, requestId: 'original-mote-placement', operation: 'agent.open',
      content: { kind: 'new-agent', executorId: 'fixture' }, destination: { spaceId: target.spaceId, zoneId: target.zoneId, newTab: true }, focus: false },
    execution: { hostId, runtimeId: moteRuntimeId, executorRevision: 'original-executor', workspaceId, workspacePath },
    placement: { hostId, runtimeId: moteRuntimeId, workspaceId, workspacePath }, regionResource: { workspaceId },
  })
  vi.spyOn(appStore, 'currentCoreSpatialGraph').mockReturnValue(graph)
  return target
}
