import { nameTargetKey } from '@agentmux/core/spatial-graph'
import { agentSessionPresentationIndex } from '../../lib/session-presentation'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { sameHostConnectionConfiguration, type HostConfig } from '@agentmux/host/host-configuration'
import { AUTOMATION_PAGE_LIMIT, automationRuleKey, type Page, type Query, type Row } from '@agentmux/automation'
import type { AutomationHostView, AutomationReceipt, AutomationWorkbenchProps } from '@agentmux/client-ui/automation'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../../lib/api'
import { observeScheduleChanges } from '../../lib/schedule-controller'
import { observeLocalProgressChanges } from '../../lib/launcher-state'
import { desktopUserFragments } from '../../lib/desktop-user-state'
import { createAutomationBatches, desktopBatchJournal, type AutomationPages, type BatchChange } from '../../lib/automation-batches'
import { type AppState, useAppStore } from '../../store'
import type { AutomationConnection, SessionSnapshot } from '../../../../shared/contracts'
import { createNamingController } from './automation-naming'
import { agentReference } from './automation-agents'

const changed = new Set<BatchChange>()
const pageIndexes = new WeakMap<Page, ReadonlyMap<string, Row>>()
// Presentation may replace a label. Only the original typed reference carries
// the route of the page from which the user selected it.
const origins = new WeakMap<Row['ref'], AutomationConnection>()
export function automationOrigin(ref: Row['ref']) {
  return origins.get(ref)
}
function connectedRoute(id: string) {
  const { config, hostTransports } = useAppStore.getState()
  const host = config?.hosts.find(item => item.id === id)
  const transport = hostTransports?.[id]
  return host?.kind === 'ssh' && transport?.state === 'connected'
    ? { host, runtimeId: transport.runtimeId ?? host.runtimeId } : undefined
}
export function currentAutomationOwner(ref: Row['ref']) {
  if (ref.hostId === 'local') return true
  const route = connectedRoute(ref.hostId)
  const original = automationOrigin(ref)
  return !!route && !!original?.runtimeId && (!route.runtimeId || original.runtimeId === route.runtimeId)
    && sameHostConnectionConfiguration(route.host, original.host)
}
const batches = createAutomationBatches((...args) => api.automation.workspace(...args), desktopBatchJournal(desktopUserFragments),
  (receipts, owner) => { for (const notify of changed) notify(receipts, owner) }, { current: connectedRoute, origin: automationOrigin })

export function automationSession(sessions: readonly SessionSnapshot[], row: Row) {
  const target = agentReference(row)
  if (!target) return
  const matches = agentSessionPresentationIndex(sessions).forAgent(target.hostId, target.agentSessionId)
  return matches.length === 1 ? matches[0] : undefined
}

/** The Host-local reference is translated only at the connection boundary. */
export function mergeAutomationPage(hostId: string, page: Page, rows = new Map<string, Row>(), route?: AutomationConnection) {
  for (const row of page.rows) {
    if (row.ref.hostId !== 'local') throw new Error('Unexpected Automation owner. Refresh the original Host.')
    const routed = { ...row, ref: { ...row.ref, hostId },
      targetHostId: row.targetHostId === 'local' ? hostId : row.targetHostId }
    if (route) origins.set(routed.ref, route)
    rows.set(automationRuleKey(routed.ref), routed)
  }
  return rows
}

type Connection = { host: HostConfig; connected: boolean; runtimeId: string | undefined }

type CalendarWindow = NonNullable<Query['window']>
// Cursor scope and occurrence scope travel with the exact page, including after a failed refresh.
type Projection = Pick<Query, 'window' | 'includeCheckPause'>
const projections = new WeakMap<Page, Projection>()
export function calendarPageMatches(page: Page, range: CalendarWindow) {
  const observed = projections.get(page)?.window
  return observed?.from === range.from && observed.to === range.to
}

// A validated receipt names the rule, not an occurrence. Keep the calendar and
// continuation of the page it amends, even if the subsequent read fails.
function renamedPage(page: Page, original: Row, title: string): Page {
  const index = pageIndexes.get(page)
  const key = automationRuleKey(original.ref)
  const row = index?.get(key)
  if (!row || row.basis !== original.basis || row.title !== original.title ||
      row.target.kind !== original.target.kind || row.target.id !== original.target.id ||
      row.targetHostId !== original.targetHostId) return page
  const rows = new Map(index).set(key, { ...row, title })
  const updated = { ...page, rows: [...rows.values()] }
  pageIndexes.set(updated, rows)
  const projection = projections.get(page)
  if (projection) projections.set(updated, projection)
  return updated
}

function rejectedOwner(error: unknown) {
  return error instanceof Error && 'code' in error &&
    (error.code === 'CONTROL_PERMISSION_DENIED' || error.code === 'RUNTIME_OWNER_MISMATCH')
}

export function useAutomationDirectory(range?: CalendarWindow) {
  const requested = useRef(range)
  const localNames = useRef(useAppStore.getState().nameLabels)
  const config = useAppStore(s => s.config?.hosts)
  const transports = useAppStore(s => s.hostTransports)
  const generation = useRef(0)
  const connections = useRef(new Map<string, Connection>())
  const [hosts, setHosts] = useState<AutomationHostView[]>([])
  const [receipts, setReceipts] = useState<AutomationReceipt[]>([])
  const [historyIssue, setHistoryIssue] = useState('')
  const projected = useRef<AutomationPages | undefined>(undefined)
  const requests = useRef(new Map<string, { appending: boolean; refresh: boolean }>())
  const depth = useRef(new Map<string, number>())
  const verified = useRef(new Map<string, string>())
  const fetch = useCallback(async (hostId: string, previous?: Page, includeNext = false): Promise<void> => {
    const connection = connections.current.get(hostId)
    if (!connection?.connected) return
    const route = connection.host.kind === 'ssh'
      ? { host: connection.host, runtimeId: connection.runtimeId ?? connection.host.runtimeId ?? verified.current.get(hostId) } : undefined
    const namesAtStart = useAppStore.getState().nameLabels
    const token = { appending: !!previous, refresh: false }
    requests.current.set(hostId, token)
    const patch = (update: Partial<AutomationHostView>) => {
      if (requests.current.get(hostId) !== token) return
      setHosts(values => values.map(host => host.hostId === hostId ? { ...host, ...update } : host))
    }
    patch({ loading: true, issue: undefined })
    try {
      // Refresh exactly the pages the user opened. Publish them together so
      // a failed second page cannot erase the selected rule on that page.
      const prior = depth.current.get(hostId) ?? 1
      const limit = previous || includeNext ? prior + 1 : prior
      let count = previous ? prior : 0
      let cursor = previous?.nextCursor
      const rows = new Map(previous && pageIndexes.get(previous))
      const coverage = new Map(previous?.coverage.map(entry => [entry.source, entry]))
      let ownerRuntimeId: string | undefined
      let page: Page
      // A later page cannot confirm the state of earlier rows at its own read time.
      let asOf = previous?.asOf
      let projection: Projection = previous ? projections.get(previous) ?? {} : { window: requested.current, includeCheckPause: true }
      const read = (query: Query) => route ? api.automation.workspace(hostId, 'automation.list', query, route)
        : api.automation.workspace(hostId, 'automation.list', query)
      do {
        const query = { scope: { kind: 'authorized' }, view: 'all', limit: AUTOMATION_PAGE_LIMIT, cursor } as const
        // A peer may still support only the rule inventory. Never replay a mutation,
        // downgrade an owner check, or mix a window cursor into an unscoped request.
        const request = () => read({ ...query, ...projection })
        const result = await request().catch(error => {
          if (cursor || rejectedOwner(error) || requests.current.get(hostId) !== token) throw error
          if (projection.includeCheckPause && error?.code === 'INVALID_CONTROL_REQUEST') {
            // Strict pre-supervision peers can still return calendar occurrences.
            projection = { window: projection.window }
            return request()
          }
          throw error
        }).catch(error => {
          if (!projection.window || cursor || rejectedOwner(error) || requests.current.get(hostId) !== token) throw error
          projection = {}
          return request()
        })
        if (requests.current.get(hostId) !== token) return
        if (route && result.ownerRuntimeId) {
          route.runtimeId ??= result.ownerRuntimeId
          verified.current.set(hostId, route.runtimeId)
        }
        ownerRuntimeId = result.ownerRuntimeId ?? route?.runtimeId
        page = result
        asOf = asOf === undefined ? page.asOf : Math.min(asOf, page.asOf)
        // A complete tail cannot certify an earlier page with missing evidence.
        for (const entry of page.coverage) {
          const priorStatus = coverage.get(entry.source)
          if (!priorStatus || priorStatus.state === 'complete' || entry.state === 'unavailable')
            coverage.set(entry.source, entry)
        }
        mergeAutomationPage(hostId, page, rows, route)
        cursor = page.nextCursor
        count++
      } while (cursor && count < limit)
      depth.current.set(hostId, count)
      const combined = { ...page, asOf, coverage: [...coverage.values()], rows: [...rows.values()] }
      projections.set(combined, projection)
      pageIndexes.set(combined, rows)
      if (hostId === 'local' && !token.refresh) localNames.current = namesAtStart
      patch({ page: combined, ownerRuntimeId, loading: false })
    } catch (error) {
      const denied = rejectedOwner(error)
      if (denied && requests.current.get(hostId) === token) {
        token.refresh = false
        depth.current.delete(hostId)
        verified.current.delete(hostId)
      }
      // A newly authenticated page at this address is not the previously selected receiver.
      patch({ issue: presentError(error), loading: false,
        ...(denied ? { page: undefined, connectionKey: String(++generation.current) } : {}) })
    } finally {
      if (requests.current.get(hostId) === token) {
        requests.current.delete(hostId)
        if (token.refresh) void fetch(hostId)
      }
    }
  }, [])
  const refresh = useCallback(() => {
    for (const [hostId, connection] of connections.current) if (connection.connected) void fetch(hostId)
  }, [fetch])

  const refreshHost = useCallback((hostId: string) => {
    const request = requests.current.get(hostId)
    if (request?.appending) request.refresh = true
    else void fetch(hostId)
  }, [fetch])
  // The Host names rules from the original local execution Session. A later
  // receiver, a presentation alias or a first prompt cannot rename a rule.
  const localPage = hosts.find(host => host.hostId === 'local')?.page
  useLayoutEffect(() => {
    if (!localPage) return
    const keys = new Set<string>()
    for (const row of localPage.rows) {
      if (row.targetHostId === 'local' && row.agentSessionId && row.origin !== 'subscription' &&
          (row.target.kind === 'agent' || row.target.kind === 'legacy'))
        keys.add(nameTargetKey({ kind: 'agent-session', id: row.agentSessionId }))
    }
    if (!keys.size) return
    const update = ({ nameLabels }: AppState) => {
      const before = localNames.current
      if (before === nameLabels) return
      localNames.current = nameLabels
      for (const key of keys) {
        if ((before[key]?.value ?? null) !== (nameLabels[key]?.value ?? null)) return refreshHost('local')
      }
    }
    // Include a rename acknowledged while a newly loaded page was in flight.
    update(useAppStore.getState())
    return useAppStore.subscribe(update)
  }, [localPage, refreshHost])
  useLayoutEffect(() => observeScheduleChanges(() => refreshHost('local')), [refreshHost])
  useLayoutEffect(() => observeLocalProgressChanges(() => refreshHost('local')), [refreshHost])

  useLayoutEffect(() => {
    const update: BatchChange = (receipts, owner) => {
      setReceipts(receipts)
      if (!owner) return
      const { hostId, runtimeId } = owner
      if (hostId === 'local' || runtimeId && runtimeId === (connectedRoute(hostId)?.runtimeId ?? verified.current.get(hostId)))
        refreshHost(hostId)
    }
    changed.add(update)
    return () => {
      changed.delete(update)
      requests.current.clear()
      depth.current.clear()
      verified.current.clear()
      connections.current.clear()
    }
  }, [refreshHost])

  useLayoutEffect(() => {
    const previous = requested.current
    requested.current = range
    if (previous?.from !== range?.from || previous?.to !== range?.to) refresh()
  }, [range, refresh])

  // Invalidate only the original route that changed. A rename does not
  // invalidate a page, its outstanding request or its continuation depth.
  useLayoutEffect(() => {
    const next = new Map<string, Connection>()
    const retained = new Set<string>()
    for (const host of config ?? []) {
      const transport = transports?.[host.id]
      const connected = host.kind === 'local' || transport?.state === 'connected'
      const runtimeId = transport?.runtimeId
      next.set(host.id, { host, connected, runtimeId })
      const prior = connections.current.get(host.id)
      if (prior && prior.connected === connected && prior.runtimeId === runtimeId &&
        sameHostConnectionConfiguration(prior.host, host)) retained.add(host.id)
    }
    for (const id of connections.current.keys()) if (!retained.has(id)) {
      requests.current.delete(id)
      depth.current.delete(id)
      verified.current.delete(id)
    }
    connections.current = next
    const connectionKey = String(++generation.current)
    setHosts(previous => {
      const byId = new Map(previous.map(host => [host.hostId, host]))
      const views = [...next].map(([hostId, { host: { label }, connected }]) => {
        const view = retained.has(hostId) && byId.get(hostId)
        if (view) return view.label === label ? view : { ...view, label }
        return connected ? { hostId, connectionKey, label, loading: true } : { hostId, connectionKey, label, issue: 'Not connected. No connection was started.' }
      })
      return previous.length === views.length && previous.every((view, i) => view === views[i]) ? previous : views
    })
    for (const [id, connection] of next) if (connection.connected && !retained.has(id)) void fetch(id)
  }, [config, transports, fetch])
  useEffect(() => {
    let active = true
    const pages = new Map<string, ReadonlyMap<string, Row>>()
    for (const host of hosts) {
      const rows = host.page && pageIndexes.get(host.page)
      if (rows) pages.set(host.hostId, rows)
    }
    const previous = projected.current
    if (previous && previous.size === pages.size && [...pages].every(([id, rows]) => previous.get(id) === rows)) return
    void batches.restore(pages, previous).then(result => {
      if (active) { projected.current = pages; setReceipts(result); setHistoryIssue('') }
    }, error => { if (active) setHistoryIssue(presentError(error)) })
    return () => { active = false }
  }, [hosts])
  const rename: NonNullable<AutomationWorkbenchProps['onRename']> = async (row, title, operationId) => {
    const { hostId } = row.ref
    const host = hosts.find(h => h.hostId === hostId)
    const route = automationOrigin(row.ref)
    if (!host?.page || !row.actions.includes('rename') || !currentAutomationOwner(row.ref)) return 'unavailable'
    const request = { ref: { ...row.ref, hostId: 'local' }, basis: row.basis, expectedTitle: row.title, title, operationId }
    // Main validates all receipt fields against the original request and authenticates the connection.
    try {
      const result = await api.automation.workspace(hostId, 'automation.rename', request, route)
      if (!currentAutomationOwner(row.ref)) return 'unavailable'
      setHosts(values => values.map(view =>
        view.hostId === hostId && view.connectionKey === host.connectionKey && view.page
          ? { ...view, page: renamedPage(view.page, row, result.title) } : view))
      return 'confirmed'
    } catch (error) {
      if (rejectedOwner(error)) return 'unavailable'
      if (error instanceof Error && 'code' in error &&
          (error.code === 'SCHEDULE_REVISION_CONFLICT' || error.code === 'CONTROL_REQUEST_CONFLICT')) return 'conflict'
      return 'unknown'
    } finally {
      // Supersede any pre-rename read without losing a requested continuation.
      if (currentAutomationOwner(row.ref)) void fetch(hostId, undefined, requests.current.get(hostId)?.appending)
    }
  }

  function more(id: string) {
    const host = hosts.find(host => host.hostId === id)
    if (host?.page?.nextCursor && !host.loading) void fetch(id, host.page)
  }
  const naming = createNamingController(automationOrigin, currentAutomationOwner, rejectedOwner, refreshHost)
  return { hosts, refresh, refreshHost, rename, naming, more, historyIssue, batch: { ...batches.controller, receipts } }
}
