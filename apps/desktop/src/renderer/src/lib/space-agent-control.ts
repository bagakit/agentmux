import { spatialAgentFact as agentFact } from '@agentmux/core/spatial-graph'
import { mintObjectId } from '@agentmux/core/object-id'
import { AgentMuxSpatialTargetError as SpatialFailure, exactSpatialDisplayLayout, selectSpatialCatalog, spatialDestination, type AgentMuxSpatialDestination as Destination } from '@agentmux/core/spatial-graph'
import { zoneFileResource } from './zone-file-resource'
import type { AgentMuxAgentSession } from '@agentmux/core'
import type {
  AgentMuxSpaceAddress, AgentMuxSpaceAgentFact, AgentMuxSpaceRegionFact, AgentMuxSpaceCatalog, AgentMuxSpaceControlRequest,
  AgentMuxSpaceControlResult, AgentMuxSpaceDestination, AgentMuxSpaceMutationReport,
  AgentMuxSpaceSelector, AgentMuxSpatialIssue, AgentMuxSpatialSave, AgentMuxZoneFact, AgentMuxSpaceBindingReport, AgentMuxSpaceBindingTarget, TopicCategory
} from '@agentmux/core/control'
import { addTabOrThrow, addTabOccurrence, createWorkspaceLayout, findGroupForTab, groupIds, insertTabAfter, regionIds,
  removeTab, replaceLeaf, type WorkspaceLayout } from '@agentmux/layout'
import type { AgentLaunchInput, AgentLaunchResult, DesktopCreationInspection, AppConfig, ScratchTopicSnapshot, SessionSnapshot, WorkspaceRecord } from '../../../shared/contracts'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { folderSpaceFacts } from '@agentmux/core/space-folder'
import { projectResourceWorkspace, spatialSources, originalTopicAddress, workspaceZoneId, homeZoneId, directoryIdentity, type SpaceZoneBindings, type SpatialRequestBinding,
  type SpaceZoneResourceInput, type SpaceZoneResourceResult } from '../../../shared/space-addresses'
import { addWorkbenchRegion, assertRegionInvariant, createWorkbenchTab, removeWorkbenchRegion, spatialSourceTabs,
  type AgentWorkbenchSurface, type WorkbenchNavigationTabs, type WorkbenchTab } from './workbench-tabs'
import { resolveSpatialCommit } from './control-spatial-commit'
import { isSessionSurface } from './workbench-surface-kinds'
import { topicContentZoneId } from '@agentmux/host/topic-categories'
import { agentSessionPresentationIndex, sessionPresentationById, sessionPresentationReplacementOwner } from './session-presentation'
import type { AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import { desktopAgentExecutionFromSpatial, desktopAgentPresentationFromSpatial } from './desktop-agent-presentation'
import type { WorkbenchProjectionSelection } from './workbench-projection'

export type SpatialWorkbench = {
  /** Original Core owner input for public discovery, never a client fact store. */
  originalSpatialGraph?: AgentMuxSpatialGraph | null
  topicCategories?: TopicCategory[]
  projectGroups?: import('@agentmux/core/control').AgentMuxProjectGroupFact[]
  config: AppConfig | null
  sessions: SessionSnapshot[]
  tabs: Record<string, WorkbenchTab>
  layouts: Record<string, WorkspaceLayout>
  spaceZoneBindings: SpaceZoneBindings
  spatialRequests: Record<string, SpatialRequestBinding>
}
type SpatialReadFacts = Pick<SpatialWorkbench, 'config' | 'sessions' | 'layouts' | 'spaceZoneBindings' |
  'topicCategories' | 'projectGroups' | 'originalSpatialGraph'> & { tabs: WorkbenchNavigationTabs }
type SpatialPatch = Partial<Pick<SpatialWorkbench, 'config' | 'tabs' | 'layouts' | 'spaceZoneBindings' | 'spatialRequests'>>
export type SpatialControlPorts = {
  get(): SpatialWorkbench
  patch(patch: SpatialPatch): void
  topics(): Promise<readonly ScratchTopicSnapshot[]>
  appearance?(catalog: AgentMuxSpaceCatalog, imageSpaceId: string | undefined, topics: readonly ScratchTopicSnapshot[]): Promise<NonNullable<AgentMuxSpaceCatalog['appearance']>>
  agentPresentation?(catalog: AgentMuxSpaceCatalog): NonNullable<AgentMuxSpaceCatalog['agentPresentation']>
  motePresentation?(catalog: AgentMuxSpaceCatalog, topics: readonly ScratchTopicSnapshot[]): NonNullable<AgentMuxSpaceCatalog['motePresentation']>
  surveyPresentation?(catalog: AgentMuxSpaceCatalog): NonNullable<AgentMuxSpaceCatalog['survey']>
  createResource(input: SpaceZoneResourceInput): Promise<SpaceZoneResourceResult>
  launch(input: AgentLaunchInput & { agentSessionId: string; createOperationId: string }): Promise<AgentLaunchResult>
  /** Core's binding for an operation identity: an existing creation, a queued message, or its deterministic derivation. Never minted here. */
  creationSessionId(hostId: string, createOperationId: string): Promise<string>
  creation(hostId: string, sessionId: string): Promise<DesktopCreationInspection>
  attach(regionId: string, result: AgentLaunchResult): Promise<void>
  save(layoutApplied: boolean): Promise<AgentMuxSpatialSave>
  focus(address: AgentMuxSpaceAddress): void
  isFocused(address: AgentMuxSpaceAddress): boolean
  notice(issue: AgentMuxSpatialIssue): void
  closing(tabId: string): boolean
  preserveMovedFocus?(from: AgentMuxSpaceAddress): void
  recordRemovedTab?(tabId: string): void
}
/** Local UI context, separate from the public spatial request and user prompt. */
export type SpatialControlOptions = { agentMuxNote?: string; purpose?: SpatialRequestBinding['purpose']; recovery?: SpatialRequestBinding['recovery']; browserAgent?: SpatialRequestBinding['browserAgent']; authorize?: (launch?: AgentLaunchInput) => boolean; fileOpenIntent?: 'default' | 'source'; fileInputPolicy?: 'preserve' | 'target';
  executorRevision?: string
  expectedAgentHostId?: string
  expectedAgentRunId?: string
  /** Local display order: a new Tab goes right after this exact Tab when it is in the target Group. */
  besideTabId?: string
  /** Local UI activation, independent of public cross-context spatial focus. */
  localFocus?: { surface: 'survey'; reference: WorkbenchProjectionSelection; reveal?: boolean }
}

function failure(code: string, message: string, candidates?: AgentMuxSpaceSelector[]): never {
  throw new SpatialFailure({ step: 'target', code, message,
    recovery: 'Use amux space ls, then choose the exact Space/Zone/Tab/Region.',
    ...(candidates ? { candidates } : {}) })
}
function issue(step: string, code: string, error: unknown): AgentMuxSpatialIssue {
  return { step, code, message: error instanceof Error ? error.message : String(error),
    recovery: 'Inspect this request ID and its existing resources; do not repeat creation or send.' }
}
const unsaved = (layoutApplied = false): AgentMuxSpatialSave => ({ layoutApplied, clientStateWritten: false,
  storageFlushRequested: false, diskDurability: 'unconfirmed', reason: 'No save has been observed by this read.' })

// Exact directory operations can resolve the original resource even while Host discovery is stalled.
export function isDirectoryZone(state: SpatialWorkbench, zoneId: string): boolean {
  const binding = state.spaceZoneBindings[zoneId]
  if (binding) return binding.workspaceId !== SCRATCH_WORKSPACE_ID && !binding.contentKind
  return !!state.config?.workspaces.some(workspace =>
    !workspace.closeout && workspace.id !== SCRATCH_WORKSPACE_ID && folderSpaceFacts(workspace).zone.zoneId === zoneId)
}

function directorySpaces(state: SpatialWorkbench, ids: readonly string[]): boolean {
  const folders = new Set(state.config?.workspaces.filter(workspace => !workspace.closeout && workspace.id !== SCRATCH_WORKSPACE_ID)
    .map(workspace => folderSpaceFacts(workspace).space.spaceId))
  return ids.every(id => folders.has(id))
}

export function readSpatialSources(state: Pick<SpatialReadFacts, 'config' | 'tabs' | 'spaceZoneBindings' | 'topicCategories'>,
  topics: readonly ScratchTopicSnapshot[], categorySeeds?: ReadonlyMap<string, readonly string[]>, retained = spatialSourceTabs(state.tabs)) {
  return spatialSources(state.config, topics, state.spaceZoneBindings, retained, state.topicCategories, categorySeeds)
}

/** Compare only the execution facts read by spatialCatalog and desktopAgentExecutionFromSpatial. */
function sameSpatialSessions(ids: ReadonlySet<string>, previous: SessionSnapshot[], sessions: SessionSnapshot[]): boolean {
  const owner = sessionPresentationReplacementOwner(previous, sessions)
  if (owner !== undefined && !ids.has(owner)) return true
  const before = sessionPresentationById(previous), after = sessionPresentationById(sessions)
  for (const id of owner === undefined ? ids : [owner]) {
    const left = before.get(id), right = after.get(id)
    if (left === right) continue
    if (!left || !right || left.hostId !== right.hostId || left.workspacePath !== right.workspacePath ||
      left.control.run.runId !== right.control.run.runId || left.kind !== right.kind ||
      left.kind === 'agent' && right.kind === 'agent' && (left.control.agentSessionId !== right.control.agentSessionId ||
        left.control.hostId !== right.control.hostId)) return false
  }
  return true
}

/** One directory subscriber. Interleaved React reads of the same immutable array get the same token. */
export function createSpatialSessionSelector(tabs: WorkbenchNavigationTabs | null) {
  const ids = new Set<string>()
  if (tabs) for (const tab of Object.values(tabs)) for (const id of regionIds(tab.layout.root)) {
    const surface = tab.regions[id]
    if (surface && isSessionSurface(surface)) ids.add(surface.sessionId)
  }
  const tokens = new WeakMap<SessionSnapshot[], object>()
  let last: WeakRef<SessionSnapshot[]> | undefined
  return ({ sessions }: Pick<SpatialReadFacts, 'sessions'>) => {
    if (!ids.size) return
    const known = tokens.get(sessions)
    if (known) return known
    const previous = last?.deref()
    const token = previous && sameSpatialSessions(ids, previous, sessions) ? tokens.get(previous)! : {}
    tokens.set(sessions, token)
    last = new WeakRef(sessions)
    return token
  }
}

type Location = AgentMuxSpaceCatalog['locations'][number]
const locationsByAgent = new WeakMap<AgentMuxSpaceCatalog, Map<string, Location[]>>()
type TabIndex = {
  tabs: Map<string, AgentMuxSpaceCatalog['tabs'][number]>
  // A repeated Region or Tab ID has an undefined entry. An unplaced unique Tab has [].
  regions: Map<string, AgentMuxSpaceRegionFact | undefined>
  locations: Map<string, Location[] | undefined>
}
const tabIndexes = new WeakMap<AgentMuxSpaceCatalog, TabIndex>()

/** Keep all parents and occurrences for Core. Unknown or conflicting identities
 * use the full directory so the original selection errors remain authoritative. */
export function spatialTabCatalog(catalog: AgentMuxSpaceCatalog, tabId: string, regionId?: string): AgentMuxSpaceCatalog {
  const index = tabIndexes.get(catalog)
  const tab = index?.tabs.get(tabId)
  const locations = index?.locations.get(tabId)
  if (!index || !tab || !locations || regionId && index.regions.get(regionId)?.tabId !== tabId) return catalog
  const regions: AgentMuxSpaceRegionFact[] = []
  for (const id of tab.regionIds) {
    const region = index.regions.get(id)
    if (!region) return catalog
    regions.push(region)
  }
  return { ...catalog, tabs: [tab], regions, locations }
}

/** Full live directories share the original Location objects. A scoped Tab can be read directly. */
export function spatialAgentLocations(catalog: AgentMuxSpaceCatalog, sessionId: string | null): readonly Location[] {
  if (sessionId === null) return []
  const index = locationsByAgent.get(catalog)
  if (index) return index.get(sessionId) ?? []
  const ids = new Set(catalog.regions.filter(region => region.agentSessionId === sessionId).map(region => region.regionId))
  return catalog.locations.filter(location => ids.has(location.regionId))
}

/** Subscribe to the original Zone even while conflicting resources prevent its resolution. */
export function referencedTabZoneId(state: Pick<SpatialReadFacts, 'config' | 'spaceZoneBindings'>,
  tab: WorkbenchNavigationTabs[string], topics: readonly ScratchTopicSnapshot[]) {
  if (tab.space) return tab.space.zoneId
  const workspace = state.config?.workspaces.find(workspace => workspace.id === tab.workspaceId)
  if (!workspace) return null
  if (tab.topicId) {
    const topic = topics.find(topic => topic.id === tab.topicId)
    return workspace.id === SCRATCH_WORKSPACE_ID && topic && !(tab.topicPreparation && topic.readError)
      ? originalTopicAddress(workspace, topic, state.spaceZoneBindings)?.zoneId ?? null : null
  }
  return tab.workspaceId === SCRATCH_WORKSPACE_ID ? homeZoneId(directoryIdentity(workspace.hostId, workspace.path))
    : workspaceZoneId(directoryIdentity(workspace.hostId, workspace.repoPath ?? workspace.path), workspace.id)
}

/** Keep the original source directory when projecting a single known Tab. */
export function spatialCatalog(state: SpatialReadFacts, topics: readonly ScratchTopicSnapshot[],
  { sources = readSpatialSources(state, topics), onlyTabId, index }: {
    sources?: ReturnType<typeof readSpatialSources>; onlyTabId?: string | undefined; index?: 'agents' | 'tabs'
  } = {}): AgentMuxSpaceCatalog {
  const catalog: AgentMuxSpaceCatalog = { ...sources, ...(state.projectGroups ? { projectGroups: state.projectGroups } : {}), tabs: [], regions: [], locations: [] }
  const regionAgents = index === 'agents' ? new Map<string, Set<string>>() : null
  const zonesById = new Map(sources.zones.map(zone => [zone.zoneId, zone]))
  const sessions = sessionPresentationById(state.sessions)
  const originalRegions = new Map<string, AgentMuxSpatialGraph['regions'][number]>()
  for (const region of state.originalSpatialGraph?.regions ?? []) {
    if (onlyTabId === undefined || region.tabId === onlyTabId) originalRegions.set(JSON.stringify([region.tabId, region.regionId]), region)
  }
  const tabs = new Map<string, AgentMuxSpaceCatalog['tabs'][number]>()
  const byTab: TabIndex | undefined = index === 'tabs' ? { tabs, regions: new Map(), locations: new Map() } : undefined
  const spacesByZone = new Map<string, string[]>()
  for (const binding of catalog.bindings) {
    const members = spacesByZone.get(binding.zoneId) ?? []
    members.push(binding.spaceId)
    spacesByZone.set(binding.zoneId, members)
  }
  const selectedTab = onlyTabId === undefined ? undefined : state.tabs[onlyTabId]
  const projectedTabs = onlyTabId === undefined ? Object.values(state.tabs) : selectedTab ? [selectedTab] : []
  for (const tab of projectedTabs) {
    const referencedZoneId = referencedTabZoneId(state, tab, topics)
    const resolvedZone = referencedZoneId === null ? undefined : zonesById.get(referencedZoneId)
    const zoneId = resolvedZone?.workspaceId === tab.workspaceId ? referencedZoneId : null
    const contextIssue = zoneId === null ? 'The original Zone membership is unknown or contradicts its resource Workspace; the Tab identity is retained.' : undefined
    const ids = regionIds(tab.layout.root).filter(id => Object.hasOwn(tab.regions, id))
    const fact = { tabId: tab.id, workspaceId: tab.workspaceId, zoneId, name: tab.name ?? null, regionIds: ids, ...(contextIssue ? { issue: contextIssue } : {}) }
    byTab?.locations.set(tab.id, tabs.has(tab.id) ? undefined : [])
    tabs.set(tab.id, fact)
    catalog.tabs.push(fact)
    for (const id of ids) {
      const surface = tab.regions[id]!
      const session = isSessionSurface(surface) ? sessions.get(surface.sessionId) : undefined
      const original = originalRegions.get(JSON.stringify([tab.id, id]))
      const presentation = state.originalSpatialGraph && original ? desktopAgentPresentationFromSpatial(state.originalSpatialGraph, original) : null
      const originalRuntime = original && session ? desktopAgentExecutionFromSpatial(original, session)?.runtimeId : undefined
      const retained = !session && surface.kind === 'agent' && original?.kind === 'agent' &&
        (original.agentSessionId === surface.sessionId || presentation?.sessionId === surface.sessionId) ? original : undefined
      if (!session && surface.kind === 'agent' && state.originalSpatialGraph !== undefined && !retained) {
        fact.issue = [fact.issue, 'The original Agent binding is unconfirmed. Its Tab and Region are retained; inspect the original Region and Host before choosing this target.'].filter(Boolean).join('\n')
      }
      let file: AgentMuxSpaceRegionFact['file']
      if (surface.kind === 'file') {
        file = { workspaceId: surface.workspaceId, path: surface.path }
        const resource = state.config?.workspaces.find(value => value.id === surface.workspaceId)
        try {
          if (!resource || !resolvedZone) throw new Error('原文件的 Zone 资源尚未确认。')
          const { relativeDirectory } = zoneFileResource(resource, resolvedZone, '', topics)
          const relativePath = !relativeDirectory ? surface.path : surface.path === relativeDirectory ? '.'
            : surface.path.startsWith(relativeDirectory + '/') ? surface.path.slice(relativeDirectory.length + 1) : undefined
          if (relativePath === undefined) throw new Error('原文件不在此 Zone 的读取范围中。')
          file.zoneRelativePath = relativePath
        } catch (error) { file.issue = error instanceof Error ? error.message : String(error) }
      }
      const agentSessionId = surface.kind === 'agent' ? session?.control.kind === 'agent' ? session.control.agentSessionId
        : state.originalSpatialGraph !== undefined ? retained?.agentSessionId ?? null : surface.sessionId : null
      if (regionAgents && agentSessionId !== null) {
        const agents = regionAgents.get(id) ?? new Set<string>()
        agents.add(agentSessionId)
        regionAgents.set(id, agents)
      }
      const region: AgentMuxSpaceRegionFact = { tabId: tab.id, regionId: id, kind: surface.kind, agentSessionId,
        runId: session?.control.run.runId ?? retained?.runId ?? null,
        execution: session ? { hostId: session.hostId, cwd: session.workspacePath, ...(originalRuntime === undefined ? {} : { runtimeId: originalRuntime }) } : retained?.execution ?? null,
        ...(surface.kind === 'browser' ? { browserId: surface.browserId } : {}), ...(file ? { file } : {}) }
      catalog.regions.push(region)
      byTab?.regions.set(id, byTab.regions.has(id) ? undefined : region)
    }
  }
  const locationIds = new Set<string>()
  const byAgent = regionAgents ? new Map<string, Location[]>() : null
  for (const [displayWorkspaceId, layout] of Object.entries(state.layouts)) {
    const inTree = new Set(groupIds(layout.root))
    for (const group of layout.groups) {
      if (!inTree.has(group.id)) continue
      for (const tabId of group.tabOrder) {
        const tab = tabs.get(tabId)
        if (!tab) continue
        const occurrences = byTab?.locations.get(tabId)
        const members = tab.zoneId ? spacesByZone.get(tab.zoneId) ?? [] : []
        for (const spaceId of members.length ? members : [null]) for (const regionId of tab.regionIds) {
          const location = { spaceId, zoneId: tab.zoneId, workspaceId: tab.workspaceId, displayWorkspaceId, groupId: group.id, tabId, regionId }
          const key = JSON.stringify(location)
          if (!locationIds.has(key)) {
            locationIds.add(key)
            catalog.locations.push(location)
            occurrences?.push(location)
            if (byAgent && regionAgents) for (const agent of regionAgents.get(regionId) ?? []) {
              const locations = byAgent.get(agent) ?? []
              locations.push(location)
              byAgent.set(agent, locations)
            }
          }
        }
      }
    }
  }
  if (byAgent) locationsByAgent.set(catalog, byAgent)
  if (byTab) tabIndexes.set(catalog, byTab)
  return catalog
}

type LooseSelector = { [K in keyof AgentMuxSpaceSelector]?: string | undefined }
function match(selector: LooseSelector, address: Partial<Record<keyof AgentMuxSpaceSelector, string | null>>): boolean {
  return Object.entries(selector).every(([key, value]) => value === undefined || address[key as keyof AgentMuxSpaceSelector] === value)
}
function checkedParent(selector: LooseSelector, actual: Partial<Record<keyof AgentMuxSpaceSelector, string | null>>): void {
  if (!match(selector, actual)) failure('SPACE_PARENT_MISMATCH', 'The supplied identity does not match this exact reference.')
}

export function zoneContext(state: SpatialReadFacts, topics: readonly ScratchTopicSnapshot[], zone: AgentMuxZoneFact): string {
  const saved = state.spaceZoneBindings[zone.zoneId]
  if (saved) {
    if (saved.workspaceId !== zone.workspaceId) failure('SPACE_CONTEXT_UNKNOWN', 'The saved Zone context contradicts its resource Workspace; its original facts are retained.')
    const originalTopic = saved.topicId && saved.directoryPath === zone.directoryPath && homeZoneId(saved.spaceId) === zone.zoneId
    const originalDirectory = saved.directoryPath === zone.directoryPath && workspaceZoneId(saved.spaceId, saved.workspaceId) === zone.zoneId
    if (zone.kind === 'home' && zone.hostId && zone.directoryPath && !originalTopic && !originalDirectory && saved.spaceId !== directoryIdentity(zone.hostId, zone.directoryPath)) {
      failure('SPACE_CONTEXT_UNKNOWN', 'The saved home context contradicts its confirmed resource; its original facts are retained.')
    }
    return saved.spaceId
  }
  const original = spatialSources(state.config, topics).bindings.find(binding => binding.zoneId === zone.zoneId)
  if (original) return original.spaceId
  const retained = new Set(Object.values(state.tabs).flatMap(tab => tab.space?.zoneId === zone.zoneId ? [tab.space.spaceId] : []))
  if (retained.size === 1) return [...retained][0]!
  return failure('SPACE_CONTEXT_UNKNOWN', 'The original Zone resource context cannot currently be confirmed. Its entity and bindings are retained.')
}

/** Pure creation on the original Zone owner; callers choose when its complete graph is committed. */
export function planSpatialZone(state: Pick<SpatialReadFacts, 'config' | 'tabs' | 'spaceZoneBindings' | 'topicCategories' | 'originalSpatialGraph'>, topics: readonly ScratchTopicSnapshot[],
  input: { zoneId: string; workspaceId: string; spaceIds: readonly string[] }): { zone: AgentMuxZoneFact; spaceZoneBindings: SpaceZoneBindings } {
  const workspace = state.config?.workspaces.find(workspace => workspace.id === input.workspaceId)
  if (!workspace) failure('SPACE_RESOURCE_UNKNOWN', 'Choose an existing resource Workspace before creating a Zone.')
  const sources = readSpatialSources(state, topics)
  if (sources.zones.some(zone => zone.zoneId === input.zoneId) || state.originalSpatialGraph?.zones.some(zone => zone.zoneId === input.zoneId) || state.spaceZoneBindings[input.zoneId])
    failure('SPACE_TARGET_CHANGED', 'The reserved Zone identity is already held. Existing content is kept; choose a new creation intent.')
  for (const spaceId of input.spaceIds) if (!sources.spaces.some(space => space.spaceId === spaceId)) failure('SPACE_TARGET_UNKNOWN', 'The exact initial Space is not known.')
  const spaceId = directoryIdentity(workspace.hostId, workspace.repoPath ?? workspace.path)
  const spaceZoneBindings = { ...state.spaceZoneBindings, [input.zoneId]: {
    workspaceId: workspace.id, spaceId, relations: { [spaceId]: false, ...Object.fromEntries(input.spaceIds.map(id => [id, true])) }
  } }
  const zone = readSpatialSources({ ...state, spaceZoneBindings }, topics).zones.find(zone => zone.zoneId === input.zoneId)!
  return { zone, spaceZoneBindings }
}

export async function createSpatialZone(ports: Pick<SpatialControlPorts, 'get' | 'patch' | 'topics' | 'save' | 'notice'>,
  input: { workspaceId: string; spaceIds: readonly string[] }): Promise<{ zone: AgentMuxZoneFact; save: AgentMuxSpatialSave; issues: AgentMuxSpatialIssue[] }> {
  const notices: AgentMuxSpatialIssue[] = []
  let topics: readonly ScratchTopicSnapshot[] = []
  if (input.spaceIds.length && !directorySpaces(ports.get(), input.spaceIds)) {
    try { topics = await ports.topics() }
    catch (error) {
      const notice = issue('discovery', 'SPACE_DISCOVERY_UNCONFIRMED', error)
      notices.push(notice)
      ports.notice(notice)
    }
  }
  const plan = planSpatialZone(ports.get(), topics, { ...input, zoneId: mintObjectId() })
  ports.patch({ spaceZoneBindings: plan.spaceZoneBindings })
  const zone = plan.zone
  let saved: AgentMuxSpatialSave
  try { saved = await ports.save(true) }
  catch (error) { saved = { ...unsaved(true), reason: error instanceof Error ? error.message : String(error) } }
  if (saved.reason) { const notice = issue('save', 'SPACE_SAVE_UNCONFIRMED', saved.reason); notices.push(notice); ports.notice(notice) }
  return { zone, save: saved, issues: notices }
}

async function executeBinding(ports: SpatialControlPorts, topics: readonly ScratchTopicSnapshot[], request: Extract<AgentMuxSpaceControlRequest, { binding: AgentMuxSpaceBindingTarget }>): Promise<AgentMuxSpaceControlResult> {
  const linked = request.operation === 'space.bind', target = request.binding
  let catalog = spatialCatalog(ports.get(), topics)
  const result: AgentMuxSpaceBindingReport = { requestId: request.requestId, binding: target, outcome: 'unknown', catalog, save: unsaved(), issues: [] }
  try {
    if (target.kind === 'zone-space') {
      const zone = catalog.zones.find(zone => zone.zoneId === target.zoneId)
      if (!zone || !catalog.spaces.some(space => space.spaceId === target.spaceId)) failure('SPACE_TARGET_UNKNOWN', 'Choose the exact existing Zone and Space.')
      const exists = catalog.bindings.some(binding => binding.zoneId === target.zoneId && binding.spaceId === target.spaceId)
      if (exists === linked) { result.outcome = 'unchanged'; return { operation: request.operation, ...result } }
      const state = ports.get(), previous = state.spaceZoneBindings[target.zoneId]
      ports.patch({ spaceZoneBindings: { ...state.spaceZoneBindings, [target.zoneId]: {
        ...(previous ?? { workspaceId: zone.workspaceId, spaceId: zoneContext(state, topics, zone) }),
        relations: { ...previous?.relations, [target.spaceId]: linked }
      } } })
    } else {
      const state = ports.get(), layout = state.layouts[target.displayWorkspaceId]
      if (!state.tabs[target.tabId] || !layout || !groupIds(layout.root).includes(target.groupId) || !layout.groups.some(group => group.id === target.groupId)) failure('SPACE_LOCATION_UNKNOWN', 'Choose an existing Tab and exact display Group.')
      const exists = layout.groups.find(group => group.id === target.groupId)!.tabOrder.includes(target.tabId)
      if (exists === linked) { result.outcome = 'unchanged'; return { operation: request.operation, ...result } }
      const next = linked ? addTabOccurrence(layout, target.groupId, target.tabId)! : removeTab(layout, target.groupId, target.tabId)
      // Removing a display reference never calls closeTab or deletes the entity.
      ports.patch({ layouts: { ...state.layouts, [target.displayWorkspaceId]: next } })
    }
    catalog = spatialCatalog(ports.get(), topics)
    result.catalog = selectSpatialCatalog(catalog, target.kind === 'zone-space' ? { zoneId: target.zoneId } : { tabId: target.tabId })
    result.outcome = linked ? 'linked' : 'unlinked'
    try { result.save = await ports.save(true) } catch (error) { result.save = { ...unsaved(true), reason: error instanceof Error ? error.message : String(error) } }
    if (result.save.reason) { const notice = issue('save', 'SPACE_SAVE_UNCONFIRMED', result.save.reason); result.issues.push(notice); ports.notice(notice) }
  } catch (error) {
    const notice = error instanceof SpatialFailure ? error.issue : issue('binding', 'SPACE_BINDING_UNCONFIRMED', error)
    result.issues.push(notice); ports.notice(notice)
  }
  return { operation: request.operation, ...result }
}


/** One workbench snapshot. Moves detach precisely one leaf; neither Session nor Runtime is touched. */
export function applySpatialPlacement(state: SpatialWorkbench, topics: readonly ScratchTopicSnapshot[], target: Destination,
  surface: AgentWorkbenchSurface, from?: AgentMuxSpaceAddress, besideTabId?: string): Pick<SpatialWorkbench, 'tabs' | 'layouts'> {
  let tabs = { ...state.tabs }
  let layouts = { ...state.layouts }
  if (from) {
    const source = tabs[from.tabId]
    if (!source || source.regions[from.regionId]?.kind !== 'agent' ||
      (source.regions[from.regionId] as AgentWorkbenchSurface).sessionId !== surface.sessionId) failure('SPACE_SOURCE_CHANGED', 'The exact source binding changed before move.')
    const remainder = removeWorkbenchRegion(source, from.regionId)
    if (remainder) tabs[source.id] = remainder
    else {
      delete tabs[source.id]
      for (const [workspaceId, layout] of Object.entries(layouts)) {
        let next = layout
        for (const group of layout.groups) if (group.tabOrder.includes(source.id)) next = removeTab(next, group.id, source.id)
        layouts[workspaceId] = next
      }
    }
  }
  const address = target.address
  const placed = { ...surface, regionId: address.regionId }
  if (target.kind === 'new-tab') {
    if (tabs[address.tabId]) failure('SPACE_TARGET_CHANGED', 'The reserved Tab ID already exists.')
    const catalog = spatialCatalog(state, topics), zone = catalog.zones.find(zone => zone.zoneId === address.zoneId)!
    const sourceSpaceId = zoneContext(state, topics, zone)
    const workspace = state.config?.workspaces.find(workspace => workspace.id === zone.workspaceId)
    const sourceTopic = zone.kind === 'home' && workspace ? topics.find(topic => topicContentZoneId(workspace, topic) === zone.zoneId)?.id : undefined
    tabs[address.tabId] = { ...createWorkbenchTab(address.tabId, placed), workspaceId: address.workspaceId,
      space: { spaceId: sourceSpaceId, zoneId: address.zoneId! }, ...(sourceTopic ? { topicId: sourceTopic } : {}) }
    let layout = layouts[address.displayWorkspaceId] ?? createWorkspaceLayout(address.groupId)
    const groupId = address.groupId
    const previousLayout = layout
    layout = besideTabId && layout.groups.find(group => group.id === groupId)?.tabOrder.includes(besideTabId)
      ? insertTabAfter(layout, besideTabId, address.tabId) : addTabOrThrow(layout, groupId, address.tabId)
    layout = { ...layout, activeGroupId: previousLayout.activeGroupId, groups: layout.groups.map(group => {
      const previous = previousLayout.groups.find(item => item.id === group.id)
      return previous?.activeTabId ? { ...group, activeTabId: previous.activeTabId, recentTabIds: previous.recentTabIds } : group
    }) }
    layouts[address.displayWorkspaceId] = layout
  } else {
    const tab = tabs[address.tabId]
    if (!tab || !target.anchor || !tab.regions[target.anchor]) failure('SPACE_TARGET_CHANGED', 'The target Region disappeared before placement.')
    if (target.kind === 'split') {
      const oldActive = tab.layout.activeRegionId
      const direction = target.split!
      const next = addWorkbenchRegion(tab, target.anchor, direction, placed)
      if (next === tab) failure('SPACE_TARGET_CHANGED', 'The split could not be applied.')
      tabs[tab.id] = { ...next, layout: { ...next.layout, activeRegionId: oldActive } }
    } else {
      if (tab.regions[target.anchor]!.kind !== 'launcher') failure('SPACE_REGION_OCCUPIED', 'The target is now occupied; its content was preserved.')
      const regions = { ...tab.regions }
      delete regions[target.anchor]
      regions[address.regionId] = placed
      tabs[tab.id] = { ...tab, regions,
        titleRegionId: tab.titleRegionId === target.anchor ? address.regionId : tab.titleRegionId,
        layout: { root: replaceLeaf(tab.layout.root, leaf => leaf.regionId, target.anchor, { type: 'leaf', regionId: address.regionId }),
          activeRegionId: tab.layout.activeRegionId === target.anchor ? address.regionId : tab.layout.activeRegionId } }
    }
  }
  for (const id of new Set([from?.tabId, address.tabId])) if (id && tabs[id]) assertRegionInvariant(tabs[id]!)
  return { tabs, layouts }
}


function snapshotFact(session: Extract<SessionSnapshot, { kind: 'agent' }>): AgentMuxSpaceAgentFact {
  return { agentSessionId: session.control.agentSessionId, runId: session.control.run.runId, providerId: session.providerId,
    executorId: session.executorId, hostId: session.control.hostId, cwd: session.workspacePath,
    ...(session.toolExecution ? { toolExecution: structuredClone(session.toolExecution) } : {}),
    createOperationId: session.creation?.createOperationId ?? null, initialPrompt: session.creation?.initialPrompt ?? 'unknown',
    ...(session.creation?.executorRevision ? { executorRevision: session.creation.executorRevision } : {}),
    ...(session.creation?.initialMessageOrigin ? { initialMessageOrigin: session.creation.initialMessageOrigin } : {}),
    ...(session.creation?.createdBy ? { createdBy: session.creation.createdBy } : {}),
    ...(session.creation?.createdRun ? { createdRun: session.creation.createdRun } : {}),
    ...(session.creation?.initialMessageId ? { initialMessageId: session.creation.initialMessageId } : {}),
    ...(session.creation?.agentMuxContext ? { agentMuxContext: session.creation.agentMuxContext } : {}),
    ...(session.creation?.persistence ? { creationPersistence: session.creation.persistence } : {}),
    ...(session.creation?.failure ? { creationFailure: session.creation.failure } : {}),
    ...(session.forkedFrom ? { forkedFrom: session.forkedFrom } : {}) }
}
function addressOf(catalog: AgentMuxSpaceCatalog, regionId: string, target: LooseSelector = {}): AgentMuxSpaceAddress | null {
  const locations = catalog.locations.filter(location => location.regionId === regionId && match(target, location))
  return locations.length === 1 ? locations[0]! : null
}
async function digest(input: unknown): Promise<string> {
  const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)])) : value
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(canonical(input))))
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}
/** Public references match original control identities; renderer aliases remain local presentation keys. */
function observedAgent(sessions: readonly SessionSnapshot[], agentSessionId: string, hostId?: string): Extract<SessionSnapshot, { kind: 'agent' }> | undefined {
  const matches = (agentSessionPresentationIndex(sessions).get(agentSessionId) ?? []).filter(session =>
    session.control.agentSessionId === agentSessionId && (hostId === undefined || session.control.hostId === hostId))
  return matches.length === 1 ? matches[0] : undefined
}
/**
 * Core's confirmed creation of this exact operation on that Session, live or retired.
 * Null covers both "Core holds none" and an unreadable answer: only a positive receipt
 * changes the flow, and Core's own idempotent creation still refuses any duplicate.
 */
async function operationCreation(ports: SpatialControlPorts, hostId: string, agentSessionId: string, requestId: string): Promise<DesktopCreationInspection | null> {
  let created: DesktopCreationInspection
  try { created = await ports.creation(hostId, agentSessionId) } catch { return null }
  if (created?.agentSessionId !== agentSessionId) return null
  const creation = created.kind === 'retired-agent' ? created.history?.creation : created.creation
  return creation?.createOperationId === requestId ? created : null
}
/**
 * A request admitted before Core resolved operation identities may hold a Session ID that
 * Core never created while Core binds the operation to another one. Only Core's binding for
 * this exact operation can correct it; a read failure keeps the original record untouched.
 */
async function rebindToOperationSession(ports: SpatialControlPorts, binding: SpatialRequestBinding): Promise<SpatialRequestBinding> {
  const hostId = binding.executionHostId
  if (!binding.createAgent || binding.operation !== 'agent.open' || !hostId || !binding.originalFailure) return binding
  if (observedAgent(ports.get().sessions, binding.agentSessionId, hostId)) return binding
  let agentSessionId: string
  try { agentSessionId = await ports.creationSessionId(hostId, binding.requestId) } catch { return binding }
  if (agentSessionId === binding.agentSessionId || !await operationCreation(ports, hostId, agentSessionId, binding.requestId)) return binding
  const current = ports.get().spatialRequests[binding.requestId]
  if (current !== binding) return current ?? binding
  const tab = ports.get().tabs[binding.tabId], surface = tab?.regions[binding.regionId]
  // The reserved Region still names the never-created identity; it now names the exact one.
  const tabs = tab && surface?.kind === 'agent' && surface.sessionId === binding.agentSessionId
    ? { tabs: { ...ports.get().tabs, [tab.id]: { ...tab, regions: { ...tab.regions, [surface.regionId]: { ...surface, sessionId: agentSessionId } } } } } : {}
  const rebound = { ...binding, agentSessionId }
  ports.patch({ spatialRequests: { ...ports.get().spatialRequests, [binding.requestId]: rebound }, ...tabs })
  try { await ports.save(Boolean(tabs.tabs)) } catch { /* The in-memory correction stands; its save stays unconfirmed like any other. */ }
  return rebound
}
async function reconcile(ports: SpatialControlPorts, topics: readonly ScratchTopicSnapshot[], binding: SpatialRequestBinding): Promise<AgentMuxSpaceMutationReport> {
  binding = await rebindToOperationSession(ports, binding)
  const currentLocation = () => {
    const state = ports.get(), catalog = spatialCatalog(state, topics)
    const region = catalog.regions.find(item => item.regionId === binding.regionId && item.agentSessionId === binding.agentSessionId)
    const requested = region ? addressOf(catalog, region.regionId, { ...binding.target, regionId: binding.regionId }) : null
    return { state, catalog, to: requested ?? (region ? addressOf(catalog, region.regionId) : null), atTarget: Boolean(requested && requested.tabId === binding.tabId),
      snapshot: observedAgent(state.sessions, binding.agentSessionId, binding.executionHostId) }
  }
  let { state, catalog, to, atTarget, snapshot } = currentLocation()
  let agent: AgentMuxSpaceAgentFact | null = snapshot ? snapshotFact(snapshot) : null
  const issues: AgentMuxSpatialIssue[] = []
  if (binding.createAgent) {
    let creationConfirmed = false
    const hostId = binding.executionHostId ?? binding.resource?.hostId ?? snapshot?.hostId ?? catalog.zones.find(item => item.zoneId === binding.target.zoneId)?.hostId
    if (hostId) try {
      const created = await ports.creation(hostId, binding.agentSessionId)
      if (created.agentSessionId !== binding.agentSessionId) throw new Error('Creation read returned another Session identity.')
      const creation = created.kind === 'retired-agent' ? created.history?.creation : created.creation
      if (creation?.createOperationId !== binding.requestId) throw new Error('Core has not confirmed this original creation operation identity. Its healthy Session is retained without attaching a replacement.')
      if (created.kind === 'retired-agent') {
        const history = created.history!
        // A retired receipt outranks a stale live snapshot. Inspection keeps the
        // original topology but never attaches or recovers this ended identity.
        agent = { ...agentFact({ ...history, agentSessionId: created.agentSessionId, run: created.run }, hostId),
          retirement: { source: created.source, observedAt: created.observedAt } }
        creationConfirmed = true
      } else if (created.kind === 'agent') {
        agent = agentFact(created, hostId)
        creationConfirmed = created.creation?.persistence !== 'unconfirmed' && !created.creation?.failure
        // Repair only the original reserved projection from the existing Core receipt.
        // This read never repeats creation, input or lifecycle recovery.
        const afterRead = currentLocation()
        if (binding.recovery && afterRead.atTarget && !afterRead.snapshot) await ports.attach(binding.regionId, { created, projectionFailures: [] })
      } else throw new Error('The original creation has no confirmed Session. Keep its request and workface; check the same operation again.')
    }
    catch (error) {
      issues.push(issue('creation-read', 'AGENT_CREATION_UNKNOWN', `Current creation check: ${error instanceof Error ? error.message : String(error)}`))
    }
    if (!creationConfirmed && binding.originalFailure && !binding.recoveryLaunchClaimed) issues.unshift({ ...binding.originalFailure,
      step: `original-${binding.originalFailure.step}`, message: `Original operation failure: ${binding.originalFailure.message}` })
  }
  ;({ state, catalog, to, atTarget, snapshot } = currentLocation())
  const workspace = binding.resource && state.config?.workspaces.find(item => item.hostId === binding.resource!.hostId && item.path === binding.resource!.path)
  const source = binding.resource && state.config?.workspaces.find(item => item.id === binding.resource!.sourceWorkspaceId)
  const resource = binding.resource ? { projectId: source ? directoryIdentity(source.hostId, source.repoPath ?? source.path) : null,
    sourceWorkspaceId: binding.resource.sourceWorkspaceId ?? null, hostId: binding.resource.hostId, path: binding.resource.path,
    kind: binding.resource.kind, branch: binding.resource.branch, workspaceId: workspace?.id ?? null } : null
  const unsavedBeforeDispatch = binding.originalFailure?.code === 'SPACE_INTENT_SAVE_FAILED' && !agent && !to
  if (!atTarget && !agent?.retirement && !unsavedBeforeDispatch) issues.push(issue('layout-read', 'SPACE_PLACEMENT_UNKNOWN', 'Its reserved target placement is not observed. Any observed current Region location is returned without claiming completion.'))
  if (!agent?.retirement && (agent?.initialPrompt === 'unconfirmed' || agent?.initialPrompt === 'unknown' && binding.createAgent)) {
    issues.push(issue('first-prompt', 'INITIAL_PROMPT_UNCONFIRMED', 'Core has not confirmed the original first prompt protocol.'))
  }
  if (!agent?.retirement && agent?.forkedFrom && agent.agentMuxContext !== 'confirmed') {
    issues.push(issue('identity-reminder', 'AGENTMUX_CONTEXT_UNCONFIRMED', 'The new Agent exists; its new AgentMux identity reminder has not been confirmed. Inspect the original creation operation without replaying input.'))
  }
  if (!agent?.retirement && (agent?.creationPersistence === 'unconfirmed' || agent?.creationFailure)) issues.push(issue('creation',
    agent.creationFailure?.code ?? 'AGENT_CREATION_UNCONFIRMED', agent.creationFailure?.message ?? 'The new Run is retained; its Session persistence is unconfirmed. Inspect the original creation operation without repeating it.'))
  const unchanged = binding.from && binding.target.tabId === binding.from.tabId && binding.target.regionId === binding.from.regionId
  return { requestId: binding.requestId, outcome: agent?.retirement ? 'retired' : atTarget && agent && issues.length === 0 ? binding.operation === 'space.mv' ? unchanged ? 'unchanged' : 'moved' : 'opened' : 'unknown',
    from: binding.from ?? null, to, agent, resource, save: unsaved(Boolean(to)), issues }
}

const activeRequests = new Set<string>()
/** Only this local refusal proves that the saved start never reached the launch port. */
export function unissuedRecoveryStart(binding: SpatialRequestBinding | undefined): boolean {
  return binding?.operation === 'agent.open' && binding.createAgent && binding.recovery?.mode === 'start-new' &&
    !binding.recoveryLaunchClaimed && binding.originalFailure?.step === 'target' &&
    binding.originalFailure.code === 'RECOVERY_SOURCE_CHANGED'
}

function holdsRecoverySlot(state: SpatialWorkbench, topics: readonly ScratchTopicSnapshot[], binding: SpatialRequestBinding): boolean {
  const surface = state.tabs[binding.tabId]?.regions[binding.regionId]
  return state.spatialRequests[binding.requestId] === binding && surface?.kind === 'agent' &&
    surface.phase === 'launching' && surface.sessionId === binding.agentSessionId && !observedAgent(state.sessions, binding.agentSessionId) &&
    !!addressOf(spatialCatalog(state, topics, { onlyTabId: binding.tabId }), binding.regionId, binding.target)
}

/** Inspection and repeated public requests stay read-only. Only the original explicit action can continue an unissued start. */
export async function executeSpatialControl(ports: SpatialControlPorts,
  request: Extract<AgentMuxSpaceControlRequest, { operation: 'space.ls' | 'space.inspect' | 'agent.open' | 'space.mv' | 'space.bind' | 'space.unbind' }>,
  signal?: AbortSignal, options?: SpatialControlOptions): Promise<AgentMuxSpaceControlResult> {
  // Only the Core service expands a saved derived action; this owner admits the resulting content and touches nothing first.
  if (request.operation === 'agent.open' && request.content.kind === 'derived-action') failure('INVALID_CONTROL_REQUEST', 'A derived action must be expanded by the Core service before admission. Nothing was opened.')
  if (request.operation === 'agent.open' && request.content.kind === 'takeover-agent') failure('INVALID_CONTROL_REQUEST', 'A new Takeover must be admitted through the original public Core agent.open owner. Nothing was opened.')
  let topics: readonly ScratchTopicSnapshot[] = []
  const target = request.operation === 'agent.open' ? request.destination
    : request.operation === 'space.inspect' && !request.presentation && !('requestId' in request.target) ? request.target : undefined
  const directory = target?.zoneId ? isDirectoryZone(ports.get(), target.zoneId)
    : request.operation === 'agent.open' && request.destination.newZone && target?.spaceId && directorySpaces(ports.get(), [target.spaceId])
  if (!directory) try { topics = await ports.topics() } catch { /* durable bindings remain discoverable with an explicit issue */ }
  let catalog = spatialCatalog(ports.get(), topics)
  if (request.operation === 'space.bind' || request.operation === 'space.unbind') return await executeBinding(ports, topics, request)
  if ((request.operation === 'space.ls' || request.operation === 'space.inspect') && request.presentation) {
    const target = request.target && !('requestId' in request.target) ? request.target : undefined
    const selected = selectSpatialCatalog(catalog, target ?? {})
    const imageSpaceId = request.operation === 'space.inspect' ? target?.spaceId : undefined
    catalog = { ...selected,
      ...(ports.agentPresentation && request.operation === 'space.ls' && request.presentation === true ? { agentPresentation: ports.agentPresentation(catalog) } : {}),
      ...(ports.surveyPresentation && request.operation === 'space.ls' && !Object.values(target ?? {}).some(Boolean) ? { survey: ports.surveyPresentation(selected) } : {}) }
    if (ports.motePresentation) {
      try { catalog.motePresentation = ports.motePresentation(selected, topics) }
      catch (error) {
        const message = `Mote preferences observation unavailable: ${error instanceof Error ? error.message : String(error)}. Original resources remain available; retry presentation.`
        catalog.motePresentation = selected.spaces.filter(space => space.kind === 'mote').map(space => ({
          spaceId: space.spaceId, content: null, quickMode: { status: 'unconfirmed', message }, conversation: null, issue: message }))
      }
    }
    if (ports.appearance) {
      try { catalog.appearance = await ports.appearance(selected, imageSpaceId, topics) }
      catch (error) {
        const message = `Appearance observation unavailable: ${error instanceof Error ? error.message : String(error)}. Original resources remain available; retry presentation.`
        catalog.spaces = catalog.spaces.map(space => ({ ...space, issue: [space.issue, message].filter(Boolean).join('\n') }))
      }
    }
  }
  if (request.operation === 'space.ls') return { operation: request.operation, catalog: selectSpatialCatalog(catalog, request.target) }
  if (request.operation === 'space.inspect') {
    if ('requestId' in request.target) {
      const binding = ports.get().spatialRequests[request.target.requestId]
      return { operation: request.operation, catalog: { spaces: [], zones: [], tabs: [], regions: [], bindings: [], locations: [] },
        request: { requestId: request.target.requestId, known: Boolean(binding), report: binding && binding.operation !== 'agent.message' ? await reconcile(ports, topics, binding) : null } }
    }
    return { operation: request.operation, catalog: selectSpatialCatalog(catalog, request.target) }
  }
  const operation = request.operation
  let ownsAdmission = false
  let continuation: { original: SpatialRequestBinding; claim: SpatialRequestBinding } | undefined
  const report: AgentMuxSpaceMutationReport = { requestId: request.requestId, outcome: 'unknown', from: null, to: null,
    agent: null, resource: null, save: unsaved(), issues: [] }
  const finish = (): AgentMuxSpaceControlResult => ({ operation, ...report })
  const fail = async (error: unknown, step: string) => {
    const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'SPACE_OPERATION_UNCONFIRMED'
    const notice = error instanceof SpatialFailure ? error.issue : issue(step, code, error)
    report.issues.push(notice)
    report.outcome = report.agent || report.resource || report.save.layoutApplied ? 'partial' : 'unknown'
    ports.notice(notice)
    const binding = ports.get().spatialRequests[request.requestId]
    // Only this caller knows that a continuation failed before invoking launch.
    const retained = continuation && continuation.claim === binding ? continuation.original : undefined
    if (ownsAdmission && binding?.createAgent && (retained || !binding.originalFailure)) {
      ports.patch({ spatialRequests: { ...ports.get().spatialRequests,
        [request.requestId]: retained ?? { ...binding, originalFailure: notice } } })
      // Save the original error alongside its admitted identity, without re-entering launch.
      // A storage observation failure cannot erase the in-memory error or claim a disk ACK.
      try {
        report.save = await ports.save(report.save.layoutApplied)
        if (report.save.reason) report.issues.push(issue('failure-save', 'SPACE_FAILURE_SAVE_UNCONFIRMED', report.save.reason))
      } catch (saveError) { report.issues.push(issue('failure-save', 'SPACE_FAILURE_SAVE_UNCONFIRMED', saveError)) }
    }
    return finish()
  }
  try {
    const inputDigest = await digest({ operation, destination: request.destination, focus: request.focus,
      ...(operation === 'agent.open' ? { content: request.content, caller: request.caller, agentMuxNote: options?.agentMuxNote, purpose: options?.purpose, recovery: options?.recovery, browserAgent: options?.browserAgent,
        ...(options?.executorRevision === undefined ? {} : { executorRevision: options.executorRevision }) } : { fromRegionId: request.fromRegionId, expectedAgentSessionId: request.expectedAgentSessionId, fromLocation: request.fromLocation }) })
    const existing = ports.get().spatialRequests[request.requestId]
    if (existing) {
      if (existing.inputDigest !== inputDigest) failure('SPACE_REQUEST_CONFLICT', 'This request ID is already bound to different input.')
      if (!options?.authorize || options.recovery?.mode !== 'start-new' || !unissuedRecoveryStart(existing))
        return { operation, ...await reconcile(ports, topics, existing) }
    }
    if (activeRequests.has(request.requestId)) failure('SPACE_REQUEST_PENDING', 'This request ID is already being admitted; inspect it instead of replaying.')
    activeRequests.add(request.requestId)
    ownsAdmission = true
    if (signal?.aborted) failure('CONTROL_CANCELLED', 'The request ended before any side effect.')
    if (options?.authorize && !options.authorize()) failure('RECOVERY_SOURCE_CHANGED', 'The original recovery selection changed. No creation was dispatched.')
    if (!ports.get().config) failure('SPACE_CONFIG_UNAVAILABLE', 'The client configuration is not yet available.')
    if (request.destination.displayWorkspaceId) exactSpatialDisplayLayout(ports.get().layouts, request.destination.displayWorkspaceId, request.destination.groupId)
    let selfMove = false
    let from: AgentMuxSpaceAddress | undefined
    let sessionId: string
    let sourceSurface: AgentWorkbenchSurface | undefined
    let existingAgent: Extract<SessionSnapshot, { kind: 'agent' }> | undefined
    let executorId: string | undefined
    let executionWorkspace: WorkspaceRecord | undefined
    let toolWorkspace: AgentLaunchInput['toolWorkspace']
    let forkParent: AgentMuxAgentSession | undefined
    let forkExecutionHostId: string | undefined
    if (operation === 'space.mv') {
      const source = catalog.regions.find(item => item.regionId === request.fromRegionId)
      if (!source || source.kind !== 'agent' || source.agentSessionId !== request.expectedAgentSessionId) failure('SPACE_SOURCE_CHANGED', 'The source Region does not contain the expected Agent Session.')
      const occurrences = catalog.locations.filter(location => location.regionId === source.regionId)
      if (new Set(occurrences.map(location => JSON.stringify([location.displayWorkspaceId, location.groupId, location.tabId, location.regionId]))).size > 1) {
        failure('SPACE_MOVE_MULTIPLE_OCCURRENCES_UNSUPPORTED',
          'Moving one occurrence of a shared Tab Region is unavailable. Every existing reference and the healthy Agent are retained; remove a display binding separately.',
          occurrences.map(({ spaceId, zoneId, tabId, regionId, displayWorkspaceId, groupId }) => ({ ...(spaceId ? { spaceId } : {}), ...(zoneId ? { zoneId } : {}), tabId, regionId, displayWorkspaceId, groupId })))
      }
      from = addressOf(catalog, source.regionId, request.fromLocation)
        ?? failure('SPACE_LOCATION_REQUIRED', 'Choose the exact source reference before moving this Region.',
          catalog.locations.filter(location => location.regionId === source.regionId).map(({ spaceId, zoneId, tabId, regionId, displayWorkspaceId, groupId }) => ({ ...(spaceId ? { spaceId } : {}), ...(zoneId ? { zoneId } : {}), tabId, regionId, displayWorkspaceId, groupId })))
      report.from = from
      sessionId = request.expectedAgentSessionId
      sourceSurface = ports.get().tabs[from.tabId]!.regions[from.regionId] as AgentWorkbenchSurface
      existingAgent = observedAgent(ports.get().sessions, sessionId)
      if (request.destination.regionId === from.regionId) {
        checkedParent({ spaceId: request.destination.spaceId, zoneId: request.destination.zoneId, tabId: request.destination.tabId }, from)
        if (request.destination.split) failure('SPACE_SELF_SPLIT', 'An exact Region cannot be split beside itself by a move.')
        selfMove = true
      }
    } else {
      sessionId = request.content.kind === 'agent-session'
        ? request.content.agentSessionId ?? failure('AGENT_OPEN_CONTRACT_UNCONFIRMED',
          'This original Agent reference requires its Core owner. No local Session was selected; the original workface is retained.')
        : mintObjectId()
      if (request.content.kind === 'new-agent') {
        executorId = request.content.executorId
        const toolWorkspaceId = request.content.toolWorkspaceId
        if (toolWorkspaceId !== undefined) {
          const matches = ports.get().config!.workspaces.filter(workspace => workspace.id === toolWorkspaceId)
          if (matches.length !== 1 || !matches[0]!.path || ports.get().config!.hosts.filter(host => host.id === matches[0]!.hostId).length !== 1) failure(
            'SPACE_TOOL_WORKSPACE_UNKNOWN', 'The exact tool Workspace and Host are unavailable; the original workface was preserved.')
          const selected = matches[0]!
          toolWorkspace = { id: selected.id, hostId: selected.hostId, path: selected.path }
        }
        const executionWorkspaceId = request.content.executionWorkspaceId
        if (executionWorkspaceId !== undefined) {
          if (request.destination.newZone) failure('SPACE_EXECUTION_RESOURCE_CONFLICT', 'Choose an existing execution Workspace or create a new Zone resource.')
          const matches = ports.get().config!.workspaces.filter(workspace => workspace.id === executionWorkspaceId)
          if (matches.length !== 1) failure('SPACE_EXECUTION_WORKSPACE_UNKNOWN', 'The exact execution Workspace is unavailable or ambiguous; no layout or resource was changed.')
          executionWorkspace = structuredClone(matches[0]!)
          if (!executionWorkspace.path || ports.get().config!.hosts.filter(host => host.id === executionWorkspace!.hostId).length !== 1) {
            failure('SPACE_EXECUTION_WORKSPACE_UNKNOWN', 'The execution Workspace has no exact configured Host and directory; no layout or resource was changed.')
          }
        }
      } else if (request.content.kind === 'fork-agent') {
        const source = request.content.source
        const parent = observedAgent(ports.get().sessions, source.agentSessionId)
        if (!parent) failure('AGENT_SESSION_UNKNOWN', 'The source Agent Session is not currently observed; its workbench is retained.')
        if (!parent.capabilities.providerFork?.current) failure('AGENT_FORK_UNSUPPORTED', 'This Provider does not support forking its current conversation.')
        const inspected = await ports.creation(parent.control.hostId, parent.control.agentSessionId)
        if (inspected.kind === 'retired-agent') failure('AGENT_SESSION_RETIRED', 'The original fork source is closed. Its history and workface are retained; explicitly reopen it before forking this Session.')
        if (inspected.kind !== 'agent') failure('AGENT_CREATION_UNKNOWN', 'The original fork source has no confirmed Session. Its request, workface and draft are retained; check the same original operation again.')
        forkParent = inspected
        // Core owns server-local Session identity; the Desktop snapshot owns the route to that server.
        forkExecutionHostId = parent.control.hostId
        const handle = forkParent.nativeHandle
        if (forkParent.agentSessionId !== source.agentSessionId || forkParent.run.runId !== source.expectedRun.runId ||
          forkParent.nativeSourceObservation || handle?.kind !== 'provider' || handle.providerId !== source.expectedNativeHandle.providerId ||
          handle.sessionId !== source.expectedNativeHandle.sessionId || handle.transcriptPath !== source.expectedNativeHandle.transcriptPath) {
          failure('AGENT_FORK_SOURCE_CHANGED', 'The source conversation changed or is unconfirmed. Refresh its identity before this fork; the original Agent remains available.')
        }
        executorId = forkParent.executorId
        const config = ports.get().config!
        if (config.hosts.find(host => host.id === forkExecutionHostId)?.kind === 'local' && !config.executors[executorId]) {
          failure('AGENT_EXECUTOR_NOT_CONFIGURED', 'The source Executor is no longer configured.')
        }
      } else {
        const existingSession = observedAgent(ports.get().sessions, sessionId, options?.expectedAgentHostId)
        if (!existingSession) failure('AGENT_SESSION_UNKNOWN', 'The existing Agent Session is not currently observed.')
        if (options?.expectedAgentRunId !== undefined && existingSession.control.run.runId !== options.expectedAgentRunId)
          failure('SPACE_SOURCE_CHANGED', 'The requested Session Run changed. The original view is kept.')
        existingAgent = existingSession
        report.agent = snapshotFact(existingSession)
      }
    }
    const mint = { tabId: existing?.tabId ?? mintObjectId(), regionId: existing?.regionId ?? from?.regionId ?? mintObjectId() }
    let destination: Destination | undefined
    const resourceInput = request.destination.newZone
    let resourceReference: SpatialRequestBinding['resource']
    if (executionWorkspace) {
      resourceReference = { hostId: executionWorkspace.hostId, path: executionWorkspace.path,
        kind: executionWorkspace.kind === 'worktree' ? 'worktree' : 'directory', branch: executionWorkspace.branch ?? null, sourceWorkspaceId: executionWorkspace.id }
      report.resource = { projectId: directoryIdentity(executionWorkspace.hostId, executionWorkspace.repoPath ?? executionWorkspace.path),
        sourceWorkspaceId: executionWorkspace.id, workspaceId: executionWorkspace.id, hostId: executionWorkspace.hostId,
        path: executionWorkspace.path, kind: resourceReference.kind, branch: resourceReference.branch }
    }
    if (resourceInput) {
      const space = catalog.spaces.find(item => item.spaceId === request.destination.spaceId)
      if (!space || !request.destination.spaceId || request.destination.zoneId || request.destination.tabId || request.destination.regionId || request.destination.split) failure('SPACE_NEW_ZONE_TARGET', 'A new Zone requires one exact Space and no child target.')
      const sourceWorkspace = projectResourceWorkspace(ports.get().config!.workspaces, resourceInput.projectId, resourceInput.sourceWorkspaceId)
      resourceReference = { hostId: sourceWorkspace.hostId, path: resourceInput.path, kind: resourceInput.kind,
        branch: resourceInput.kind === 'worktree' ? resourceInput.branch : null, sourceWorkspaceId: sourceWorkspace.id }
    } else if (selfMove) destination = { kind: 'empty', address: from!, anchor: from!.regionId }
    else {
      destination = spatialDestination(catalog, request.destination, mint, ports.get().layouts)
      if (from) destination = { ...destination, address: { ...destination.address, regionId: from.regionId } }
    }
    if (destination && ports.closing(destination.address.tabId) || from && ports.closing(from.tabId)) failure('SPACE_TARGET_CLOSING', 'An involved Tab is closing; existing contents were preserved.')
    const executionHostId = forkExecutionHostId ?? (operation === 'agent.open' && request.content.kind === 'new-agent'
      ? executionWorkspace?.hostId ?? resourceReference?.hostId ?? catalog.zones.find(zone => zone.zoneId === destination?.address.zoneId)?.hostId
      : existingAgent?.control.hostId)
    let adopted: DesktopCreationInspection | null = null
    let adoptedLocations: AgentMuxSpaceAddress[] = []
    if (operation === 'agent.open' && (request.content.kind === 'new-agent' || request.content.kind === 'fork-agent')) {
      // A deterministic operation ID (Take over, a derived action) outlives this client's
      // request record. Core's operation binding names its only Session; a locally minted
      // second identity would collide with that binding and could never start.
      if (!executionHostId) failure('SPACE_RESOURCE_UNKNOWN', 'The original execution Host is unconfirmed. No Agent identity was reserved and nothing was started.')
      sessionId = await ports.creationSessionId(executionHostId, request.requestId)
      adopted = await operationCreation(ports, executionHostId, sessionId, request.requestId)
      if (adopted?.kind === 'agent') {
        // Lost client correlation does not mean lost presentation. Reuse an exact
        // existing occurrence before reserving another workface for the same Agent.
        catalog = spatialCatalog(ports.get(), topics)
        const regions = new Set(catalog.regions.filter(region => region.kind === 'agent' &&
          region.agentSessionId === sessionId && region.execution?.hostId === executionHostId).map(region => region.regionId))
        adoptedLocations = catalog.locations.filter(location => regions.has(location.regionId))
        const scoped = adoptedLocations.filter(location => match({ displayWorkspaceId: request.destination.displayWorkspaceId,
          groupId: request.destination.groupId }, location))
        const locations = scoped.length ? scoped : adoptedLocations
        if (locations.length === 1) destination = { kind: 'empty', address: locations[0]!, anchor: locations[0]!.regionId }
        existingAgent = observedAgent(ports.get().sessions, sessionId, executionHostId)
      }
    }
    if (operation === 'agent.open' && request.content.kind === 'new-agent' &&
      !toolWorkspace && ports.get().config!.hosts.find(host => host.id === executionHostId)?.kind === 'local' && !ports.get().config!.executors[executorId!]) {
      failure('AGENT_EXECUTOR_NOT_CONFIGURED', 'Choose the exact saved local Executor template ID.')
    }
    if (operation === 'agent.open' && request.content.kind === 'new-agent' && request.content.nativeResumeSource) {
      const executionPath = executionWorkspace?.path ?? resourceReference?.path ?? catalog.zones.find(zone => zone.zoneId === destination?.address.zoneId)?.directoryPath
      if (executionPath !== request.content.nativeResumeSource.workspacePath) {
        failure('AGENT_NATIVE_WORKSPACE_MISMATCH', 'Choose the original conversation execution Workspace. Its saved history and current workface are retained.')
      }
    }
    if (existing && (adopted || existing.executionHostId !== executionHostId || existing.agentSessionId !== sessionId ||
      !destination || !match(existing.target, destination.address) || !holdsRecoverySlot(ports.get(), topics, existing)))
      return { operation, ...await reconcile(ports, topics, existing) }
    const binding: SpatialRequestBinding = existing ? { ...existing, recoveryLaunchClaimed: true } : { requestId: request.requestId, inputDigest, operation, ...(options?.purpose ? { purpose: options.purpose } : {}),
      tabId: destination?.address.tabId ?? mint.tabId, regionId: destination?.address.regionId ?? mint.regionId,
      agentSessionId: sessionId, createAgent: operation === 'agent.open' && request.content.kind !== 'agent-session',
      ...(executionHostId ? { executionHostId } : {}),
      ...(toolWorkspace ? { toolWorkspace: structuredClone(toolWorkspace) } : {}),
      ...(options?.recovery ? { recovery: options.recovery } : {}),
      ...(options?.browserAgent ? { browserAgent: structuredClone(options.browserAgent) } : {}),
      ...(operation === 'agent.open' && request.content.kind === 'fork-agent' ? { forkSource: structuredClone(request.content.source) } : {}),
      ...(from ? { from } : {}), target: destination ? { ...(destination.address.spaceId ? { spaceId: destination.address.spaceId } : {}), ...(destination.address.zoneId ? { zoneId: destination.address.zoneId } : {}), tabId: destination.address.tabId, regionId: destination.anchor ?? destination.address.regionId, displayWorkspaceId: destination.address.displayWorkspaceId, groupId: destination.address.groupId } : { spaceId: request.destination.spaceId!,
        ...(request.destination.displayWorkspaceId ? { displayWorkspaceId: request.destination.displayWorkspaceId } : {}),
        ...(request.destination.groupId ? { groupId: request.destination.groupId } : {}) },
      ...(resourceReference ? { resource: resourceReference } : {}) }
    if (existing) continuation = { original: existing, claim: binding }
    const browserSource = options?.browserAgent?.source
    const sourceTab = browserSource && ports.get().tabs[browserSource.tabId]
    const source = browserSource && sourceTab?.regions[browserSource.regionId]
    ports.patch({ spatialRequests: { ...ports.get().spatialRequests, [request.requestId]: binding },
      ...(sourceTab && source?.kind === 'browser' && source.browserId === options?.browserAgent?.browserId ? {
        tabs: { ...ports.get().tabs, [sourceTab.id]: { ...sourceTab, regions: { ...sourceTab.regions,
          [source.regionId]: { ...source, agentCreationRequestId: request.requestId } } } }
      } : {}) })
    const admitted = await ports.save(false)
    if (!admitted.clientStateWritten) { report.save = admitted; failure('SPACE_INTENT_SAVE_FAILED', 'The request association could not be written; creation has not been dispatched.') }
    // Inspection stays read-only. This explicit open can restore presentation of an
    // existing Session, but can never repeat its creation, resource creation or input.
    if (adopted && (adopted.kind === 'retired-agent' || adoptedLocations.length || !destination)) {
      const reconciled = await reconcile(ports, topics, binding)
      if (request.focus && reconciled.to && reconciled.outcome === 'opened') ports.focus(reconciled.to)
      return { operation, ...reconciled, save: admitted }
    }
    if (selfMove) {
      report.outcome = 'unchanged'; report.to = from!; report.save = { ...admitted, layoutApplied: true }
      if (request.focus) { ports.focus(from!); report.save = await ports.save(true) }
      const snapshot = observedAgent(ports.get().sessions, sessionId, executionHostId ?? undefined)
      report.agent = snapshot ? snapshotFact(snapshot) : null
      return finish()
    }
    if (signal?.aborted) return await fail('The caller disconnected after intent admission; inspect this request without replaying.', 'control')
    if (resourceInput) {
      const result = await ports.createResource({ spaceId: request.destination.spaceId!, resource: resourceInput })
      report.resource = result.resource
      ports.patch({ config: result.config })
      if (!result.workspace) {
        report.issues.push(issue('resource-registration', result.issue?.code ?? 'SPACE_RESOURCE_UNKNOWN', result.issue?.message ?? 'The resource registration is unknown.'))
        report.outcome = 'partial'; return finish()
      }
      const zoneId = workspaceZoneId(request.destination.spaceId!, result.workspace.id)
      ports.patch({ spaceZoneBindings: { ...ports.get().spaceZoneBindings, [zoneId]: { spaceId: request.destination.spaceId!, workspaceId: result.workspace.id } },
        spatialRequests: { ...ports.get().spatialRequests, [request.requestId]: { ...binding, target: { ...binding.target, spaceId: request.destination.spaceId!, zoneId } } } })
      catalog = spatialCatalog(ports.get(), topics)
      destination = spatialDestination(catalog, { spaceId: request.destination.spaceId!, zoneId, newTab: true,
        ...(request.destination.displayWorkspaceId ? { displayWorkspaceId: request.destination.displayWorkspaceId } : {}),
        ...(request.destination.groupId ? { groupId: request.destination.groupId } : {}) }, mint, ports.get().layouts)
      const placed = destination.address
      ports.patch({ spatialRequests: { ...ports.get().spatialRequests, [request.requestId]: { ...binding, target: {
        spaceId: request.destination.spaceId!, zoneId, tabId: placed.tabId, regionId: placed.regionId,
        displayWorkspaceId: placed.displayWorkspaceId, groupId: placed.groupId
      } } } })
    }
    // The first save persists the intent only. Recheck a Run-specific view
    // before adding the Region to the durable layout, after all awaited work.
    if (operation === 'agent.open' && request.content.kind === 'agent-session' && options?.expectedAgentRunId !== undefined) {
      const current = observedAgent(ports.get().sessions, sessionId, executionHostId ?? undefined)
      if (!current || current.id !== existingAgent?.id || current.control.run.runId !== options.expectedAgentRunId ||
          options.authorize && !options.authorize())
        failure('SPACE_SOURCE_CHANGED', 'The original Session or selected location changed. No new view was added.')
    }
    const target = destination!
    if (ports.closing(target.address.tabId)) failure('SPACE_TARGET_CLOSING', 'The target Tab is closing.')
    const zone = catalog.zones.find(item => item.zoneId === target.address.zoneId)
    if (!zone || !zone.hostId || !zone.directoryPath) failure('SPACE_RESOURCE_UNKNOWN', 'The original Zone resource is unavailable; its entity is retained.')
    if (forkParent && zone.hostId !== forkExecutionHostId) failure('AGENT_FORK_HOST_MISMATCH', 'Choose a display destination on the source Host. The source execution directory is retained.')
    const surface: AgentWorkbenchSurface = sourceSurface ?? { kind: 'agent', phase: binding.createAgent && !adopted ? 'launching' : 'attached',
      regionId: target.address.regionId, workspaceId: executionWorkspace?.id ?? target.address.workspaceId, sessionId: existingAgent?.id ?? sessionId }
    if (!existing) {
      const placement = applySpatialPlacement(ports.get(), topics, target, surface, from, options?.besideTabId)
      if (from && !request.focus) ports.preserveMovedFocus?.(from)
      // Record the known removal before patch synchronously captures the durable graph.
      if (from && !Object.hasOwn(placement.tabs, from.tabId)) ports.recordRemovedTab?.(from.tabId)
      ports.patch(placement)
    }
    report.to = target.address
    report.save = existing ? { ...admitted, layoutApplied: true } : await ports.save(true)
    if (!report.save.clientStateWritten && binding.createAgent && !adopted) return await fail('The target workbench could not be written; Agent creation has not been dispatched.', 'layout-save')
    // Focusing a new Tab can unmount the source of an explicit recovery action.
    // Keep the source selected until its last authorization, after the durable layout save.
    if (request.focus && (!binding.createAgent || adopted)) ports.focus(target.address)
    if (adopted?.kind === 'agent') {
      report.agent = agentFact(adopted, executionHostId!)
      await ports.attach(target.address.regionId, { created: adopted, projectionFailures: [] })
      const reconciled = await reconcile(ports, topics, binding)
      const save = await ports.save(Boolean(reconciled.to))
      if (save.reason) {
        const notice = issue('save', 'SPACE_SAVE_UNCONFIRMED', save.reason)
        reconciled.issues.push(notice); ports.notice(notice)
        if (reconciled.outcome === 'opened') reconciled.outcome = 'partial'
      }
      return { operation, ...reconciled, save }
    }
    if (binding.createAgent && operation === 'agent.open' && (request.content.kind === 'new-agent' || request.content.kind === 'fork-agent')) {
      const resourceWorkspace = ports.get().config?.workspaces.find(workspace => workspace.id === zone.workspaceId)
      const topicId = !forkParent && !executionWorkspace && target.address.workspaceId === SCRATCH_WORKSPACE_ID &&
        zone.kind === 'home' && resourceWorkspace ? topics.find(topic => topicContentZoneId(resourceWorkspace, topic) === zone.zoneId)?.id : undefined
      const launchHostId = forkExecutionHostId ?? executionWorkspace?.hostId ?? zone.hostId
      const launch: Parameters<SpatialControlPorts['launch']>[0] = { executorId: executorId!, hostId: launchHostId, workspacePath: forkParent?.workspacePath ?? executionWorkspace?.path ?? (topicId ? resourceWorkspace!.path : zone.directoryPath),
        agentSessionId: sessionId, createOperationId: request.requestId,
        ...(toolWorkspace && executionWorkspace ? { executionWorkspaceId: executionWorkspace.id } : {}),
        ...(toolWorkspace ? { toolWorkspace: structuredClone(toolWorkspace) } : {}),
        ...(request.content.kind === 'fork-agent' ? { forkSource: request.content.source, launchOptions: forkParent!.launchOptions } : {}),
        ...(request.content.kind === 'new-agent' && request.content.launchOptions !== undefined ? { launchOptions: request.content.launchOptions } : {}),
        ...(options?.executorRevision === undefined ? {} : { executorRevision: options.executorRevision }),
        ...(request.content.kind === 'new-agent' && request.content.derivedFrom ? { derivedFrom: request.content.derivedFrom } : {}),
        ...(request.content.kind === 'new-agent' && request.content.nativeResumeSource ? { nativeResumeSource: request.content.nativeResumeSource } : {}),
        ...(topicId ? { scratchTopicId: topicId,
          ...(options?.recovery?.mode === 'start-new' ? { expectedTopicPath: zone.directoryPath } : {}) } : {}),
        ...(request.content.prompt === undefined ? {} : { prompt: request.content.prompt }),
        ...(request.content.inputEpoch === undefined ? {} : { inputEpoch: request.content.inputEpoch }),
        ...(request.content.inputRuntimeId === undefined ? {} : { inputRuntimeId: request.content.inputRuntimeId }),
        ...(options?.agentMuxNote === undefined ? {} : { agentMuxNote: options.agentMuxNote }),
        ...(request.caller ? { creationCaller: { agentSessionId: request.caller.agentSessionId, capability: request.caller.capability ?? '' } } : {}),
        ...(request.caller && request.content.prompt !== undefined ? { initialMessage: { callerAgentSessionId: request.caller.agentSessionId, capability: request.caller.capability ?? '' } } : {}) }
      if (existing && !holdsRecoverySlot(ports.get(), topics, binding))
        failure('SPACE_TARGET_CHANGED', 'The reserved recovery Region changed. No creation was dispatched.')
      if (options?.authorize && !options.authorize(launch)) failure('RECOVERY_SOURCE_CHANGED', 'The original recovery selection changed after intent was saved. Its reserved identity is retained; creation was not dispatched.')
      if (request.focus) ports.focus(target.address)
      continuation = undefined
      const launched = await ports.launch(launch)
      report.agent = agentFact({ ...launched.created, ...(launched.creation ? { creation: launched.creation } : {}) }, launchHostId)
      if (launched.created.agentSessionId !== sessionId) return await fail('Core returned another Session; its healthy Run has been retained for inspection.', 'creation')
      await ports.attach(target.address.regionId, launched)
      const landing = resolveSpatialCommit(ports.get().tabs, target.address.regionId, { kind: 'agent', sessionId })
      report.to = landing.kind === 'landed' ? addressOf(spatialCatalog(ports.get(), topics), target.address.regionId, { ...(target.address.spaceId ? { spaceId: target.address.spaceId } : {}), ...(target.address.zoneId ? { zoneId: target.address.zoneId } : {}), displayWorkspaceId: target.address.displayWorkspaceId, groupId: target.address.groupId }) : null
      // The authoritative Session can classify its navigation lane only after attachment.
      // A late launch receipt must not take focus back after the user intentionally navigated away.
      if (request.focus && report.to && ports.isFocused(report.to)) ports.focus(report.to)
      if (!report.to) report.issues.push(issue('layout', 'SPACE_PLACEMENT_UNKNOWN', 'The Agent is healthy, but its exact Region is no longer observed.'))
      for (const projection of launched.projectionFailures) report.issues.push(issue(projection.step, 'AGENT_DISPLAY_UNCONFIRMED', projection.message))
      if (report.agent.initialPrompt === 'unconfirmed' || report.agent.initialPrompt === 'unknown') report.issues.push(issue('first-prompt', 'INITIAL_PROMPT_UNCONFIRMED', 'Core has not confirmed the original first prompt protocol.'))
      if (report.agent.forkedFrom && report.agent.agentMuxContext !== 'confirmed') report.issues.push(issue('identity-reminder', 'AGENTMUX_CONTEXT_UNCONFIRMED', 'The new Agent exists; its new AgentMux identity reminder has not been confirmed. Inspect this operation without replaying input.'))
      if (report.agent.creationPersistence === 'unconfirmed' || report.agent.creationFailure) report.issues.push(issue('creation',
        report.agent.creationFailure?.code ?? 'AGENT_CREATION_UNCONFIRMED', report.agent.creationFailure?.message ?? 'The new Run is retained; its Session persistence is unconfirmed. Inspect this operation without repeating it.'))
      if (signal?.aborted) report.issues.push(issue('control', 'CONTROL_RECEIPT_INTERRUPTED', 'The caller ended while the healthy Agent continued. Inspect the request ID.'))
      report.save = await ports.save(Boolean(report.to))
    } else if (!report.agent) {
      const snapshot = observedAgent(ports.get().sessions, sessionId, executionHostId ?? undefined)
      report.agent = snapshot ? snapshotFact(snapshot) : null
    }
    if (report.save.reason) report.issues.push(issue('save', 'SPACE_SAVE_UNCONFIRMED', report.save.reason))
    report.outcome = report.issues.length ? 'partial' : operation === 'space.mv' ? 'moved' : 'opened'
    for (const notice of report.issues) ports.notice(notice)
    return finish()
  } catch (error) { return await fail(error, 'owner') }
  finally { if (ownsAdmission) activeRequests.delete(request.requestId) }
}
