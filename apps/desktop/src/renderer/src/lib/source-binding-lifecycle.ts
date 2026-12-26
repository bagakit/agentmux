import type { AppState } from '../store'
import type { DesktopSpatialPersistence } from './desktop-spatial-state'
import { createRetiredSourceReview } from './retired-source-projections'
import { readSavedMeshSource, savedMeshSources, type DeferredMeshSource } from './restore-mesh-sources'

type Publish = (update: Pick<AppState, 'mountedSpaceObservations'>) => void

/** Workbench lifetime only. The queue owns read opportunities, never a
 * Session, a replacement route or a second copy of the observed facts. */
export function createSourceBindingLifecycle(get: () => AppState, publish: Publish) {
  let local: ReturnType<typeof createRetiredSourceReview> | undefined
  let started = false, disposed = false, running = false, requested = false
  const readers = new Map<string, AbortController>()
  const waiting = new Map<string, DeferredMeshSource>()

  async function drain(initial: boolean) {
    if (disposed || !started) return
    if (running) { requested = true; return }
    running = true
    try {
      do {
        requested = false
        if (!initial && !waiting.size) return
        const pending = savedMeshSources(get(), initial ? undefined : waiting).entries()
        waiting.clear()
        initial = false
        async function worker() {
          for (const [key, source] of pending) {
            if (disposed) return
            const reader = new AbortController()
            readers.set(key, reader)
            try {
              if (await readSavedMeshSource(key, source, get, publish, reader.signal) && !reader.signal.aborted)
                waiting.set(key, { hostId: source.target.hostId, tabIds: [...source.tabs].map(tab => tab.id) })
            } finally {
              readers.delete(key)
              reader.abort()
            }
          }
        }
        await Promise.all([worker(), worker()])
      } while (!disposed && requested)
    } finally { running = false }
  }

  function retry() {
    if (started && !disposed && (waiting.size || running)) void drain(false).catch(error => get().reportError(error))
  }

  return {
    attach(spatial: DesktopSpatialPersistence, current: () => boolean, save: (patch: Pick<AppState, 'tabs'>) => void) {
      local = createRetiredSourceReview(spatial, () => !disposed && current(), get, save)
    },
    start() {
      if (started || disposed) return
      started = true
      return drain(true)
    },
    retired(ids: ReadonlySet<string>) { if (!disposed) local?.retired(ids) },
    reviewLocal() { if (!disposed) local?.check() },
    refresh() { if (!disposed) { local?.check(); retry() } },
    connected() { if (!disposed) { local?.connected(); retry() } },
    readerStarted(key: string) {
      waiting.delete(key)
      readers.get(key)?.abort()
    },
    readerReady(key: string) { if (!disposed) local?.readerReady(key) },
    dispose() {
      disposed = true
      waiting.clear()
      for (const reader of readers.values()) reader.abort()
    }
  }
}
