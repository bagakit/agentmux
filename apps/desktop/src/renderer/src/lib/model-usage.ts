import type { AgentModelUsage, AgentSessionHistoryObservationHandle } from '@agentmux/core'
import { api } from './api'

export type UsageTarget = { hostId: string; agentSessionId: string; providerId: string; nativeSessionId: string }
export const usageWindow = 80

export async function readModelUsage(target: UsageTarget, signal: AbortSignal): Promise<AgentModelUsage> {
  const { hostId, agentSessionId, providerId, nativeSessionId } = target
  const page = await api.sessions.readHistory({ hostId, agentSessionId },
    { source: 'native', kind: 'model-usage', limit: usageWindow, maxBytes: 128 * 1024 }, { signal })
  signal.throwIfAborted()
  if (page.hostId !== hostId || page.agentSessionId !== agentSessionId || page.source !== 'native' ||
      page.nativeSource?.providerId !== providerId || page.nativeSource.nativeSessionId !== nativeSessionId) {
    throw new Error('The original native source could not be confirmed.')
  }
  if (page.kind !== 'model-usage' || !page.modelUsage) throw new Error('This Host does not report model usage.')
  return page.modelUsage
}

/** One reader for the visible Agent. Collapse a burst into one trailing read, including during I/O. */
export function observeModelUsage(target: UsageTarget, update: (usage: AgentModelUsage) => void, fail: (error: unknown) => void, disconnected: () => void) {
  const controller = new AbortController()
  const { signal } = controller
  let watch: AgentSessionHistoryObservationHandle | undefined
  let pending = false, dirty = false
  let timer: ReturnType<typeof setTimeout> | undefined
  function invalidate() {
    if (signal.aborted) return
    dirty = true
    if (!pending && timer === undefined) timer = setTimeout(read, 1000)
  }
  async function read() {
    timer = undefined
    if (signal.aborted) return
    pending = true
    dirty = false
    try {
      const report = await readModelUsage(target, signal)
      if (!signal.aborted) update(report)
    } catch (error) {
      if (!signal.aborted) fail(error)
    } finally {
      pending = false
      if (dirty) invalidate()
    }
  }
  const { hostId, agentSessionId } = target
  void api.sessions.observeHistory({ hostId, agentSessionId }, event => {
    if (signal.aborted || event.agentSessionId !== agentSessionId) return
    if (event.kind === 'unavailable') disconnected()
    invalidate()
  }, { signal }).then(handle => {
    if (signal.aborted) { handle.dispose(); return }
    if (handle.source.providerId !== target.providerId || handle.source.nativeSessionId !== target.nativeSessionId) {
      handle.dispose()
      disconnected()
      return
    }
    watch = handle
    // Reconcile changes between starting the first read and establishment of the watch.
    invalidate()
  }, () => { if (!signal.aborted) disconnected() })
  void read()
  return () => { controller.abort(); clearTimeout(timer); watch?.dispose() }
}
