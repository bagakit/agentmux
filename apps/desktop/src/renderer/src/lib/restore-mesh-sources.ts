import type { SpaceSnapshot } from '@agentmux/core'
import { meshSpaceSourcePrefix } from '../../../shared/mesh-space-source'
import { spaceMountKey, type SpaceMountRecord } from '../../../shared/space-mount'
import type { AppState } from '../store'
import { api } from './api'
import { matchesMountedRun } from './mounted-space-observation'
import { originalSourceProjectionAt, originalSourceSessionId } from './original-space-navigation'
import { observeMountedSessions } from './space-mount-sessions'
import { acceptsMountedSnapshot, mountedSpaceRegions, mountedSpaceTarget, type MountedSpaceObservation, type MountedSpaceRegion } from './space-mount-view'

type Saved = { target: SpaceMountRecord; regions: Map<string, { tabId: string; sessionId: string; runId?: string }> }
type Checks = NonNullable<MountedSpaceObservation['recovery']>
function targetAt(state: AppState, key: string) {
  try { return mountedSpaceTarget(state.mountedSpaceInputs, key) } catch { return undefined }
}
function savedSources(state: AppState) {
  const sources = new Map<string, Saved>()
  for (const tab of Object.values(state.tabs)) {
    if (!tab.source) continue
    const key = spaceMountKey(tab.source.reference)
    if (state.mountedSpaceObservations[key] || state.mountedSpaceSessions[key]) continue
    const target = targetAt(state, key)
    if (!target?.hostId.startsWith(meshSpaceSourcePrefix)) continue
    for (const surface of Object.values(tab.regions)) {
      if (surface.kind !== 'agent' || surface.phase !== 'attached') continue
      const ref = originalSourceProjectionAt(tab, tab.workspaceId, tab.id, surface.regionId)
      if (!ref?.agentSessionId || surface.sessionId !== originalSourceSessionId(tab.source, ref.tabId, ref.regionId, ref.agentSessionId)) continue
      let source = sources.get(key)
      if (!source) sources.set(key, source = { target, regions: new Map() })
      source.regions.set(ref.regionId, { tabId: ref.tabId, sessionId: ref.agentSessionId, ...(ref.runId && { runId: ref.runId }) })
    }
  }
  return sources
}

// A pending creation has no Run to match. Read its own admission, never
// continue/reissue it or use a similarly named Session from another route.
async function admission(target: SpaceMountRecord, { region }: MountedSpaceRegion, signal: AbortSignal) {
  const operationId = region.creationOperationId
  if (!operationId || region.association) return 'noRun'
  const { hostId, reference } = target
  const result = await api.spaceMounts.call('inspect', { hostId, reference, requestId: operationId }, signal).catch(() => undefined)
  const request = result?.request, report = request?.report, agent = report?.agent
  if (!request?.known || request.operationId !== operationId || report?.operationId !== operationId ||
      agent?.createOperationId !== operationId || agent.agentSessionId !== region.agentSessionId) return 'creationUnknown'
  return report.outcome === 'retired' ? 'creationRetired' : report.outcome === 'opened' ? 'creationOpened' : 'creationUnknown'
}

async function members(target: SpaceMountRecord, snapshot: SpaceSnapshot, items: MountedSpaceRegion[], checks: Checks, signal: AbortSignal) {
  // Project only terminal observations for the requested occurrences. A slow
  // sibling must not invalidate an exact point-in-time match or keep it live.
  const pending = new Map(items.map(item => [item.region.regionId, item]))
  let finish!: () => void
  const done = new Promise<void>(resolve => { finish = resolve })
  signal.addEventListener('abort', finish, { once: true })
  const source = { hostId: target.hostId, reference: target.reference }
  const reader = await api.spaceMounts.sessions(source, event => {
    if (signal.aborted || event.type === 'error') return finish()
    const observation = event.observation
    if (observation.type !== 'member' || observation.state.status === 'pending') return
    try {
      const meta = observeMountedSessions(target, undefined, { observation, isCurrent: () => !signal.aborted })
      for (const occurrence of observation.occurrences ?? []) {
        const item = pending.get(occurrence.regionId)
        if (!item || observation.member.agentSessionId !== item.region.agentSessionId) continue
        if (matchesMountedRun(snapshot, meta, item)) checks.set(item.region.regionId, 'matchedAtRestore')
        pending.delete(item.region.regionId)
      }
      if (!pending.size) finish()
    } catch { finish() }
  }, signal)
  try { if (!signal.aborted) await done } finally { reader.dispose() }
}

async function readSaved({ target, regions }: Saved, signal: AbortSignal, needed: () => boolean) {
  const { hostId, reference } = target
  const read = () => api.spaceMounts.call('snapshot', { hostId, reference }, signal)
  // Route publication may follow Workbench hydration. Only a failed opening
  // can consume this second chance. Both attempts share the original deadline.
  const snapshot = await read().catch(async cause => {
    if (signal.aborted || !needed() || !['MESH_LINK_UNAVAILABLE', 'CONTROL_UNAVAILABLE', 'RUNTIME_OWNER_CHANGED'].includes(cause?.code)) throw cause
    await new Promise(resolve => setTimeout(resolve, 1000))
    if (signal.aborted || !needed()) throw cause
    return read()
  })
  if (!needed() || !acceptsMountedSnapshot(target, snapshot) || !snapshot.scope.space) return
  const recovery: Checks = new Map(), runs: MountedSpaceRegion[] = [], requests: MountedSpaceRegion[] = []
  for (const item of mountedSpaceRegions(snapshot)) {
    const { region } = item, saved = regions.get(region.regionId)
    if (!saved || region.tabId !== saved.tabId || region.kind !== 'agent' || region.agentSessionId !== saved.sessionId ||
        (region.runId ?? undefined) !== saved.runId) continue
    if (region.runId) {
      recovery.set(region.regionId, 'runUnconfirmed')
      runs.push(item)
    } else {
      recovery.set(region.regionId, 'noRun')
      requests.push(item)
    }
  }
  await Promise.allSettled([
    ...(runs.length ? [members(target, snapshot, runs, recovery, signal)] : []),
    (async () => {
      for (const item of requests) {
        if (signal.aborted) break
        recovery.set(item.region.regionId, await admission(target, item, signal))
      }
    })()
  ])
  return { snapshot, lastPresentSnapshot: snapshot, reading: false, recovery }
}

/** One bounded read per dormant original Space. Main validates the full Mesh
 * locator. No navigation, private layout rewrite or retained Session reader. */
export async function restoreMeshSources(get: () => AppState, publish: (patch: Pick<AppState, 'mountedSpaceObservations'>) => void, signal: AbortSignal) {
  const pending = savedSources(get()).entries()
  async function worker() {
    for (const [key, source] of pending) {
      if (signal.aborted) return
      const needed = () => {
        const state = get()
        return !state.mountedSpaceObservations[key] && !state.mountedSpaceSessions[key] &&
          targetAt(state, key)?.hostId === source.target.hostId
      }
      if (!needed()) continue
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(15000)])
      const result = await readSaved(source, deadline, needed).catch(() => undefined)
      if (signal.aborted || !needed()) continue
      const recovery: Checks = new Map()
      if (!result) for (const id of source.regions.keys()) recovery.set(id, deadline.aborted ? 'sourceTimeout' : 'sourceUnavailable')
      publish({ mountedSpaceObservations: { ...get().mountedSpaceObservations, [key]: result ?? { reading: false, recovery } } })
    }
  }
  await Promise.all([worker(), worker()])
}
