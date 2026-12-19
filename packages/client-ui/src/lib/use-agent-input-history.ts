import { admitInputPage, readingCut, reconcileInputs, type Cut, type InputChanges, type InputHistoryReading, type OriginalInput } from './input-history-originals.js'
export { conversationInputReading, type InputHistoryReading } from './input-history-originals.js'
import { readHistoryQuery } from './history-query-read.js'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AgentSessionHistoryReadInput, AgentSessionHistoryReadPage } from '@agentmux/core'

export type InputHistoryRead = (input: Omit<AgentSessionHistoryReadInput, 'hostId' | 'agentSessionId'>,
  signal: AbortSignal) => Promise<AgentSessionHistoryReadPage>
export type InputHistorySource = 'captured' | 'native'
type SourcePage = { source: InputHistorySource; started?: readonly Cut[]; records: readonly OriginalInput[]; cursor: string | null; origin?: string;
  sourceHostId?: string; complete: boolean; examined: number; loading: boolean; error: string | null; retry?: { cursor?: string; retain?: boolean; restart?: boolean } }
const sources: readonly InputHistorySource[] = ['captured', 'native']
const empty = (source: InputHistorySource): SourcePage => ({ source, records: [], cursor: null, complete: false, examined: 0, loading: false, error: null })

type HistoryOptions = { scope: string; enabled: boolean; read: InputHistoryRead; readings: readonly InputHistoryReading[] }
const noReadings: readonly InputHistoryReading[] = []
const emptyPages: readonly SourcePage[] = sources.map(empty)
// A cancelled head and the other source's continuation can coexist. Keep
// the original source for retries even if its expired cursor was released.
const canContinue = (pages: readonly SourcePage[]) => pages.some(page => page.cursor || page.retry && page.origin)
const headsToRead = (pages: readonly SourcePage[], visible: boolean) => visible || !canContinue(pages) ? pages
  // An expired continuation is retried by the navigation that reached its
  // boundary. Starting it here too would make two attempts on the same key.
  : pages.filter(page => !page.cursor && !page.retry?.restart && (!page.complete || page.retry))

export function useAgentInputHistory(options: HistoryOptions & { recalling?: boolean }) {
  const history = useHistoryWindow(options)
  const requested = options.recalling === true && history.query !== ''
  const unfiltered = useHistoryWindow({ ...options, enabled: false,
    readings: requested ? options.readings : noReadings, recalling: requested, transient: true })
  const { messages, loading, complete, sourceHostId, pages, loadMore } = history.query ? unfiltered : history
  return { ...history, unfiltered: { messages, loading, complete, sourceHostId, pages, loadMore } }
}

/** One visible reader's temporary query window. No transcript, delivery or draft state is owned here. */
function useHistoryWindow({ scope, enabled: visible, read, readings, recalling = false, transient = false }:
  HistoryOptions & { recalling?: boolean; transient?: boolean }) {
  const [draftQuery, setDraftQuery] = useState('')
  const [state, setState] = useState<{ scope: string; read: InputHistoryRead; query: string; pages: readonly SourcePage[]; corrections?: InputChanges | undefined }>(
    () => ({ scope, read, query: '', pages: emptyPages }))
  const valid = state.scope === scope && state.read === read
  const enabled = visible || recalling && (!valid || !state.query)
  const stateRef = useRef(state); stateRef.current = state
  const active = useRef(false)
  const cuts = useMemo(() => readings.flatMap(frame => frame.captured ? [readingCut(frame.captured)] : []), [readings])
  const current = useRef({ scope, enabled, read, generation: 0, cuts, visible })
  current.current.visible = visible
  current.current.cuts = cuts
  const controllers = useRef(new Map<InputHistorySource, AbortController>())
  current.current.scope = scope; current.current.enabled = enabled; current.current.read = read

  const load = useCallback(async (source: InputHistorySource, query: string, cursor?: string, retain = false, expectedOrigin?: string) => {
    controllers.current.get(source)?.abort()
    const controller = new AbortController(); controllers.current.set(source, controller)
    const { generation, cuts } = current.current
    const matches = () => !controller.signal.aborted && current.current.enabled && current.current.scope === scope &&
      current.current.read === read && current.current.generation === generation
    setState(value => ({ ...value, pages: value.pages.map(page => page.source === source ? { ...page, loading: true, error: null, started: cursor ? [] : cuts } : page) }))
    try {
      const input: Omit<AgentSessionHistoryReadInput, 'hostId' | 'agentSessionId'> = { source, kind: 'user-message', query,
        limit: 30, scanLimit: 200, maxBytes: 128 * 1024, ...(cursor ? { cursor } : {}) }
      const page = await readHistoryQuery(input, read, controller.signal, matches)
      if (!matches()) return
      if (!page.userMessages || !page.scan || page.source !== source) throw new Error('Input history returned no matching typed query result.')
      const origin = JSON.stringify([page.sourceHostId, page.nativeSource?.providerId, page.nativeSource?.nativeSessionId, page.capturedStream?.epoch])
      if (expectedOrigin && origin !== expectedOrigin) throw new Error('The original input source changed. Earlier records are kept. Refresh Inputs to read the current source.')
      setState(value => {
        if (value.scope !== scope || value.read !== read || value.query !== query) return value
        return { ...value, pages: value.pages.map(old => {
          if (old.source !== source) return old
          // A refresh rechecks the head, retaining the reader's earlier observations.
          // Paging resumes from the new snapshot; retained records do not claim scan coverage.
          const records = admitInputPage(cursor || retain ? old.records : [], page)
          return { source, records, origin, ...(page.sourceHostId ? { sourceHostId: page.sourceHostId } : {}), cursor: page.nextCursor, complete: page.scan!.complete,
            examined: (cursor ? old.examined : 0) + page.scan!.examined, loading: false, error: null }
        }) }
      })
    } catch (error) {
      if (!matches()) return
      const restart = cursor && (error as { code?: string } | null)?.code === 'AGENT_SESSION_HISTORY_SOURCE_CHANGED'
      const retry = restart ? { restart: true, retain: true } : { ...(cursor ? { cursor } : {}), ...(retain ? { retain } : {}) }
      setState(value => ({ ...value, pages: value.pages.map(page => page.source === source
        ? { ...page, ...(restart ? { cursor: null } : {}), loading: false, error: error instanceof Error ? error.message : String(error),
            // A failed renewal still owes the original continuation until a page arrives.
            retry: page.retry?.restart ? page.retry : retry } : page) }))
    } finally { if (controllers.current.get(source) === controller) controllers.current.delete(source) }
  }, [scope, read])

  const search = useCallback((query = draftQuery) => {
    current.current.generation++
    for (const controller of controllers.current.values()) controller.abort()
    controllers.current.clear()
    setState(value => value.scope === scope && value.read === read && value.query === query
      ? { ...value, pages: value.pages.map(page => ({ ...page, loading: false, error: null })) }
      : { scope, read, query, pages: emptyPages, ...(value.scope === scope && value.read === read && value.corrections ? { corrections: value.corrections } : {}) })
    if (current.current.enabled) for (const source of sources) void load(source, query)
  }, [scope, read, load, draftQuery])
  const refresh = useCallback(() => {
    const original = stateRef.current
    if (!current.current.enabled || original.scope !== scope || original.read !== read) return
    current.current.generation++
    for (const controller of controllers.current.values()) controller.abort()
    controllers.current.clear()
    for (const source of sources) void load(source, original.query, undefined, true)
  }, [scope, read, load])
  useEffect(() => {
    current.current.generation++
    const previous = stateRef.current
    const same = previous.scope === scope && previous.read === read
    active.current = enabled
    if (!same) setDraftQuery('')
    if (enabled) {
      const query = same ? previous.query : ''
      if (!same) setState({ scope, read, query, pages: emptyPages })
      for (const page of headsToRead(same ? previous.pages : emptyPages, current.current.visible))
        void load(page.source, query, undefined, same, !current.current.visible && page.retry ? page.origin : undefined)
    } else if (!same || transient && !canContinue(previous.pages) && previous.pages !== emptyPages)
      setState({ scope, read, query: '', pages: emptyPages })
    else if (previous.pages.some(page => page.loading))
      setState(value => ({ ...value, pages: value.pages.map(page => ({ ...page, loading: false })) }))
    return () => {
      current.current.generation++
      for (const controller of controllers.current.values()) controller.abort()
      controllers.current.clear()
    }
  }, [scope, read, enabled, load, transient])
  const currentPages = valid && (!transient || enabled) ? state.pages : emptyPages
  // Keep the current frame for an arriving query, but reuse the accepted result
  // while every original contributing input collection is unchanged.
  const contributors = useRef<readonly object[]>([])
  const owners = readings.map(frame => frame.inputs ?? frame)
  if (contributors.current.length !== owners.length || owners.some((owner, i) => contributors.current[i] !== owner))
    contributors.current = owners
  const accepted = useMemo(() => reconcileInputs(currentPages, state.corrections, valid ? readings : [], state.query !== ''),
    [currentPages, state.corrections, valid, contributors.current, state.query])
  if (valid && (accepted.pages.some((page, i) => page !== currentPages[i]) || accepted.corrections !== state.corrections)) {
    setState({ ...state, pages: accepted.pages, corrections: accepted.corrections })
  }
  const { messages } = accepted
  const pages = useMemo(() => currentPages.map(({ records, started: _started, ...page }) => ({
    ...page, get messages() { return records.map(row => row.message) }
  })), [currentPages])
  const loadMore = (source: InputHistorySource) => {
    if (!current.current.enabled || current.current.scope !== scope || current.current.read !== read) return
    const page = pages.find(page => page.source === source)
    if (!page || page.loading || (!page.retry && !page.cursor)) return
    void load(source, valid ? state.query : '', page.retry ? page.retry.cursor : page.cursor ?? undefined,
      page.retry?.retain, page.origin)
  }
  const sourceHosts = new Set(pages.flatMap(page => page.sourceHostId ? [page.sourceHostId] : []))
  const sourceHostId = sourceHosts.size === 1 ? [...sourceHosts][0] : undefined
  return { scope, draftQuery: valid ? draftQuery : '', setDraftQuery, query: valid ? state.query : '', search, refresh, messages, pages, loadMore, sourceHostId,
    loading: pages.some(page => page.loading) || enabled && (!valid || !active.current && headsToRead(currentPages, visible).length > 0),
    complete: pages.every(page => page.complete && !page.error),
    examined: pages.reduce((total, page) => total + page.examined, 0) }
}
