import { useCallback, useEffect, useRef, useState } from 'react'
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
  const nextPoll = useRef<{ client: AgentMuxHostedClient; runtimeId: string | undefined; at: number } | null>(null)
  // Reuse the exact catalog (including member routes) on entry to Focus. A status
  // poll with unchanged attention membership and names must not rerender the shell.
  const lastDirectory = useRef<{ client: AgentMuxHostedClient; runtimeId: string | undefined; catalog: AgentMuxSpaceCatalog } | null>(null)
  const runtimeId = client?.runtimeOwnerIdentity?.()?.runtimeId
  const publish = useCallback((source: AgentMuxHostedClient | null, rows: readonly MobileAgentPresentation[] | undefined, issue: string | null = null) => {
    if (source !== owner.current || source?.runtimeOwnerIdentity?.()?.runtimeId !== runtimeId || rows === undefined && issue === null) return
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
  }, [runtimeId])
  const publishStatus = useCallback((source: AgentMuxHostedClient, catalog: AgentMuxSpaceCatalog) => {
    if (source !== owner.current || source.runtimeOwnerIdentity?.()?.runtimeId !== runtimeId || !catalog.agentPresentation) return
    lastDirectory.current = { client: source, runtimeId, catalog }
    publish(source, catalog.agentPresentation)
  }, [publish, runtimeId])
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
    if (!client || paused) return
    if (!client.forwardRpc) {
      publish(client, undefined, '暂时无法读取需要你列表，可以重新连接；已有对话仍可使用。')
      return
    }
    let disposed = false, inFlight = false, request: AbortController | undefined
    const read = async () => {
      if (disposed || inFlight || document.visibilityState === 'hidden') return
      inFlight = true
      const controller = new AbortController(); request = controller
      try {
        const { catalog } = await client.forwardRpc!('space.ls', { target: {}, presentation: 'status' }, { signal: controller.signal })
        if (!disposed && owner.current === client && client.runtimeOwnerIdentity?.()?.runtimeId === runtimeId) {
          if (catalog.agentPresentation === undefined) publish(client, undefined, '需要你列表暂时没有返回，可重新读取；已有对话仍可使用。')
          else publishStatus(client, catalog)
        }
      } catch (error) {
        if (!disposed) publish(client, undefined, error instanceof Error ? error.message : String(error))
      } finally { inFlight = false; if (request === controller) request = undefined }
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
    return () => { disposed = true; request?.abort(); clearTimeout(pending); clearInterval(interval); document.removeEventListener('visibilitychange', foreground) }
  }, [client, runtimeId, active, paused, focusShown, publish, publishStatus, revision])
  const current = state.client === client && state.runtimeId === runtimeId
  const previous = lastDirectory.current
  const focusPreview = active && previous?.client === client && previous.runtimeId === runtimeId ? previous.catalog : null
  return { focusPreview, publishStatus, names: current ? state.names : EMPTY_NAMES, items: current ? state.items : EMPTY_ITEMS, unconfirmed: !active || !current || !state.confirmed,
    issue: current ? state.issue : null, publish, refresh }
}
