import { contextScopeId, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { useSyncExternalStore } from 'react'
import type { ContextSubscription, UserContextChange } from '@agentmux/core'
import { api } from './api'

// Only retain the same local reading on transport or unclassified read failures.
// An explicit rejection of the request, target or access must replace it.
export function isTransientContextError(error: unknown) {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  return !code || code === 'CONTROL_FAILED' || code === 'CONTROL_UNAVAILABLE' ||
    code === 'CONTROL_CONNECTION_FAILED' || code === 'CONTROL_TIMEOUT'
}

// One live connection per renderer, with no cached permissions, rows or messages.
// Ready also covers changes between the initial read and attaching the watch.
type Reader = (change?: UserContextChange) => void
const readers = new Set<Reader>()
const observers = new Set<() => void>()
let stop: (() => void) | undefined
let unavailable = false

function status(next: boolean) {
  if (unavailable === next) return
  unavailable = next
  for (const notify of observers) notify()
}

function subscribe(notify: () => void) {
  observers.add(notify)
  return () => { observers.delete(notify) }
}

export function useContextSyncUnavailable() {
  return useSyncExternalStore(subscribe, () => unavailable)
}

export function observeContext(reader: Reader) {
  readers.add(reader)
  if (!stop) {
    stop = api.userContext.onChange(change => {
      for (const read of readers) read(change)
    }, state => {
      status(state === 'unavailable')
      if (state === 'ready') for (const read of readers) read()
    })
  }
  return () => {
    readers.delete(reader)
    // Replacing a query or switching Settings panes can reuse the same watch.
    if (!readers.size) queueMicrotask(() => {
      if (readers.size || !stop) return
      stop()
      stop = undefined
      status(false)
    })
  }
}

export function grantIdentity({ target, subscriptionId }: Pick<ContextSubscription, 'target' | 'subscriptionId'>) {
  const { hostId, workspaceId, workspacePath } = target.expectedResource
  return JSON.stringify([hostId, workspaceId, workspacePath, target.spaceId, target.zoneId, subscriptionId])
}

export function forGrant(target: MotePreferencesTarget, subscriptionId?: string) {
  const scopeId = contextScopeId(target)
  return (change: UserContextChange) => 'scopeId' in change && change.scopeId === scopeId &&
    (!subscriptionId || change.subscriptionId === subscriptionId)
}

// A string matches a member of the returned page. Changes to membership itself
// use a boolean, since they can bring an entirely new row onto the page.
type Match = (change: UserContextChange) => boolean | string
type Read = (current: (members?: string[]) => boolean, full: boolean) => Promise<void>

// Progress can make the next read necessary without disqualifying this one.
// A changed grant, source policy or connection cannot certify an older reply.
export function readContext(matches: Match | undefined, load: Read, onInvalidate?: () => void) {
  let active = true
  let reading = false
  let full = true
  let invalid = false
  let pending = false
  let members: Set<string> | undefined
  const changed = new Map<string, boolean>()
  let timer: ReturnType<typeof setTimeout> | undefined
  function schedule() {
    if (active && !reading && pending && !timer) timer = setTimeout(run, 80)
  }
  function request(replace: boolean) {
    pending = true
    if (replace && !invalid) {
      invalid = true
      onInvalidate?.()
    }
    schedule()
  }
  async function run() {
    timer = undefined
    pending = invalid = false
    reading = true
    try {
      await load(keys => {
        if (!active || invalid) return false
        if (keys) members = new Set(keys)
        for (const [key, replace] of changed) {
          if (!members || members.has(key)) request(replace)
        }
        changed.clear()
        return !invalid
      }, full)
      if (!invalid) full = false
    } finally {
      reading = false
      changed.clear()
      schedule()
    }
  }
  const release = matches && observeContext(change => {
    if (!change) {
      full = true
      return request(true)
    }
    const match = matches(change)
    if (match === false) return
    const replace = change.kind !== 'collection' && change.kind !== 'activity' && change.kind !== 'review'
    if (typeof match === 'string') {
      // The incoming page decides membership, even if the old page was empty.
      if (reading) {
        changed.set(match, replace || !!changed.get(match))
        return
      }
      if (members && !members.has(match)) return
    }
    request(replace)
  })
  void run()
  return () => {
    active = false
    clearTimeout(timer)
    release?.()
  }
}
