// Minimal IDB event seam for the DOM harness. Real cross-realm exclusion is
// separately exercised with native IndexedDB in two browser pages.
import { beforeEach } from 'vitest'

let tail = Promise.resolve()
let head: string | undefined
export const readingPages = new Map<string, unknown>()
beforeEach(() => { head = undefined; readingPages.clear() })
Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: {
  open(database: string) {
    const opening: any = {}
    opening.result = { createObjectStore() {}, close() {}, transaction() {
      if (database === 'agentmux-mobile-reading') return { objectStore: () => ({
        put(value: unknown, slot: string) { readingPages.set(slot, structuredClone(value)) },
        get(slot: string) {
          const read: any = { result: structuredClone(readingPages.get(slot)) }
          queueMicrotask(() => read.onsuccess?.())
          return read
        }
      }) }
      const transaction: any = {}
      let aborted = false, prepared: string | undefined
      transaction.abort = () => { aborted = true }
      transaction.objectStore = () => ({ put(raw: string) { prepared = raw }, get() {
        const request: any = {}
        const next = tail.then(() => new Promise<void>(resolve => {
          queueMicrotask(() => {
            request.result = head
            request.onsuccess?.()
            if (aborted) transaction.onabort?.(); else { if (prepared !== undefined) head = prepared; transaction.oncomplete?.() }
            resolve()
          })
        }))
        tail = next.catch(() => {}); return request
      } })
      return transaction
    } }
    queueMicrotask(() => opening.onsuccess?.()); return opening
  }
} })
