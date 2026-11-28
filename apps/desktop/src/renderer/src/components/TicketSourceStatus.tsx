import { useEffect, useRef } from 'react'
import type { GoalActivePlanResult } from '@agentmux/core/goal-delegation'
import type { HostConfig } from '@agentmux/host/host-configuration'
import { Button } from '@agentmux/client-ui/components/Button'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../lib/api'
import { useAppStore } from '../store'

export type TicketRead = { binding: HostConfig; result?: GoalActivePlanResult; issue?: string; pending?: boolean }
export type TicketSource = TicketRead & { host: HostConfig }

/** Each carrier owns one read at a time. A missing update preserves only that carrier's last confirmed list. */
export function TicketSourceStatus({ source, update, multiple, showAll }: {
  source: TicketSource
  update(host: HostConfig, next: Omit<TicketRead, 'binding'>): void
  multiple: boolean
  showAll: boolean
}) {
  const { binding: host, result, issue, pending } = source
  const local = host.kind === 'local'
  const transport = useAppStore(state => local ? undefined : state.hostTransports?.[host.id]?.state)
  const observedRuntime = useAppStore(state => local ? undefined : state.hostTransports?.[host.id]?.runtimeId)
  const retry = useRef<() => void>(() => {})
  useEffect(() => {
    let disposed = false, reading = false, invalidated = false
    async function refresh() {
      invalidated = true
      if (reading) return
      reading = true
      while (invalidated && !disposed) {
        invalidated = false
        update(host, { pending: true })
        try {
          const result = await api.demands.delegation('goal.plan.active', local ? { view: 'manage' } : { view: 'manage', hostId: host.id })
          if (disposed) return
          if (!local && (host.runtimeId && host.runtimeId !== result.owner.runtimeId || observedRuntime && observedRuntime !== result.owner.runtimeId))
            update(host, { issue: 'This connection returned a different Runtime. Check the original device in Mesh.' })
          else update(host, { result })
        } catch (error) {
          if (!disposed) update(host, { issue: presentError(error) })
        }
      }
      reading = false
    }
    retry.current = refresh
    const stopChanges = local && api.demands.onChanged(() => void refresh())
    const stopIssues = local && api.demands.onObservationIssue(message => {
      if (message && !disposed) update(host, { issue: message })
    })
    if (transport === 'disconnected') update(host, { issue: 'Connection interrupted.' })
    else void refresh()
    return () => {
      disposed = true
      if (stopChanges) stopChanges()
      if (stopIssues) stopIssues()
    }
  }, [host, local, observedRuntime, transport, update])

  const failed = issue !== undefined
  const hidden = !showAll && !failed && Boolean(result)
  const label = source.host.label || host.id
  const count = result?.goals.reduce((total, goal) => total + goal.nodes.length, 0)
  const results = result?.goals.filter(goal => goal.resultState).length
  return <div hidden={hidden} className={failed ? 'goals-service goals-ticket-service' : 'goals-ticket-source'} data-ticket-source={host.id}>
    <span role={hidden ? undefined : "status"}>{multiple ? <strong>{label} · </strong> : null}
      {failed ? <>{result ? 'Ticket updates are unconfirmed. Showing the last confirmed list.' : 'Active tickets are unavailable.'} {issue}</>
        : pending || !result ? 'Reading tickets…' : `${count} ${count === 1 ? 'ticket' : 'tickets'}${results ? ` · ${results} ${results === 1 ? 'result' : 'results'}` : ''}`}</span>
    {failed || result ? <Button aria-label={multiple ? `Refresh tickets from ${label}` : 'Refresh tickets'} onClick={() => retry.current()}>
      {pending ? 'Refreshing…' : multiple ? 'Refresh' : 'Refresh tickets'}</Button> : null}
  </div>
}
