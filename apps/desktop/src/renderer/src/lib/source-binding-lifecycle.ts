import type { MountedRead } from '../../../shared/desktop-focus-observation'
import { meshSpaceSourcePrefix } from '../../../shared/mesh-space-source'
import { originalSourceTabProjectionId } from '../../../shared/original-source-address'
import { spaceMountKey, type SpaceMountRecord } from '../../../shared/space-mount'
import type { AppState } from '../store'
import type { DesktopSpatialPersistence } from './desktop-spatial-state'
import { createRetiredSourceReview } from './retired-source-projections'
import { readSavedMeshSource, savedMeshSources, type DeferredMeshSource } from './restore-mesh-sources'

type Publish = (update: Partial<Pick<AppState, 'mountedSpaceObservations' | 'mountedSpaceSessions'>>) => void
type Custody = Pick<ReturnType<typeof createSourceBindingLifecycle>, 'readerStarted' | 'readerReleased'>

/** Hooks may mount before hydration and overlap across windows. Keep ownership
 * with their actual subscriptions, independent of any cached Session facts. */
export function createSourceReaders(owner: () => Custody | undefined) {
  const readers = new Map<string, Set<AbortSignal>>()
  return {
    active: (key: string) => readers.has(key),
    track(target: SpaceMountRecord, signal: AbortSignal) {
      if (signal.aborted) return
      const key = spaceMountKey(target.reference)
      const current = readers.get(key)
      const group = current?.size ? current : new Set<AbortSignal>()
      if (group.has(signal)) return
      group.add(signal)
      readers.set(key, group)
      owner()?.readerStarted(key)
      signal.addEventListener('abort', () => {
        group.delete(signal)
        if (group.size) return
        // A React effect replacement in the same turn keeps foreground custody.
        queueMicrotask(() => {
          if (readers.get(key) !== group) return
          readers.delete(key)
          owner()?.readerReleased(target)
        })
      }, { once: true })
    }
  }
}

/** Workbench lifetime only. The queue owns read opportunities, never a
 * Session, a replacement route or a second copy of the observed facts. */
export function createSourceBindingLifecycle(get: () => AppState, publish: Publish, active = (_key: string) => false) {
  let local: ReturnType<typeof createRetiredSourceReview> | undefined
  let started = false, disposed = false, running = false, requested = false
  const released = new Map<string, DeferredMeshSource>()
  const readers = new Map<string, AbortController>()
  const waiting = new Map<string, DeferredMeshSource>()
  const tracked = new Map<string, DeferredMeshSource & Omit<MountedRead, 'tabId'>>()

  async function drain(initial: boolean) {
    if (disposed || !started) return
    if (running) { requested = true; return }
    running = true
    try {
      do {
        const retry = requested ? new Map([...waiting, ...released]) : released
        if (!initial && !retry.size) return
        const pending = savedMeshSources(get(), initial ? undefined : retry)
        if (requested) waiting.clear()
        requested = false
        released.clear()
        initial = false
        for (const [key, source] of pending) {
          tracked.set(key, { hostId: source.target.hostId, tabIds: [...source.tabs].map(tab => tab.id),
            phase: active(key) ? 'foreground' : 'reading', attempts: tracked.get(key)?.attempts ?? 0 })
        }
        const entries = pending.entries()
        async function worker() {
          for (const [key, source] of entries) {
            if (disposed) return
            const item = tracked.get(key)!
            if (active(key) || released.has(key)) continue
            const reader = new AbortController()
            readers.set(key, reader)
            item.attempts++
            try {
              const result = await readSavedMeshSource(key, source, get, publish, reader.signal)
              if (reader.signal.aborted) continue
              item.phase = result.phase
              if (result.retry) waiting.set(key, item)
            } finally {
              readers.delete(key)
              reader.abort()
            }
          }
        }
        await Promise.all([worker(), worker()])
      } while (!disposed && (requested || released.size))
    } finally { running = false }
  }

  function retry() {
    if (!started || disposed || (!waiting.size && !running)) return
    requested = true
    void drain(false).catch(error => get().reportError(error))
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
      released.delete(key)
      waiting.delete(key)
      const item = tracked.get(key)
      if (item) item.phase = 'foreground'
      readers.get(key)?.abort()
    },
    readerReleased(target: SpaceMountRecord) {
      const key = spaceMountKey(target.reference)
      if (disposed || active(key)) return
      const state = get(), observed = state.mountedSpaceObservations[key], sessions = state.mountedSpaceSessions[key]
      if (observed?.reading || sessions?.reading) publish({
        ...(observed?.reading ? { mountedSpaceObservations: { ...state.mountedSpaceObservations, [key]: { ...observed, reading: false } } } : {}),
        ...(sessions?.reading ? { mountedSpaceSessions: { ...state.mountedSpaceSessions, [key]: { ...sessions, reading: false } } } : {})
      })
      local?.readerReady(key)
      if (!started || !target.hostId.startsWith(meshSpaceSourcePrefix)) return
      // Only visit this source's saved tabs and those newly projected by its reader.
      const previous = tracked.get(key)
      const ids = new Set(previous?.hostId === target.hostId ? previous.tabIds : [])
      for (const tab of observed?.snapshot?.scope.tabs ?? []) {
        if (tab.zoneId && tab.workspaceId) ids.add(originalSourceTabProjectionId({ reference: target.reference,
          zoneId: tab.zoneId, workspaceId: tab.workspaceId }, tab.tabId))
      }
      if (!ids.size) return
      if (previous) previous.phase = 'released'
      released.set(key, { hostId: target.hostId, tabIds: [...ids] })
      if (!running) void drain(false).catch(error => get().reportError(error))
    },
    diagnostics(): MountedRead[] {
      const tabs = get().tabs
      return [...tracked.values()].flatMap(({ tabIds, phase, attempts }) =>
        tabIds.filter(id => tabs[id]).map(tabId => ({ tabId, phase, attempts })))
    },
    readerReady(key: string) { if (!disposed) local?.readerReady(key) },
    dispose() {
      disposed = true
      waiting.clear()
      released.clear()
      tracked.clear()
      for (const reader of readers.values()) reader.abort()
    }
  }
}
