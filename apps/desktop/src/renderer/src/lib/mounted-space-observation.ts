import type { DesktopWorkbenchObservation } from '../../../shared/client-observation'
import { acceptsMountedSnapshot, mountedSpaceRegions, mountedSpaceTarget, mountedSpaceInput, projectMountedSpaceView } from './space-mount-view'
import { originalSourceEntryForSelection, originalSourceRegionProjectionId, originalSourceTabProjectionId, originalSourceWorkspaceId,
  type OriginalSpaceSelectionState } from './original-space-navigation'
import { spaceMountKey } from '../../../shared/space-mount'
import { sourceRegionProjectionReference } from './workbench-tabs'
import { desktopElementVisible } from './desktop-presentation'

/** Read only confirmed occurrences from the already-observed original Core, even for a hidden Source. */
export function observeSourceTabProjections(input: Pick<OriginalSpaceSelectionState, 'tabs' | 'mountedSpaceObservations'>): NonNullable<DesktopWorkbenchObservation['sourceTabProjections']> {
  const result: NonNullable<DesktopWorkbenchObservation['sourceTabProjections']> = []
  const indexes = new Map<string, Map<string, ReturnType<typeof mountedSpaceRegions>[number]>>()
  const occurrence = (tabId: string, regionId: string) => JSON.stringify([tabId, regionId])
  for (const tab of Object.values(input.tabs ?? {})) {
    const source = tab.source
    if (!source || tab.id !== originalSourceTabProjectionId(source, source.tabId) || tab.workspaceId !== originalSourceWorkspaceId(source)) continue
    const key = spaceMountKey(source.reference), observed = input.mountedSpaceObservations?.[key], snapshot = observed?.snapshot
    if (!snapshot?.scope.space || observed?.reading || observed?.error || !acceptsMountedSnapshot(source, snapshot)) continue
    let index = indexes.get(key)
    if (!index) {
      index = new Map(mountedSpaceRegions(snapshot).map(item => [occurrence(item.tab.tabId, item.region.regionId), item]))
      indexes.set(key, index)
    }
    const surfaces = Object.values(tab.regions), regions = []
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
      regions.push({ regionId: surface.regionId, sourceRegionId: reference.regionId })
    }
    if (!regions.length || regions.length !== surfaces.length || new Set(regions.map(region => region.sourceRegionId)).size !== regions.length) continue
    const { runtimeId, spaceId } = source.reference
    result.push({ tabId: tab.id, workspaceId: tab.workspaceId,
      source: { runtimeId, spaceId, ownerInstanceId: snapshot.source.ownerInstanceId, revision: snapshot.revision,
        zoneId: source.zoneId, workspaceId: source.workspaceId, tabId: source.tabId }, regions })
  }
  return result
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
