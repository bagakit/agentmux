import { useEffect } from 'react'
import type { ScratchTopicSnapshot } from '../../../shared/contracts'
import { scratchTopicsScope } from '../lib/scratch-topic-snapshots'
import { useAppStore } from '../store'

/**
 * Every consumer reads the same raw filesystem snapshot and revision-owned request.
 */
export function useScratchTopics(workspaceId: string | null, active = true): {
  topics: readonly ScratchTopicSnapshot[] | null
  error: string | null
  discoveryError: string | null
  reading: boolean
} {
  const workspace = useAppStore(state => state.config?.workspaces.find(workspace => workspace.id === workspaceId))
  const revision = useAppStore(state => active && workspaceId ? state.workspaceFileRevisions[workspaceId] ?? 0 : null)
  const snapshot = useAppStore(state => workspaceId ? state.scratchTopicSnapshots[workspaceId] : undefined)
  const refresh = useAppStore(state => state.refreshScratchTopics)
  const scope = workspace ? scratchTopicsScope(workspace) : null
  useEffect(() => {
    if (active && workspaceId && scope) void refresh(workspaceId)
  }, [active, workspaceId, scope, revision, refresh])
  return snapshot?.scope === scope
    ? { topics: snapshot.topics, error: snapshot.error, discoveryError: snapshot.discoveryError ?? null, reading: active && snapshot.reading }
    : { topics: null, error: null, discoveryError: null, reading: false }
}
