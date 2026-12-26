import { createContext, useContext, useEffect, useState } from 'react'
import type { DeviceWorkfaceHost } from './workface-host'

// The connection owner supplies this only after matching the original local key.
// The projection is replaceable, separate from the durable drafts and receipts.
export const OfflineReadingScope = createContext<string | null>(null)
export function offlineReadingScope(recordId: string | null, host: DeviceWorkfaceHost | null) {
  // Original records have a null ID. Importing a backup assigns a distinct ID.
  return host?.origin === location.origin && host.runtimeId && host.deviceKeyFingerprint
    ? JSON.stringify([recordId, host.origin, host.hostId, host.runtimeId, host.deviceKeyFingerprint]) : null
}

type Slot = 'focus' | 'conversation'
type Entry<T> = { address: string; value: T }

// One overwriteable slot per surface. No index of previously visited conversations.
// Keep this out of localStorage so optional history cannot fill the draft store.
function project<T>(slot: Slot, entry: Entry<T> | undefined, receive: (row?: Entry<T>) => void) {
  if (typeof indexedDB === 'undefined') return
  let active = true
  try {
    const open = indexedDB.open('agentmux-mobile-reading', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('pages')
    open.onsuccess = () => {
      const db = open.result
      try {
        // A confirmed empty projection must still supersede the old page on unmount.
        if (!entry && !active) return
        const store = db.transaction('pages', entry ? 'readwrite' : 'readonly').objectStore('pages')
        if (entry) store.put(entry, slot)
        else {
          const read = store.get(slot)
          read.onsuccess = () => { if (active) receive(read.result) }
        }
      } catch { /* A live reader and the editor remain independent of storage. */ }
      finally { db.close() }
    }
  } catch { /* The browser may disable storage altogether. */ }
  return () => { active = false }
}

/** undefined means unread. A confirmed empty result always supersedes the local copy. */
export function useOfflineReading<T>(slot: Slot, key: string, current: T | undefined, enabled: boolean) {
  const scope = useContext(OfflineReadingScope)
  const address = enabled && scope && key ? JSON.stringify([scope, key]) : null
  const [saved, setSaved] = useState<Entry<T>>()
  // Only the small, bounded text projection participates, never live status or the full page.
  const serialized = address && current !== undefined ? JSON.stringify(current) : undefined
  useEffect(() => {
    if (!address) return
    const entry = serialized === undefined ? undefined : { address, value: JSON.parse(serialized) as T }
    if (entry) setSaved(undefined)
    return project(slot, entry, setSaved)
  }, [slot, address, serialized])
  return current !== undefined ? current : address && saved?.address === address ? saved.value : undefined
}
