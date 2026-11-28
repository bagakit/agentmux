import { readFile } from 'node:fs/promises'
import { AgentMuxSpatialStateStore } from '../../../../packages/core/src/spatial-state'
import { SpaceAuthorityOwner } from '../../../../packages/core/src/space-authority-owner'
import { resolveSpaceMemberIdentity } from '../../../../packages/core/src/space-member-owner'
import { mainRegionReference, restoreWorkbenchSpaceSelection } from '../../src/renderer/src/lib/desktop-focus-navigation'
import { originalSourceEntryForSelection, originalSourceMember, originalSpaceWorkspace } from '../../src/renderer/src/lib/original-space-navigation'
import { restorePersistedWorkbench } from '../../src/renderer/src/lib/workbench-persistence'

/** A second process has no warm Session, Focus, source reader or graph cache. */
async function reopen() {
  const input = JSON.parse(await readFile(process.argv[2]!, 'utf8'))
  const { config, workbenchSpaceSelection, mountedSpaceInputs, restoredWorkbench, spatialPath, runtimeId } = input
  const choice = restoreWorkbenchSpaceSelection(workbenchSpaceSelection, mountedSpaceInputs)
  const entry = originalSourceEntryForSelection({ workbenchSpaceSelection: choice, mountedSpaceInputs })
  if (!entry || !choice) throw Error('Lost the selected source')
  const restored = restorePersistedWorkbench({ config, persisted: restoredWorkbench, sessions: [], createTabGroupId: () => 'unexpected' })
  const store = new AgentMuxSpatialStateStore(spatialPath)
  const owner = new SpaceAuthorityOwner(store, async () => ({ runtimeId, ownerInstanceId: String(process.pid) }))
  const snapshot = await owner.snapshot(entry.target.reference)
  const state = { ...restored, config, mountedSpaceInputs, workbenchSpaceSelection: choice,
    mountedSpaceObservations: { [entry.key]: { snapshot, reading: false } } }
  const { tabId, regionId } = mainRegionReference(choice)!
  const surface = restored.tabs[tabId]?.regions[regionId]
  if (surface?.kind !== 'agent') throw Error('Lost the original Agent Region')
  const occurrence = originalSourceMember(state, { tabId, regionId, sessionId: surface.sessionId })
  if (occurrence?.kind !== 'foreign') throw Error('Lost the original Agent')
  const identity = await resolveSpaceMemberIdentity(store, occurrence.member.target)
  return { pid: process.pid, choice, layout: restored.layouts[choice.workspaceId], identity,
    workspace: originalSpaceWorkspace(state, choice.workspaceId)?.id, drafts: entry.input?.drafts }
}
void reopen().then(value => console.log(JSON.stringify(value)))
