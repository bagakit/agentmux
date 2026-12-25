import { useEffect, useRef, useState } from 'react'
import { useAppStore } from '../store'
import { deriveRuntimeRoutes } from './derive-source-identity'
import { originalSurveyAgent } from './survey-derive-delivery'
import { searchTaskText, taskQueueRow, type SearchTask, type TaskResults } from './survey-task-search'

type Snapshot = { tasks: readonly SearchTask[]; phrase: string; results: TaskResults; done: boolean }

// Only watch original owners. Queue edits can retain the operation ID, and a
// Session can disappear while a reply is in flight or already on screen.
function watchOriginals(tasks: readonly SearchTask[], invalidate: () => void) {
  const state = useAppStore.getState()
  let routes = deriveRuntimeRoutes(state)
  const watched = tasks.map(task => {
    const target = (task.record ?? task.submission)!.target
    return { task, target, owner: target.presentationSessionId, row: taskQueueRow(task, state),
      readable: !!originalSurveyAgent(state, target) }
  })
  const owners = new Map<string, typeof watched>()
  for (const row of watched) {
    const owner = owners.get(row.owner)
    if (owner) owner.push(row)
    else owners.set(row.owner, [row])
  }
  return useAppStore.subscribe((next, previous) => {
    const current = deriveRuntimeRoutes(next)
    const changed = next.sessions !== previous.sessions || current !== routes
    routes = current
    if (!changed && next.agentSteerQueues === previous.agentSteerQueues) return
    for (const [owner, checks] of owners) {
      const edited = next.agentSteerQueues[owner] !== previous.agentSteerQueues[owner]
      if ((edited && checks.some(({ task, row }) => row !== taskQueueRow(task, next))) ||
          (changed && checks.some(({ target, readable }) => readable !== !!originalSurveyAgent(next, target)))) {
        invalidate()
        return
      }
    }
  })
}

// A nonempty full-text query owns one cancellable read, never a reader per row.
export function useSurveyTaskSearch(tasks: readonly SearchTask[], phrase: string) {
  const [snapshot, publish] = useState<Snapshot>()
  const [attempt, repeat] = useState(0)
  const stop = useRef<() => void>(undefined)
  const enabled = !!phrase && !!tasks.length
  const active = snapshot?.tasks === tasks && snapshot.phrase === phrase ? snapshot : undefined
  function retry() {
    publish(undefined)
    repeat(n => n + 1)
  }
  useEffect(() => {
    publish(undefined)
    if (!enabled) return
    const controller = new AbortController()
    const { signal } = controller
    let latest: TaskResults = { checked: 0, hits: new Map(), missingInputs: 0, missingReplies: 0 }
    let frame: number | undefined
    function show(done: boolean) {
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = undefined
      publish({ tasks, phrase, done, results: { ...latest, hits: new Map(latest.hits) } })
    }
    function cancel() {
      clearTimeout(timer)
      if (frame !== undefined) cancelAnimationFrame(frame)
      controller.abort()
    }
    const timer = setTimeout(() => {
      function finish() { if (!signal.aborted) show(true) }
      void searchTaskText(tasks, phrase, signal, results => {
        latest = results
        frame ??= requestAnimationFrame(() => show(false))
      }).then(finish, finish)
    }, 250)
    stop.current = () => { cancel(); show(true) }
    const unsubscribe = watchOriginals(tasks, () => { cancel(); retry() })
    return () => { stop.current = undefined; unsubscribe(); cancel() }
  }, [enabled, tasks, phrase, attempt])
  return { results: active?.results, searching: enabled && !active?.done, retry, stop: () => stop.current?.() }
}
