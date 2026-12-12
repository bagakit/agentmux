import { mintObjectId } from '@agentmux/core/object-id'
import { directoryIdentity, homeZoneId } from '@agentmux/core/space-identity'
import { SCRATCH_TOPIC_TITLE_MAX_LENGTH, SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import type { WorkspaceRecord } from '../../../shared/contracts'
import { originalTopicAddress, topicSpatialAddress } from '../../../shared/space-addresses'
import { checkpointSpatialWorkbench, useAppStore } from '../store'
import { defaultTopicProject } from './topic-creation-authorization'
import { inheritedTopicIdForNewTab } from './workbench-tabs'
import { workbenchDisplayReferenceMatches } from './workbench-resource-display'
import { workbenchViewCloseAllowsView } from './workbench-view-close'

function rootZone(workspace: WorkspaceRecord) {
  return homeZoneId(directoryIdentity(workspace.hostId, workspace.path))
}

/** A global command starts outside the current Tab, even when a Topic is selected. */
export function openInboxLauncher() {
  const state = useAppStore.getState()
  const workspace = state.config?.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID && item.hostId === 'local')
  if (!workspace) throw new Error('The original local Topics workspace is unavailable.')
  const { activeGroupId } = state.prepareWorkbenchLayout(workspace.id)
  state.openLauncher({ workspaceId: workspace.id, zoneId: rootZone(workspace), tabGroupId: activeGroupId, reveal: true })
}

/** Only the ordinary Agent action can claim an unscoped, independent local Launcher. */
export function isInboxLauncher(state: Pick<ReturnType<typeof useAppStore.getState>, 'layouts' | 'tabs'>,
  workspace: WorkspaceRecord | undefined, groupId: string, tabId?: string, regionId?: string, zoneId?: string) {
  if (workspace?.id !== SCRATCH_WORKSPACE_ID || workspace.hostId !== 'local') return false
  if (!tabId) return !regionId && (zoneId ? zoneId === rootZone(workspace)
    : !inheritedTopicIdForNewTab(workspace.id, state.layouts[workspace.id], state.tabs, groupId))
  const tab = state.tabs[tabId]
  if (!tab) return false
  const surface = regionId ? tab.regions[regionId] : undefined
  return tab.workspaceId === workspace.id && !tab.topicId && !tab.topicPreparation && !tab.source &&
    (!tab.space || tab.space.zoneId === rootZone(workspace)) && Object.keys(tab.regions).length === 1 &&
    surface?.kind === 'launcher' && surface.workspaceId === workspace.id && !surface.agentWorkspaceId &&
    !surface.allowedExecutorIds && !surface.sourceUnavailable
}

const pending = new Set<string>()

/** Keep the creation ID with the original Launcher across lost replies and restart.
 * An existing workface cannot be rebound by a late Topic receipt. */
export async function prepareInboxAgent(workspace: WorkspaceRecord, groupId: string,
  { tabId, regionId }: { tabId: string; regionId: string }, name: string) {
  if (pending.has(regionId)) throw new Error('This Agent is already preparing its Topic.')
  const original = () => {
    const state = useAppStore.getState()
    const tab = state.tabs[tabId], surface = tab?.regions[regionId]
    const current = state.config?.workspaces.find(item => item.id === workspace.id)
    if (!tab || surface?.kind !== 'launcher' || !isInboxLauncher(state, workspace, groupId, tabId, regionId) ||
        current?.hostId !== workspace.hostId || current.path !== workspace.path || current.closeout ||
        !workbenchDisplayReferenceMatches(state.layouts[workspace.id], { groupId, tabId }) ||
        !workbenchViewCloseAllowsView(state.closingWorkbenchViews, tabId))
      throw new Error('The original Launcher changed. Your request was not sent. Check its original workface.')
    return { state, tab, surface }
  }
  pending.add(regionId)
  try {
    const { surface, tab } = original()
    const topicId = surface.inboxTopicId ?? mintObjectId()
    if (!surface.inboxTopicId) useAppStore.setState(state => ({
      tabs: { ...state.tabs, [tabId]: { ...tab, regions: { ...tab.regions, [regionId]: { ...surface, inboxTopicId: topicId } } } }
    }))
    await checkpointSpatialWorkbench()
    const intent = original()
    if (intent.surface.inboxTopicId !== topicId) throw new Error('The original Topic request changed. Your draft is kept.')
    const title = name && name.length <= SCRATCH_TOPIC_TITLE_MAX_LENGTH ? name : 'New Topic'
    const topic = await intent.state.createScratchTopic(undefined, undefined, { title }, { resourceOnly: { topicId, inbox: true } })
    const live = original()
    const { state } = live
    const inbox = defaultTopicProject(state.topicCategories)
    const space = originalTopicAddress(workspace, topic, state.spaceZoneBindings)
    const address = topicSpatialAddress(state.config, topic, state.spaceZoneBindings, state.topicCategories)
    if (live.surface.inboxTopicId !== topicId || topic.id !== topicId || topic.kind !== 'topic' || !space || !address ||
        !inbox || address.spaceId !== inbox.spaceId || state.spaceZoneBindings[space.zoneId]?.ownerSpaceId !== inbox.spaceId)
      throw new Error('The original Topic and its project could not be confirmed. Retry Launch here with the same draft.')
    const selection = state.workbenchSpaceSelection
    useAppStore.setState({
      tabs: { ...state.tabs, [tabId]: { ...live.tab, topicId, space } },
      ...(selection?.tabId === tabId && selection.regionId === regionId
        ? { workbenchSpaceSelection: { ...selection, ...address, topicId } } : {})
    })
    await checkpointSpatialWorkbench()
    const saved = useAppStore.getState().tabs[tabId]
    if (saved?.topicId !== topicId || saved.space?.zoneId !== space.zoneId || saved.regions[regionId]?.kind !== 'launcher')
      throw new Error('The original Agent Launcher changed. Check the Topic before launching again.')
  } finally { pending.delete(regionId) }
}
