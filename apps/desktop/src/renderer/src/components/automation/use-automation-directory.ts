import { agentSessionPresentationIndex } from '../../lib/session-presentation'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AUTOMATION_PAGE_LIMIT, automationRuleKey, type Page, type Row } from '@agentmux/automation'
import type { AutomationHostView, AutomationReceipt } from '@agentmux/client-ui/automation'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../../lib/api'
import { desktopUserFragments } from '../../lib/desktop-user-state'
import { createAutomationBatches, parseBatchJournal } from '../../lib/automation-batches'
import { useAppStore } from '../../store'
import type { SessionSnapshot } from '../../../../shared/contracts'

const member = 'automationBatches'
const changed = new Set<() => void>()
const batches = createAutomationBatches((...args) => api.automation.workspace(...args), {
  load: async () => parseBatchJournal(await desktopUserFragments.load(member, parseBatchJournal)),
  async save(entries) {
    desktopUserFragments.write(member, JSON.stringify(entries))
    await desktopUserFragments.checkpoint(member)
  }
}, () => { for (const refresh of changed) refresh() })

export function automationSession(sessions: readonly SessionSnapshot[], row: Row) {
  const hostId = row.targetHostId ?? row.ref.hostId
  if (!row.agentSessionId) return
  const matches = agentSessionPresentationIndex(sessions).forAgent(hostId, row.agentSessionId)
  return matches.length === 1 ? matches[0] : undefined
}

/** The Host-local reference is translated only at the connection boundary. */
export function mergeAutomationPage(hostId: string, page: Page, rows = new Map<string, Row>()) {
  for (const row of page.rows) {
    if (row.ref.hostId !== 'local') throw new Error('Unexpected Automation owner. Refresh the original Host.')
    const routed = { ...row, ref: { ...row.ref, hostId },
      targetHostId: row.targetHostId === 'local' ? hostId : row.targetHostId }
    rows.set(automationRuleKey(routed.ref), routed)
  }
  return rows
}

export function useAutomationDirectory() {
  const config = useAppStore(s => s.config?.hosts)
  const transports = useAppStore(s => s.hostTransports)
  const signature = JSON.stringify(config?.map(host => [host.id, host.label, host.kind === 'local' ||
    transports?.[host.id]?.state === 'connected', transports?.[host.id]?.runtimeId]))
  const connections = useMemo(() => config?.map(host => ({ hostId: host.id, label: host.label,
    connected: host.kind === 'local' || transports?.[host.id]?.state === 'connected' })) ?? [], [signature])
  const [hosts, setHosts] = useState<AutomationHostView[]>([])
  const [receipts, setReceipts] = useState<AutomationReceipt[]>([])
  const [historyIssue, setHistoryIssue] = useState('')
  const requests = useRef(new Map<string, object>())
  const depth = useRef(new Map<string, number>())
  const fetch = useCallback(async (hostId: string, previous?: Page) => {
    const token = {}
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
      const limit = previous ? prior + 1 : prior
      let count = previous ? prior : 0
      let cursor = previous?.nextCursor
      const rows = new Map(previous?.rows.map(row => [automationRuleKey(row.ref), row]))
      let page: Page
      do {
        page = await api.automation.workspace(hostId, 'automation.list', {
          scope: { kind: 'authorized' }, view: 'all', limit: AUTOMATION_PAGE_LIMIT, cursor
        })
        if (requests.current.get(hostId) !== token) return
        mergeAutomationPage(hostId, page, rows)
        cursor = page.nextCursor
        count++
      } while (cursor && count < limit)
      depth.current.set(hostId, count)
      patch({ page: { ...page, rows: [...rows.values()] }, loading: false })
    } catch (error) {
      const denied = error instanceof Error && 'code' in error && error.code === 'CONTROL_PERMISSION_DENIED'
      if (denied && requests.current.get(hostId) === token) depth.current.delete(hostId)
      patch({ issue: presentError(error), loading: false, ...(denied ? { page: undefined } : {}) })
    }
  }, [])
  const reload = useCallback((retain: boolean) => {
    requests.current.clear()
    if (!retain) depth.current.clear()
    setHosts(previous => connections.map(({ hostId, label, connected }) => connected
      ? { hostId, label, loading: true, page: retain ? previous.find(entry => entry.hostId === hostId)?.page : undefined } :
      { hostId, label, issue: 'Not connected. No connection was started.' }))
    for (const host of connections) if (host.connected) void fetch(host.hostId)
  }, [connections, fetch])
  const refresh = useCallback(() => reload(true), [reload])
  useEffect(() => {
    reload(false)
    changed.add(refresh)
    return () => { requests.current.clear(); changed.delete(refresh) }
  }, [reload, refresh])
  useEffect(() => {
    let active = true
    if (hosts.some(host => host.loading)) return
    void batches.restore(hosts.flatMap(host => host.page?.rows ?? [])).then(result => {
      if (active) { setReceipts(result); setHistoryIssue('') }
    }, error => { if (active) setHistoryIssue(presentError(error)) })
    return () => { active = false }
  }, [hosts])
  function more(id: string) {
    const host = hosts.find(host => host.hostId === id)
    if (host?.page?.nextCursor && !host.loading) void fetch(id, host.page)
  }
  return { hosts, refresh, more, historyIssue, batch: { ...batches.controller, receipts } }
}
