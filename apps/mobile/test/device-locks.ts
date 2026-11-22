// Minimal IDB event seam for the DOM harness. Real cross-realm exclusion is
// separately exercised with native IndexedDB in two browser pages.
import { beforeEach } from 'vitest'

let tail = Promise.resolve()
let head: string | undefined
beforeEach(() => { head = undefined })
Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: {
  open() {
    const opening: any = {}
    opening.result = { createObjectStore() {}, close() {}, transaction() {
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
