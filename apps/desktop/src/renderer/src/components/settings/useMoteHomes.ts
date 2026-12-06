import { useMemo } from 'react'
import { SCRATCH_WORKSPACE_ID, scratchTopicLogicalPath } from '@agentmux/host/mote-model'
import { useScratchTopics } from '../../hooks/useScratchTopics'
import { scratchMoteTopics } from '../../lib/scratch-topic-snapshots'
import { useAppStore } from '../../store'

/** Read the original Mote homes independently of bot bindings or account credentials. */
export function useMoteHomes(active: boolean) {
  const workspace = useAppStore(state => state.config?.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID))
  const bindings = useAppStore(state => state.spaceZoneBindings)
  const refresh = useAppStore(state => state.refreshScratchTopics)
  const directory = useScratchTopics(workspace?.id ?? null, active)
  const scopes = useMemo(() => workspace && directory.topics ? scratchMoteTopics(directory.topics).flatMap(topic => {
    const rootPath = scratchTopicLogicalPath(workspace, topic)
    return rootPath === null ? [] : [{ topic, workspace, rootPath }]
  }) : [], [workspace, directory.topics])
  return { scopes, directory, bindings, retry: workspace ? () => void refresh(workspace.id, true) : undefined }
}
