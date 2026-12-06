import { fileSourceWorkspace } from './file-source-workspace'
import { spatialAgentOpenRecord, type AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import type { SpaceSnapshot } from '@agentmux/core'
import { spaceSessionExecutionRuntime } from '@agentmux/core/space-sessions'
import type { AgentMuxDesktopSpaceSelection } from '@agentmux/core/control'
import { folderDirectoryFacts } from '@agentmux/core/space-folder-resources'
import type { FolderSpaceResource } from '@agentmux/core/space-folder'
import { createWorkbenchViewLayout, closeWorkbenchRegion, regionIds, splitWorkbenchRegion, removeTab as removeTabOccurrence, addTabOccurrence, createWorkspaceLayout, activateTab as activateLayoutTab, EVEN_SPLIT_RATIO,
  type WorkspaceLayout, type WorkbenchViewLayout } from '@agentmux/layout'
import type { AppConfig, WorkspaceRecord, FileDocument } from '../../../shared/contracts'
import type { SourceAgentLocation, SpaceMountRecord, SpaceMountView } from '../../../shared/space-mount'
import { originalFolderSpaces, spaceMountKey } from '../../../shared/space-mount'
import { mountedSpaceInput, mountedSpaceInputs, mountedSpaceRegions, mountedRegionKey, acceptsMountedSnapshot, mountedSpaceTarget, editMountedSpaceInput, type MountedSpaceInput } from './space-mount-view'
import { documentKey, sourceRegionProjectionReference, type WorkbenchTab, type WorkbenchNavigationTab, type FileWorkbenchSurface, fileDocumentKey } from './workbench-tabs'
import type { LauncherSourceExecution } from './launcher-source'
import type { OrdinaryMemberReference, OrdinarySpaceMember } from './ordinary-space-member'

import type { SourceFilesInputs } from './source-files-workbench'
import { emptySourceFilesInputs } from './source-files-workbench'

export type OriginalSpaceLocation = {
  target: SpaceMountRecord
  resource?: FolderSpaceResource | undefined
  occurrence?: { tabId: string; regionId: string; displayWorkspaceId?: string | undefined; groupId?: string | undefined } | undefined
}
export type OriginalSpaceSelectionState = {
  config: AppConfig | null | undefined
  activeWorkspaceId?: string | null | undefined
  workbenchSpaceSelection?: (AgentMuxDesktopSpaceSelection & { sourceRuntimeId?: string }) | null | undefined
  sourceFilesInputs?: SourceFilesInputs | undefined
  mountedSpaceInputs?: unknown
  mountedSpaceObservations?: Record<string, import('./space-mount-view').MountedSpaceObservation> | undefined
  tabs?: Readonly<Record<string, WorkbenchTab>> | undefined
  closingWorkbenchViews?: Readonly<Record<string, unknown>>
  dirtyDocuments?: Readonly<Record<string, boolean>>
  documents?: Readonly<Record<string, FileDocument>>
  documentIssues?: Readonly<Record<string, unknown>>
}
export type OriginalSourceEntry = { key: string; target: SpaceMountRecord; input: MountedSpaceInput | undefined; issue?: string | undefined }

const sourceWorkspacePrefix = 'original-source-workspace:'
const sourceTabPrefix = 'original-source-tab:'
const sourceRegionPrefix = 'original-source-region:'
const sourceGroupPrefix = 'original-source-group:'
type SourceProjectionLocation = Pick<SpaceMountRecord, 'reference' | 'zoneId' | 'workspaceId'> & Partial<Pick<SpaceMountRecord, 'hostId'>>
const qualified = (prefix: string, target: SourceProjectionLocation, id: string) => prefix + JSON.stringify([target.reference.runtimeId, target.reference.spaceId, target.zoneId, id])
export const originalSourceWorkspaceId = (target: SourceProjectionLocation) => qualified(sourceWorkspacePrefix, target, target.workspaceId)
export const originalSourceTabProjectionId = (target: SourceProjectionLocation, tabId: string) => qualified(sourceTabPrefix, target, tabId)
export const originalSourceRegionProjectionId = (target: SourceProjectionLocation, regionId: string) => qualified(sourceRegionPrefix, target, regionId)
export const originalSourceGroupProjectionId = (target: SpaceMountRecord, groupId: string) => qualified(sourceGroupPrefix, target, groupId)
export const originalSourceDisplayGroup = (position: NonNullable<SourceAgentLocation['position']>) => JSON.stringify([position.displayWorkspaceId, position.groupId])
export const isOriginalSourceWorkspaceProjection = (workspaceId: string) => workspaceId.startsWith(sourceWorkspacePrefix)
/** A projected Workspace is a private display address. Its local catalog deliberately has no original Zone. */
export function originalSourceProjectionAt(tab: WorkbenchNavigationTab | undefined, workspaceId: string, tabId: string, regionId: string) {
  const source = tab?.source, region = sourceRegionProjectionReference(tab?.regions[regionId])
  if (!source || !region || tab?.workspaceId !== workspaceId || tab.id !== tabId ||
    originalSourceWorkspaceId(source) !== workspaceId || originalSourceTabProjectionId(source, source.tabId) !== tabId ||
    region.tabId !== source.tabId || originalSourceWorkspaceId(region) !== workspaceId ||
    originalSourceRegionProjectionId(region, region.regionId) !== regionId) return undefined
  return region
}
type SourceProjectionState = { tabs: Record<string, Pick<WorkbenchTab, 'workspaceId' | 'source'>>; layouts: Record<string, WorkspaceLayout> }
export function preserveOriginalSourceProjection<C extends SourceProjectionState, R extends { tabs: C['tabs']; layouts: Record<string, WorkspaceLayout> }>(current: C, restored: R): R {
  const tabs = Object.fromEntries(Object.entries(current.tabs).filter(([, tab]) => tab.source)) as C['tabs']
  const workspaceIds = new Set([...Object.values(tabs).map(tab => tab.workspaceId), ...Object.keys(current.layouts).filter(isOriginalSourceWorkspaceProjection)])
  const layouts = Object.fromEntries(Object.entries(current.layouts).filter(([workspaceId]) => workspaceIds.has(workspaceId)))
  return { ...restored, tabs: { ...restored.tabs, ...tabs }, layouts: { ...restored.layouts, ...layouts } }
}
const sourceAddress = (target: SpaceMountRecord, tabId: string) => ({ reference: { ...target.reference }, zoneId: target.zoneId, workspaceId: target.workspaceId, tabId })

function projectRegionLayout(layout: WorkbenchViewLayout, target: SpaceMountRecord): WorkbenchViewLayout {
  const region = (regionId: string) => originalSourceRegionProjectionId(target, regionId)
  const node = (current: WorkbenchViewLayout['root']): WorkbenchViewLayout['root'] => current.type === 'leaf'
    ? { ...current, regionId: region(current.regionId) }
    : { ...current, first: node(current.first), second: node(current.second) }
  const activeRegionId = layout.activeRegionId
  return { ...layout, root: node(layout.root), activeRegionId: activeRegionId ? region(activeRegionId) : activeRegionId }
}
function projectWorkspaceLayout(layout: WorkspaceLayout, target: SpaceMountRecord): WorkspaceLayout {
  const tab = (tabId: string) => originalSourceTabProjectionId(target, tabId)
  const group = (groupId: string) => originalSourceGroupProjectionId(target, groupId)
  const node = (current: WorkspaceLayout['root']): WorkspaceLayout['root'] => current.type === 'leaf'
    ? { ...current, groupId: group(current.groupId) }
    : { ...current, first: node(current.first), second: node(current.second) }
  return { ...layout, root: node(layout.root), activeGroupId: group(layout.activeGroupId),
    groups: layout.groups.map(item => ({ ...item, id: group(item.id), activeTabId: item.activeTabId ? tab(item.activeTabId) : null,
      tabOrder: item.tabOrder.map(tab), recentTabIds: item.recentTabIds.map(tab) })) }
}
function sourceViewLayout(snapshot: Pick<SpaceSnapshot, 'scope'>, target: SpaceMountRecord, tabId: string): WorkbenchViewLayout {
  const regionIds = snapshot.scope.tabs.find(tab => tab.tabId === tabId)?.regionIds ?? []
  const first = regionIds[0]
  if (!first) return createWorkbenchViewLayout(originalSourceRegionProjectionId(target, 'unavailable'))
  let layout = createWorkbenchViewLayout(originalSourceRegionProjectionId(target, first))
  for (const regionId of regionIds.slice(1)) layout = splitWorkbenchRegion(layout, layout.activeRegionId, 'right', originalSourceRegionProjectionId(target, regionId))
  return layout
}
function projectedSourceTab(target: SpaceMountRecord, snapshot: Pick<SpaceSnapshot, 'scope'>, tabId: string, layout: WorkbenchViewLayout,
  retainedRegions: WorkbenchTab['regions'] = {}): WorkbenchTab | undefined {
  const tab = snapshot.scope.tabs.find(candidate => candidate.tabId === tabId && candidate.zoneId === target.zoneId && candidate.workspaceId === target.workspaceId)
  if (!tab) return undefined
  const id = originalSourceTabProjectionId(target, tabId), workspaceId = originalSourceWorkspaceId(target), source = sourceAddress(target, tabId)
  const wanted = new Set([...tab.regionIds.map(regionId => originalSourceRegionProjectionId(target, regionId)), ...Object.keys(retainedRegions)])
  for (const regionId of regionIds(layout.root)) if (!wanted.has(regionId)) {
    layout = closeWorkbenchRegion(layout, regionId) ?? sourceViewLayout(snapshot, target, tabId)
  }
  const shown = new Set(regionIds(layout.root))
  for (const regionId of wanted) if (!shown.has(regionId)) layout = splitWorkbenchRegion(layout, layout.activeRegionId, 'right', regionId)
  const regions: WorkbenchTab['regions'] = { ...retainedRegions }
  for (const originalRegionId of tab.regionIds) {
    const region = snapshot.scope.regions.find(candidate => candidate.tabId === tabId && candidate.regionId === originalRegionId)
    if (!region) continue
    const regionId = originalSourceRegionProjectionId(target, originalRegionId), source = { ...sourceAddress(target, tabId), regionId: originalRegionId,
      ...(region.agentSessionId ? { agentSessionId: region.agentSessionId } : {}), ...(region.runId ? { runId: region.runId } : {}) }
    const base = { regionId, workspaceId, source }
    if (region.kind === 'agent' && region.agentSessionId) regions[regionId] = { ...base, kind: 'agent', phase: 'attached',
      sessionId: originalSourceSessionId(target, tabId, originalRegionId, region.agentSessionId) }
    else if (region.kind === 'terminal' && region.runId) regions[regionId] = { ...base, kind: 'terminal', phase: 'attached',
      sessionId: JSON.stringify(['space-terminal', target.reference.runtimeId, region.runId]) }
    else if (region.kind === 'file' && region.file) regions[regionId] = { ...base, kind: 'file',
      workspaceId: originalSourceFileWorkspaceId(target, region.file.workspaceId), path: region.file.path }
    else if (region.kind === 'launcher') regions[regionId] = { ...base, kind: 'launcher' }
    else regions[regionId] = { ...base, kind: 'launcher', sourceUnavailable: { kind: region.kind,
      issue: 'This original Surface cannot be controlled through the ordinary local owner. Its source reference and private input are retained.' } }
  }
  return { id, workspaceId, titleRegionId: tab.regionIds[0] ? originalSourceRegionProjectionId(target, tab.regionIds[0]) : '', layout, regions,
    source, space: { spaceId: target.reference.spaceId, zoneId: target.zoneId }, ...(tab.name === null ? {} : { name: tab.name }) }
}
function legacyLauncherId(target: SpaceMountRecord) { return 'original-source-launcher:' + JSON.stringify([target.reference.runtimeId, target.reference.spaceId, target.zoneId]) }

/** Reconcile only view state. Original Core snapshots never enter the observer Core graph or Session map. */
export function reconcileOriginalSourceProjection<T extends OriginalSpaceSelectionState & {
  tabs: Record<string, WorkbenchTab>; layouts: Record<string, WorkspaceLayout>; activeWorkspaceId?: string | null | undefined
}>(state: T, target: SpaceMountRecord, snapshot: Pick<SpaceSnapshot, 'scope'>, originalPosition?: SourceAgentLocation['position']): Partial<T> {
  const key = spaceMountKey(target.reference), workspaceId = originalSourceWorkspaceId(target), currentLayout = state.layouts[workspaceId]
  let savedView: SpaceMountView | undefined
  try { savedView = (mountedSpaceInput(state.mountedSpaceInputs, key) as (MountedSpaceInput & { view?: SpaceMountView }) | undefined)?.view } catch { savedView = undefined }
  const sourceTabs = snapshot.scope.tabs.filter(tab => tab.zoneId === target.zoneId && tab.workspaceId === target.workspaceId)
  const wanted = new Set(sourceTabs.map(tab => originalSourceTabProjectionId(target, tab.tabId)))
  const launcherId = originalSourceLauncherTabId(target)
  const retainedLaunchers = Object.values(state.tabs).filter(tab => tab.workspaceId === workspaceId &&
    tab.source?.tabId.startsWith('new-work:') && tab.id === originalSourceTabProjectionId(target, tab.source.tabId) &&
    Object.values(tab.regions).some(surface => surface.kind === 'launcher' && surface.source &&
      privateLauncherPair(tab.source!.tabId, surface.source.regionId, target.zoneId)))
  // A Source write can finish while the common close still reviews newer local
  // input. Keep that original workface until its existing document owner settles it.
  const retained = Object.values(state.tabs).filter(tab => tab.source && spaceMountKey(tab.source.reference) === key &&
    tab.source.zoneId === target.zoneId && tab.source.workspaceId === target.workspaceId && (state.closingWorkbenchViews?.[tab.id] ||
      Object.values(tab.regions).some(surface => surface.kind === 'file' && (state.dirtyDocuments?.[fileDocumentKey(surface)] ||
        state.documentIssues?.[fileDocumentKey(surface)] && state.documents?.[fileDocumentKey(surface)]))))
  if (!currentLayout && savedView?.tabLayouts[legacyLauncherId(target)] && !retainedLaunchers.some(tab => tab.id === launcherId)) {
    const tabId = 'new-work:' + target.zoneId, source = sourceAddress(target, tabId), regionId = 'new-work'
    retainedLaunchers.push({ id: launcherId, workspaceId, titleRegionId: originalSourceRegionProjectionId(target, regionId),
      layout: projectRegionLayout(savedView.tabLayouts[legacyLauncherId(target)]!, target),
      regions: { [originalSourceRegionProjectionId(target, regionId)]: { regionId: originalSourceRegionProjectionId(target, regionId), kind: 'launcher', workspaceId,
        source: { ...source, regionId } } }, source, space: { spaceId: target.reference.spaceId, zoneId: target.zoneId }, name: 'New work' })
  }
  const requestedGroup = originalPosition?.spaceId === target.reference.spaceId && originalPosition.zoneId === target.zoneId
    ? originalSourceGroupProjectionId(target, originalSourceDisplayGroup(originalPosition)) : undefined
  const initialLayout = currentLayout ?? (savedView ? projectWorkspaceLayout(savedView.composition, target) : createWorkspaceLayout(requestedGroup ?? originalSourceGroupProjectionId(target, 'original-group'), sourceTabs.map(tab => originalSourceTabProjectionId(target, tab.tabId))))
  let composition = initialLayout
  const privateIds = new Set([...retainedLaunchers, ...retained].map(tab => tab.id))
  for (const group of initialLayout.groups) for (const tabId of group.tabOrder) if (!wanted.has(tabId) && !privateIds.has(tabId)) composition = removeTabOccurrence(composition, group.id, tabId)
  for (const tab of sourceTabs) {
    const id = originalSourceTabProjectionId(target, tab.tabId)
    if (!composition.groups.some(group => group.tabOrder.includes(id))) composition = addTabOccurrence(composition, composition.activeGroupId, id) ?? composition
  }
  for (const id of privateIds) if (!composition.groups.some(group => group.tabOrder.includes(id))) composition = addTabOccurrence(composition, composition.activeGroupId, id) ?? composition
  if (requestedGroup && originalPosition) {
    const tabId = originalSourceTabProjectionId(target, originalPosition.tabId)
    if (wanted.has(tabId)) {
      const placed = addTabOccurrence(composition, requestedGroup, tabId)
      if (placed) composition = placed
      else {
        const added = createWorkspaceLayout(requestedGroup, [tabId])
        composition = { ...composition, root: { type: 'split', direction: 'horizontal', ratio: EVEN_SPLIT_RATIO, first: composition.root, second: added.root },
          groups: [...composition.groups, ...added.groups] }
      }
    }
  }
  const tabs = Object.fromEntries(Object.entries(state.tabs).filter(([, tab]) => !(tab.source && tab.source.reference.runtimeId === target.reference.runtimeId &&
    tab.source.reference.spaceId === target.reference.spaceId && tab.source.zoneId === target.zoneId && tab.source.workspaceId === target.workspaceId && !privateIds.has(tab.id))))
  for (const tab of sourceTabs) {
    const id = originalSourceTabProjectionId(target, tab.tabId), existing = state.tabs[id]
    const layout = existing?.layout ?? (savedView?.tabLayouts[tab.tabId] ? projectRegionLayout(savedView.tabLayouts[tab.tabId]!, target) : sourceViewLayout(snapshot, target, tab.tabId))
    const held = retained.find(tab => tab.id === id)
    const retainedRegions = held ? Object.fromEntries(Object.entries(held.regions).filter(([, surface]) => {
      const source = sourceRegionProjectionReference(surface)
      return source && !snapshot.scope.regions.some(region => region.tabId === tab.tabId && region.regionId === source.regionId)
    })) : {}
    const projected = projectedSourceTab(target, snapshot, tab.tabId, layout, retainedRegions)
    if (projected) tabs[id] = projected
  }
  for (const tab of retainedLaunchers) tabs[tab.id] = tab
  for (const tab of retained) if (!tabs[tab.id]) tabs[tab.id] = tab
  const selection = state.workbenchSpaceSelection
  const selectedHere = selection?.sourceRuntimeId === target.reference.runtimeId && selection.spaceId === target.reference.spaceId && selection.zoneId === target.zoneId
  const activeGroup = composition.groups.find(group => group.id === composition.activeGroupId)
  const activeTabId = selection?.tabId == null ? activeGroup?.activeTabId ?? activeGroup?.tabOrder.find(id => tabs[id]) : undefined
  const selectedTab = selectedHere && selection ? selection.tabId ? tabs[selection.tabId] : activeTabId ? tabs[activeTabId] : undefined : undefined
  const selectedGroup = selectedTab ? composition.groups.find(group => group.id === selection?.groupId && group.tabOrder.includes(selectedTab.id))
    ?? composition.groups.find(group => group.tabOrder.includes(selectedTab.id)) : undefined
  const selectedRegion = selectedTab && selection ? selection.regionId && selectedTab.regions[selection.regionId] ? selection.regionId : selectedTab.layout.activeRegionId : null
  if (selectedTab && selectedGroup && (composition.activeGroupId !== selectedGroup.id || selectedGroup.activeTabId !== selectedTab.id)) composition = activateLayoutTab(composition, selectedGroup.id, selectedTab.id)
  const tabId = selectedTab?.id ?? null, groupId = selectedGroup?.id ?? null
  const nextSelection = selectedHere && selection && (selection.workspaceId !== workspaceId || selection.tabId !== tabId ||
    selection.groupId !== groupId || selection.regionId !== selectedRegion) ? { ...selection, workspaceId, tabId, groupId, regionId: selectedRegion } : selection
  const mountedSpaceInputs = savedView ? editMountedSpaceInput(state.mountedSpaceInputs, key, current => {
    const { view: _migrated, ...retained } = current as MountedSpaceInput & { view?: SpaceMountView }
    return retained
  }) : state.mountedSpaceInputs
  return { tabs, layouts: { ...state.layouts, [workspaceId]: composition }, mountedSpaceInputs,
    ...(selectedHere || state.activeWorkspaceId === workspaceId ? { activeWorkspaceId: workspaceId } : {}),
    ...(nextSelection !== selection ? { workbenchSpaceSelection: nextSelection } : {}) } as Partial<T>
}

const readableEntryCache = new WeakMap<object, Map<string, OriginalSourceEntry | undefined>>()
const selectionEntryCache = new WeakMap<object, Map<string, OriginalSourceEntry | undefined>>()
function cached<T extends object>(store: WeakMap<object, Map<string, OriginalSourceEntry | undefined>>, value: T, key: string, read: () => OriginalSourceEntry | undefined) {
  let values = store.get(value)
  if (!values) { values = new Map(); store.set(value, values) }
  if (values!.has(key)) return values!.get(key)
  const result = read()
  values!.set(key, result)
  return result
}
function readableEntry(value: unknown, key: string): OriginalSourceEntry | undefined {
  if (!value || typeof value !== 'object') return undefined
  return cached(readableEntryCache, value, key, () => {
    try {
      const target = mountedSpaceTarget(value, key)
      if (!target) return undefined
      try { return { key, target, input: mountedSpaceInput(value, key) } }
      catch (cause) { return { key, target, input: undefined, issue: cause instanceof Error ? cause.message : String(cause) } }
    } catch { return undefined }
  })
}
export function originalSourceEntryForSelection(state: Pick<OriginalSpaceSelectionState, 'workbenchSpaceSelection' | 'mountedSpaceInputs'>, workspaceId = state.workbenchSpaceSelection?.workspaceId): OriginalSourceEntry | undefined {
  const choice = state.workbenchSpaceSelection
  if (!choice || !workspaceId) return undefined
  try {
    if (isOriginalSourceWorkspaceProjection(workspaceId)) {
      if (choice.workspaceId !== workspaceId) return undefined
      // Older Focus choices lost some parent fields. The qualified address identifies
      // the exact saved locator, never a Host or a Session inferred from a path.
      let runtimeId = choice.sourceRuntimeId, spaceId = choice.spaceId
      if (!runtimeId || !spaceId) {
        const address: unknown = JSON.parse(workspaceId.slice(sourceWorkspacePrefix.length))
        if (!Array.isArray(address) || address.length !== 4 || !address.every(value => typeof value === 'string' && value)) return undefined
        runtimeId ??= address[0]
        spaceId ??= address[1]
      }
      if (!runtimeId || !spaceId) return undefined
      const entry = readableEntry(state.mountedSpaceInputs, spaceMountKey({ runtimeId, spaceId }))
      return entry && (!choice.zoneId || choice.zoneId === entry.target.zoneId) &&
        originalSourceWorkspaceId(entry.target) === workspaceId ? entry : undefined
    }
    if (!choice.spaceId || !choice.zoneId) return undefined
    const cacheKey = JSON.stringify([choice.spaceId, choice.zoneId, workspaceId, choice.sourceRuntimeId ?? null])
    const read = () => {
      const matches = Object.keys(mountedSpaceInputs(state.mountedSpaceInputs)).flatMap(key => {
        const entry = readableEntry(state.mountedSpaceInputs, key)
        return entry && entry.target.reference.runtimeId !== '' && (!choice.sourceRuntimeId || entry.target.reference.runtimeId === choice.sourceRuntimeId) &&
          entry.target.reference.spaceId === choice.spaceId && entry.target.zoneId === choice.zoneId &&
          entry.target.workspaceId === workspaceId ? [entry] : []
      })
      return matches.length === 1 ? matches[0] : undefined
    }
    return state.mountedSpaceInputs && typeof state.mountedSpaceInputs === 'object'
      ? cached(selectionEntryCache, state.mountedSpaceInputs, cacheKey, read) : read()
  } catch { return undefined }
}
export function originalSourceEntryByKey(state: Pick<OriginalSpaceSelectionState, 'mountedSpaceInputs'>, key: string): OriginalSourceEntry | undefined {
  return readableEntry(state.mountedSpaceInputs, key)
}
function sameRawRegion(local: WorkbenchTab['regions'][string], original: AgentMuxSpatialGraph['regions'][number]): boolean {
  if (local.kind !== original.kind) return false
  if (original.kind === 'agent') return local.kind === 'agent' && local.sessionId === original.agentSessionId
  if (original.kind === 'file') return local.kind === 'file' && local.path === original.file?.path && local.workspaceId === original.file?.workspaceId
  return true
}

/** A raw persisted occurrence is ordinary only when its exact locator and current graph still agree. */
export function originalRawSourceOccurrenceConfirmed(state: OriginalSpaceSelectionState, graph: AgentMuxSpatialGraph | null | undefined,
  choice = state.workbenchSpaceSelection, requireCurrentGroup = true): boolean {
  if (!graph || !choice?.sourceRuntimeId || !choice.spaceId || !choice.zoneId || isOriginalSourceWorkspaceProjection(choice.workspaceId)) return false
  const entry = originalSourceEntryByKey(state, spaceMountKey({ runtimeId: choice.sourceRuntimeId, spaceId: choice.spaceId }))
  if (!entry || entry.target.hostId !== 'local' || entry.target.zoneId !== choice.zoneId || entry.target.workspaceId !== choice.workspaceId ||
    !graph.bindings.some(binding => binding.spaceId === choice.spaceId && binding.zoneId === choice.zoneId)) return false
  const folderRuntimes = new Set(folderDirectoryFacts(graph).folders.filter(fact => fact.spaceId === choice.spaceId && fact.zoneId === choice.zoneId &&
    fact.resource.id === choice.workspaceId).map(fact => fact.runtimeId))
  if (folderRuntimes.size > 1 || folderRuntimes.size === 1 && !folderRuntimes.has(choice.sourceRuntimeId)) return false
  if (choice.tabId === null && choice.groupId === null && choice.regionId === null) return folderRuntimes.size === 1
  if (!choice.tabId || !choice.groupId || !choice.regionId) return false
  const scope = sourceGraphSnapshot(entry.target, graph)
  if (!scope) return false
  const tab = scope.scope.tabs.find(candidate => candidate.tabId === choice.tabId && candidate.zoneId === choice.zoneId && candidate.workspaceId === choice.workspaceId)
  const region = scope.scope.regions.find(candidate => candidate.tabId === choice.tabId && candidate.regionId === choice.regionId)
  const localTab = state.tabs?.[choice.tabId], localSurface = localTab?.regions[choice.regionId]
  return Boolean((!localTab || !localTab.source && localSurface && !sourceRegionProjectionReference(localSurface) && region && sameRawRegion(localSurface, region)) &&
    tab?.regionIds.includes(choice.regionId) && region &&
    (!requireCurrentGroup || graph.layouts[choice.workspaceId]?.groups.some(group => group.id === choice.groupId && group.tabOrder.includes(choice.tabId!))))
}
function graphFolder(target: SpaceMountRecord, graph: AgentMuxSpatialGraph | null | undefined, workspaceId: string): FolderSpaceResource | undefined {
  if (!graph) return undefined
  const scope = sourceGraphSnapshot(target, graph)
  const direct = scope ? snapshotResource(target, scope, workspaceId) : undefined
  if (direct) return direct
  const matches = folderDirectoryFacts(graph).folders.filter(fact => fact.runtimeId === target.reference.runtimeId && fact.spaceId === target.reference.spaceId &&
    fact.zoneId === target.zoneId && fact.resource.id === workspaceId)
  return matches.length === 1 ? matches[0]!.resource : undefined
}
export function originalSourceScopeFromGraph(target: SpaceMountRecord, graph: AgentMuxSpatialGraph): Pick<SpaceSnapshot, 'reference' | 'scope'> | undefined {
  const folderRuntimes = new Set(folderDirectoryFacts(graph).folders.filter(fact => fact.spaceId === target.reference.spaceId && fact.zoneId === target.zoneId && fact.resource.id === target.workspaceId).map(fact => fact.runtimeId))
  if (folderRuntimes.size > 1 || folderRuntimes.size === 1 && !folderRuntimes.has(target.reference.runtimeId)) return undefined
  const folderConfirmed = folderRuntimes.size === 1
  const space = graph.spaces.find(candidate => candidate.spaceId === target.reference.spaceId)
  const bindings = graph.bindings.filter(binding => binding.spaceId === target.reference.spaceId), zoneIds = new Set(bindings.map(binding => binding.zoneId))
  if (!space || !zoneIds.has(target.zoneId)) return undefined
  const zones = graph.zones.filter(zone => zoneIds.has(zone.zoneId))
  if (!zones.some(zone => zone.zoneId === target.zoneId && zone.workspaceId === target.workspaceId)) return undefined
  const tabs = graph.tabs.filter(tab => tab.zoneId !== null && zoneIds.has(tab.zoneId)).filter(tab => {
    if (folderConfirmed) return true
    return tab.regionIds.some(regionId => {
      const region = graph.regions.find(candidate => candidate.tabId === tab.tabId && candidate.regionId === regionId)
      if (region?.creationOperationId) {
        try { return spatialAgentOpenRecord(graph, region.creationOperationId)?.placement?.runtimeId === target.reference.runtimeId }
        catch { return false }
      }
      return region?.kind === 'launcher' && region.execution?.runtimeId === target.reference.runtimeId
    })
  })
  if (!folderConfirmed && !tabs.length) return undefined
  const tabIds = new Set(tabs.map(tab => tab.tabId))
  return { reference: { ...target.reference }, scope: { space, zones, tabs, regions: graph.regions.filter(region => tabIds.has(region.tabId)), bindings } }
}
function snapshotResource(target: SpaceMountRecord, snapshot: Pick<SpaceSnapshot, 'reference' | 'scope'> | undefined, workspaceId = target.workspaceId): FolderSpaceResource | undefined {
  if (!snapshot || snapshot.reference.runtimeId !== target.reference.runtimeId || snapshot.reference.spaceId !== target.reference.spaceId) return undefined
  const space = snapshot.scope.space, zones = snapshot.scope.zones.filter(zone => zone.workspaceId === workspaceId && snapshot.scope.bindings.some(binding => binding.spaceId === target.reference.spaceId && binding.zoneId === zone.zoneId))
  const zone = workspaceId === target.workspaceId ? zones.find(zone => zone.zoneId === target.zoneId) : zones.length === 1 ? zones[0] : undefined
  if (!space || space.kind !== 'folder' || !zone || zone.hostId === null || zone.directoryPath === null) return undefined
  return { id: workspaceId, hostId: zone.hostId, path: zone.directoryPath, name: space.name, kind: zone.kind === 'worktree' ? 'worktree' : 'folder',
    ...(space.directoryPath !== zone.directoryPath ? { repoPath: space.directoryPath } : {}), ...(zone.branch ? { branch: zone.branch } : {}) }
}
export function originalSpaceResource(state: OriginalSpaceSelectionState, target: SpaceMountRecord, workspaceId = target.workspaceId, graph?: AgentMuxSpatialGraph | null): FolderSpaceResource | undefined {
  const entry = originalSourceEntryByKey(state, spaceMountKey(target.reference))
  const resource = graphFolder(target, graph, workspaceId)
  if (resource) return resource
  const observation = state.mountedSpaceObservations?.[spaceMountKey(target.reference)]
  const observed = snapshotResource(target, observation?.snapshot ?? observation?.lastPresentSnapshot, workspaceId)
  if (observed) return observed
  return entry?.input?.resource && entry.input.resource.id === workspaceId ? entry.input.resource : undefined
}
const sourceFilePrefix = 'original-source-file:'
export function originalSourceFileWorkspaceId(target: SpaceMountRecord, workspaceId = target.workspaceId): string {
  return sourceFilePrefix + JSON.stringify([target.reference.runtimeId, target.reference.spaceId, workspaceId])
}
export function isOriginalSourceFileWorkspace(workspaceId: string): boolean { return workspaceId.startsWith(sourceFilePrefix) }
function rawSourceFileWorkspaceId(workspaceId: string): string | undefined {
  if (!workspaceId.startsWith(sourceFilePrefix)) return undefined
  try { const parsed = JSON.parse(workspaceId.slice(sourceFilePrefix.length)); return Array.isArray(parsed) && parsed.length === 3 && parsed.every(value => typeof value === 'string') ? parsed[2] : undefined }
  catch { return undefined }
}
export function originalSourceFileSurface(state: OriginalSpaceSelectionState, tabId: string, regionId?: string): FileWorkbenchSurface | undefined {
  if (!regionId) return undefined
  const surface = state.tabs?.[tabId]?.regions[regionId]
  return surface?.kind === 'file' && surface.source ? surface : undefined
}
export function hasOriginalSourceFileSurface(state: OriginalSpaceSelectionState, workspaceId: string, path: string): boolean {
  return Object.values(state.tabs ?? {}).some(tab => tab.source && Object.values(tab.regions).some(surface =>
    surface.kind === 'file' && surface.workspaceId === workspaceId && surface.path === path))
}
/** The Files pane can show another exact binding without adopting its Session or changing the selected Tab. */
export function originalFilesSibling(state: OriginalSpaceSelectionState, workspaceId: string) {
  if (!isOriginalSourceWorkspaceProjection(workspaceId) || workspaceId === state.workbenchSpaceSelection?.workspaceId) return undefined
  const selected = originalSourceEntryForSelection(state)
  const snapshot = selected && state.mountedSpaceObservations?.[selected.key]?.snapshot
  const space = snapshot?.scope.space
  if (!selected || !snapshot || !space || !acceptsMountedSnapshot(selected.target, snapshot)) return undefined
  const folders = originalFolderSpaces(selected.target.hostId, selected.target.reference.runtimeId, { ...snapshot.scope, spaces: [space] })
  const active = folders.find(f => f.target.zoneId === selected.target.zoneId && f.target.workspaceId === selected.target.workspaceId)
  return active && folders.find(f => originalSourceWorkspaceId(f.target) === workspaceId &&
    f.resource.hostId === active.resource.hostId && f.resource.path === active.resource.path)
}

/** Presentation resource only. The original Core owns the path and every file authority. */
export function originalSpaceWorkspace(state: OriginalSpaceSelectionState, workspaceId: string | null, graph?: AgentMuxSpatialGraph | null): WorkspaceRecord | undefined {
  if (!workspaceId) return undefined
  const fileWorkspace = fileSourceWorkspace(workspaceId)
  if (fileWorkspace) return fileWorkspace
  const choice = state.workbenchSpaceSelection
  const configured = state.config?.workspaces.find(workspace => workspace.id === workspaceId)
  if (configured && !choice?.sourceRuntimeId && !isOriginalSourceWorkspaceProjection(workspaceId) && !rawSourceFileWorkspaceId(workspaceId)) return configured
  if (choice?.sourceRuntimeId && choice.workspaceId === workspaceId && !isOriginalSourceWorkspaceProjection(workspaceId) &&
    !originalRawSourceOccurrenceConfirmed(state, graph)) return undefined
  const selected = originalSourceEntryForSelection(state)
  if (selected) {
    const sibling = originalFilesSibling(state, workspaceId)
    if (sibling) return { ...sibling.resource, hostId: sibling.target.hostId, id: workspaceId, kind: sibling.resource.kind === 'worktree' ? 'worktree' : 'folder' }
    const projected = workspaceId === originalSourceWorkspaceId(selected.target)
    const rawWorkspaceId = rawSourceFileWorkspaceId(workspaceId) ?? (projected ? selected.target.workspaceId : workspaceId)
    const resource = originalSpaceResource(state, selected.target, rawWorkspaceId, graph)
    if (!resource) return undefined
    const configured = state.config?.workspaces.find(workspace => workspace.id === resource.id && workspace.path === resource.path &&
      (workspace.repoPath ?? workspace.path) === (resource.repoPath ?? resource.path) && (workspace.hostId === resource.hostId || workspace.hostId === selected.target.hostId))
    if (configured && !projected) return configured
    return { ...resource, id: projected ? workspaceId : resource.id, kind: resource.kind === 'worktree' ? 'worktree' : 'folder', hostId: selected.target.hostId }
  }
  if (rawSourceFileWorkspaceId(workspaceId)) return undefined
  return configured
}
export function ensureOriginalSourceFilesInput(state: OriginalSpaceSelectionState, workspaceId: string, graph?: AgentMuxSpatialGraph | null): SourceFilesInputs {
  const current = state.sourceFilesInputs ?? emptySourceFilesInputs()
  const rawWorkspaceId = rawSourceFileWorkspaceId(workspaceId)
  if (!rawWorkspaceId) return current
  const selected = originalSourceEntryForSelection(state)
  if (!selected) return current
  if (current.selections[workspaceId]) return current
  const resource = originalSpaceResource(state, selected.target, rawWorkspaceId, graph)
  if (!resource) return current
  return { ...current, selections: { ...current.selections, [workspaceId]: {
    workspace: { id: rawWorkspaceId, hostId: selected.target.hostId, path: resource.path }, target: { hostId: selected.target.hostId, reference: selected.target.reference },
    selection: { kind: 'directory', path: resource.path, registration: { hostId: selected.target.hostId, reference: selected.target.reference,
      zoneId: selected.target.zoneId, workspaceId: selected.target.workspaceId } } } } }
}

export const originalSourceLauncherRegionId = 'new-work'
export function originalSourceLauncherTabId(target: SpaceMountRecord): string {
  return originalSourceTabProjectionId(target, 'new-work:' + target.zoneId)
}
// Only this window owns these empty launchers. Already saved singleton addresses
// still identify their own drafts, even after more launchers have been opened.
function privateLauncherPair(tabId: string, regionId: string, zoneId: string) {
  return (regionId === originalSourceLauncherRegionId || regionId.startsWith('new-work:')) && tabId === regionId + ':' + zoneId
}
export function originalSourceLauncherExecution(state: OriginalSpaceSelectionState, tabId: string | undefined, regionId: string | undefined, graph?: AgentMuxSpatialGraph | null): LauncherSourceExecution | undefined {
  const entry = originalSourceEntryForSelection(state)
  if (!entry || !tabId || !regionId) return undefined
  const tab = state.tabs?.[tabId], surface = tab?.regions[regionId], source = tab?.source
  if (!source || !surface?.source || source.reference.runtimeId !== entry.target.reference.runtimeId || source.reference.spaceId !== entry.target.reference.spaceId ||
    source.zoneId !== entry.target.zoneId || source.workspaceId !== entry.target.workspaceId || surface.kind !== 'launcher') return undefined
  const resource = originalSpaceResource(state, entry.target, source.workspaceId, graph)
  if (!resource) return undefined
  const synthetic = privateLauncherPair(source.tabId, surface.source.regionId, source.zoneId)
  if (!synthetic) {
    const key = entry.key, snapshot = state.mountedSpaceObservations?.[key]?.snapshot ?? state.mountedSpaceObservations?.[key]?.lastPresentSnapshot
    const originalTab = snapshot?.scope.tabs.find(tab => tab.tabId === source.tabId && tab.zoneId === source.zoneId && tab.workspaceId === source.workspaceId && tab.regionIds.includes(surface.source!.regionId))
    const region = snapshot?.scope.regions.find(region => region.tabId === source.tabId && region.regionId === surface.source!.regionId)
    if (!snapshot || !originalTab || region?.kind !== 'launcher') return undefined
  }
  return { project: { id: originalSourceWorkspaceId(entry.target), hostId: entry.target.hostId, path: resource.path, ...(resource.repoPath ? { repoPath: resource.repoPath } : {}) }, target: entry.target,
    agentTarget: { hostId: resource.hostId, runtimeId: entry.target.reference.runtimeId } }
}

const sourceSessionPrefix = 'original-source-member:'
export function isOriginalSourceSession(id: string | null): id is `${typeof sourceSessionPrefix}${string}` {
  return id?.startsWith(sourceSessionPrefix) ?? false
}
/** Canonical draft/queue owner: execution identity, never a movable Space/Tab/Region presentation address. */
export function originalSourceInputOwnerKey(runtimeId: string, agentSessionId: string): string {
  return JSON.stringify([runtimeId, agentSessionId])
}
export function originalSourceSessionId(target: SpaceMountRecord, tabId: string, regionId: string, agentSessionId: string): string {
  return sourceSessionPrefix + JSON.stringify([target.reference.runtimeId, target.reference.spaceId, tabId, regionId, agentSessionId])
}
type OriginalSourceSnapshot = Pick<SpaceSnapshot, 'reference' | 'scope'>
function sourceObservation(state: OriginalSpaceSelectionState, key: string): SpaceSnapshot | undefined {
  const observation = state.mountedSpaceObservations?.[key]
  return observation?.snapshot?.scope.space === null ? observation.lastPresentSnapshot ?? observation.snapshot : observation?.snapshot
}
const unconfirmedSourceMember: OrdinarySpaceMember = Object.freeze({ kind: 'unconfirmed', issue: 'The original Source member occurrence is not confirmed. Its Region and unsent input are retained; no local Session was selected.' })
const sourceGraphCache = new WeakMap<AgentMuxSpatialGraph, Map<string, OriginalSourceSnapshot | undefined>>()
function sourceGraphSnapshot(target: SpaceMountRecord, graph: AgentMuxSpatialGraph): OriginalSourceSnapshot | undefined {
  const key = JSON.stringify([target.reference.runtimeId, target.reference.spaceId, target.zoneId, target.workspaceId])
  let entries = sourceGraphCache.get(graph)
  if (!entries) { entries = new Map(); sourceGraphCache.set(graph, entries) }
  if (entries.has(key)) return entries.get(key)
  const snapshot = originalSourceScopeFromGraph(target, graph)
  entries.set(key, snapshot)
  return snapshot
}
const sourceMemberCache = new WeakMap<OriginalSourceSnapshot, {
  regions: Map<string, ReturnType<typeof mountedSpaceRegions>[number]>
  zones: Set<string>
  members: Map<string, OrdinarySpaceMember>
}>()
export function originalSourceMember(state: OriginalSpaceSelectionState, reference: OrdinaryMemberReference, graph?: AgentMuxSpatialGraph | null): OrdinarySpaceMember | undefined {
  if (!isOriginalSourceSession(reference.sessionId)) return undefined
  const tab = state.tabs?.[reference.tabId], surface = tab?.regions[reference.regionId]
  if (!tab || surface?.kind !== 'agent' || surface.sessionId !== reference.sessionId) return unconfirmedSourceMember
  const source = originalSourceProjectionAt(tab, tab.workspaceId, reference.tabId, reference.regionId)
  if (!source?.agentSessionId) return unconfirmedSourceMember
  const { tabId, regionId, agentSessionId } = source
  const key = spaceMountKey(source.reference), entry = originalSourceEntryByKey(state, key)
  if (!entry || originalSourceWorkspaceId(entry.target) !== tab.workspaceId ||
    originalSourceSessionId(entry.target, tabId, regionId, agentSessionId) !== reference.sessionId) return unconfirmedSourceMember
  const observed = sourceObservation(state, key)
  if (observed && !acceptsMountedSnapshot(entry.target, observed)) return unconfirmedSourceMember
  const snapshot = observed ?? (graph ? sourceGraphSnapshot(entry.target, graph) : undefined)
  if (!snapshot?.scope.space) return unconfirmedSourceMember
  let cache = sourceMemberCache.get(snapshot)
  if (!cache) {
    const spaceId = snapshot.reference.spaceId
    cache = { regions: new Map(mountedSpaceRegions(snapshot).map(member => [member.key, member])),
      zones: new Set(snapshot.scope.bindings.filter(binding => binding.spaceId === spaceId).map(binding => binding.zoneId)), members: new Map() }
    sourceMemberCache.set(snapshot, cache)
  }
  const cacheKey = JSON.stringify([entry.target.hostId, tab.workspaceId, reference.sessionId])
  const prior = cache.members.get(cacheKey)
  if (prior) return prior
  const presentation = cache.regions.get(mountedRegionKey(snapshot.reference, tabId, regionId))
  const region = presentation?.region, execution = region?.execution, creationOperationId = region?.creationOperationId
  const runtimeId = spaceSessionExecutionRuntime(snapshot.reference.runtimeId, execution)
  // A Source-local execution can use the original Run-fenced member protocol without
  // a creation pin. A foreign executor still needs its actual Source admission.
  if (!presentation || !cache.zones.has(source.zoneId) || presentation.tab.zoneId !== source.zoneId ||
    presentation.tab.workspaceId !== source.workspaceId || presentation.zone?.workspaceId !== source.workspaceId ||
    !presentation.tab.regionIds.includes(regionId) || region?.kind !== 'agent' || region.association ||
    region.agentSessionId !== agentSessionId || !execution || !runtimeId ||
    (execution.hostId === 'local' ? runtimeId !== snapshot.reference.runtimeId : !creationOperationId)) return unconfirmedSourceMember
  const member: OrdinarySpaceMember = { kind: 'foreign', source: entry.target, presentation,
    ...(creationOperationId ? { creationOperationId } : {}),
    metadataMember: { hostId: execution.hostId, runtimeId, agentSessionId },
    member: { hostId: entry.target.hostId, target: { reference: entry.target.reference, regionId, runtimeId, agentSessionId,
      expectedRun: { runId: region.runId ?? '' },
      ...(creationOperationId ? { expectedAdmission: { kind: 'creation', operationId: creationOperationId } } : {}) } } }
  cache.members.set(cacheKey, member)
  return member
}

export function originalSourceActionUnavailable(state: OriginalSpaceSelectionState, workspaceId: string, action: string, tab?: WorkbenchTab): Error | undefined {
  const source = tab?.workspaceId === workspaceId ? tab.source : originalSourceEntryForSelection(state, workspaceId)
  return source
    ? Error(`The original Source ${action} is unavailable here. Use the original Core controls; the local workface was not changed.`)
    : undefined
}

/** Initial Source window data only; ordinary WorkspaceWorkbench owns the actual Region tree. */
export function sourceTabLayout(regionIds: readonly string[]) {
  const first = regionIds[0]
  if (!first) return undefined
  let layout = createWorkbenchViewLayout(first)
  for (const id of regionIds.slice(1)) layout = splitWorkbenchRegion(layout, layout.activeRegionId, 'right', id)
  return layout
}
