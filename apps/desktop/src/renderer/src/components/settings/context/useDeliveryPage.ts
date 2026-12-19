import { useContext, useEffect, useState } from 'react'
import type { ContextSubscription, UserContextParamsMap, UserContextResultMap } from '@agentmux/core'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { contextScopeId, sameMotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { forGrant, grantIdentity, readContext } from '../../../lib/context-observation'
import { sourceKey } from '../../../lib/context-source'
import { GrantSession } from './ContextHome'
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

export async function changeDelivery(item: ContextSubscription) {
  const id = grantIdentity(item)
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
  scope: string
  revision: number | undefined
  page?: UserContextResultMap[M]
  error?: string
  changes: Map<string, DeliveryChange>
}

export function useDeliveryPage<M extends Inventory>(active: boolean, method: M, input: UserContextParamsMap[M],
  { refreshKey = 0, progress = false }: { refreshKey?: number; progress?: boolean } = {}) {
  const writes = useContext(GrantSession)
  const [revision, refresh] = useState(0)
  const [result, show] = useState<Observation<M>>()
  const scope = JSON.stringify([method, input, refreshKey, progress])
  const reload = () => refresh(n => n + 1)
  const state = active && result?.scope === scope ? result : undefined
  useEffect(() => {
    if (!active) { show(undefined); return }
    // Only the same Home, filter and cursor can keep their last rows on a refresh.
    // A previous observation can never establish a grant or its absence.
    let confirmed = state?.revision
    let reading = false
    let page = state?.page
    let error: string | undefined
    const changes = new Map(state?.changes)
    const early = new Map<string, Outcome>()
    const rows = new Map<string, ContextSubscription>()
    function index() {
      rows.clear()
      if (!page) return
      for (const item of members(page)) {
        const id = grantIdentity(item)
        rows.set(id, item)
        if (pending.has(id)) changes.set(id, 'saving')
      }
    }
    function publish() {
      show({ scope, revision: confirmed, ...(page && { page }),
        ...(error && { error }), changes: new Map(changes) })
    }
    function observe(id: string, outcome?: Outcome) {
      if (reading && outcome) early.set(id, outcome)
      const row = rows.get(id)
      if (!row || !page) return
      if (!outcome) changes.set(id, 'saving')
      else if ('error' in outcome) changes.set(id, outcome)
      else {
        changes.delete(id)
        const next = advance(row, outcome.received)
        if (next !== row) {
          rows.set(id, next)
          page = 'items' in page
            ? { ...page, items: page.items.map(item => item.subscription === row ? { ...item, subscription: next } : item) }
            : { ...page, subscriptions: page.subscriptions.map(item => item === row ? next : item) }
        }
        // Resolve the switch from its own receipt even if the activity read fails.
        if ('items' in page) reload()
      }
      publish()
    }
    index()
    readers.add(observe)
    const unsubscribe = writes?.subscribe((target, items, removed) => {
      if ('target' in input) {
        if (!sameMotePreferencesTarget(target, input.target)) return
        if (input.subscriptionId && !items.some(item => item.subscriptionId === input.subscriptionId)) return
      } else if (input.source) {
        const key = sourceKey(input.source)
        if (!items.some(item => sourceKey(item.source) === key)) return
      }
      release()
      // A confirmed revocation stays removed even if the following read fails.
      if (removed && page) {
        page = 'items' in page
          ? { ...page, items: page.items.filter(item => item.subscription.subscriptionId !== removed) }
          : { ...page, subscriptions: page.subscriptions.filter(item => item.subscriptionId !== removed) }
        index()
        publish()
      }
      reload()
    })
    const matches = 'target' in input ? forGrant(input.target, input.subscriptionId) : undefined
    const source = 'source' in input && input.source ? sourceKey(input.source) : undefined
    const release = readContext(change => {
      if (source && sourceKey(change.source) !== source) return false
      if (change.kind === 'subscription') return !matches || matches(change)
      // Only the subscription and calendar progress views show a reviewed position.
      if (change.kind === 'review') return progress && !!matches?.(change) &&
        JSON.stringify([change.scopeId, change.subscriptionId])
      // A collection is shared by every Home reading the same source. Other
      // fields on a sharing row belong to that exact subscription or source.
      if (method === 'context.ls' && (!progress || change.kind !== 'collection')) return false
      return 'subscriptionId' in change
        ? JSON.stringify([change.scopeId, change.subscriptionId]) : sourceKey(change.source)
    }, async current => {
      reading = true
      early.clear()
      try {
        const value = await api.userContext.call(method, input)
        const keys: string[] = []
        if (progress || 'items' in value) for (const row of members(value)) {
          keys.push(sourceKey(row.source), JSON.stringify([contextScopeId(row.target), row.subscriptionId]))
        }
        if (!current(keys)) return
        page = value
        error = undefined
        changes.clear()
        index()
      } catch (cause) {
        if (!current()) return
        error = presentError(cause) || 'Refresh failed.'
      } finally {
        reading = false
      }
      confirmed = revision
      if (!error) for (const [id, outcome] of early) {
        observe(id, outcome)
        if (rows.has(id) && pending.has(id)) changes.set(id, 'saving')
      }
      early.clear()
      publish()
    }, () => {
      // Leave the last rows available for reading and independent actions.
      // Only a fresh inventory may confirm access or absence for a new grant.
      if (confirmed !== revision) return
      confirmed = undefined
      publish()
    })
    return () => { release(); readers.delete(observe); unsubscribe?.() }
  }, [active, scope, revision, writes])
  const settled = state?.revision === revision
  return {
    page: settled && !state.error ? state.page : undefined,
    displayPage: state?.page,
    // Names follow the displayed membership. Do not look up the previous
    // page again just because an explicit refresh has started.
    key: state?.page ? JSON.stringify([scope, state.revision ?? revision]) : undefined,
    refreshing: !!state?.page && !settled,
    error: settled ? state.error : undefined, reload,
    change: (item: ContextSubscription) => state?.changes.get(grantIdentity(item))
  }
}
