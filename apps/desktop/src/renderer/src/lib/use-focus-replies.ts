import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore, type AppState } from '../store'
import type { FocusContext } from './focus-context'
import { updateQueryRecipient, type FocusQueryRound, type QueryRecipient } from './focus-query-rounds'
import { type Reading, localQueryState, readQueryReply, updateQuery } from './focus-replies'

const readingKey = (item: QueryRecipient) => item.input?.operationId ?? (item.reply && 'original:' + item.reply.revision)
type LocalState = Map<QueryRecipient, NonNullable<ReturnType<typeof localQueryState>>>

// An unrelated Store notification must not traverse the open round. Only queue-only states affect scheduling.
function queueView(targets: QueryRecipient[]) {
  let last: AppState['agentSteerQueues'] | undefined, view: LocalState
  return ({ agentSteerQueues }: AppState) => {
    if (last === agentSteerQueues) return view
    last = agentSteerQueues
    view = new Map()
    for (const item of targets) {
      const state = localQueryState(item, agentSteerQueues)
      if (state) view.set(item, state)
    }
    return view
  }
}

type Job = { key: string; item: QueryRecipient; pinned: boolean; controller: AbortController; delay: number; timer?: ReturnType<typeof setTimeout> }

/** Only the open round has a reader. New bindings join the same workers without restarting other reads. */
export function useFocusReplies(round: FocusQueryRound, sources: readonly FocusContext[]) {
  const [attempt, refresh] = useState(0)
  const [values, setValues] = useState<ReadonlyMap<string, Reading>>(new Map())
  const current = useRef(sources)
  useLayoutEffect(() => { current.current = sources }, [sources])
  const { id, recipients, summary } = round
  const targets = useMemo(() => summary ? [...recipients, summary.recipient] : recipients, [recipients, summary])
  const local = useAppStore(useShallow(useMemo(() => queueView(targets), [targets])))
  const sync = useRef<(items: QueryRecipient[], local: LocalState, result?: QueryRecipient) => void>(() => {})

  useEffect(() => {
    const jobs = new Map<string, Job>(), finished = new Set<string>(), pending: Job[] = []
    let running = 0
    function pump() {
      while (pending.length && running < 3) {
        const job = pending.shift()!
        if (job.controller.signal.aborted) continue
        running++
        void read(job).finally(() => { running--; pump() })
      }
    }
    async function read(job: Job) {
      const { key, item, pinned, controller: { signal } } = job
      const reading = await readQueryReply(pinned && item.reply ? { agent: item.agent, receipt: item.receipt, reply: item.reply } : item,
        current.current, signal).catch(() => ({ state: 'unavailable' } as const))
      if (signal.aborted) return
      setValues(previous => new Map(previous).set(key, reading))
      if (!item.input || ['reply', 'interrupted', 'failed', 'ambiguous', 'no-answer'].includes(reading.state)) {
        finished.add(key)
        jobs.delete(key)
        if (item.input && !pinned && reading.state === 'reply') updateQuery(id, latest =>
          updateQueryRecipient(latest, key, recipient => recipient.reply?.revision === reading.location.revision
            ? recipient : { ...recipient, reply: reading.location }))
        return
      }
      job.timer = setTimeout(() => { pending.push(job); pump() }, job.delay)
      job.delay = Math.min(30000, job.delay * 2)
    }
    function stop(job: Job) {
      job.controller.abort()
      clearTimeout(job.timer)
      jobs.delete(job.key)
    }
    sync.current = (items, local, result) => {
      const keep = new Set<string>()
      for (const item of items) {
        const key = readingKey(item)
        if (!key || local.has(item) || finished.has(key)) continue
        keep.add(key)
        if (jobs.has(key)) continue
        const job = { key, item, pinned: item === result && !!item.reply, controller: new AbortController(), delay: 5000 }
        jobs.set(key, job)
        pending.push(job)
      }
      for (const job of jobs.values()) if (!keep.has(job.key)) stop(job)
      pump()
    }
    return () => { jobs.forEach(stop); pending.length = 0 }
  }, [id, attempt])
  useEffect(() => { sync.current(targets, local, summary?.recipient) }, [id, attempt, targets, local, summary])
  function get(item: QueryRecipient): Reading {
    const state = local.get(item)
    if (state) return { state }
    const key = readingKey(item)
    return key ? values.get(key) ?? { state: 'checking' } : { state: 'unknown' }
  }
  return { get, refresh: () => { setValues(new Map()); refresh(n => n + 1) } }
}
