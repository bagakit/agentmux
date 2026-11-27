import type { SpaceSnapshot } from '@agentmux/core'
import { connectionOfferUrl } from '@agentmux/relay/offer'
import { meshDeviceMapId } from '../../src/shared/mesh-device-link'
import { spaceMountKey } from '../../src/shared/space-mount'
import { useAppStore } from '../../src/renderer/src/store'
import { composerSession } from './composer-dom-fixture'

/** Original Space owns membership. Execution in the Space may belong to a different Runtime. */
export function installFocusDirectorySource() {
  const reference = { runtimeId: 'space-runtime', spaceId: 'project' }, key = spaceMountKey(reference)
  const target = { reference, hostId: 'local', zoneId: 'zone', workspaceId: 'original-project' }
  const source = { runtimeId: reference.runtimeId, ownerInstanceId: 'original-owner' }
  const at = Date.now() - 60000, cwd = 'original-folder'
  const members = [
    { sid: 'same', hostId: 'local', runtimeId: reference.runtimeId },
    { sid: 'same', hostId: 'worker', runtimeId: 'worker-runtime' },
    { sid: 'pinned-foreign', hostId: 'worker', runtimeId: 'worker-runtime' },
    { sid: 'unpublished', hostId: 'other', runtimeId: 'unpublished-runtime' }
  ]
  const regions = members.map(({ sid, runtimeId, hostId }, i) => ({ regionId: 'region-' + i, tabId: 'tab-' + i, kind: 'agent' as const,
    agentSessionId: sid, runId: 'run-' + i, execution: { hostId, runtimeId, cwd } }))
  const snapshot: SpaceSnapshot = { reference, source, revision: 1, scope: {
    space: { spaceId: reference.spaceId, kind: 'folder', name: 'Source Project', hostId: 'local', directoryPath: cwd, projectId: null },
    zones: [{ zoneId: target.zoneId, kind: 'directory', hostId: 'local', directoryPath: cwd, workspaceId: target.workspaceId, branch: null }],
    bindings: [{ zoneId: target.zoneId, spaceId: reference.spaceId }],
    tabs: regions.map(region => ({ tabId: region.tabId, regionIds: [region.regionId], zoneId: target.zoneId, workspaceId: target.workspaceId, name: null })), regions } }
  const offer = { v: 2 as const, serverId: 'receiver', daemonPublicKeyB64: Buffer.alloc(32, 2).toString('base64'),
    relay: { endpoint: 'localhost:4123', useTls: false } }
  const state = useAppStore.getState()
  useAppStore.setState({ sessions: [composerSession(), composerSession('same')], agentNames: { same: 'Local task' }, loading: false,
    mountedSpaceInputs: { [key]: { target, drafts: {} } }, mountedSpaceObservations: { [key]: { reading: false, snapshot } },
    agentFocus: { ...state.agentFocus, execution: { sessionId: null, history: [{ sessionId: 'visit', focusedAt: at, identity: {
      kind: 'agent', name: 'Original investigation', hostId: 'worker', workspacePath: cwd, providerId: 'codex',
      source: { runtimeId: 'worker-runtime', agentSessionId: 'pinned-foreign' } } }] } },
    meshDeviceLinks: { saved: [connectionOfferUrl('http://localhost:4123/', offer)], draft: '',
      bindings: { [meshDeviceMapId(offer)]: { runtimeId: 'worker-runtime', alias: 'remote-worker' } } },
    pinnedItems: { 'focus:agents:project': ['pinned-only:' + JSON.stringify(['runtime', 'worker-runtime', 'pinned-foreign'])] } })
  state.observeSpaceMountSessions(target, { observation: { type: 'member', reference, source, revision: 1,
    member: { hostId: 'worker', runtimeId: 'worker-runtime', agentSessionId: 'pinned-foreign' },
    state: { status: 'observed', authority: { runtimeId: 'worker-runtime', ownerInstanceId: 'worker-owner' }, session: {
      sessionProjection: 'summary', kind: 'agent', agentSessionId: 'pinned-foreign', workspacePath: cwd, hostId: 'worker',
      providerId: 'codex', executorId: 'codex', run: { runId: 'run-2' }, retiredRuns: [], createdAt: at - 1, updatedAt: at + 1,
      semanticStatus: { state: 'working', source: 'native-hook', observedAt: at + 1, stateEnteredAt: at } } } } })
  return at
}
