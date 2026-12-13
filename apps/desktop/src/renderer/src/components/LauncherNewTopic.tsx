import { Button } from '@agentmux/client-ui/components/Button'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { mintObjectId } from '@agentmux/core/object-id'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { useRef, useState } from 'react'
import { newTopicTitle, useProjectTopicCreation } from '../hooks/useProjectTopicCreation'
import { useTopicDirectorySnapshot } from '../hooks/useScratchTopics'
import { checkpointLauncherState, useLauncherInputReady, useLauncherState } from '../lib/launcher-state'
import { desktopProjectCatalog } from '../lib/project-topic-navigation'
import { topicCreationIssue } from '../lib/topic-creation-authorization'
import { useAppStore } from '../store'

const AddTopic = semanticIconComponent('action.create-topic')

/** Keep the same resource ID through a missing reply, even across launchers.
 * Only a confirmed choice may change the visible destination. */
export function LauncherNewTopic({ spaceId, draftId, current, onCreated, onIssue }: {
  spaceId: string; draftId: string; current(): boolean; onCreated(topicId: string): void; onIssue(message: string): void
}) {
  const config = useAppStore(state => state.config)
  const workspace = config?.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID && !item.closeout)
  const project = useAppStore(state => desktopProjectCatalog(state).overviewById.get(spaceId))
  const { complete, discoveryError } = useTopicDirectorySnapshot(workspace)
  const { prepareTopic } = useProjectTopicCreation(workspace, spaceId)
  const ready = useLauncherInputReady()
  const previous = useLauncherState(state => state.drafts[draftId]?.topicRequest)
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  if (!project || !workspace || project.hostId !== workspace.hostId) return null
  const issue = topicCreationIssue(project, workspace, config, true, discoveryError) ??
    (!complete ? 'Waiting for Topics' : !ready ? 'Waiting for saved drafts' : null)

  async function create() {
    if (inFlight.current || issue || !workspace || !current()) return
    inFlight.current = true
    setBusy(true)
    try {
      const launcher = useLauncherState.getState()
      const topicId = launcher.drafts[draftId]?.topicRequest ?? mintObjectId()
      launcher.setTopicRequest(draftId, topicId)
      await checkpointLauncherState()
      if (!current()) return
      const state = useAppStore.getState()
      const target = desktopProjectCatalog(state).overviewById.get(spaceId)
      const changed = topicCreationIssue(target, workspace, state.config, true, state.scratchTopicSnapshots[workspace.id]?.discoveryError)
      if (changed) throw new Error(changed)
      const topic = await prepareTopic(topicId)
      if (topic.id !== topicId) throw new Error('The returned Topic does not match this request.')
      // Confirmation belongs to the request. Navigation belongs to the open Launcher.
      if (useLauncherState.getState().drafts[draftId]?.topicRequest === topicId) launcher.setTopicRequest(draftId, undefined)
      if (current()) onCreated(topic.id)
    } catch (error) {
      if (current()) onIssue(error instanceof Error ? error.message : 'The new Topic is unconfirmed. Retry with the same request.')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  const label = previous && !busy ? 'Retry new Topic' : 'New Topic'
  return <Button type="button" className="focus-launch-new-topic" aria-label={label}
    title={issue ?? newTopicTitle(project.title)} disabled={busy || !!issue} aria-busy={busy || undefined}
    onClick={() => void create()}>
    <AddTopic size={14} /><span>{busy ? 'Creating…' : label}</span>
  </Button>
}
