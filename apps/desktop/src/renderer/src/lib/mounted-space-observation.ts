import type { DesktopWorkbenchObservation } from '../../../shared/client-observation'
import type { SpaceSnapshot } from '@agentmux/core'
import { acceptsMountedSnapshot, mountedSpaceRegions, mountedSpaceTarget, mountedSpaceInput, projectMountedSpaceView, type MountedSpaceRegion } from './space-mount-view'
import { mountedSessionFact, type MountedSessionObservation } from './space-mount-sessions'
import { originalSourceEntryForSelection, originalSourceProjectionAt, originalSourceSessionId, originalSourceRegionProjectionId, originalSourceTabProjectionId, originalSourceWorkspaceId,
  type OriginalSpaceSelectionState } from './original-space-navigation'
import { spaceMountKey } from '../../../shared/space-mount'
import { sourceRegionProjectionReference } from './workbench-tabs'
import { desktopElementVisible } from './desktop-presentation'

/** Compare only an already open reader's exact Source-local member. Expose
 * one match bit, never the source's Run ID, status, history or transport. */
export function matchesMountedRun(snapshot: SpaceSnapshot, metadata: MountedSessionObservation | undefined, item: MountedSpaceRegion) {
  const { region } = item, { runtimeId, ownerInstanceId } = snapshot.source
  const opening = metadata?.opening
  if (!opening || metadata?.error !== undefined || opening.revision !== snapshot.revision || opening.source.ownerInstanceId !== ownerInstanceId ||
      region.execution?.hostId !== 'local' || (region.execution.runtimeId ?? runtimeId) !== runtimeId ||
      region.association || !region.agentSessionId || !region.runId) return false
  // occurrence requires a non-stale, unique Region/creation on this exact owner and revision.
  const fact = mountedSessionFact(snapshot, metadata, item.key)
  const current = fact?.current, state = current?.state
  return fact?.occurrence?.agentRuntimeId === runtimeId && current?.isCurrent?.() &&
    state?.status === 'observed' && state.authority.runtimeId === runtimeId && state.authority.ownerInstanceId === ownerInstanceId &&
    state.session.hostId === 'local' && state.session.agentSessionId === region.agentSessionId && state.session.run.runId === region.runId
}

type SourceObservation = Pick<OriginalSpaceSelectionState, 'tabs' | 'mountedSpaceObservations'> &
  { mountedSpaceSessions?: Readonly<Record<string, MountedSessionObservation>> }

/** Read only confirmed occurrences from the already-observed original Core, even for a hidden Source. */
export function observeSourceTabProjections(input: SourceObservation) {
  const sourceTabProjections: NonNullable<DesktopWorkbenchObservation['sourceTabProjections']> = []
  const mountedRunMatches: NonNullable<DesktopWorkbenchObservation['desktop']['mountedRunMatches']> = []
  const mountedChecks: NonNullable<DesktopWorkbenchObservation['desktop']['mountedChecks']> = []
  const indexes = new Map<string, Map<string, ReturnType<typeof mountedSpaceRegions>[number]>>()
  const occurrence = (tabId: string, regionId: string) => JSON.stringify([tabId, regionId])
  for (const tab of Object.values(input.tabs ?? {})) {
    const source = tab.source
    if (!source || tab.id !== originalSourceTabProjectionId(source, source.tabId) || tab.workspaceId !== originalSourceWorkspaceId(source)) continue
    const key = spaceMountKey(source.reference), observed = input.mountedSpaceObservations?.[key], snapshot = observed?.snapshot
    if (!snapshot && observed?.recovery) {
      for (const surface of Object.values(tab.regions)) {
        const ref = originalSourceProjectionAt(tab, tab.workspaceId, tab.id, surface.regionId)
        const check = ref && observed.recovery.get(ref.regionId)
        if (check === 'sourceTimeout' || check === 'sourceUnavailable')
          mountedChecks.push({ tabId: tab.id, regionId: surface.regionId, check })
      }
    }
    if (!snapshot?.scope.space || observed?.reading || observed?.error || !acceptsMountedSnapshot(source, snapshot)) continue
    let index = indexes.get(key)
    if (!index) {
      index = new Map(mountedSpaceRegions(snapshot).map(item => [occurrence(item.tab.tabId, item.region.regionId), item]))
      indexes.set(key, index)
    }
    const surfaces = Object.values(tab.regions), regions = [], matches = []
    for (const surface of surfaces) {
      const reference = sourceRegionProjectionReference(surface)
      if (!reference || spaceMountKey(reference.reference) !== key || reference.zoneId !== source.zoneId ||
          reference.workspaceId !== source.workspaceId || reference.tabId !== source.tabId ||
          surface.regionId !== originalSourceRegionProjectionId(source, reference.regionId)) break
      const original = index.get(occurrence(reference.tabId, reference.regionId))
      // An unavailable Source Region occupies a Launcher-shaped placeholder with its original kind.
      const projectedKind = surface.kind === 'launcher' ? surface.sourceUnavailable?.kind ?? surface.kind : surface.kind
      if (!original || original.tab.zoneId !== source.zoneId || original.tab.workspaceId !== source.workspaceId ||
          original.tab.regionIds.length !== surfaces.length || !original.tab.regionIds.includes(reference.regionId) || projectedKind !== original.region.kind ||
          (original.region.agentSessionId ?? undefined) !== reference.agentSessionId ||
          (original.region.runId ?? undefined) !== reference.runId) break
      const matched = observed?.error === undefined && surface.kind === 'agent' && surface.phase === 'attached' && reference.agentSessionId &&
        surface.sessionId === originalSourceSessionId(source, source.tabId, reference.regionId, reference.agentSessionId) &&
        matchesMountedRun(snapshot, input.mountedSpaceSessions?.[key], original)
      if (matched) matches.push({ tabId: tab.id, regionId: surface.regionId })
      regions.push({ regionId: surface.regionId, sourceRegionId: reference.regionId })
    }
    if (!regions.length || regions.length !== surfaces.length || new Set(regions.map(region => region.sourceRegionId)).size !== regions.length) continue
    const { runtimeId, spaceId } = source.reference
    for (const match of matches) mountedRunMatches.push(match)
    for (const region of regions) {
      const check = observed?.recovery?.get(region.sourceRegionId)
      if (check) mountedChecks.push({ tabId: tab.id, regionId: region.regionId, check })
    }
    sourceTabProjections.push({ tabId: tab.id, workspaceId: tab.workspaceId,
      source: { runtimeId, spaceId, ownerInstanceId: snapshot.source.ownerInstanceId, revision: snapshot.revision,
        zoneId: source.zoneId, workspaceId: source.workspaceId, tabId: source.tabId }, regions })
  }
  return { sourceTabProjections, mountedRunMatches, mountedChecks }
}

/** Display facts only. The original Core selection and Session authority remain separate. */
export function observeMountedSpaceWindow(input: OriginalSpaceSelectionState): DesktopWorkbenchObservation['mountedSpace'] {
  const key = originalSourceEntryForSelection(input)?.key
  const unknown = { target: null, selection: null, presentation: 'unknown' as const, input: { kind: 'unknown' as const } }
  if (key === undefined) return input.workbenchSpaceSelection?.spaceId && input.workbenchSpaceSelection.zoneId ? unknown : null
  if (typeof key !== 'string') return unknown
  let target: ReturnType<typeof mountedSpaceTarget>, selection: NonNullable<DesktopWorkbenchObservation['mountedSpace']>['selection'] = null
  try { target = mountedSpaceTarget(input.mountedSpaceInputs, key) } catch { return unknown }
  if (!target) return unknown
  try {
    const entry = mountedSpaceInput(input.mountedSpaceInputs, key), observed = input.mountedSpaceObservations?.[key]
    const snapshot = observed?.snapshot?.scope.space === null ? observed.lastPresentSnapshot ?? observed.snapshot : observed?.snapshot
    selection = (snapshot ? projectMountedSpaceView(entry?.view, snapshot) : entry?.view)?.selection ?? null
  } catch { /* Unreadable private view cannot erase its separately readable source target. */ }
  const fact: NonNullable<DesktopWorkbenchObservation['mountedSpace']> = {
    target: { hostId: target.hostId, reference: { runtimeId: target.reference.runtimeId, spaceId: target.reference.spaceId } }, selection, presentation: 'unknown', input: { kind: 'unknown' }
  }
  if (typeof document === 'undefined') return fact
  const matches = [...document.querySelectorAll<HTMLElement>('[data-original-source-space]')].filter(node => node.dataset.originalSourceSpace === key)
  if (matches.length !== 1) return { ...fact, presentation: matches.length ? 'unknown' : 'pending' }
  const root = matches[0]!, visible = desktopElementVisible(root)
  fact.presentation = visible ? 'visible' : 'hidden'
  const active = root.ownerDocument.activeElement
  if (!active || !root.contains(active)) fact.input = { kind: 'none' }
  else {
    const element = active as HTMLElement, kind = element.tagName === 'TEXTAREA' ? 'textarea' : element.tagName === 'INPUT' ? 'input' : element.isContentEditable ? 'content-editable' : 'other'
    fact.input = { kind, connected: element.isConnected, visible: desktopElementVisible(element), inert: !!element.closest('[inert]') }
  }
  return fact
}

/** Address the current view without requiring a terminal attachment or input focus.
 * Never decode a carrier, Session or Run from caller-provided text. */
export function observeMessageProjection(state: OriginalSpaceSelectionState,
  target: import('@agentmux/core').AgentMessageSpatialTarget): import('@agentmux/core').AgentMessageProjection | null {
  const matches = target.kind === 'tab' ? [state.tabs?.[target.tabId]]
    : Object.values(state.tabs ?? {}).filter(tab => Object.hasOwn(tab.regions, target.regionId))
  const tab = matches[0]
  if (matches.length !== 1 || !tab?.source || target.kind === 'tab' && tab.id !== target.tabId) return null
  const key = spaceMountKey(tab.source.reference)
  const mount = mountedSpaceTarget(state.mountedSpaceInputs, key)
  const snapshot = state.mountedSpaceObservations?.[key]?.snapshot
  if (!mount || !snapshot?.scope.space || !acceptsMountedSnapshot(mount, snapshot)) return null
  // One carrier is saved per Space. Its navigation target can move to another
  // Zone while this Tab stays attached. originalSourceProjectionAt checks each
  // requested occurrence and Core confirms its live membership before signing.
  const { reference: { runtimeId, spaceId }, zoneId, workspaceId, tabId } = tab.source
  const regions = []
  for (const displayRegionId of target.kind === 'tab' ? Object.keys(tab.regions) : [target.regionId]) {
    const surface = tab.regions[displayRegionId]
    const reference = originalSourceProjectionAt(tab, tab.workspaceId, tab.id, displayRegionId)
    if (!surface || surface.regionId !== displayRegionId || !reference) return null
    if (surface.kind === 'agent') {
      if (surface.phase !== 'attached' || !reference.agentSessionId ||
          surface.sessionId !== originalSourceSessionId(tab.source, tabId, reference.regionId, reference.agentSessionId)) return null
    } else if (reference.agentSessionId || surface.kind === 'launcher' && surface.sourceUnavailable?.kind === 'agent') return null
    regions.push({ regionId: reference.regionId, displayRegionId, agentSessionId: reference.agentSessionId ?? null, runId: reference.runId ?? null })
  }
  const fence = { runtimeId, ownerInstanceId: snapshot.source.ownerInstanceId }
  return regions.length ? { hostId: mount.hostId, fence, spaceId, zoneId, workspaceId, tabId, regions } : null
}
