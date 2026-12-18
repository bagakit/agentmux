import { useCallback, useEffect, useState } from 'react'
import type { WorkspaceRecord } from '../../../shared/contracts'
import type { GitDirectoryObservation, GitWorktreesObservation, GitWorktreesResult } from '../../../shared/git-contracts'
import { api } from '../lib/api'

type Snapshot = Exclude<GitWorktreesResult, { kind: 'unavailable' }>
type Observation = { key: string; snapshot: Snapshot | null; directories: GitWorktreesObservation | null; directoryStale: boolean; loading: boolean; stale: boolean; issue: string | null }

const EMPTY_DIRECTORIES: GitDirectoryObservation[] = []
type Reader = { observation: Observation; consumers: Set<(value: Observation) => void> }
const readers = new Map<string, Reader>()

function publish(reader: Reader, value: Observation) {
  reader.observation = value
  for (const consume of reader.consumers) consume(value)
}

/** One current Space read, shared by all its Zone rows. Navigation never depends on this observation. */
export function useZoneWorktrees(spaceId: string, workspace: WorkspaceRecord | null, visible: boolean, consumer: 'panel' | 'pins' = 'panel') {
  const id = workspace?.id, hostId = workspace?.hostId, path = workspace?.path
  const key = JSON.stringify([spaceId, id, hostId, path])
  const [state, setState] = useState<Observation | null>(null)
  const refresh = useCallback(async () => {
    const reader = readers.get(key)
    if (!id || !hostId || !path || !reader || !reader.consumers.has(setState)) return
    const request = { ...reader.observation, directoryStale: true, loading: true, stale: true, issue: null }
    publish(reader, request)
    try {
      const result = await api.git.worktrees({ workspaceId: id, expectedResource: { hostId, workspacePath: path } })
      if (reader.observation !== request || !reader.consumers.size) return
      if (result.hostId !== hostId || result.workspacePath !== path) throw new Error('Git observation belongs to another Host or directory. Refresh the original resource.')
      if (result.kind === 'unavailable') {
        publish(reader, { ...request, directories: result, directoryStale: false, loading: false, issue: result.reason })
      } else publish(reader, { key, snapshot: result, directories: result, directoryStale: false, loading: false, stale: false, issue: null })
    } catch (error) {
      if (reader.observation !== request || !reader.consumers.size) return
      publish(reader, { ...request, loading: false, issue: error instanceof Error ? error.message : String(error) })
    }
  }, [key, id, hostId, path])
  useEffect(() => {
    if (!visible || !id) {
      setState(previous => previous?.key === key ? { ...previous, loading: false, stale: true, directoryStale: true } : null)
      return
    }
    const existing = readers.get(key)
    const reader: Reader = existing ?? { consumers: new Set(), observation: state?.key === key ? state :
      { key, snapshot: null, directories: null, directoryStale: true, loading: false, stale: true, issue: null } }
    readers.set(key, reader)
    reader.consumers.add(setState)
    if (!existing || consumer === 'panel' && !reader.observation.loading) void refresh()
    else setState(reader.observation)
    return () => {
      reader.consumers.delete(setState)
      if (!reader.consumers.size) readers.delete(key)
    }
  }, [key, id, visible, refresh, consumer])
  const observed = state?.key === key ? state : null
  return { snapshot: observed?.snapshot ?? null, directoryObservation: observed?.directories ?? null, directoryStale: observed?.directoryStale ?? true,
    directories: observed?.directories?.directories ?? EMPTY_DIRECTORIES, loading: observed?.loading ?? false,
    stale: observed?.stale ?? true, issue: workspace ? observed?.issue ?? null : 'The Folder repository for this Space is unconfirmed. Restore its original Folder record to refresh worktree inventory. Existing directory and branch actions remain available.', refresh }
}
