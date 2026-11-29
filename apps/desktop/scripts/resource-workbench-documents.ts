import { join } from 'node:path'
import { mintObjectId } from '@agentmux/core/object-id'
import { WorkbenchUserStateStore } from '../src/main/workbench-user-state.js'
import { WorkbenchWindowStore } from '../src/main/workbench-window-store.js'

/** Write the original Desktop documents once, before the first GUI starts. */
export async function initializeResourceWorkbench(userData: string, activeWorkspaceId?: string,
  agent?: { sessionId: string; workspaceId: string; workspacePath: string; draft: string
    selection: { spaceId: string; zoneId: string; tabId: string; groupId: string; regionId: string } }) {
  const user = new WorkbenchUserStateStore(join(userData, 'workbench-user-state.json'))
  const windows = new WorkbenchWindowStore(join(userData, 'workbench-windows.json'))
  const state = agent ? {
    activeWorkspaceId: agent.workspaceId, mainSurface: 'agents', viewModes: { [agent.sessionId]: 'terminal' },
    workbenchSpaceSelection: { ...agent.selection, workspaceId: agent.workspaceId, topicId: null },
    agentFocus: { execution: { sessionId: agent.sessionId, history: [{ sessionId: agent.sessionId, focusedAt: Date.now(),
      identity: { kind: 'agent', providerId: 'codex', name: 'Private Resource Agent', hostId: 'local',
        workspacePath: agent.workspacePath, project: { id: agent.workspaceId, name: 'Resource Probe A' } } }] }, pmo: { sessionId: null } },
    agentComposerDrafts: { [agent.sessionId]: agent.draft }
  } : activeWorkspaceId === undefined ? {} : { activeWorkspaceId, mainSurface: 'workbench' }
  await Promise.all([
    user.write(JSON.stringify({ version: 1, state })),
    windows.save({ mainWindowId: mintObjectId(), windows: [] })
  ])
  if (agent) {
    const saved = JSON.parse((await user.read()) ?? 'null')?.state
    if (saved?.agentComposerDrafts?.[agent.sessionId] !== agent.draft || saved.mainSurface !== 'agents' ||
        saved.viewModes?.[agent.sessionId] !== 'terminal' || saved.agentFocus?.execution?.sessionId !== agent.sessionId ||
        saved.workbenchSpaceSelection?.regionId !== agent.selection.regionId) throw new Error('Original Agent workbench was not persisted.')
    return user.observe()
  }
}
