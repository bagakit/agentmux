import { useEffect, useState } from 'react'
import { useAppStore } from '../store'
import { searchTaskText, taskQueueRow, type SearchTask, type TaskResults } from './survey-task-search'

type Completed = { tasks: readonly SearchTask[]; phrase: string; results: TaskResults }

// The candidates are scoped and ordered by the list. Only a nonempty, explicit
// full-text query owns an archive reader. Never install a reader per task.
export function useSurveyTaskSearch(tasks: readonly SearchTask[], phrase: string) {
  const [completed, setCompleted] = useState<Completed>()
  const [attempt, repeat] = useState(0)
  const enabled = !!phrase && !!tasks.length
  const results = completed?.tasks === tasks && completed.phrase === phrase ? completed.results : undefined
  function retry() {
    setCompleted(undefined)
    repeat(n => n + 1)
  }
  useEffect(() => {
    setCompleted(undefined)
    if (!enabled) return
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(() => {
      void searchTaskText(tasks, phrase, signal).then(results => {
        if (!signal.aborted) setCompleted({ tasks, phrase, results })
      }, error => { if (!signal.aborted) throw error })
    }, 250)
    // A queued edit can retain its operation ID. Invalidate only if one of the
    // exact rows used for this search changes; unrelated agent output is free.
    const unsubscribe = useAppStore.subscribe((next, previous) => {
      if (next.agentSteerQueues === previous.agentSteerQueues || signal.aborted) return
      if (tasks.some(task => taskQueueRow(task, next) !== taskQueueRow(task, previous))) {
        controller.abort()
        retry()
      }
    })
    return () => { clearTimeout(timer); controller.abort(); unsubscribe() }
  }, [enabled, tasks, phrase, attempt])
  return { results, searching: enabled && !results, retry }
}
