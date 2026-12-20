import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import type { AgentMuxSpaceCatalog } from '@agentmux/core/control'
import type { MobileAgentPresentation } from './mobile-agent-status'
import { agentLocationKey } from './mobile-agent-locations'
import { mobileNeedsYou, type MobileNeedsYouItem } from './needs-you'

const INTERVAL_MS = 15_000
const EMPTY_ITEMS: readonly MobileNeedsYouItem[] = []
const EMPTY_NAMES: ReadonlyMap<string, string> = new Map()
function originalNames(rows: readonly MobileAgentPresentation[]) {
  const names = new Map<string, string>()
  for (const row of rows) {
    if (row.hostId) names.set(agentLocationKey(row.hostId, row.agentSessionId), row.name)
  }
  return names
}
type Observation = { runtimeId: string | undefined; names: typeof EMPTY_NAMES; client: AgentMuxHostedClient | null; items: readonly MobileNeedsYouItem[]; confirmed: boolean; issue: string | null }
const sameItems = (left: readonly MobileNeedsYouItem[], right: readonly MobileNeedsYouItem[]) => left.length === right.length &&
  left.every((item, index) => item.agentSessionId === right[index]!.agentSessionId && item.hostId === right[index]!.hostId && item.reason === right[index]!.reason)

/** A connect-on-demand client admits its first owner within forwardRpc itself.
 * Core keeps the captured connection valid across that admission and revokes
 * it on disconnect or replacement. Keep one observation key for that first
 * connection without a separate handshake or repeating the directory read. */
export function useMobileDirectoryRuntime(client: AgentMuxHostedClient | null) {
  return useMemo(() => {
    const first = client?.runtimeOwnerIdentity?.() === null ? client.captureControlConnection?.() : undefined
    return () => first?.() ? undefined : client?.runtimeOwnerIdentity?.()?.runtimeId
  }, [client])
}

/**
 * The shell consumes needs-you membership and exact peer names from the same directory read.
 * Every visible directory publishes its root catalog and pauses this reader. Otherwise one bounded
 * read runs on entry, foreground and interval. Leaving Focus continues the same polling window
 * from its last confirmed publication instead of starting another root read. Failure retains the
 * last membership as unconfirmed, with the original cause and a read-only recovery action.
 */
export function useMobileAttentionCatalog(client: AgentMuxHostedClient | null, active: boolean, paused: boolean, focusShown = false) {
  const [state, setState] = useState<Observation>({ client: null, runtimeId: undefined, items: EMPTY_ITEMS, names: EMPTY_NAMES, confirmed: false, issue: null })
  const [revision, setRevision] = useState(0)
  const owner = useRef(client); owner.current = client
  const wasFocusShown = useRef(false)
  // The status read already in flight can serve an entering Focus, even while
  // its code is downloading. Only the poll timer stops at that transition.
  const pendingStatus = useRef<AbortController | null>(null)
  const statusPending = useCallback(() => pendingStatus.current !== null, [])
  const cancelStatus = useCallback(() => {
    pendingStatus.current?.abort()
    pendingStatus.current = null
  }, [])
  const nextPoll = useRef<{ client: AgentMuxHostedClient; runtimeId: string | undefined; at: number } | null>(null)
  // Reuse the exact catalog (including member routes) on entry to Focus. A status
  // poll with unchanged attention membership and names must not rerender the shell.
  const lastDirectory = useRef<{ client: AgentMuxHostedClient; runtimeId: string | undefined; catalog: AgentMuxSpaceCatalog } | null>(null)
  const directoryRuntime = useMobileDirectoryRuntime(client)
  const runtimeId = directoryRuntime()
  useEffect(() => cancelStatus, [client, runtimeId, active, revision, cancelStatus])
  const publish = useCallback((source: AgentMuxHostedClient | null, rows: readonly MobileAgentPresentation[] | undefined, issue: string | null = null) => {
    if (source !== owner.current || directoryRuntime() !== runtimeId || rows === undefined && issue === null) return
    if (rows) cancelStatus()
    nextPoll.current = source && rows && issue === null ? { client: source, runtimeId, at: performance.now() + INTERVAL_MS } : null
    const replaced = lastDirectory.current && rows && rows !== lastDirectory.current.catalog.agentPresentation
    if (replaced) lastDirectory.current = null
    const items = rows === undefined ? undefined : mobileNeedsYou(rows)
    const names = rows && originalNames(rows)
    setState(previous => {
      const sameOwner = previous.client === source && previous.runtimeId === runtimeId
      const previousNames = sameOwner ? previous.names : EMPTY_NAMES
      const nextNames = !names || names.size === previousNames.size && [...names].every(([key, name]) => previousNames.get(key) === name) ? previousNames : names
      const retained = sameOwner ? previous.items : EMPTY_ITEMS
      const nextItems = items === undefined || sameItems(retained, items) ? retained : items
      const confirmed = rows !== undefined && issue === null
      if (!replaced && sameOwner && previous.items === nextItems && previous.names === nextNames && previous.confirmed === confirmed && previous.issue === issue) return previous
      return { client: source, runtimeId, items: nextItems, names: nextNames, confirmed, issue }
    })
  }, [runtimeId, directoryRuntime, cancelStatus])
  const publishStatus = useCallback((source: AgentMuxHostedClient, catalog: AgentMuxSpaceCatalog) => {
    if (source !== owner.current || directoryRuntime() !== runtimeId || !catalog.agentPresentation) return
    lastDirectory.current = { client: source, runtimeId, catalog }
    publish(source, catalog.agentPresentation)
  }, [publish, runtimeId, directoryRuntime])
  const refresh = useCallback(() => {
    // A ticket changed. Do not carry its previous count across a cancelled
    // directory refresh, even if Focus is still responsible for the next read.
    nextPoll.current = null
    setState(previous => previous.confirmed ? { ...previous, confirmed: false } : previous)
    setRevision(value => value + 1)
  }, [])
  useEffect(() => {
    const fromFocus = wasFocusShown.current
    wasFocusShown.current = focusShown
    if (!active) {
      nextPoll.current = null
      setState(previous => previous.client === client && previous.confirmed ? { ...previous, confirmed: false } : previous)
      return
    }
    if (!client) return
    if (paused) {
      if (!focusShown) cancelStatus()
      return cancelStatus
    }
    if (!client.forwardRpc) {
      publish(client, undefined, '暂时无法读取需要你列表，可以重新连接；已有对话仍可使用。')
      return
    }
    let disposed = false
    const read = async () => {
      if (disposed || pendingStatus.current || document.visibilityState === 'hidden') return
      const controller = new AbortController(); pendingStatus.current = controller
      const sameConnection = client.captureControlConnection?.()
      try {
        const { catalog } = await client.forwardRpc!('space.ls', { target: {}, presentation: 'status' }, { signal: controller.signal })
        if (pendingStatus.current === controller && owner.current === client && directoryRuntime() === runtimeId && sameConnection?.() !== false) {
          pendingStatus.current = null
          if (disposed && !catalog.agentPresentation?.length) return
          if (catalog.agentPresentation === undefined) publish(client, undefined, '需要你列表暂时没有返回，可重新读取；已有对话仍可使用。')
          else publishStatus(client, catalog)
        }
      } catch (error) {
        if (disposed || controller.signal.aborted || pendingStatus.current !== controller ||
            owner.current !== client || directoryRuntime() !== runtimeId || sameConnection?.('not-revoked') === false) return
        publish(client, undefined, error instanceof Error ? error.message : String(error))
      } finally { if (pendingStatus.current === controller) pendingStatus.current = null }
    }
    const foreground = () => { if (document.visibilityState === 'visible') void read() }
    const next = nextPoll.current
    const remaining = fromFocus && next?.client === client && next.runtimeId === runtimeId ? next.at - performance.now() : 0
    let interval: ReturnType<typeof setInterval> | undefined
    const start = () => {
      interval = setInterval(() => { void read() }, INTERVAL_MS)
      void read()
    }
    document.addEventListener('visibilitychange', foreground)
    const pending = remaining > 0 ? setTimeout(start, remaining) : undefined
    if (pending === undefined) start()
    return () => { disposed = true; clearTimeout(pending); clearInterval(interval); document.removeEventListener('visibilitychange', foreground) }
  }, [client, runtimeId, directoryRuntime, active, paused, focusShown, publish, publishStatus, revision, cancelStatus])
  const current = state.client === client && state.runtimeId === runtimeId
  const previous = lastDirectory.current
  // Keep a disconnected preview and its route together for the same source.
  // Only the live owner below can confirm the attention count.
  const focusPreview = previous?.client === client && previous.runtimeId === runtimeId ? previous.catalog : null
  return { focusPreview, publishStatus, statusPending, names: current ? state.names : EMPTY_NAMES, items: current ? state.items : EMPTY_ITEMS, unconfirmed: !active || !current || !state.confirmed,
    issue: current ? state.issue : null, publish, refresh }
}
