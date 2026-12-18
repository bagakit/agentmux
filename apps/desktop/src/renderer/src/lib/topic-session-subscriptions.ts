import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { ScratchTopicSnapshot, SessionSnapshot, WorkspaceRecord } from '../../../shared/contracts'
import { indexScratchTopicPaths, scratchTopicDirectoryName, scratchTopicStorageRoots } from '@agentmux/host/mote-model'
import { useAppStore } from '../store'
import { agentSessionPresentationIndex, sessionPresentationById, sessionPresentationReplacementPosition, sessionPresentationsAtPath } from './session-presentation'
import { useRetainedSessionPresentation } from './workbench-session-subscriptions'

const NO_REGION_SESSION_IDS: readonly string[] = []

/** Resolve original directory aliases once per filesystem snapshot, including ambiguity checks. */
export function topicSessionPaths(workspace: Pick<WorkspaceRecord, 'path'>, topics: readonly ScratchTopicSnapshot[]): ReadonlyMap<string, readonly string[]> {
  const candidates = new Set<string>()
  for (const topic of topics) {
    for (const path of topic.confirmedDirectoryPaths ?? []) candidates.add(path)
    if (topic.identityDirectoryPath) candidates.add(topic.identityDirectoryPath)
    if (topic.physicalDirectoryPath) candidates.add(topic.physicalDirectoryPath)
    if (topic.confirmedDirectoryPaths === undefined && !topic.readError) {
      const name = scratchTopicDirectoryName(topic.id)
      for (const root of Object.values(scratchTopicStorageRoots(workspace.path))) {
        candidates.add(`${root}/${name}`); candidates.add(`${root}\\${name}`)
      }
    }
  }
  const resolved = new Map<string, string[]>()
  const resolve = indexScratchTopicPaths(topics)
  for (const path of candidates) {
    const id = resolve(workspace.path, path)
    if (!id) continue
    const paths = resolved.get(id) ?? []
    paths.push(path); resolved.set(id, paths)
  }
  return resolved
}

function createTopicSessionSelector(hostId: string, paths: readonly string[], regionSessionIds: readonly string[]) {
  let previous: readonly SessionSnapshot[] | undefined
  let selected: SessionSnapshot[] = []
  const directories = new Set(paths)
  const references = new Set(regionSessionIds)
  const relevant = (session: SessionSnapshot) => session.hostId === hostId && directories.has(session.workspacePath) ||
    references.has(session.id) || session.kind === 'agent' && references.has(session.control.agentSessionId)
  return ({ sessions }: { sessions: readonly SessionSnapshot[] }) => {
    if (sessions === previous || !paths.length && !regionSessionIds.length) return selected
    // A move can leave one directory and enter another. Only an exact single
    // replacement outside both the paths and the open Regions can be ignored.
    const before = previous
    const slot = before && sessionPresentationReplacementPosition(before, sessions)
    previous = sessions
    if (before && slot !== undefined && !relevant(before[slot]!) && !relevant(sessions[slot]!)) return selected
    const key = (session: { hostId: string; id: string }) => JSON.stringify([session.hostId, session.id])
    const own = new Map(paths.flatMap(path => sessionPresentationsAtPath(sessions, hostId, path)
      .map(session => [key(session), session] as const)))
    const agents = agentSessionPresentationIndex(sessions)
    for (const id of regionSessionIds) {
      const candidates = agents.get(id)
      if (candidates?.length) {
        for (const session of candidates) own.set(key(session), session)
        continue
      }
      const session = sessionPresentationById(sessions).get(id)
      if (session) own.set(key(session), session)
    }
    selected = [...own.values()]
    return selected
  }
}

/** A displayed Topic consumes its original directory Sessions and its actual open Regions only. */
export function useTopicSessions(hostId: string, paths: readonly string[], regionSessionIds: readonly string[] = NO_REGION_SESSION_IDS, active = true) {
  const scope = useMemo(() => JSON.stringify([hostId, [...new Set(paths)].sort(), [...new Set(regionSessionIds)].sort()]), [hostId, paths, regionSessionIds])
  const select = useMemo(() => active ? createTopicSessionSelector(hostId, paths, regionSessionIds) : () => null,
    [active, hostId, paths, regionSessionIds])
  const current = useAppStore(useShallow(select))
  return useRetainedSessionPresentation(scope, current)
}

export function useTopicSessionPaths(workspace: Pick<WorkspaceRecord, 'path'>, topics: readonly ScratchTopicSnapshot[]) {
  return useMemo(() => topicSessionPaths(workspace, topics), [workspace.path, topics])
}
