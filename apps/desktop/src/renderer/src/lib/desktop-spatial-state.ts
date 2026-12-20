import type { AgentMuxSpatialGraph, AgentMuxSpatialState, AgentMuxSpatialCommit, SpatialJson } from '@agentmux/core/spatial-graph';
import { projectCatalog, retainAdmittedAgentIdentity } from '@agentmux/core/spatial-graph';
import { retainFolderDirectoryIdentity } from '@agentmux/core/space-folder-resources';
import { reconcileSpatialGraphs, sameSpatialValue, type SpatialConflict, type SpatialMerge } from './spatial-merge';
import { homeZoneId, observedSpatialSpaces, observedProjectTopic, originalTopicDescriptor, spatialSources, type SpaceZoneBindings } from '../../../shared/space-addresses';
import type { ScratchTopicSnapshot } from '@agentmux/host/mote-model';
import { spatialCatalog, type SpatialWorkbench } from './space-agent-control';
import { categoriesFromSpatial, categoryResource } from '@agentmux/host/topic-categories';
import { reducePersistedTab, type PersistedWorkbench } from './workbench-persistence';
import { closeWorktreeGraph } from '../../../shared/worktree-closeout';
import { sessionPresentationById } from './session-presentation';
import { desktopAgentExecutionFromSpatial, desktopAgentPresentationFromSpatial } from './desktop-agent-presentation';
import { isOriginalSourceWorkspaceProjection } from './original-space-navigation';
import { sameNavigationLayouts, workbenchSessionSelector } from './workbench-navigation-catalog';
import type { ScratchTopicsSnapshot } from './scratch-topic-snapshots';

const sourceDisplays = new WeakMap<SpatialWorkbench['tabs'], Set<string>>();
function ordinarySpatialLayouts(state: SpatialWorkbench, entries?: [string, SpatialWorkbench['tabs'][string]][]) {
  let sources = sourceDisplays.get(state.tabs);
  if (!sources) {
    sources = new Set((entries ?? Object.entries(state.tabs)).flatMap(([, tab]) => tab.source?.workspaceId ? [tab.workspaceId] : []));
    sourceDisplays.set(state.tabs, sources);
  }
  return Object.fromEntries(Object.entries(state.layouts).filter(([id]) =>
    !isOriginalSourceWorkspaceProjection(id) && !sources.has(id)));
}
/** Host resource descriptors, never a second entity or topology store. */
const tabKey = (id: string) => 'tab:' + id;
const regionKey = (id: string) => 'region:' + id;
const zoneKey = (id: string) => 'zone:' + id;
const json = (value: unknown): SpatialJson => JSON.parse(JSON.stringify(value)) as SpatialJson;
/** Scratch discovery can find files left by an interrupted create. Keep their Home and workface
 * without registering another Topic under an ID already held by a directory Zone. */
function preserveDirectoryTopics(graph: AgentMuxSpatialGraph, previous: AgentMuxSpatialGraph,
  sources = graph.spaces): AgentMuxSpatialGraph {
  const held = new Set<string>();
  for (const zone of previous.zones) if (zone.projectTopic) held.add(zone.projectTopic.topicId);
  if (!held.size) return graph;
  // Classifications can remove the standalone Space. A concurrent merge can have only the Home descriptor.
  const candidates = new Map<string, string>();
  for (const space of sources)
    if (space.kind === 'topic' && space.topicId && held.has(space.topicId)) candidates.set(space.spaceId, space.topicId);
  for (const zone of graph.zones) {
    if (zone.kind !== 'home') continue;
    const origin = graph.resources[zoneKey(zone.zoneId)];
    if (origin && typeof origin === 'object' && !Array.isArray(origin) && origin.contentKind === 'topic' &&
        typeof origin.spaceId === 'string' && typeof origin.topicId === 'string' && held.has(origin.topicId))
      candidates.set(origin.spaceId, origin.topicId);
  }
  if (!candidates.size) return graph;
  const { topics } = projectCatalog(previous);
  const directoryIds = new Set(topics.filter(topic => topic.source === 'directory').map(topic => topic.topicId));
  const registered = new Map(topics.filter(topic => topic.source === 'managed').map(topic => [topic.zoneId, topic.topicId]));
  const resources = { ...graph.resources };
  const unresolved = new Set<string>();
  for (const [spaceId, topicId] of candidates) {
    const zoneId = homeZoneId(spaceId), key = zoneKey(zoneId), origin = resources[key];
    if (!directoryIds.has(topicId) || registered.get(zoneId) === topicId) { candidates.delete(spaceId); continue; }
    if (origin && typeof origin === 'object' && !Array.isArray(origin) && origin.spaceId === spaceId && origin.contentKind === 'topic') {
      const { contentKind: _, topicId: __, ...retained } = origin;
      // Combining a prior identity with a newly observed workspace could manufacture a match.
      const prior = previous.resources[key];
      resources[key] = prior === undefined ? retained : prior;
      if (prior && typeof prior === 'object' && !Array.isArray(prior) && prior.contentKind === 'topic' && prior.topicId === topicId)
        unresolved.add(spaceId);
    }
  }
  if (!candidates.size) return graph;
  const spaces = graph.spaces.map(space => {
    if (space.kind !== 'topic' || !space.topicId || candidates.get(space.spaceId) !== space.topicId) return space;
    const { topicId, ...content } = space;
    return { ...content, kind: 'container' as const,
      issue: `A directory Topic already holds ID ${topicId}. Inspect its Project and the retained files before registering this content.` };
  });
  if (!unresolved.size) return { ...graph, spaces, resources };
  // A dangling descriptor or a contradictory Space must not become a new registration
  // by combining old and discovered fields. Retain the exact prior facts, including gaps.
  const homes = new Set([...unresolved].map(homeZoneId));
  return { ...graph, resources,
    spaces: spaces.filter(space => !unresolved.has(space.spaceId)).concat(previous.spaces.filter(space => unresolved.has(space.spaceId))),
    zones: graph.zones.filter(zone => !homes.has(zone.zoneId)).concat(previous.zones.filter(zone => homes.has(zone.zoneId))),
    bindings: graph.bindings.filter(binding => !homes.has(binding.zoneId)).concat(previous.bindings.filter(binding => homes.has(binding.zoneId))) };
}

export function desktopSpatialGraph(state: SpatialWorkbench, topics: readonly ScratchTopicSnapshot[], previous: AgentMuxSpatialGraph | null = null, removed: ReadonlySet<string> = new Set()): AgentMuxSpatialGraph {
  const closingWorkspaces = new Set(state.config?.workspaces.filter(workspace => workspace.closeout).map(workspace => workspace.id));
  // Explicit entity removal retires the original Zone, but its resource must reach
  // closeWorktreeGraph once so public Files retain their exact original owner.
  const closingZones = new Set(previous?.zones.filter(zone => closingWorkspaces.has(zone.workspaceId)).map(zone => zone.zoneId));
  const categories = [...new Map([...(previous ? categoriesFromSpatial(previous) : []), ...(state.topicCategories ?? [])].map(category => [category.spaceId, category])).values()];
  const tabs = Object.entries(state.tabs);
  const ordinaryTabs = Object.fromEntries(tabs.filter(([, tab]) => !tab.source));
  const ordinaryLayouts = ordinarySpatialLayouts(state, tabs);
  const catalog = spatialCatalog({ ...state, tabs: ordinaryTabs, layouts: ordinaryLayouts, topicCategories: categories }, topics);
  const { locations: _, ...facts } = catalog;
  if (previous) {
    const unprojected = new Set(previous.zones.filter(zone => zone.projectTopic &&
      !state.spaceZoneBindings[zone.zoneId] && !removed.has(zone.zoneId)).map(zone => zone.zoneId));
    if (unprojected.size) {
      facts.zones = facts.zones.filter(zone => !unprojected.has(zone.zoneId));
      facts.bindings = facts.bindings.filter(binding => !unprojected.has(binding.zoneId))
        .concat(previous.bindings.filter(binding => unprojected.has(binding.zoneId)));
    }
  }
  if (state.projectGroups === undefined && previous?.projectGroups) facts.projectGroups = previous.projectGroups;
  const persisted = { tabs: Object.fromEntries(Object.values(ordinaryTabs).map(tab => [tab.id, reducePersistedTab(tab)])), layouts: ordinaryLayouts };
  const sessions = sessionPresentationById(state.sessions);
  const regionFacts = new Map(facts.regions.map(region => [region.regionId, region]));
  const originalRegions = new Map(previous?.regions.map(region => [region.regionId, region]));
  const resources: AgentMuxSpatialGraph['resources'] = {}, tabLayouts: AgentMuxSpatialGraph['tabLayouts'] = {};
  for (const category of categories) resources['space:' + category.spaceId] = categoryResource(category);
  for (const tab of Object.values(persisted.tabs)) {
    const { id: _, workspaceId: __, name: ___, layout, regions, ...metadata } = tab;
    resources[tabKey(tab.id)] = json(metadata);
    tabLayouts[tab.id] = layout;
    for (const surface of Object.values(regions)) {
      const { regionId: _, kind, ...metadata } = surface;
      if (kind === 'agent') {
        const region = regionFacts.get(surface.regionId);
        const session = sessions.get(surface.sessionId);
        const original = originalRegions.get(surface.regionId);
        const runtimeId = session && original?.tabId === tab.id ? desktopAgentExecutionFromSpatial(original, session)?.runtimeId : undefined;
        if (region?.execution && runtimeId !== undefined) region.execution.runtimeId = runtimeId;
        // A local pending surface is not a Core creation receipt. Keep the original
        // Launcher until the real producer confirms its exact Agent and position.
        if (surface.phase === 'launching' && !session && original?.tabId === tab.id && original.kind === 'launcher') {
          const index = facts.regions.findIndex(fact => fact.regionId === surface.regionId && fact.tabId === tab.id);
          if (index >= 0) facts.regions[index] = structuredClone(original);
          const previousResource = previous?.resources[regionKey(surface.regionId)];
          if (previousResource !== undefined) resources[regionKey(surface.regionId)] = structuredClone(previousResource);
          continue;
        }
        const retained = previous && original?.tabId === tab.id ? desktopAgentPresentationFromSpatial(previous, original) : null;
        const presentation = session?.control.kind === 'agent'
          ? { sessionId: surface.sessionId, agentSessionId: session.control.agentSessionId, hostId: session.control.hostId }
          : !session && retained?.sessionId === surface.sessionId ? retained : null;
        // A missing observation does not rebind the original Core Session to its UI key.
        if (!session && presentation && region) region.agentSessionId = presentation.agentSessionId;
        delete (metadata as {
          sessionId?: string;
        }).sessionId;
        if (presentation) Object.assign(metadata, { agentPresentation: presentation });
      }
      resources[regionKey(surface.regionId)] = json(metadata);
    }
  }
  const originalSources = spatialSources(state.config, topics);
  for (const zone of facts.zones) {
    const id = zone.zoneId;
    const projected = state.spaceZoneBindings[id];
    const saved = previous?.resources[zoneKey(id)];
    const savedHome = saved && typeof saved === 'object' && !Array.isArray(saved) && saved.contentKind === 'topic';
    if (savedHome || projected && originalTopicDescriptor in projected) {
      const descriptor = previous ? saved : projected?.[originalTopicDescriptor];
      if (descriptor !== undefined) resources[zoneKey(id)] = descriptor;
      continue;
    }
    const original = originalSources.bindings.filter(binding => binding.zoneId === id);
    const binding = state.spaceZoneBindings[id] ?? (original.length === 1 ? { spaceId: original[0]!.spaceId, workspaceId: zone.workspaceId } : undefined);
    if (!binding)
      continue;
    const { relations: _, resource: _resource, workspacePath: _workspacePath, ...origin } = binding;
    const workspace = state.config?.workspaces.find(workspace => workspace.id === zone.workspaceId);
    const followsWorkspace = binding.directoryPath === undefined && zone.kind !== 'home' && zone.kind !== 'unknown' &&
      workspace?.hostId === zone.hostId && workspace.path === zone.directoryPath;
    const descriptor = saved && typeof saved === 'object' && !Array.isArray(saved) ? { ...saved } : {};
    delete descriptor.workspacePath;
    const originalKind = originalSources.spaces.find(space => space.spaceId === origin.spaceId)?.kind;
    resources[zoneKey(id)] = json({ ...descriptor, ...origin,
      ...(followsWorkspace ? { workspacePath: workspace.path } : {}),
      ...(originalKind === 'topic' || originalKind === 'mote' ? { contentKind: originalKind } : {}) });
  }
  if (previous) {
    for (const field of ['spaces', 'zones', 'tabs', 'regions'] as const) {
      const key = { spaces: 'spaceId', zones: 'zoneId', tabs: 'tabId', regions: 'regionId' }[field];
      const known = new Set(facts[field].map(v => String((v as unknown as Record<string, unknown>)[key])));
      const retained = previous[field].filter(v => { const id = String((v as unknown as Record<string, unknown>)[key]); return !known.has(id) && (!removed.has(id) || field === 'zones' && closingZones.has(id)) && !(field === 'regions' && removed.has((v as AgentMuxSpatialGraph['regions'][number]).tabId)); });
      (facts as unknown as Record<string, unknown>)[field] = [...facts[field], ...retained];
    }
    for (const fact of facts.regions) {
      const original = originalRegions.get(fact.regionId);
      const old = original?.tabId === fact.tabId && original.agentSessionId === fact.agentSessionId ? original : undefined;
      if (old) {
        if (fact.runId === null)
          fact.runId = old.runId;
        if (fact.execution === null)
          fact.execution = old.execution;
      }
    }
    const knownSpaces = new Set(catalog.spaces.map(s => s.spaceId)), knownZones = new Set(catalog.zones.map(z => z.zoneId));
    const keys = new Set(facts.bindings.map(b => JSON.stringify(b)));
    for (const binding of previous.bindings)
      if ((!knownSpaces.has(binding.spaceId) || !knownZones.has(binding.zoneId)) && !keys.has(JSON.stringify(binding)))
        facts.bindings.push(binding);
    for (const [id, data] of Object.entries(previous.resources))
      if (!Object.hasOwn(resources, id) && (!removed.has(id.slice(id.indexOf(':') + 1)) || id.startsWith('zone:') && closingZones.has(id.slice(5)) || id.startsWith('zone:') && data && typeof data === 'object' && !Array.isArray(data) && typeof data.closeoutTargetWorkspaceId === 'string') && !previous.regions.some(r => regionKey(r.regionId) === id && removed.has(r.tabId)))
        resources[id] = data;
    for (const [id, layout] of Object.entries(previous.tabLayouts))
      if (!Object.hasOwn(tabLayouts, id) && !removed.has(id))
        tabLayouts[id] = layout;
  }
  let graph: AgentMuxSpatialGraph = { ...facts, layouts: { ...previous?.layouts, ...persisted.layouts }, tabLayouts, resources };
  if (previous) retainFolderDirectoryIdentity(graph,previous);
  retainAdmittedAgentIdentity(graph,previous);
  const owners = new Set([...graph.zones.map(zone => zone.workspaceId), ...graph.tabs.map(tab => tab.workspaceId), ...Object.keys(graph.layouts)]);
  for (const workspace of state.config?.workspaces ?? []) {
    if (!workspace.closeout || !owners.has(workspace.id)) continue;
    const target = state.config!.workspaces.find(item => item.id === workspace.closeout!.targetWorkspaceId && !item.closeout);
    if (target) graph = closeWorktreeGraph(graph, workspace, target).graph;
  }
  return previous && topics.length ? preserveDirectoryTopics(graph, previous, originalSources.spaces) : graph;
}
/** An unavailable Tab stays on screen at its last visible version. Its
 * unchanged fields cannot become edits to a newer, incomplete Core Tab. */
function visibleProjectionBaseline(graph: AgentMuxSpatialGraph, visible: AgentMuxSpatialGraph, missing: ReadonlySet<string>): AgentMuxSpatialGraph | null {
  const prior = new Map(visible.tabs.filter(tab => missing.has(tab.tabId)).map(tab => [tab.tabId, tab]));
  if (!prior.size) return null;
  const tabLayouts = { ...graph.tabLayouts }, resources = { ...graph.resources };
  for (const [id, tab] of prior) {
    const layout = visible.tabLayouts[id];
    if (layout) tabLayouts[id] = layout;
    for (const key of [tabKey(id), ...tab.regionIds.map(regionKey)]) {
      const value = visible.resources[key];
      if (value !== undefined) resources[key] = value;
    }
  }
  return { ...graph, tabLayouts, resources, tabs: graph.tabs.map(tab => prior.get(tab.tabId) ?? tab),
    regions: graph.regions.filter(region => !prior.has(region.tabId)).concat(visible.regions.filter(region => prior.has(region.tabId))) };
}
function zoneContentIndex(graph: AgentMuxSpatialGraph) {
  const spaces = new Map(graph.spaces.map((space, order) => [space.spaceId, { space, order }]));
  const memberships = new Map<string, AgentMuxSpatialGraph['bindings']>();
  for (const binding of graph.bindings) {
    const known = memberships.get(binding.zoneId);
    if (known) known.push(binding);
    else memberships.set(binding.zoneId, [binding]);
  }
  return { spaces, memberships };
}

/** One reading of which Space and Topic a Zone holds, shared by Zone bindings and the Tabs placed in it. */
function zoneContent(graph: AgentMuxSpatialGraph, index: ReturnType<typeof zoneContentIndex>, zoneId: string) {
  const original = graph.resources[zoneKey(zoneId)];
  const origin = original && typeof original === 'object' && !Array.isArray(original) ? original : null;
  const relationships = index.memberships.get(zoneId) ?? [];
  const declaredSpaceId = typeof origin?.spaceId === 'string' ? origin.spaceId : null;
  const spaceId = declaredSpaceId ?? (relationships.length === 1 ? relationships[0]!.spaceId : null);
  if (!spaceId)
    return null;
  const originalSpace = index.spaces.get(spaceId)?.space;
  const topicId = typeof origin?.topicId === 'string' ? origin.topicId : originalSpace?.topicId;
  return { spaceId, declaredSpaceId, origin, originalSpace, topicId, relationships };
}
export function desktopWorkbenchFromSpatial(graph: AgentMuxSpatialGraph, onUnavailable?: (tabId: string) => void): PersistedWorkbench {
  const tabs: PersistedWorkbench['tabs'] = {};
  const index = zoneContentIndex(graph);
  const regionsById = new Map(graph.regions.map(region => [region.regionId, region]));
  for (const fact of graph.tabs) {
    const metadata = graph.resources[tabKey(fact.tabId)], layout = graph.tabLayouts[fact.tabId];
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata) || !layout) {
      onUnavailable?.(fact.tabId);
      continue;
    }
    const regions: PersistedWorkbench['tabs'][string]['regions'] = {};
    for (const id of fact.regionIds) {
      const region = regionsById.get(id), data = graph.resources[regionKey(id)];
      if (!region || region.tabId !== fact.tabId || !data || typeof data !== 'object' || Array.isArray(data))
        continue;
      // Earlier descriptors used the Tab resource for every Region. An explicit Region
      // resource now survives both save ACK hydration and a fresh client process.
      const { agentPresentation: _, ...resource } = data;
      const presentation = desktopAgentPresentationFromSpatial(graph, region);
      regions[id] = { workspaceId: fact.workspaceId, ...resource, regionId: id, kind: region.kind,
        ...(region.kind === 'agent' ? { sessionId: presentation?.sessionId ?? region.agentSessionId } : {}) } as PersistedWorkbench['tabs'][string]['regions'][string];
    }
    if (Object.keys(regions).length !== fact.regionIds.length) {
      onUnavailable?.(fact.tabId);
      continue;
    }
    const content = fact.zoneId === null ? null : zoneContent(graph, index, fact.zoneId);
    const descriptor = metadata.space && typeof metadata.space === 'object' && !Array.isArray(metadata.space) ? metadata.space : null;
    // Core's exact Tab→Zone survives older host descriptors. Multiple display bindings
    // never select an arbitrary Space; the original resource context remains separate.
    const space = fact.zoneId === null ? undefined : descriptor ? { ...descriptor, ...(content?.declaredSpaceId ? { spaceId: content.declaredSpaceId } : {}), zoneId: fact.zoneId }
      : content?.spaceId ? { spaceId: content.spaceId, zoneId: fact.zoneId } : undefined;
    // A Tab that Core placed in a Topic or Mote Zone belongs to that Topic even when no client
    // wrote the binding: Core admission records only the Tab entity, never a client descriptor.
    const topicId = typeof metadata.topicId === 'string' ? undefined : content?.topicId;
    // Unavailable host data is reported by the consumer, not fabricated here.
    tabs[fact.tabId] = { ...metadata, ...(topicId ? { topicId } : {}), space, id: fact.tabId, workspaceId: fact.workspaceId, layout, regions,
      ...(fact.name === null ? {} : { name: fact.name }) } as PersistedWorkbench['tabs'][string];
  }
  return { tabs, layouts: graph.layouts };
}
export function desktopBindingsFromSpatial(graph: AgentMuxSpatialGraph, config?: Pick<import('../../../shared/contracts').AppConfig, 'workspaces'> | null): SpaceZoneBindings {
  const result: SpaceZoneBindings = {};
  const index = zoneContentIndex(graph);
  const observed = new Set(index.spaces.keys());
  const topics = new Map(projectCatalog(graph).topics.map(topic => [topic.zoneId, topic]));
  for (const zone of graph.zones) {
    const content = zoneContent(graph, index, zone.zoneId);
    if (!content)
      continue;
    const { spaceId, origin, originalSpace, topicId, relationships } = content;
    const originalKind = origin?.contentKind ?? originalSpace?.kind;
    const topic = topics.get(zone.zoneId);
    const workspace = config?.workspaces.find(workspace => workspace.id === zone.workspaceId);
    // Absence of an explicit descriptor is not evidence that an updated Core path is a default.
    // The saved anchor also recognizes an older default ACK after a Workspace path rebind.
    const followsWorkspace = zone.kind !== 'home' && zone.kind !== 'unknown' && zone.directoryPath !== null &&
      origin?.workspaceId === zone.workspaceId && typeof origin.spaceId === 'string' && !Object.hasOwn(origin, 'directoryPath') && (
        origin.workspacePath === zone.directoryPath ||
        workspace?.hostId === zone.hostId && workspace.path === zone.directoryPath ||
        origin.workspacePath === undefined && zone.kind === 'directory' && originalSpace?.hostId === zone.hostId && originalSpace.directoryPath === zone.directoryPath);
    const { zoneId: _, workspaceId: __, ...resource } = zone;
    const spaces = relationships.flatMap(binding => {
      const space = index.spaces.get(binding.spaceId);
      return space ? [space] : [];
    }).sort((left, right) => left.order - right.order);
    result[zone.zoneId] = { spaceId, workspaceId: zone.workspaceId,
      ...(zone.projectTopic || originalKind === 'topic' ? { [originalTopicDescriptor]: graph.resources[zoneKey(zone.zoneId)] } : {}),
      ...(originalKind === 'topic' || originalKind === 'mote' ? { contentKind: originalKind } : {}),
      ...(topicId ? { topicId } : {}),
      ...(topic || originalKind === 'topic' ? { [observedProjectTopic]: topic ?? null } : {}),
      ...(originalKind === 'topic' && origin && Object.hasOwn(origin, 'ownerSpaceId')
        ? { ownerSpaceId: typeof origin.ownerSpaceId === 'string' ? origin.ownerSpaceId : null } : {}),
      ...(!followsWorkspace && zone.directoryPath !== null ? { directoryPath: zone.directoryPath }
        : !followsWorkspace && typeof origin?.directoryPath === 'string' ? { directoryPath: origin.directoryPath } : {}),
      ...(followsWorkspace ? { workspacePath: zone.directoryPath! } : {}),
      resource,
      relations: Object.fromEntries(spaces.map(({ space }) => [space.spaceId, true])),
      [observedSpatialSpaces]: observed };
  }
  return result;
}
export type DesktopSpatialPort = import('../../../shared/contracts').AgentMuxDesktopApi['spatial'];
/** Another writer changed these exact keys to different values; their committed values were kept. */
export class SpatialConflictError extends Error {
  readonly code = 'SPATIAL_ENTITY_CONFLICT';
  constructor(readonly conflicts: readonly SpatialConflict[]) {
    super(`Another writer changed ${conflicts.length === 1 ? 'one workface item' : conflicts.length + ' workface items'} you also edited (${conflicts.map(conflict => conflict.key).join(', ')}). Their saved version is kept and every other change was saved; edit the item again to apply yours.`);
  }
}
const withConflicts = (merge: SpatialMerge, earlier: readonly SpatialConflict[]): SpatialMerge =>
  earlier.length ? { graph: merge.graph, conflicts: [...earlier, ...merge.conflicts] } : merge;
/** A save re-merges against a newer revision this many times before reporting it as unconfirmed. */
const STALE_REVISION_ATTEMPTS = 3;
/**
 * Unconfirmed structural intent older than this is announced while the user works. A normal save
 * settles in milliseconds; this only has to exceed a slow disk sync and a Core lock wait (5 s).
 */
export const SAVE_STALL_AFTER_MS = 15_000;
/** Background retries back off to at most this interval; they never stop while intent is unsaved. */
const SAVE_RETRY_MAX_MS = 120_000;
export type SpatialSaveClock = {
  now(): number
  setTimeout(callback: () => void, delay: number): unknown
  clearTimeout(handle: unknown): void
};
const defaultSaveClock: SpatialSaveClock = { now: () => Date.now(), setTimeout: (callback, delay) => setTimeout(callback, delay),
  clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>) };
export type SpatialSaveObservation = { pendingSince: number | null; lastConfirmedAt: number | null; stalled: boolean;
  lastFailureCode: string | null; conflicts: number };
/**
 * A storage reply still missing when the watchdog finds it older than the stall bound is treated as lost: the
 * write may or may not have landed, exactly like a lost acknowledgement, so the next attempt re-reads and merges
 * against it, and Core's revision check keeps a late write from replacing anything newer. Waiting longer would
 * only hold every later save and checkpoint behind it. The stall notice already says the save has not answered.
 */
export class SpatialReplyOverdueError extends Error {
  readonly code = 'SPATIAL_REPLY_OVERDUE';
  constructor() { super('Workface storage did not answer this save. The changes stay on screen and are retried.'); }
}
/** Workface changes have stayed unconfirmed past the bound. The original work stays visible and retried. */
export class SpatialSaveStalledError extends Error {
  readonly code = 'SPATIAL_SAVE_STALLED';
  constructor(readonly pendingSince: number, readonly lastFailureCode: string | null) {
    super('Workface changes have not reached storage for a while. They stay on screen and are retried automatically'
      + (lastFailureCode ? ` (last failure ${lastFailureCode}).` : '; the current save has not answered yet.'));
  }
}
type ApplySpatialState = (confirmed: AgentMuxSpatialState, baseline: AgentMuxSpatialGraph | null, projection?: AgentMuxSpatialGraph, origin?: 'close') => void;
/** One client's pending edit and revision, with no resource or Session lifecycle. */
export class DesktopSpatialPersistence {
  private state: AgentMuxSpatialState | null = null;
  // Exact resource readers can observe ahead without consuming the UI's apply frontier.
  private applied: AgentMuxSpatialState | null = null;
  private incompleteBaseline: { visible: AgentMuxSpatialGraph; projected: AgentMuxSpatialGraph } | null = null;
  private readConfirmed = false;
  /** One original document, before any work done offline has been merged into it. */
  onLateRead?: (original: AgentMuxSpatialState) => void;
  private startup: { baseline: AgentMuxSpatialGraph; graph: AgentMuxSpatialGraph } | null = null;
  private pending: {
    graph: AgentMuxSpatialGraph;
    baseline: AgentMuxSpatialState;
    // A rebased follow-up contains the winner's values. Keep the last user input
    // separately until this batch has a final ACK. Never use it as a write.
    review?: { baseline: AgentMuxSpatialGraph; attempted: AgentMuxSpatialGraph; intent: AgentMuxSpatialGraph; keys: Set<string> };
  } | null = null;
  private saving: Promise<void> | null = null;
  // A lost close reply needs a read, never a replay. A later close owns its own check.
  private unreadClose: symbol | null = null;
  get needsCloseRead(): boolean { return this.unreadClose !== null; }
  private unconfirmed: { baseline: AgentMuxSpatialState; input: AgentMuxSpatialGraph; graph: AgentMuxSpatialGraph } | null = null;
  // Keys another writer changed to a different value. The committed graph keeps that value; the local
  // intent stays named here until the user's view or the other writer agrees again.
  private retained = new Map<string, SpatialConflict>();
  private readonly removed = new Set<string>();
  private readonly removedProjectGroups = new Set<string>();
  removeProjectGroup(id: string): void { this.removedProjectGroups.add(id); }
  removeEntity(id: string): void { this.removed.add(id); }
  closeWorkspace(workspaceId: string): void {
    for (const zone of this.state?.graph.zones ?? []) if (zone.workspaceId === workspaceId) this.removed.add(zone.zoneId);
  }
  get removedEntities(): ReadonlySet<string> { return this.removed; }
  private apply: ApplySpatialState | null = null;
  private acknowledgeName: ((state: AgentMuxSpatialState) => void) | undefined;
  private unsubscribe: (() => void) | null = null;
  private openingChange: AgentMuxSpatialState | null = null;
  private readonly warn: (error: unknown) => void;
  constructor(private readonly port: Pick<DesktopSpatialPort, 'read' | 'commit' | 'onChange'>, warn: (error: unknown) => void,
    private readonly clock: SpatialSaveClock = defaultSaveClock) {
    // A replaced owner's late save outcome belongs to nobody; the next owner re-captures the workbench.
    this.warn = error => { if (!this.disposed) warn(error); };
  }
  get ready(): boolean { return this.state !== null && this.readConfirmed && !this.startup; }
  /** Read-only observation: equal graphs cannot settle an in-flight or unknown write. */
  get pendingChanges(): boolean { return !!(this.startup || this.pending || this.saving || this.unconfirmed); }
  // When unconfirmed structural intent first appeared, and when Core last confirmed a save.
  private pendingSince: number | null = null;
  private lastConfirmedAt: number | null = null;
  private lastFailureCode: string | null = null;
  private failures = 0;
  private watchdog: ReturnType<SpatialSaveClock['setTimeout']> | null = null;
  private stalled = false;
  /** The facts app.inspect and the installer read; no user content. */
  get saveObservation(): SpatialSaveObservation {
    return { pendingSince: this.pendingChanges ? this.pendingSince : null, lastConfirmedAt: this.lastConfirmedAt,
      stalled: this.stalled, lastFailureCode: this.lastFailureCode, conflicts: this.retained.size };
  }
  /** Start the bounded check once per unconfirmed period; edits inside the period add no timer. */
  private markPending(): void {
    this.pendingSince ??= this.clock.now();
    this.arm(SAVE_STALL_AFTER_MS);
  }
  private arm(delay: number): void {
    if (this.watchdog !== null || this.disposed) return;
    this.watchdog = this.clock.setTimeout(() => { this.watchdog = null; this.check(); }, delay);
  }
  // The storage reply this save is waiting for. The watchdog stops waiting for an overdue one; the
  // request itself is never cancelled.
  private reply: { since: number; abandon: (error: Error) => void } | null = null;
  private awaitReply<T>(request: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const reply = { since: this.clock.now(), abandon: reject };
      this.reply = reply;
      request.then(resolve, reject).finally(() => { if (this.reply === reply) this.reply = null; });
    });
  }
  private check(): void {
    if (!this.pendingChanges || this.pendingSince === null) return;
    if (this.saving) {
      this.arm(SAVE_STALL_AFTER_MS);
      this.reportStall();
      if (this.reply && this.clock.now() - this.reply.since >= SAVE_STALL_AFTER_MS) this.reply.abandon(new SpatialReplyOverdueError());
      return;
    }
    // Nothing is in flight: the last attempt failed or nothing has retried it yet. Retry with backoff.
    this.reportStall();
    this.arm(Math.min(SAVE_RETRY_MAX_MS, SAVE_STALL_AFTER_MS * 2 ** Math.min(this.failures, 4)));
    void this.flush().catch(() => undefined);
  }
  private reportStall(): void {
    if (this.stalled || this.pendingSince === null || this.clock.now() - this.pendingSince < SAVE_STALL_AFTER_MS) return;
    this.stalled = true;
    this.warn(new SpatialSaveStalledError(this.pendingSince, this.lastFailureCode));
  }
  private finishSave(confirmed: boolean): void {
    if (confirmed) {
      this.lastConfirmedAt = this.clock.now();
      this.failures = 0;
      this.lastFailureCode = null;
    }
    if (this.pendingChanges) return;
    this.pendingSince = null;
    if (this.watchdog !== null) { this.clock.clearTimeout(this.watchdog); this.watchdog = null; }
    if (this.stalled) { this.stalled = false; if (confirmed && !this.disposed) this.onRecovered?.(); }
  }
  private failed(error: unknown): void {
    this.failures++;
    this.lastFailureCode = error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code : 'UNKNOWN';
    this.markPending();
  }
  /** Called once when a reported stall is confirmed saved again. */
  onRecovered: (() => void) | null = null;
  private disposed = false;
  /** A replaced owner never retries or reports again; its pending intent belongs to the next owner. */
  dispose(): void {
    this.disposed = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.openingChange = null;
    if (this.watchdog !== null) this.clock.clearTimeout(this.watchdog);
    this.watchdog = null;
  }
  get current(): AgentMuxSpatialState | null { return this.state; }
  // Only a complete projection equal to the applied graph can start a sequence of
  // selection edits. A rebase, different owner or structural edit needs a fresh proof.
  private readonly projected = new WeakMap<AgentMuxSpatialGraph, { inputs: unknown[]; layouts: SpatialWorkbench['layouts'] }>();
  capture(state: SpatialWorkbench & { scratchTopicSnapshots: Record<string, ScratchTopicsSnapshot>;
    projectGroups: NonNullable<SpatialWorkbench['projectGroups']> }): AgentMuxSpatialGraph {
    if (!state.config && this.state) return { ...this.state.graph, projectGroups: state.projectGroups };
    const base = this.ready && (this.pending || this.state?.revision === this.applied?.revision) && !this.removed.size && !this.removedProjectGroups.size
      ? this.pending?.graph ?? this.applied?.graph : undefined;
    const inputs = [state.config, state.spaceZoneBindings, state.topicCategories, state.projectGroups,
      state.originalSpatialGraph, state.scratchTopicSnapshots, state.tabs, workbenchSessionSelector(state.tabs)(state)];
    const prior = base && this.projected.get(base);
    if (base && prior && inputs.every((input, i) => input === prior.inputs[i])) {
      const layouts = ordinarySpatialLayouts(state);
      if (sameNavigationLayouts(layouts, prior.layouts)) {
        const graph = { ...base, layouts: { ...base.layouts, ...layouts } };
        this.projected.set(graph, { inputs: prior.inputs, layouts });
        return graph;
      }
    }
    const graph = this.captureGraph(state, this.state?.graph ?? null, this.removed);
    if (base && !this.pending && sameSpatialValue(graph, base)) {
      this.projected.set(base, { inputs, layouts: ordinarySpatialLayouts(state) });
      return base;
    }
    return graph;
  }
  private captureGraph(state: Parameters<DesktopSpatialPersistence['capture']>[0], previous: AgentMuxSpatialGraph | null, removed: ReadonlySet<string>) {
    const graph = desktopSpatialGraph(state, Object.values(state.scratchTopicSnapshots).flatMap(snapshot => snapshot.topics ?? []),
      previous, removed);
    // Only reconcile gaps in the projection the user actually saw. A newer
    // subscription may already contain our in-flight Launcher. Its Browser
    // attachment belongs to the later edit merged by flush(), not a conflict.
    const gap = this.incompleteBaseline;
    return gap && previous ? reconcileSpatialGraphs(gap.visible, graph, gap.projected).graph : graph;
  }
  /** Exact keys whose local intent conflicts with another writer's committed value. */
  get conflicts(): SpatialConflict[] { return [...this.retained.values()]; }
  /** Record the latest merge's conflicts once per key; a key that agrees again is settled. */
  private retain(conflicts: readonly SpatialConflict[]): void {
    const next = new Map(conflicts.map(conflict => [conflict.key, conflict]));
    const fresh = [...next.values()].filter(conflict => !this.retained.has(conflict.key));
    this.retained = next;
    if (fresh.length) this.warn(new SpatialConflictError(fresh));
  }
  // Reads, subscription events and write replies share one Core revision frontier.
  // A newer observation does not resolve an outstanding request or consume its edits.
  private remember(state: AgentMuxSpatialState): AgentMuxSpatialState {
    if (!this.state || state.revision >= this.state.revision) this.state = state;
    return this.state;
  }
  acceptNames(state: AgentMuxSpatialState): void {
    this.remember(state);
  }
  /** Subscribe before reading. While configuration is loading the shell cannot yet apply changes.
   * Core sends complete documents, so a single newest revision covers the whole interval. */
  private subscribe(): void {
    this.unsubscribe ??= this.port.onChange(state => {
      if (!this.apply) {
        if (!this.openingChange || state.revision >= this.openingChange.revision) this.openingChange = state;
      } else if (this.readConfirmed) this.observe(state);
      else this.remember(state);
    });
  }
  async open(): Promise<AgentMuxSpatialState | null> {
    try { this.subscribe(); } catch (error) { this.warn(error); }
    return this.confirmRead(await this.readWithinDeadline());
  }
  private async readWithinDeadline(): Promise<AgentMuxSpatialState | null> {
    // Bound the observation only. A late response cannot seed the workbench or
    // settle a missing close receipt. Both paths can re-read the original owner.
    let timer: unknown;
    const overdue = new Promise<never>((_, reject) => {
      timer = this.clock.setTimeout(() => reject(new Error('Reading the original Core workface timed out. Local work is retained. Retry saving to restore it.')), SAVE_STALL_AFTER_MS);
    });
    try { return await Promise.race([this.port.read(), overdue]); }
    finally { this.clock.clearTimeout(timer); }
  }
  async read(): Promise<AgentMuxSpatialState | null> {
    return this.confirmRead(await this.port.read());
  }
  private confirmRead(observed: AgentMuxSpatialState | null): AgentMuxSpatialState | null {
    // Keep the last observation available for inspection, even when Retry cannot find the file.
    if (observed === null && (this.state !== null || this.openingChange))
      throw new Error('The original Core spatial document was not returned. Its confirmed references are retained; re-read the original owner.');
    if (observed) this.remember(observed);
    this.readConfirmed = true;
    return this.state;
  }
  async bootstrap(graph: AgentMuxSpatialGraph): Promise<void> {
    if (this.ready) return;
    this.startup ??= { baseline: graph, graph };
    this.markPending();
    if (!this.readConfirmed)
      throw new Error('The Core spatial document has not been read. Original work is retained.');
    await this.flush();
  }
  private async restoreStorage(): Promise<void> {
    const startup = this.startup;
    if (!startup)
      throw new Error('The original workbench is still loading. Retry saving when it is ready.');
    // A failed read is unknown, never an absent document. Read again before any write.
    const firstRead = !this.readConfirmed;
    const remote = this.confirmRead(await this.awaitReply(this.port.read()));
    if (remote) {
      const uncertain = this.unconfirmed;
      const carried = uncertain && reconcileSpatialGraphs(uncertain.input, startup.graph, uncertain.graph);
      const merged = uncertain && carried
        ? withConflicts(reconcileSpatialGraphs(uncertain.baseline.graph, carried.graph, remote.graph, uncertain.graph), carried.conflicts)
        : reconcileSpatialGraphs(startup.baseline, startup.graph, remote.graph);
      this.startup = null;
      if (firstRead) this.onLateRead?.(remote);
      this.retain(merged.conflicts);
      if (sameSpatialValue(merged.graph, remote.graph) && !uncertain) this.publish(remote, startup.graph);
      else {
        this.pending = { baseline: remote, graph: merged.graph };
        // Later user edits are relative to what is on screen. Show restored Tabs before
        // the write waits for its receipt, without advancing the confirmed revision.
        this.apply?.(remote, startup.graph, merged.graph);
      }
    } else {
      const graph = startup.graph;
      this.unconfirmed = { baseline: { schemaVersion: 1, revision: 0, graph: startup.baseline }, input: graph, graph };
      const next = await this.awaitReply(this.port.commit({ expectedRevision: 0, graph }));
      this.unconfirmed = null;
      const latest = this.remember(next);
      this.startup = null;
      if (startup.graph === graph) this.publish(latest, graph);
      else this.pending = { baseline: next, graph: reconcileSpatialGraphs(graph, startup.graph, next.graph).graph };
    }
  }
  connect(apply: ApplySpatialState, acknowledgeName?: (state: AgentMuxSpatialState) => void): () => void {
    this.apply = apply;
    this.applied = this.state;
    this.acknowledgeName = acknowledgeName;
    this.subscribe();
    const latest = this.openingChange;
    this.openingChange = null;
    if (latest) {
      if (this.readConfirmed) this.observe(latest);
      else this.remember(latest);
    }
    return () => { this.unsubscribe?.(); this.unsubscribe = null; this.apply = null; this.acknowledgeName = undefined; };
  }
  /** Explicit refresh and subscription observations use the same revision and pending-edit owner. */
  async refresh(): Promise<void> {
    await this.flush();
    const close = this.unreadClose;
    const state = await (close ? this.readWithinDeadline() : this.port.read());
    if (!state) throw new Error('The original Core spatial document is unconfirmed. Its workface and pending edits are retained; refresh the original owner.');
    const canConfirm = close && this.unreadClose === close && !this.pendingChanges;
    this.observe(state);
    if (canConfirm && this.unreadClose === close) this.unreadClose = null;
  }
  private observe(state: AgentMuxSpatialState): void {
    if (this.remember(state) === state && (!this.applied || state.revision > this.applied.revision) &&
        !this.startup && !this.pending) {
      this.publish(state, this.applied?.graph ?? null);
    }
    // A pure read can arrive first at the same revision; only the producer ACK
    // carries name durability. Publish the matching layout first so a label
    // projection cannot trigger a write against the preceding revision.
    if (state.nameCommit) this.acknowledgeName?.(state);
  }
  projectWorkbench(graph: AgentMuxSpatialGraph, baseline: AgentMuxSpatialGraph | null) {
    const unavailable = new Set<string>();
    const persisted = desktopWorkbenchFromSpatial(graph, id => unavailable.add(id));
    const prior = this.incompleteBaseline?.visible ?? baseline;
    const visible = prior && unavailable.size ? visibleProjectionBaseline(graph, prior, unavailable) : null;
    this.incompleteBaseline = visible ? { visible, projected: graph } : null;
    return { persisted, unavailable };
  }
  private publish(state: AgentMuxSpatialState, baseline: AgentMuxSpatialGraph | null, projection?: AgentMuxSpatialGraph, origin?: 'close'): void {
    this.applied = state;
    this.apply?.(state, baseline, projection, origin);
  }
  stage(graph: AgentMuxSpatialGraph): void {
    if (!this.ready) {
      // A captured edit belongs to the existing bootstrap. Its read/write or
      // watchdog reports failures. Staging it again during Retry is no new failure.
      if (this.startup) { this.startup.graph = graph; this.markPending(); }
      else this.warn(new Error('Core spatial state has not been confirmed. Original work is retained; restore storage and retry.'));
      return;
    }
    // Compare with the latest intent: returning to the confirmed graph can undo
    // an in-flight edit, while repeating that edit should not enqueue another write.
    const review = this.pending?.review;
    if (review && review.intent !== this.pending?.graph && sameSpatialValue(review.intent, graph)) return;
    // Explicitly accepting an already rebased value can settle a conflict
    // without changing the next write or scheduling another one.
    if (review) review.intent = graph;
    const latest = this.pending?.graph ?? this.applied?.graph ?? this.state!.graph;
    const prior = this.projected.get(latest), captured = this.projected.get(graph);
    // Core returns a deep copy. Within one verified projection the client layouts
    // still share every unchanged Tab order, including across successive ACKs.
    if (prior && prior.inputs === captured?.inputs
      ? sameSpatialValue(prior.layouts, captured.layouts)
      : sameSpatialValue(graph, latest))
      return;
    this.pending = { graph, baseline: this.pending?.baseline ?? this.applied ?? this.state!, ...(review ? { review } : {}) };
    this.markPending();
    // Coalesce synchronous structural changes; this never opens a resource or Run.
    // An overdue reply is the stall this owner has already announced, not a second failure.
    queueMicrotask(() => { void this.flush().catch(error => { if (!(error instanceof SpatialReplyOverdueError)) this.warn(error); }); });
  }
  private reviewConflicts(conflicts: readonly SpatialConflict[], baseline: AgentMuxSpatialGraph, attempted = baseline): void {
    if (!this.pending || !conflicts.length) return;
    // A Tab can be created and closed between two lost replies. The previous
    // user input identifies the placements they knew before the first conflict.
    const review = this.pending.review ??= { baseline, attempted, intent: this.pending.graph, keys: new Set<string>() };
    for (const conflict of conflicts) review.keys.add(conflict.key);
  }
  /**
   * Commit against the last confirmed revision. Core checks it under the spatial write lock.
   * A conflicting revision reads and merges the original document. A lost reply retains the attempted
   * graph and reads the original document before the next commit, so later edits reconcile against it.
   */
  private async commitMerged(local: AgentMuxSpatialGraph, retryIntent: AgentMuxSpatialGraph | null, baseline: AgentMuxSpatialState, removals: ReadonlySet<string>,
    groupRemovals: ReadonlySet<string>): Promise<{ next: AgentMuxSpatialState; merged: SpatialMerge }> {
    let remote = this.unconfirmed ? await this.awaitReply(this.port.read()) : this.state ?? baseline;
    for (let attempt = 1; ; attempt++) {
      if (!remote) throw new Error('The durable spatial document is unavailable. Pending work is retained.');
      const uncertain = this.unconfirmed;
      // A lost ACK may have saved the attempted graph. Carry the later input delta onto it, keeping unrelated
      // observed data; equal values permit a merge but never prove who applied the write. A later local edit
      // the attempted graph had already changed elsewhere is a conflict like any other.
      const carried = uncertain && reconcileSpatialGraphs(uncertain.input, local, uncertain.graph);
      const merged = uncertain && carried ? withConflicts(reconcileSpatialGraphs(uncertain.baseline.graph, carried.graph, remote.graph, uncertain.graph), carried.conflicts)
        : remote.revision === baseline.revision ? { graph: local, conflicts: [] } : reconcileSpatialGraphs(baseline.graph, local, remote.graph);
      // A directory Topic may have won the same ID after local discovery.
      if (!this.projected.has(merged.graph)) merged.graph = preserveDirectoryTopics(merged.graph, remote.graph);
      // A subscription can already contain the entire edit (for example a name
      // projection). This cannot settle a write whose reply was lost.
      if (!uncertain && remote.revision > baseline.revision && sameSpatialValue(merged.graph, remote.graph))
        return { next: remote, merged };
      try {
        const next = await this.awaitReply(this.port.commit({ expectedRevision: remote.revision, graph: merged.graph, allowEntityRemoval: removals.size > 0,
          ...(groupRemovals.size ? { removedProjectGroupIds: [...groupRemovals] } : {}) }));
        return { next, merged };
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'SPATIAL_STATE_CONFLICT')) {
          // A close is not a reusable edit. Only an explicit revision conflict permits another attempt.
          if (!retryIntent) {
            this.unreadClose = Symbol();
            throw error;
          }
          this.reviewConflicts(merged.conflicts, baseline.graph, uncertain?.input);
          this.unconfirmed = { baseline: remote, input: retryIntent, graph: merged.graph };
        }
        // Only a document that has moved on is worth merging again right away; anything else is reported, and
        // the next successful read supplies the baseline. An unconfirmed projection is never applied.
        const newer = attempt >= STALE_REVISION_ATTEMPTS ? null : !this.unconfirmed && this.state && this.state.revision > remote.revision
          ? this.state : await this.awaitReply(this.port.read()).catch(() => null);
        if (!newer || newer.revision <= remote.revision) throw error;
        remote = newer;
      }
    }
  }
  /** Commit a close against the workface still on screen. Only its acknowledgement
   * can change the projection. Later edits have the original visible baseline. */
  async commitClose(propose: () => { state: Parameters<DesktopSpatialPersistence['capture']>[0]; removed: ReadonlySet<string> } | null): Promise<void> {
    while (this.saving || this.pending || this.startup) await this.flush();
    const baseline = this.applied ?? this.state;
    if (this.disposed || !this.ready || !baseline || this.unconfirmed)
      throw new Error('The original Core workface is unconfirmed. Restore it before closing this position.');
    const candidate = propose();
    if (!candidate) return;
    const { state, removed } = candidate;
    const graph = this.captureGraph(state, baseline.graph, removed);
    // Hold subscription updates at the usual pending boundary. stage() continues
    // to compare real user edits with the visible graph, never with the candidate.
    const visible = { graph: baseline.graph, baseline };
    this.pending = visible;
    this.markPending();
    const write = Promise.resolve().then(async () => {
      const { next, merged } = await this.commitMerged(graph, null, baseline, removed, new Set());
      const latest = this.remember(next);
      const later = this.pending && this.pending !== visible
        ? reconcileSpatialGraphs(visible.graph, this.pending.graph, latest.graph) : null;
      this.pending = later ? { baseline: latest, graph: later.graph } : null;
      this.retain(later ? [...merged.conflicts, ...later.conflicts] : merged.conflicts);
      this.publish(latest, visible.graph, later?.graph, 'close');
    });
    // Ordinary saves wait for the slot. A close failure belongs only to its caller.
    this.saving = write.catch(() => {});
    let confirmed = false;
    try { await write; confirmed = true; }
    finally {
      this.saving = null;
      if (this.pending === visible) this.pending = null;
      this.finishSave(confirmed);
    }
  }
  async flush(): Promise<void> {
    if (this.saving) {
      await this.saving;
      if (this.pending)
        await this.flush();
      return;
    }
    this.saving = (async () => {
      if (!this.ready) await this.restoreStorage();
      if (!this.pending) return;
      const pending = this.pending, local = pending.graph, baseline = pending.baseline;
      // Compute subsequent edits relative to what the user saw. Treating
      // unpublished changes as visible can overwrite the other writer's values.
      const intent = pending.review?.intent ?? local;
      const removals = new Set(this.removed);
      const groupRemovals = new Set(this.removedProjectGroups);
      const { next, merged } = await this.commitMerged(local, intent, baseline, removals, groupRemovals);
      const selection = merged.graph === local && next.revision === baseline.revision + 1 &&
        !this.unconfirmed && this.projected.get(local);
      const uncertain = this.unconfirmed;
      this.unconfirmed = null;
      const latest = this.remember(next);
      // Later local edits were made against our in-flight graph. Preserve the remote changes accepted by
      // that write, without treating our own ACK as a conflict; a later edit to a key another writer changed
      // meanwhile is reported with this save's conflicts.
      const later = this.pending !== pending && this.pending
        ? selection && this.projected.has(this.pending.graph) ? { graph: this.pending.graph, conflicts: [] }
          : reconcileSpatialGraphs(intent, this.pending.graph, next.graph)
        : null;
      // A conflict may first appear on a successful retry or in the edit
      // queued behind it. Defer the notice until that edit has also settled.
      const conflicts = later ? [...merged.conflicts, ...later.conflicts] : merged.conflicts;
      if (uncertain || later) this.reviewConflicts(conflicts, baseline.graph, uncertain?.input);
      const review = this.pending?.review;
      if (!review) this.retain(conflicts);
      else if (!later) {
        // A carried conflict can already be settled if both writers agreed offline.
        const remaining = conflicts.filter(item => !review.keys.has(item.key));
        const rechecked = reconcileSpatialGraphs(review.baseline, review.intent, latest.graph, review.attempted);
        for (const conflict of rechecked.conflicts) if (review.keys.has(conflict.key)) remaining.push(conflict);
        this.retain(remaining);
      }
      for (const id of removals)
        this.removed.delete(id);
      for (const id of groupRemovals) this.removedProjectGroups.delete(id);
      if (later) this.pending = { baseline: next, graph: later.graph, ...(review ? { review } : {}) };
      else if (this.pending === pending) {
        this.pending = null;
        // An exact CAS of selection alone confirms the layout already on screen.
        // Keep Core's receipt without rebuilding the live Tabs and Regions from it.
        if (selection && latest === next) {
          this.projected.set(next.graph, selection);
          this.applied = next;
        } else {
          // A conflict applies the committed value against the baseline the UI already shows.
          this.publish(latest, local);
        }
      }
    })();
    try {
      await this.saving;
    }
    catch (error) {
      this.failed(error);
      throw error;
    }
    finally {
      this.saving = null;
    }
    if (this.pending)
      await this.flush();
    else this.finishSave(true);
  }
}
