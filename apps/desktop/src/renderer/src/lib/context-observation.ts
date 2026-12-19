import { contextScopeId, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { useSyncExternalStore } from 'react'
import type { UserContextChange } from '@agentmux/core'
import { api } from './api'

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

export function forGrant(target: MotePreferencesTarget, subscriptionId?: string) {
  const scopeId = contextScopeId(target)
  return (change: UserContextChange) => 'scopeId' in change && change.scopeId === scopeId &&
    (!subscriptionId || change.subscriptionId === subscriptionId)
}

type Read = (current: () => boolean) => Promise<void>

// Invalidate immediately, but combine a burst into a single trailing read. A slow
// reply cannot establish access or an error after a newer change or a route exit.
export function readContext(matches: ((change: UserContextChange) => boolean) | undefined, load: Read) {
  let active = true
  let dirty = false
  let reading = true
  let timer: ReturnType<typeof setTimeout> | undefined
  function schedule() {
    if (reading || timer) return
    timer = setTimeout(run, 80)
  }
  async function run() {
    timer = undefined
    dirty = false
    reading = true
    try {
      await load(() => active && !dirty)
    } finally {
      reading = false
      if (active && dirty) schedule()
    }
  }
  const release = matches && observeContext(change => {
    if (change && !matches(change)) return
    dirty = true
    schedule()
  })
  void run()
  return () => {
    active = false
    clearTimeout(timer)
    release?.()
  }
}
