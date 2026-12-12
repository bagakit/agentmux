import { useEffect } from 'react'
import type { WorkspaceRecord } from '../../../shared/contracts'
import { scratchTopicsScope } from '../lib/scratch-topic-snapshots'
import { useAppStore } from '../store'

// The same observation drives passive project rows and active directory readers.
// A partial listing can keep members without authorizing a count or a first creation.
export function useTopicDirectorySnapshot(workspace: WorkspaceRecord | null | undefined, active = true) {
  const snapshot = useAppStore(state => workspace ? state.scratchTopicSnapshots[workspace.id] : undefined)
  const current = workspace && snapshot?.scope === scratchTopicsScope(workspace) ? snapshot : undefined
  const topics = current?.topics ?? null
  const discoveryError = current?.discoveryError ?? null
  const reading = active && Boolean(current?.reading)
  const status = discoveryError ? 'incomplete' : topics !== null ? 'ready' : reading ? 'loading' : 'unknown'
  return { topics, error: current?.error ?? null, discoveryError, reading, status, complete: status === 'ready' } as const
}

export function useScratchTopics(workspaceId: string | null, active = true) {
  const workspace = useAppStore(state => state.config?.workspaces.find(workspace => workspace.id === workspaceId))
  const revision = useAppStore(state => active && workspaceId ? state.workspaceFileRevisions[workspaceId] ?? 0 : null)
  const refresh = useAppStore(state => state.refreshScratchTopics)
  const scope = workspace ? scratchTopicsScope(workspace) : null
  useEffect(() => {
    if (active && workspaceId && scope) void refresh(workspaceId)
  }, [active, workspaceId, scope, revision, refresh])
  return useTopicDirectorySnapshot(workspace, active)
}
