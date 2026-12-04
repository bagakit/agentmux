import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { AppConfig, ScratchTopicSnapshot, WorkspaceBranchesSnapshot } from '../../../shared/contracts'
import { isScratchWorkspaceId } from '../../../shared/contracts'
import { useAppStore } from '../store'
import { useScratchTopics } from '../hooks/useScratchTopics'
import { api } from './api'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { EMPTY_FOCUS_HIERARCHY, focusProjectRoots, retainedWorktreeFacts, type FocusHierarchyFacts } from './focus-project-lanes'
import type { FocusContext } from './focus-context'

type Snapshot = { id: string; topics?: readonly ScratchTopicSnapshot[]; branches?: WorkspaceBranchesSnapshot; error?: string }
/** Query only represented workspaces; unchanged scopes reuse their requests across unrelated updates. */
export function useFocusHierarchy(rows: readonly FocusContext[], sources: { contexts: readonly FocusContext[]; laneRevision: object }, config: AppConfig | null, active = true) {
  const [facts, setFacts] = useState<FocusHierarchyFacts>(EMPTY_FOCUS_HIERARCHY)
  const scopes = useMemo(() => {
    const scopes = new Map<string, NonNullable<AppConfig>['workspaces'][number]>()
    const roots = focusProjectRoots(config)
    for (const row of [...rows, ...sources.contexts]) {
      const workspace = row.workspace
      const repoPath = workspace?.repoPath ?? facts.worktrees.find(item => item.hostId === row.hostId && item.path === row.workspacePath)?.repoPath
      const root = repoPath ? roots.get(JSON.stringify([row.hostId, repoPath])) : workspace
      const scope = root ?? workspace
      if (scope) scopes.set(scope.id, scope)
    }
    return [...scopes.values()]
  }, [rows, sources.laneRevision, config, facts])
  const scratchScope = scopes.find(scope => isScratchWorkspaceId(scope.id))
  const { topics: scratchTopics, error: scratchError } = useScratchTopics(scratchScope?.id ?? null, active)
  const revisions = useAppStore(useShallow(state => active ? scopes.map(workspace => state.workspaceFileRevisions[workspace.id] ?? 0) : []))
  const signature = JSON.stringify(scopes.map((scope, index) => [scope.id, scope.path, scope.branch, revisions[index]]))
  const requests = useRef(new Map<string, Promise<Snapshot>>())
  const failedRequests = useRef(new Set<string>())
  const [retrySequence, retry] = useState(0)
  const [errors, setErrors] = useState<string[]>([])
  const [completedReads, finishRead] = useState(0)
  const refresh = useCallback(() => {
    if (!active) return
    for (const key of failedRequests.current) requests.current.delete(key)
    failedRequests.current.clear()
    if (scratchScope && scratchError) void useAppStore.getState().refreshScratchTopics(scratchScope.id, true)
    retry(value => value + 1)
  }, [active, scratchScope?.id, scratchError])
  useEffect(() => {
    if (!active) return
    let attached = true
    const jobs = scopes.map((scope, index) => {
      if (isScratchWorkspaceId(scope.id)) return Promise.resolve<Snapshot>({ id: scope.id,
        ...(scratchTopics ? { topics: scratchTopics } : {}), ...(scratchError ? { error: `${scope.name}: ${scratchError}` } : {}) })
      const key = JSON.stringify([scope.id, scope.path, scope.branch, revisions[index]])
      let job = requests.current.get(key)
      if (!job) {
        job = api.workspaces.listBranches(scope.id).then(branches => ({ id: scope.id, branches }))
          .catch(cause => {
            if (requests.current.get(key) === job) failedRequests.current.add(key)
            return { id: scope.id, error: `${scope.name}: ${presentError(cause)}` }
          })
        requests.current.set(key, job)
      }
      return job
    })
    void Promise.all(jobs).then(snapshots => {
      if (!attached) return
      finishRead(value => value + 1)
      setErrors(snapshots.flatMap(snapshot => snapshot.error ? [snapshot.error] : []))
      setFacts(previous => {
        const topics = { ...previous.topics }
        let worktrees = previous.worktrees
        for (const snapshot of snapshots) {
          if (snapshot.topics) topics[snapshot.id] = snapshot.topics
          if (snapshot.branches) worktrees = retainedWorktreeFacts(worktrees, snapshot.branches)
        }
        return { topics, worktrees }
      })
      const keys = new Set(scopes.map((scope, index) => JSON.stringify([scope.id, scope.path, scope.branch, revisions[index]])))
      for (const key of requests.current.keys()) if (!keys.has(key)) {
        requests.current.delete(key); failedRequests.current.delete(key)
      }
    })
    return () => { attached = false }
    // Immutable signature includes each owned scope and its revision; byte/state changes don't query again.
  }, [active, signature, scratchTopics, scratchError, retrySequence])
  return { facts, errors, completedReads, refresh }
}
