import { meshSpaceSourcePrefix } from '../../../shared/mesh-space-source'
import type { SpaceMountRecord, SpaceMountEvent, SpaceMountSessionsEvent } from '../../../shared/space-mount'
import type { AppState } from '../store'
import { api } from './api'
import { observeSpaceSource } from './space-source-reader'

/** Share only the original Space. A member failure cannot evict a healthy
 * topology subscription, or grant another attempt to a denied operation. */
export function openMountedSpaceReader(target: SpaceMountRecord, signal: AbortSignal,
  { observeSpaceMount: observe, observeSpaceMountSessions: members }: Pick<AppState, 'observeSpaceMount' | 'observeSpaceMountSessions'>,
  views: () => SpaceMountRecord[] = () => [target]) {
  const { hostId, reference: { runtimeId, spaceId } } = target
  const source = { hostId, reference: { runtimeId, spaceId } }
  const mesh = hostId.startsWith(meshSpaceSourcePrefix)
  const issue = (error: unknown, code: string) => ({
    error: error instanceof Error ? error.message : String(error), accessDenied: code === 'CONTROL_PERMISSION_DENIED'
  })
  const snapshot = (snapshot: Extract<SpaceMountEvent, { type: 'snapshot' }>['snapshot']) =>
    observe(views(), { snapshot, reading: false, error: undefined, accessDenied: false })
  const space = observeSpaceSource(signal, (publish: (event: SpaceMountEvent) => void, attempt) => {
    observe(target, { reading: true, accessDenied: false })
    return api.spaceMounts.watch(source, publish, attempt)
  }, snapshot, event => snapshot(event.snapshot),
  (error, code) => observe(target, { reading: false, ...issue(error, code) }), mesh)
  const sessions = observeSpaceSource(signal, (publish: (event: SpaceMountSessionsEvent) => void, attempt) => {
    members(target, { begin: true })
    return api.spaceMounts.sessions(source, publish, attempt)
  }, opening => members(target, { opening }),
  (event, isCurrent) => members(target, { observation: event.observation, isCurrent }),
  (error, code) => members(target, issue(error, code)), mesh)
  if (!mesh) {
    const off = api.sessions.onEvent(({ hostId: observed, event }) => {
      if (observed !== hostId || signal.aborted) return
      if (event.type === 'connection-state' && event.state === 'restored' ||
          event.type === 'session-observation-state' && event.observation.state === 'ready') {
        space.ready()
        sessions.ready()
      }
    }, { kind: 'host-observation', hostId })
    signal.addEventListener('abort', off, { once: true })
  }
  return {
    status: { space: space.status, sessions: sessions.status },
    refresh() { space.refresh(); sessions.refresh() }
  }
}
