import { useCallback, useEffect, useRef, useState } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { AgentMuxSearchPage } from '@agentmux/core/search'
import { api } from '../lib/api'
import { inputHistoryRecordId, observedInputHistory, type InputHistoryRecord } from './input-history-feed'

type HistoryRead = {
  records: readonly InputHistoryRecord[]
  previouslyRead: ReadonlySet<string>
  nextCursor: string | null
  coverage: AgentMuxSearchPage['coverage'] | null
  error: string | null
  retryCursor?: string | undefined
  loading: boolean
}
const empty: HistoryRead = { records: [], previouslyRead: new Set(), nextCursor: null, coverage: null, error: null, loading: false }

// The caller has already matched the original Host, Session and record.
function sameMessageVersion(current: InputHistoryRecord, earlier: InputHistoryRecord): boolean {
  const revision = earlier.message?.sourceRecord?.revision
  return current.message === earlier.message || (revision !== undefined && current.message?.sourceRecord?.revision === revision)
}

/** Aborting the Focus reader ends the request and preserves the original Sessions. */
export function useInputHistory(active: boolean) {
  const [history, setHistory] = useState(empty)
  const pending = useRef<AbortController | null>(null)
  const accepted = useRef(false)
  const read = useCallback(async (cursor?: string) => {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setHistory(current => ({ ...current, loading: true, error: null }))
    try {
      const page = await api.search.query({ mode: 'history', kind: 'user-message', query: '', limit: 30, ...(cursor ? { cursor } : {}) },
        { signal: controller.signal })
      if (controller.signal.aborted) return
      const records = observedInputHistory(page.hits.flatMap(hit => hit.kind === 'history' ? [hit] : []))
      accepted.current = true
      setHistory(current => {
        const known = new Map(current.records.map(record => [record.id, record]))
        const previouslyRead = new Set(cursor ? current.previouslyRead : known.keys())
        for (const record of records) {
          const prior = known.get(record.id)
          known.set(record.id, prior?.fullTextLoaded && sameMessageVersion(record, prior)
            ? { ...record, text: prior.text, fullTextLoaded: true } : record)
          previouslyRead.delete(record.id)
        }
        if (page.coverage.complete) {
          for (const id of previouslyRead) known.delete(id)
          previouslyRead.clear()
        }
        const unavailable = [...(cursor ? current.coverage?.unavailable ?? [] : []), ...page.coverage.unavailable]
        return { records: [...known.values()], previouslyRead, nextCursor: page.nextCursor, coverage: { ...page.coverage, unavailable }, error: null, loading: false }
      })
    } catch (error) {
      if (!controller.signal.aborted) setHistory(current => ({
        ...current,
        previouslyRead: cursor ? current.previouslyRead : new Set(current.records.map(record => record.id)),
        loading: false, error: presentError(error), retryCursor: cursor,
      }))
    } finally {
      if (pending.current === controller) pending.current = null
    }
  }, [])
  const rememberText = useCallback((source: InputHistoryRecord, text: string) => {
    if (!source.message || !source.original || !source.route) return
    // A merged card may use its captured ID while the full text belongs to the native record.
    const id = inputHistoryRecordId(source.route.hostId, source.original)
    setHistory(current => {
      const record = current.records.find(item => item.id === id)
      if (!record || !sameMessageVersion(record, source) || (record.fullTextLoaded && record.text === text)) return current
      return { ...current, records: current.records.map(item => item === record ? { ...record, text, fullTextLoaded: true } : item) }
    })
  }, [])
  useEffect(() => {
    if (!active) return
    if (!accepted.current) void read()
    return () => {
      pending.current?.abort()
      pending.current = null
      setHistory(current => current.loading ? { ...current, loading: false } : current)
    }
  }, [active, read])
  return {
    ...history,
    rememberText,
    refresh: () => read(),
    retry: () => read(history.retryCursor),
    loadMore: () => history.nextCursor ? read(history.nextCursor) : undefined,
  }
}
