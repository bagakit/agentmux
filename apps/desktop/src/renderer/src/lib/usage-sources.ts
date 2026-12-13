import type { SessionSnapshot } from '../../../shared/contracts'
import { readModelUsage, type UsageTarget } from './model-usage'

type Scope = { hostId?: string; executorId?: string; providerId?: string }

/** Session aliases are display identities. One native owner per Host and Provider
 * can contribute once. Attribution to an executor requires exclusive ownership. */
export function usageSources(sessions: readonly SessionSnapshot[], scope: Scope, cutoffs?: ReadonlyMap<string, number>) {
  const selected = new Map<string, { updated: number; target: UsageTarget }>()
  const ambiguous = new Set<string>()
  let unknown = 0, shared = 0
  for (const session of sessions) {
    if (session.kind !== 'agent') continue
    const { hostId, agentSessionId } = session.control
    const { providerId, nativeHandle: source, semanticStatus: status } = session
    if (scope.hostId && hostId !== scope.hostId || scope.providerId && providerId !== scope.providerId) continue
    const matches = !scope.executorId || session.executorId === scope.executorId
    const since = cutoffs?.get(hostId)
    if (matches && since !== undefined && Math.max(session.updatedAt, session.agentSessionUpdatedAt, status?.observedAt ?? 0) < since &&
        status?.state !== 'working' && status?.state !== 'waiting' && status?.state !== 'blocked' &&
        !(session.processState === 'running' && !status)) continue
    if (source?.kind !== 'provider' || source.providerId !== providerId || session.nativeSourceObservation) {
      if (matches) unknown++
      continue
    }
    const key = JSON.stringify([hostId, providerId, source.sessionId])
    if (!matches) ambiguous.add(key)
    else if (!selected.has(key) || selected.get(key)!.updated < session.updatedAt) {
      selected.set(key, { updated: session.updatedAt, target: { hostId, agentSessionId, providerId, nativeSessionId: source.sessionId } })
    }
  }
  for (const key of ambiguous) if (selected.delete(key)) shared++
  const targets = [...selected.values()].sort((a, b) => b.updated - a.updated).map(entry => entry.target)
  return { targets, shared, unknown }
}

/** Bound concurrent Host work, isolate failed reads and stop scheduling on release. */
export async function* readUsageSources(targets: UsageTarget[], signal: AbortSignal) {
  for (let i = 0; i < targets.length; i += 2) {
    signal.throwIfAborted()
    const batch = targets.slice(i, i + 2)
    const results = await Promise.allSettled(batch.map(async target =>
      ({ usage: await readModelUsage(target, signal), receivedAt: Date.now(), target })))
    signal.throwIfAborted()
    yield* results
  }
}
