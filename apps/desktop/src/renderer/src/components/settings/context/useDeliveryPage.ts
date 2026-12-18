import { useEffect, useState } from 'react'
import type { ContextSubscription, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../../../lib/api'

type Inventory = 'context.ls' | 'context.sharing'
type Page = UserContextResultMap[Inventory]
export type DeliveryChange = 'saving' | { error: string }
type Outcome = { received: ContextSubscription } | { error: string }
type Listener = (id: string, outcome?: Outcome) => void

// A write outlives its initiator. Only the outstanding operation is shared by
// views in this renderer. The Host still owns the inventory and its revisions.
const pending = new Set<string>()
const readers = new Set<Listener>()

function identity({ target, subscriptionId }: ContextSubscription) {
  const { hostId, workspaceId, workspacePath } = target.expectedResource
  return JSON.stringify([hostId, workspaceId, workspacePath, target.spaceId, target.zoneId, subscriptionId])
}

export async function changeDelivery(item: ContextSubscription) {
  const id = identity(item)
  if (pending.has(id)) return
  pending.add(id)
  for (const notify of readers) notify(id)
  const { target, subscriptionId, deliveryRevision = 0 } = item
  let outcome: Outcome
  try {
    const received = await api.userContext.call('context.delivery', {
      target, subscriptionId, receiving: item.receiving === false, expectedRevision: deliveryRevision
    })
    outcome = { received }
  } catch (cause) {
    outcome = { error: presentError(cause) || 'Delivery change unconfirmed.' }
  }
  pending.delete(id)
  for (const notify of readers) notify(id, outcome)
}

// A receipt says nothing about other columns, or about a missing grant.
function advance(row: ContextSubscription, receipt: ContextSubscription) {
  if ((receipt.deliveryRevision ?? 0) <= (row.deliveryRevision ?? 0)) return row
  return { ...row, receiving: receipt.receiving !== false, deliveryRevision: receipt.deliveryRevision ?? 0 }
}

function members(page: Page) {
  return 'items' in page ? page.items.map(row => row.subscription) : page.subscriptions
}

type Observation<M extends Inventory> = {
  key: string
  page?: UserContextResultMap[M]
  error?: string
  changes: Map<string, DeliveryChange>
}

export function useDeliveryPage<M extends Inventory>(active: boolean, method: M, input: UserContextParamsMap[M]) {
  const [revision, refresh] = useState(0)
  const [result, show] = useState<Observation<M>>()
  const key = JSON.stringify([method, input, revision])
  const reload = () => refresh(n => n + 1)
  useEffect(() => {
    show(undefined)
    if (!active) return
    let current = true
    let page: UserContextResultMap[M] | undefined
    const changes: Observation<M>['changes'] = new Map()
    // While the read is outstanding a write can finish before rows mount.
    const early = new Map<string, Outcome>()
    const rows = new Map<string, ContextSubscription>()
    const publish = () => show({ key, ...(page && { page }), changes: new Map(changes) })
    function observe(id: string, outcome?: Outcome) {
      if (!page) {
        if (outcome) early.set(id, outcome)
        return
      }
      const row = rows.get(id)
      if (!row) return
      if (!outcome) changes.set(id, 'saving')
      else if ('error' in outcome) changes.set(id, outcome)
      else {
        changes.delete(id)
        if ('items' in page) {
          // Sharing also displays Hook activity affected by the change.
          reload()
          return
        }
        const next = advance(row, outcome.received)
        if (next !== row) {
          rows.set(id, next)
          page = { ...page, subscriptions: page.subscriptions.map(item => item === row ? next : item) }
        }
      }
      publish()
    }
    readers.add(observe)
    void api.userContext.call(method, input).then(value => {
      if (!current) return
      page = value
      for (const item of members(value)) {
        const id = identity(item)
        rows.set(id, item)
        const outcome = early.get(id)
        if (outcome) observe(id, outcome)
        if (pending.has(id)) changes.set(id, 'saving')
      }
      early.clear()
      publish()
    }, cause => {
      readers.delete(observe)
      if (current) show({ key, error: presentError(cause), changes })
    })
    return () => { current = false; readers.delete(observe) }
  }, [active, key])
  const state = active && result?.key === key ? result : undefined
  return {
    page: state?.page, key: state?.key, error: state?.error, reload,
    change: (item: ContextSubscription) => state?.changes.get(identity(item))
  }
}
