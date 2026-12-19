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

// A string matches a member of the returned page. Changes to membership itself
// use a boolean, since they can bring an entirely new row onto the page.
type Match = (change: UserContextChange) => boolean | string
type Read = (current: (members?: string[]) => boolean, full: boolean) => Promise<void>

// Invalidate immediately, but combine a burst into a single trailing read. A slow
// reply cannot establish access or an error after a newer change or a route exit.
export function readContext(matches: Match | undefined, load: Read) {
  let active = true
  let dirty = false
  let full = true
  let members: Set<string> | undefined
  const changed = new Set<string>()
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
      await load(keys => {
        if (!active || dirty) return false
        if (keys) {
          if (keys.some(key => changed.has(key))) { dirty = true; return false }
          members = new Set(keys)
        }
        return true
      }, full)
      if (!dirty) full = false
    } finally {
      reading = false
      changed.clear()
      if (active && dirty) schedule()
    }
  }
  const release = matches && observeContext(change => {
    if (!change) full = true
    const match = change ? matches(change) : true
    if (match === false) return
    if (typeof match === 'string' && !members?.has(match)) {
      // Only the reply can tell us whether this new member is on its page.
      if (reading) changed.add(match)
      if (reading || members) return
    }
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
