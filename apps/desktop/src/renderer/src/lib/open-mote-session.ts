import { useAppStore } from '../store'
import { focusLaneForSession } from './agent-focus'
import { workbenchSelectionCatalog } from './desktop-focus-navigation'
import { readPmoTeamsTopicFloatingState, requestPmoTeamsTopicFloatingOpen } from './pmo-teams-topic-floating'
import { scratchTopicsForConfig, scratchTopicsForWorkspace } from './scratch-topic-snapshots'
import { sessionPresentationById } from './session-presentation'
import { sameWorkbenchProjectionSelection, type WorkbenchProjectionSelection } from './workbench-projection'
import { workspaceTopicForSession } from './workbench-tabs'

/** Resolve the live placement at activation. A pending request cannot borrow a different Host or Tab. */
export function openMoteSession(id: string, { exactReference, request, onReturnFocus }: {
  exactReference?: WorkbenchProjectionSelection
  request?: { hostId: string; topicId: string }
  onReturnFocus?: () => void
}) {
  const state = useAppStore.getState()
  const session = sessionPresentationById(state.sessions).get(id)
  const { workspace, topicId } = session ? workspaceTopicForSession(state.config, session,
    scratchTopicsForConfig(state.config, state.scratchTopicSnapshots)) : {}
  if (!topicId || focusLaneForSession(topicId, scratchTopicsForWorkspace(state.scratchTopicSnapshots, workspace)) !== 'pmo' ||
    request && (request.hostId !== session?.hostId || request.topicId !== topicId)) {
    state.reportError(new Error('This context is no longer confirmed as Mote. The original work and locations remain available.'))
    return
  }
  const locations = [...new Map(workbenchSelectionCatalog(state).locations.filter(location => {
    const tab = state.tabs[location.tabId], surface = tab?.regions[location.regionId]
    return tab?.topicId === topicId && surface?.kind === 'agent' && surface.sessionId === id
  }).map(location => [JSON.stringify([location.displayWorkspaceId, location.groupId, location.tabId, location.regionId]), location])).values()]
  const held = readPmoTeamsTopicFloatingState()?.reference
  if (exactReference && !locations.some(location => sameWorkbenchProjectionSelection(location, exactReference))) {
    state.reportError(new Error('The selected original Mote location is no longer confirmed. The original work is kept.'), { kind: 'indeterminate' })
    return
  }
  const reference = exactReference ?? (held && locations.some(location => sameWorkbenchProjectionSelection(location, held))
    ? held : locations.length === 1 ? locations[0] : undefined)
  if (!reference) {
    if (!request) return { id, references: locations }
    state.reportError(new Error('The original Mote location is unconfirmed. Open Mote or choose a location in Focus search.'), { kind: 'indeterminate' })
    return
  }
  state.focusPmoSession(id)
  requestPmoTeamsTopicFloatingOpen({ targetTopicId: topicId, targetTabId: reference.tabId, reference, ...(onReturnFocus ? { onReturnFocus } : {}) })
}
