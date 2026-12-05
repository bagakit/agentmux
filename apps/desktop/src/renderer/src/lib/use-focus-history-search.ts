import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AgentSessionHistoryDescriptor, AgentSessionHistoryReadPage, AgentSessionHistoryReadEntry } from '@agentmux/core'
import type { AgentMuxSearchHistoryReference, AgentMuxSearchInput, AgentMuxSearchPage } from '@agentmux/core/search'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { FOCUS_READING_BYTES, FOCUS_READING_CAPTURED_RECORDS, FOCUS_READING_NATIVE_RECORDS } from './focus-reading-budget'
import { api } from './api'
import { focusContextIdentityKey } from './focus-context-identity'
import { focusRecordArchives } from './focus-record-sources'

export type FocusHistoryHit = { reference: AgentMuxSearchHistoryReference; entry: Extract<AgentSessionHistoryReadEntry, { kind: 'item' }>; nativeSource?: AgentSessionHistoryReadPage['nativeSource'] }
export const focusHistoryHitKey = (hit: FocusHistoryHit) => JSON.stringify([hit.reference.hostId, hit.reference.agentSessionId, hit.reference.source, hit.nativeSource?.providerId, hit.nativeSource?.nativeSessionId, hit.entry.item.id])
type Search = { confirmed: boolean; withdrawn?: boolean; readError?: string; matched: number; trimmed: number; query: string; label: string; input: AgentMuxSearchInput; nextCursor: string | null; remaining: number; total: number; completed: number; examined: number; hits: FocusHistoryHit[]; issues: string[]; loading: boolean }

const noSources: readonly AgentSessionHistoryDescriptor[] = []

function mergeHistoryWindow(previous: FocusHistoryHit[], page: AgentMuxSearchPage, pinned: string | null, sizes: WeakMap<object, number>, deleted: ReadonlySet<string>) {
 const byKey = new Map<string, FocusHistoryHit>()
 for (const hit of previous) byKey.set(focusHistoryHitKey(hit), hit)
 let withdrawn = false
 for (const hit of page.hits) {
  if (hit.kind !== 'history') continue
  if (deleted.size && deleted.has(focusContextIdentityKey(hit.reference.hostId, hit.reference.agentSessionId))) {
   withdrawn = true
   continue
  }
  for (const entry of hit.page.items) if (entry.kind === 'item') {
   const result: FocusHistoryHit = { reference: hit.reference, entry, ...(hit.page.nativeSource ? { nativeSource: hit.page.nativeSource } : {}) }
   const key = focusHistoryHitKey(result)
   if (!byKey.has(key)) byKey.set(key, result)
  }
 }
 const expanded = pinned === null ? undefined : byKey.get(pinned)
 const remaining = { native: FOCUS_READING_NATIVE_RECORDS, captured: FOCUS_READING_CAPTURED_RECORDS }
 const candidates = [...byKey.values()], hits: FocusHistoryHit[] = []
 let bytes = 0
 // Taking the last entries per source, then the last whole records by bytes,
 // gives the same order as evicting from the front without rescanning the window.
 for (let i = candidates.length - 1; i >= 0; i--) {
  const hit = candidates[i]!
  if (hit !== expanded) {
   const source = hit.reference.source
   if (!remaining[source] || bytes >= FOCUS_READING_BYTES) continue
   remaining[source]--
   let size = sizes.get(hit.entry.item)
   if (size === undefined) {
    size = new TextEncoder().encode(JSON.stringify(hit.entry.item)).byteLength
    sizes.set(hit.entry.item, size)
   }
   // Keep the last ordinary record intact even if it exceeds the window.
   // Once the next record overflows, earlier small records cannot fill the gap.
   const first = bytes === 0
   bytes += size
   if (!first && bytes > FOCUS_READING_BYTES) continue
  }
  hits.push(hit)
 }
 return { hits: hits.reverse(), withdrawn, added: byKey.size - previous.length, trimmed: byKey.size - hits.length }
}

/** One explicit reading projection, using the shared Host query owner and its continuations. */
export function useFocusHistorySearch(query: string, visible: boolean, sources = noSources) {
 const { deleted } = focusRecordArchives(sources)
 const [result, setResult] = useState<Search | null>(null), [expandedKey, setExpandedKey] = useState<string | null>(null)
 const [caseSensitive, setCaseSensitive] = useState(false)
 const pinned = useRef<string | null>(null), sizes = useRef(new WeakMap<object, number>())
 const resultRef = useRef<Search | null>(null)
 resultRef.current = result
 const expand = useCallback((key: string, open: boolean) => {
  if (open) { pinned.current = key; setExpandedKey(key) }
  else if (pinned.current === key) { pinned.current = null; setExpandedKey(null) }
 }, [])
 const generation = useRef(0), active = useRef<AbortController | null>(null), latest = useRef({ query, visible, caseSensitive, deleted })
 const retainedLocalQuery = useRef<string | null>(null)
 const retainForLocalQuery = useCallback((nextQuery: string) => { retainedLocalQuery.current = nextQuery }, [])
 latest.current = { query, visible, caseSensitive, deleted }
 const cancel = useCallback(() => { generation.current++; active.current?.abort(); active.current = null; setResult(current => current && { ...current, loading: false }) }, [])
 const close = useCallback(() => {
  cancel()
  pinned.current = null
  setExpandedKey(null)
  setResult(null)
 }, [cancel])
 useEffect(() => {
  if (retainedLocalQuery.current === query) return
  retainedLocalQuery.current = null
  close()
 }, [query, close])
 useEffect(() => { if (!visible) cancel(); return () => { generation.current++; active.current?.abort() } }, [visible, cancel])
 useLayoutEffect(() => {
  const current = resultRef.current
  if (!current || !deleted.size) return
  const { hostId, agentSessionId } = current.input
  const scoped = hostId && agentSessionId && deleted.has(focusContextIdentityKey(hostId, agentSessionId))
  const hits = current.hits.filter(({ reference }) => !deleted.has(focusContextIdentityKey(reference.hostId, reference.agentSessionId)))
  if (!scoped && hits.length === current.hits.length) return
  if (scoped) cancel()
  if (pinned.current && !hits.some(hit => focusHistoryHitKey(hit) === pinned.current)) {
   pinned.current = null
   setExpandedKey(null)
  }
  setResult({ ...current, hits, withdrawn: true, matched: current.matched - current.hits.length + hits.length,
   ...(scoped ? { loading: false, nextCursor: null } : {}) })
 }, [deleted, cancel])
 const request = useCallback(async (input: AgentMuxSearchInput) => {
  active.current?.abort()
  const controller = new AbortController(), epoch = ++generation.current, originalQuery = latest.current.query
  active.current = controller
  const current = () => epoch === generation.current && !controller.signal.aborted && latest.current.visible && (latest.current.query === originalQuery || retainedLocalQuery.current === latest.current.query)
  try {
   const page = await api.search.query(input, { signal: controller.signal })
   if (!current()) return
   // Never retain a copy of the old window in the pending request. A mixed
   // page can still contain matches for unaffected Hosts after a deletion.
   const expanded = pinned.current, withdrawn = latest.current.deleted
   setResult(previous => {
    if (!previous) return null
    const merged = mergeHistoryWindow(previous.hits, page, expanded, sizes.current, withdrawn)
    const issues = page.coverage.unavailable.map(issue => `${[issue.hostId, issue.agentSessionId, issue.source].filter(Boolean).join(' / ')}: ${issue.message} ${issue.recovery}`)
    return { ...previous, loading: false, confirmed: true, withdrawn: Boolean(previous.withdrawn || merged.withdrawn),
     examined: previous.examined + page.coverage.examined, total: page.coverage.totalSources,
     completed: page.coverage.completedSources, remaining: page.coverage.remainingSources, nextCursor: page.nextCursor,
     issues: [...previous.issues, ...issues], hits: merged.hits, matched: previous.matched + merged.added, trimmed: previous.trimmed + merged.trimmed }
   })
  } catch (error) {
   if (current()) setResult(previous => previous && { ...previous, loading: false, readError: presentError(error) })
  } finally {
   if (active.current === controller) active.current = null
  }
 }, [])
 const read = useCallback((initial: Search) => {
  const next = { ...initial, loading: true }
  delete next.readError
  setResult(next)
  void request({ ...next.input, ...(next.nextCursor ? { cursor: next.nextCursor } : {}) })
 }, [request])
 const startInput = useCallback((input: AgentMuxSearchInput, label: string) => {
  pinned.current = null; setExpandedKey(null)
  void read({ confirmed: false, matched: 0, trimmed: 0, query: input.query, label,
   input, nextCursor: null, remaining: 0, total: 0, completed: 0, examined: 0, hits: [], issues: [], loading: false })
 }, [read])
 const startScoped = useCallback((reference: Pick<AgentSessionHistoryDescriptor, 'hostId' | 'agentSessionId'>) => {
  if (latest.current.visible && query.length) startInput({ mode: 'history', query, hostId: reference.hostId,
   agentSessionId: reference.agentSessionId, limit: 30, scanLimit: 1600 }, query)
 }, [query, startInput])
 const start = useCallback((selected?: AgentSessionHistoryDescriptor, name?: string, overrideCaseSensitive?: boolean) => {
  if (!latest.current.visible || !selected && !query.trim()) return
  const matchCase = overrideCaseSensitive ?? latest.current.caseSensitive
  const input: AgentMuxSearchInput = { mode: 'history', query: selected ? '' : query.trim(), limit: 30, scanLimit: 1600,
   ...(selected ? { hostId: selected.hostId, agentSessionId: selected.agentSessionId } : { caseSensitive: matchCase }) }
  startInput(input, selected ? name ?? 'Recorded conversation' : input.query)
 }, [query, startInput])
 const toggleCaseSensitive = useCallback(() => {
  const next = !latest.current.caseSensitive
  setCaseSensitive(next)
  const current = resultRef.current
  if (current && current.input.agentSessionId === undefined && current.query) {
   start(undefined, undefined, next)
  }
 }, [start])
 const more = useCallback(() => { if (result && !result.loading) void read(result) }, [result, read])
 return { result, caseSensitive, toggleCaseSensitive, start, startScoped, more, cancel, close, expandedKey, expand, retainForLocalQuery }
}
