import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import type { WorkspaceRecord } from '../../../shared/contracts'
import { defaultTopicProject } from '../lib/topic-creation-authorization'
import { useAppStore } from '../store'

export function newTopicTitle(project: string): string {
  return `Create a Topic for ${project} in a separate AgentMux folder`
}

/** Only the interactive, untitled New Topic command shares an in-flight receipt.
 * Motes, prepared resources and launch requests have their own identities. */
export function useProjectTopicCreation(workspace: WorkspaceRecord | undefined, spaceId?: string) {
  const categories = useAppStore(state => state.topicCategories)
  const defaultId = defaultTopicProject(categories)?.spaceId
  // The implicit destination has a stable key even before its first description arrives.
  const key = workspace && JSON.stringify([workspace.id, workspace.hostId, workspace.path, spaceId === defaultId ? null : spaceId])
  const creating = useAppStore(state => key !== undefined && state.pendingTopicCreations.has(key))

  async function request(topicId?: string) {
    if (!workspace || !key) throw new Error('Topics workspace is unavailable')
    // A virtual Launcher registers the resource without opening a terminal.
    // It must never share a receipt with Space's open-and-create action.
    const requestKey = topicId ? JSON.stringify([key, spaceId, topicId]) : key
    const requests = useAppStore.getState().pendingTopicCreations
    const existing = requests.get(requestKey)
    if (existing) return existing

    // Publish before the owner can mint an ID, even for two actions in the same render.
    const request = Promise.resolve().then(() => {
      const state = useAppStore.getState()
      const current = state.config?.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID)
      if (!current || current.closeout || current.id !== workspace.id || current.hostId !== workspace.hostId || current.path !== workspace.path) {
        throw new Error('The Topics workspace changed. Reopen the original project before creating a Topic.')
      }
      if (topicId) {
        if (!spaceId) throw new Error('Choose a project before creating a Topic.')
        return state.createScratchTopic(undefined, undefined, { spaceId }, { resourceOnly: { topicId, spaceId } })
      }
      return spaceId === undefined
        ? state.createScratchTopic()
        : state.createScratchTopic(undefined, undefined, { spaceId })
    })
    useAppStore.setState({ pendingTopicCreations: new Map(requests).set(requestKey, request) })
    try {
      return await request
    } finally {
      useAppStore.setState(state => {
        if (state.pendingTopicCreations.get(requestKey) !== request) return state
        const remaining = new Map(state.pendingTopicCreations)
        remaining.delete(requestKey)
        return { pendingTopicCreations: remaining }
      })
    }
  }

  return { creating, createTopic: () => request(), prepareTopic: (topicId: string) => request(topicId), creationKey: key }
}
