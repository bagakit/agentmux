import { initialSourceRetryMs, sourceOpeningMs, sourceReadCode, transientSourceRead } from './source-read-policy'
import { sameSessionAuthority } from '@agentmux/core/space-sessions'
import type { SpaceSnapshot } from '@agentmux/core'
import { meshSpaceSourcePrefix } from '../../../shared/mesh-space-source'
import { spaceMountKey, type SpaceMountRecord } from '../../../shared/space-mount'
import type { MountedRead } from '../../../shared/desktop-focus-observation'
import type { AppState } from '../store'
import { api } from './api'
import { originalSourceProjectionAt, originalSourceSessionId } from './original-space-navigation'
import { mountedRunEvidence, observeMountedSessions } from './space-mount-sessions'
import { acceptsMountedSnapshot, mountedSpaceRegions, mountedSpaceTarget, type MountedSpaceObservation, type MountedSpaceRegion } from './space-mount-view'

type Saved = { membersDenied: boolean; target: SpaceMountRecord; before: MountedSpaceObservation | undefined; tabs: Set<AppState['tabs'][string]>; regions: Map<string, { tabId: string; sessionId: string; runId?: string; creationOperationId?: string }> }
type Checks = NonNullable<MountedSpaceObservation['recovery']>
function permissionDenied(error: unknown) {
  return sourceReadCode(error) === 'CONTROL_PERMISSION_DENIED'
}
function targetAt(state: AppState, key: string) {
  try { return mountedSpaceTarget(state.mountedSpaceInputs, key) } catch { return undefined }
}
export type DeferredMeshSource = { hostId: string; tabIds: string[] }
export function savedMeshSources(state: AppState, retry?: ReadonlyMap<string, DeferredMeshSource>) {
  const sources = new Map<string, Saved>()
  // On recovery only revisit mirrors deferred on that original route.
  const tabs = retry ? [...retry.values()].flatMap(({ tabIds }) => tabIds.map(id => state.tabs[id])) : Object.values(state.tabs)
  for (const tab of tabs) {
    if (!tab?.source) continue
    const key = spaceMountKey(tab.source.reference)
    const before = state.mountedSpaceObservations[key]
    if (retry && !retry.has(key)) continue
    const target = targetAt(state, key)
    if (!target?.hostId.startsWith(meshSpaceSourcePrefix) || retry && retry.get(key)?.hostId !== target.hostId) continue
    for (const surface of Object.values(tab.regions)) {
      if (surface.kind !== 'agent' || surface.phase !== 'attached') continue
      const ref = originalSourceProjectionAt(tab, tab.workspaceId, tab.id, surface.regionId)
      if (!ref?.agentSessionId || surface.sessionId !== originalSourceSessionId(tab.source, ref.tabId, ref.regionId, ref.agentSessionId)) continue
      let source = sources.get(key)
      if (!source) sources.set(key, source = { target, before, membersDenied: !!state.mountedSpaceSessions[key]?.accessDenied, tabs: new Set(), regions: new Map() })
      source.tabs.add(tab)
      source.regions.set(ref.regionId, { tabId: ref.tabId, sessionId: ref.agentSessionId, ...(ref.runId && { runId: ref.runId }),
        ...(ref.creationOperationId && { creationOperationId: ref.creationOperationId }) })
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
  const result = await api.spaceMounts.call('inspect', { hostId, reference, requestId: operationId }, signal).catch(error => permissionDenied(error) ? 'accessDenied' as const : undefined)
  if (result === 'accessDenied') return result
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
  const failed = (error: unknown) => {
    if (permissionDenied(error)) for (const id of pending.keys()) checks.set(id, 'accessDenied')
    finish()
  }
  const reader = await api.spaceMounts.sessions(source, event => {
    if (signal.aborted) return finish()
    if (event.type === 'error') return failed(event.error)
    const observation = event.observation
    if (observation.type !== 'member' || observation.state.status === 'pending') return
    try {
      const meta = observeMountedSessions(target, undefined, { observation, isCurrent: () => !signal.aborted })
      for (const occurrence of observation.occurrences ?? []) {
        const item = pending.get(occurrence.regionId)
        if (!item || observation.member.agentSessionId !== item.region.agentSessionId) continue
        const proof = mountedRunEvidence(snapshot, meta, item)
        if (checks.get(item.region.regionId) === 'creationUnknown') {
          // Only the first Run of the pinned operation explains a pending
          // view. A later Run of that Session must not take its place.
          const creation = observation.state.status === 'observed' && observation.state.session.creation
          if (proof === 'matched' && creation && creation.createOperationId === item.region.creationOperationId &&
              creation.createdRun?.runId === item.region.runId) checks.set(item.region.regionId, 'creationOpened')
          else if (proof === 'accessDenied') checks.set(item.region.regionId, proof)
        } else if (proof) checks.set(item.region.regionId, proof === 'matched' ? 'matchedAtRestore' : proof)
        pending.delete(item.region.regionId)
      }
      if (!pending.size) finish()
    } catch { finish() }
  }, signal).catch(failed)
  try { if (reader && !signal.aborted) await done } finally { reader?.dispose() }
}

async function readSaved({ target, regions, before, membersDenied }: Saved, signal: AbortSignal, needed: () => boolean) {
  const { hostId, reference } = target
  const read = () => api.spaceMounts.call('snapshot', { hostId, reference }, signal)
  // Route publication may follow Workbench hydration. Only a failed opening
  // can consume this second chance. Both attempts share the original deadline.
  const snapshot = await read().catch(async cause => {
    if (signal.aborted || !needed() || !transientSourceRead(sourceReadCode(cause))) throw cause
    await new Promise(resolve => setTimeout(resolve, initialSourceRetryMs))
    if (signal.aborted || !needed()) throw cause
    return read()
  })
  if (!needed() || !acceptsMountedSnapshot(target, snapshot) || !snapshot.scope.space) return
  const recovery: Checks = new Map(), runs: MountedSpaceRegion[] = [], requests: MountedSpaceRegion[] = []
  for (const item of mountedSpaceRegions(snapshot)) {
    const { region } = item, saved = regions.get(region.regionId)
    if (!saved || region.tabId !== saved.tabId || region.kind !== 'agent' || region.agentSessionId !== saved.sessionId) continue
    if (saved.runId && region.runId !== saved.runId) continue
    const prior = before?.recovery?.get(region.regionId)
    // An unresolved sibling does not reopen a denied read or renew a
    // historical proof. Revalidate the latter if the source has changed.
    if (membersDenied && region.runId) {
      recovery.set(region.regionId, 'accessDenied')
    } else if (prior === 'accessDenied' || (prior === 'matchedAtRestore' && before?.snapshot &&
        before.snapshot.revision === snapshot.revision && sameSessionAuthority(snapshot.source, before.snapshot.source))) {
      recovery.set(region.regionId, prior)
    } else if (!saved.runId &&
        (!saved.creationOperationId || saved.creationOperationId !== region.creationOperationId || region.association)) {
      // Older saved views have no creation identity. Keep a visible unknown
      // without accepting the Run or inspecting a replacement operation.
      recovery.set(region.regionId, region.creationOperationId || region.runId ? 'creationUnknown' : 'noRun')
    } else if (region.runId) {
      recovery.set(region.regionId, saved.runId ? 'runUnconfirmed' : 'creationUnknown')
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

// Do not consume an old result after a foreground read, route replacement,
// Tab reassignment or shutdown. Neither inspection nor retry edits the layout.
export async function readSavedMeshSource(key: string, source: Saved, get: () => AppState,
  publish: (patch: Pick<AppState, 'mountedSpaceObservations'>) => void, signal: AbortSignal):
    Promise<{ phase: MountedRead['phase']; retry: boolean }> {
  const needed = () => {
    const state = get()
    if (signal.aborted || state.mountedSpaceObservations[key] !== source.before ||
        targetAt(state, key) !== source.target) return false
    for (const tab of source.tabs) if (state.tabs[tab.id] !== tab) return false
    return true
  }
  if (!needed()) return { phase: 'superseded', retry: true }
  if (source.before?.accessDenied) return { phase: 'denied', retry: false }
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(sourceOpeningMs)])
  let denied = false
  const result = await readSaved(source, deadline, needed).catch(error => {
    denied = permissionDenied(error)
    return undefined
  })
  if (!needed()) return { phase: 'superseded', retry: true }
  const recovery: Checks = result?.recovery ?? new Map()
  if (!result) for (const id of source.regions.keys()) {
    const blocked = denied || source.before?.recovery?.get(id) === 'accessDenied'
    recovery.set(id, blocked ? 'accessDenied' : deadline.aborted ? 'sourceTimeout' : 'sourceUnavailable')
  }
  const previous = source.before?.lastPresentSnapshot
  const missing = { reading: false, recovery, ...(previous && { lastPresentSnapshot: previous }) }
  publish({ mountedSpaceObservations: { ...get().mountedSpaceObservations, [key]: result ?? missing } })
  if (!result) return { phase: denied ? 'denied' : deadline.aborted ? 'timeout' : 'unavailable', retry: !denied }
  return { phase: 'observed', retry: [...recovery.values()].some(check => check === 'runUnconfirmed' ||
    check === 'creationUnknown' || check === 'noRun' || check === 'sessionMissing') }
}
