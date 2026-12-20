import { AGENTMUX_DISPLAY_LABEL_RESOURCE, AGENTMUX_SPATIAL_AGENT_OPEN_RESOURCE, type AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph';
import { deriveObjectId } from '@agentmux/core/object-id';
import { createWorkbenchViewLayout, closeWorkbenchRegion, groupIds, removeTab, leafIdsMatchRecords, regionIds, regionLeafId, replaceLeaf, splitWorkbenchRegion, type TabGroup, type WorkbenchViewLayout, type WorkspaceLayout } from '@agentmux/layout';

/** Compare persisted facts without treating JSON property order as a content change. */
export function sameSpatialValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && a.length !== (b as unknown[]).length) return false;
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  const keys = Object.keys(left).filter(key => left[key] !== undefined);
  return keys.length === Object.keys(right).filter(key => right[key] !== undefined).length &&
    keys.every(key => Object.hasOwn(right, key) && sameSpatialValue(left[key], right[key]));
}

/** One key that two writers changed to different values. The committed graph keeps the remote value. */
export type SpatialConflict = { key: string };
export type SpatialMerge = { graph: AgentMuxSpatialGraph; conflicts: SpatialConflict[] };

type Layout = WorkspaceLayout;
type TabLayout = WorkbenchViewLayout;
type Tab = AgentMuxSpatialGraph['tabs'][number];
type Region = AgentMuxSpatialGraph['regions'][number];
const ENTITY_FIELDS = [['spaces', 'spaceId'], ['zones', 'zoneId'], ['tabs', 'tabId'], ['regions', 'regionId'], ['bindings', null], ['projectGroups', 'groupId']] as const;

/**
 * Three-way merge of one value. Local is unchanged only when it equals both the base and an attempted
 * write whose acknowledgement was lost (`middle`), so returning to the base after such a write is still a
 * local edit. Local wins whenever remote matches any of base, middle or local. Only a remote value that
 * differs from all three is a conflict: that key keeps the remote value and is reported.
 */
function choose<T>(key: string, before: T | undefined, middle: T | undefined, after: T | undefined, remote: T | undefined,
  conflicts: SpatialConflict[]): { take: 'remote' | 'local' } {
  if (sameSpatialValue(before, after) && sameSpatialValue(middle, after)) return { take: 'remote' };
  if (sameSpatialValue(remote, before) || sameSpatialValue(remote, middle) || sameSpatialValue(remote, after)) return { take: 'local' };
  conflicts.push({ key });
  return { take: 'remote' };
}

/**
 * A Group's Tab order. A Tab is closed when this side dropped one it knew (including one its attempted write
 * added) or the other side dropped one of the base; every other Tab either side holds stays. The order comes
 * from the side that alone moved existing Tabs, else the remote, and the other side's new Tabs follow it, so a
 * one-sided change keeps its exact order. Both moving the same Tabs differently is a conflict on the order.
 */
function mergeOrder(key: string, before: readonly string[] | undefined, middle: readonly string[] | undefined,
  local: readonly string[], remote: readonly string[], conflicts: SpatialConflict[]): string[] {
  const base = before ?? middle ?? [];
  const mine = new Set(local), theirs = new Set(remote), baseline = new Set(base);
  const closed = new Set([...base, ...(middle ?? [])].filter(id => !mine.has(id)));
  for (const id of before ?? []) if (!theirs.has(id)) closed.add(id);
  const existing = (side: readonly string[]) => side.filter(id => baseline.has(id) && !closed.has(id));
  const order = choose(key + ':order', existing(base), existing(middle ?? base), existing(local), existing(remote), conflicts);
  const [first, second, included] = order.take === 'local' ? [local, remote, mine] : [remote, local, theirs];
  return [...first.filter(id => !closed.has(id)), ...second.filter(id => !closed.has(id) && !included.has(id))];
}

function mergeGroup(key: string, before: TabGroup | undefined, middle: TabGroup | undefined, local: TabGroup, remote: TabGroup,
  conflicts: SpatialConflict[]): TabGroup {
  const tabOrder = mergeOrder(key, before?.tabOrder, middle?.tabOrder, local.tabOrder, remote.tabOrder, conflicts);
  const selection = (group: TabGroup | undefined) => group && { activeTabId: group.activeTabId, recentTabIds: group.recentTabIds };
  const chosen = choose(key + ':selection', selection(before), selection(middle), selection(local), selection(remote), conflicts).take === 'local' ? local : remote;
  const members = new Set(tabOrder);
  const activeTabId = chosen.activeTabId !== null && members.has(chosen.activeTabId) ? chosen.activeTabId : tabOrder[0] ?? null;
  return { ...remote, tabOrder, activeTabId, recentTabIds: chosen.recentTabIds.filter(id => members.has(id)) };
}

/** Every Tab shown in some Group of this display Workspace. */
const placed = (layout: Layout | undefined) => new Set(layout?.groups.flatMap(group => group.tabOrder) ?? []);

/** The same Group id can occur in several display Workspaces. Compare one Workspace at a time. */
function knownPlacements(before: Layout | undefined, middle: Layout | undefined) {
  const known = new Map(before?.groups.map(group => [group.id, new Set(group.tabOrder)]));
  if (middle && middle !== before) for (const group of middle.groups) {
    const ids = known.get(group.id);
    if (ids) for (const id of group.tabOrder) ids.add(id);
    else known.set(group.id, new Set(group.tabOrder));
  }
  return known;
}

/**
 * A Tab that either side shows here and neither side closed stays shown, even when the other side's split
 * tree won and dropped the Group it was in. It returns to a Group either side had it in, else the active one.
 */
function keepPlaced(merged: Layout, before: Layout | undefined, middle: Layout | undefined, local: Layout, remote: Layout, tabs: ReadonlySet<string>,
  retained: ReadonlyMap<string, string>): Layout {
  const was = placed(before), mine = placed(local), theirs = placed(remote), shown = placed(merged);
  if (middle && middle !== before) for (const group of middle.groups) for (const id of group.tabOrder) was.add(id);
  const missing = new Set([...mine, ...theirs].filter(id => tabs.has(id) && !shown.has(id) &&
    (!was.has(id) || mine.has(id) && theirs.has(id))));
  // If the selected split tree dropped a newly bound Group, keep its occurrence
  // in this Workspace alone. A placement elsewhere cannot reopen a closed view.
  const surviving = new Set(merged.groups.map(group => group.id));
  if (retained.size && remote.groups.some(group => !surviving.has(group.id))) {
    const known = knownPlacements(before, middle);
    for (const group of remote.groups) if (!surviving.has(group.id)) for (const id of group.tabOrder)
      if (retained.has(id) && !shown.has(id) && !known.get(group.id)?.has(id)) missing.add(id);
  }
  if (!missing.size) return merged;
  const homes = new Map<string, string>();
  for (const side of [local, remote]) for (const group of side.groups) if (surviving.has(group.id))
    for (const id of group.tabOrder) if (missing.has(id) && !homes.has(id)) homes.set(id, group.id);
  const additions = new Map<string, string[]>();
  for (const id of missing) {
    const home = homes.get(id) ?? merged.activeGroupId;
    if (!additions.has(home)) additions.set(home, []);
    additions.get(home)!.push(id);
  }
  return { ...merged, groups: merged.groups.map(group => {
    const added = additions.get(group.id);
    return added ? { ...group, tabOrder: [...group.tabOrder, ...added], activeTabId: group.activeTabId ?? added[0]! } : group;
  }) };
}

/** A display Workspace merges per Group; only its split tree and active Group compare as whole values. */
function mergeLayout(key: string, before: Layout | undefined, middle: Layout | undefined, local: Layout, remote: Layout,
  tabs: ReadonlySet<string>, retained: ReadonlyMap<string, string>, conflicts: SpatialConflict[]): Layout {
  const tree = (layout: Layout | undefined) => layout && { root: layout.root, activeGroupId: layout.activeGroupId };
  const structure = choose(key + ':tree', tree(before), tree(middle), tree(local), tree(remote), conflicts).take === 'local' ? local : remote;
  const index = (layout: Layout | undefined) => new Map(layout?.groups.map(group => [group.id, group]));
  const base = index(before), between = middle === before ? base : index(middle), left = index(local), right = index(remote);
  const collapsed = new Map<string, string>();
  const groups = groupIds(structure.root).map(id => {
    const mine = left.get(id), theirs = right.get(id);
    if (!theirs) return mine!;
    if (mine) return mergeGroup(`${key}:${id}`, base.get(id), between.get(id), mine, theirs, conflicts);
    // The remote tree still names a Group the local close collapsed.
    // Subtract known occurrences in one pass, preserving any new arrivals.
    if (!base.has(id) && !between.has(id)) return theirs;
    const remaining = mergeGroup(`${key}:${id}`, base.get(id), between.get(id), { ...theirs, tabOrder: [] }, theirs, conflicts);
    if (remaining.tabOrder.length || !theirs.tabOrder.length) return remaining;
    // Let the layout owner remove the last member and collapse its leaf once.
    const last = theirs.tabOrder.at(-1)!;
    collapsed.set(id, last);
    return { ...remaining, tabOrder: [last], activeTabId: last };
  });
  let merged = { root: structure.root, activeGroupId: structure.activeGroupId, groups };
  for (const [groupId, tabId] of collapsed) merged = removeTab(merged, groupId, tabId);
  if (merged.activeGroupId !== structure.activeGroupId && merged.groups.some(group => group.id === structure.activeGroupId))
    merged.activeGroupId = structure.activeGroupId;
  return keepPlaced(merged, before, middle, local, remote, tabs, retained);
}

type RegionMerge = { retained: ReadonlySet<string>; closed: ReadonlySet<string>; owners: ReadonlyMap<string, string> };

/** Keep the committed replacement in place, applying the independent changes to its siblings. */
function keepSplitEdits(remote: TabLayout, local: TabLayout, { owners, closed }: RegionMerge, retained: boolean): TabLayout['root'] {
  const theirs = new Set(regionIds(remote.root));
  // A file or child page can finish opening during a close. Drop leaves
  // removed by the ACK before grafting the new branch onto its surviving peer.
  if (!retained) {
    if (!regionIds(local.root).some(id => owners.has(id) && !theirs.has(id))) return remote.root;
    for (const id of regionIds(local.root)) if (!owners.has(id)) local = closeWorkbenchRegion(local, id);
  }
  const mine = regionIds(local.root);
  const shared = mine.filter(id => theirs.has(id) && owners.has(id));
  // Reuse the local subtree at its sole shared anchor or the vacated position.
  const anchor = shared.length <= 1 && mine.every(id => owners.has(id))
    ? shared[0] ?? (retained ? [...theirs].find(id => closed.has(id)) : undefined) : undefined;
  if (retained) for (const id of theirs) if (id !== anchor && closed.has(id)) remote = closeWorkbenchRegion(remote, id);
  if (anchor) return replaceLeaf(remote.root, regionLeafId, anchor, local.root);
  // With competing trees, keep their established geometry and insert new leaves in local reading order.
  let previous: string | undefined;
  for (const id of mine) {
    if (!owners.has(id)) continue;
    if (!theirs.has(id)) remote = splitWorkbenchRegion(remote, previous ?? shared[0] ?? remote.activeRegionId, previous ? 'right' : 'left', id);
    previous = id;
  }
  return remote.root;
}

/** A Tab's split tree and its active Region are independent facts; the selection must stay a leaf. */
function mergeTabLayout(key: string, before: TabLayout | undefined, middle: TabLayout | undefined, local: TabLayout, remote: TabLayout,
  regions: RegionMerge, conflicts: SpatialConflict[]): TabLayout {
  // A replacement can occupy an unchanged leaf. Its saved tree must win over the stale close.
  const retained = regions.retained.size > 0 && regionIds(remote.root).some(id => regions.retained.has(id));
  const useLocal = !retained && choose(key + ':tree', before?.root, middle?.root, local.root, remote.root, conflicts).take === 'local';
  const root = useLocal ? local.root : keepSplitEdits(remote, local, regions, retained);
  const active = choose(key + ':selection', before?.activeRegionId, middle?.activeRegionId, local.activeRegionId, remote.activeRegionId, conflicts)
    .take === 'local' ? local.activeRegionId : remote.activeRegionId;
  const leaves = regionIds(root);
  return { ...remote, root, activeRegionId: leaves.includes(active) ? active : leaves.includes(remote.activeRegionId) ? remote.activeRegionId : leaves[0]! };
}

/** A mirror shares edits and detached Regions. A pure close must retain leaves that mirror still displays. */
function tabsChangedDuringRemoval(base: AgentMuxSpatialGraph, local: AgentMuxSpatialGraph, remote: AgentMuxSpatialGraph,
  intermediate: AgentMuxSpatialGraph, unresolved: ReadonlySet<string>) {
  const localTabs = new Map(local.tabs.map(tab => [tab.tabId, tab.regionIds]));
  const present = new Map(remote.tabs.map(tab => [tab.tabId, tab]));
  const removals = new Map<string, Tab[]>(), inUse = new Set<string>();
  let localRegions: Set<string> | undefined;
  for (const known of intermediate === base ? [base] : [base, intermediate]) for (const tab of known.tabs) {
    const { tabId, regionIds } = tab;
    const remaining = localTabs.get(tabId);
    if (!remaining) {
      const versions = removals.get(tabId);
      if (versions) versions.push(tab);
      else removals.set(tabId, [tab]);
      continue;
    }
    if (remaining.length >= regionIds.length) continue;
    const kept = new Set(remaining), removed = regionIds.filter(id => !kept.has(id));
    if (removed.length + kept.size !== regionIds.length) continue; // A replacement split.
    const visible = localRegions ??= new Set(local.regions.map(region => region.regionId));
    if (removed.some(id => visible.has(id))) continue; // A leaf moved to another Tab.
    // An unacknowledged split might exist only locally. Its new leaf must stay visible.
    const shown = new Set(present.get(tabId)?.regionIds);
    if (removed.some(id => shown.has(id)) && remaining.every(id => shown.has(id))) inUse.add(tabId);
  }
  const layouts = new Map<string, 'new-placement' | 'new-region'>();
  const retained = new Map<string, 'new-placement' | 'new-region' | 'new-owner'>();
  if (!removals.size && !inUse.size) return { retained, layouts };
  // The Tab owns membership even when a new leaf's Region record is unavailable.
  // A composition can also move the whole Tab without moving its display Group.
  for (const [id, versions] of removals) {
    const tab = present.get(id);
    if (!tab) continue;
    if (!versions.some(known => known.workspaceId === tab.workspaceId && known.zoneId === tab.zoneId))
      retained.set(id, 'new-owner');
    const members = new Set(versions.flatMap(known => known.regionIds));
    if (tab.regionIds.some(regionId => !members.has(regionId) || unresolved.has(regionId))) retained.set(id, 'new-region');
  }
  const originals = new Map(base.regions.map(region => [region.regionId, region]));
  const attempted = intermediate !== base ? new Map(intermediate.regions.map(region => [region.regionId, region])) : null;
  const affected = (id: string) => removals.has(id) ? retained : inUse.has(id) ? layouts : undefined;
  for (const region of remote.regions) {
    const target = affected(region.tabId);
    if (!target || !present.has(region.tabId) || target === layouts && localRegions?.has(region.regionId)) continue;
    // A known Region with a new binding still belongs to the other writer.
    const key = 'region:' + region.regionId;
    if (sameSpatialValue(originals.get(region.regionId), region) && sameSpatialValue(base.resources[key], remote.resources[key])) continue;
    if (attempted && sameSpatialValue(attempted.get(region.regionId), region) && sameSpatialValue(intermediate.resources[key], remote.resources[key])) continue;
    target.set(region.tabId, 'new-region');
  }
  for (const [workspace, layout] of Object.entries(remote.layouts)) {
    const known = knownPlacements(base.layouts[workspace], intermediate.layouts[workspace]);
    for (const group of layout.groups) for (const id of group.tabOrder) {
      const target = affected(id);
      if (target && present.has(id) && !known.get(group.id)?.has(id) && (target === layouts || !target.has(id))) target.set(id, 'new-placement');
    }
  }
  return { retained, layouts };
}

// A split needs one surviving display, not a copy at each location the user closed.
// Follow its original display Workspace (which can differ from the resource owner).
function placeSurvivors(result: AgentMuxSpatialGraph, source: AgentMuxSpatialGraph, targets: Map<string, string[]>) {
  if (!targets.size) return;
  for (const [workspace, original] of Object.entries(source.layouts)) {
    const layout = result.layouts[workspace];
    if (!layout) continue;
    const groups = new Map(layout.groups.map(group => [group.id, group]));
    const additions = new Map<string, string[]>();
    for (const group of original.groups) for (const id of group.tabOrder) {
      const ids = targets.get(id);
      if (!ids) continue;
      targets.delete(id);
      const home = groups.has(group.id) ? group.id : layout.activeGroupId;
      if (!additions.has(home)) additions.set(home, []);
      additions.get(home)!.push(...ids);
    }
    if (additions.size) result.layouts[workspace] = { ...layout, groups: layout.groups.map(group => {
      const added = additions.get(group.id);
      return added ? { ...group, tabOrder: [...group.tabOrder, ...added], activeTabId: group.activeTabId ?? added[0]! } : group;
    }) };
    if (!targets.size) return;
  }
}

// If deletion won, do not revive the closed Tab or its old leaves. A genuinely
// new split still owns its Region (including its draft). Promote just that leaf,
// with a repeatable Tab identity across retries of the same save.
function rescueNewSplits(result: AgentMuxSpatialGraph, base: AgentMuxSpatialGraph, local: AgentMuxSpatialGraph,
  removed: ReadonlySet<string>, owners: Map<string, string>, rejected: Set<string>) {
  const pending = result.regions.filter(region => removed.has(region.tabId));
  if (!pending.length) return;
  const known = new Set(base.regions.map(region => region.regionId));
  const parents = new Map(local.tabs.map(tab => [tab.tabId, tab]));
  const occupied = new Set(result.tabs.map(tab => tab.tabId));
  const targets = new Map<string, string[]>();
  for (const region of pending) {
    const { tabId: sourceId, regionId } = region;
    const source = parents.get(sourceId);
    if (!source || known.has(regionId) || !source.regionIds.includes(regionId)) continue;
    const tabId = deriveObjectId('workbench.recovered-split', JSON.stringify([sourceId, regionId]));
    if (occupied.has(tabId)) throw new Error('The recovered split conflicts with an existing Tab. Pending work is retained.');
    occupied.add(tabId);
    rejected.add(sourceId);
    if (!targets.has(sourceId)) targets.set(sourceId, []);
    targets.get(sourceId)!.push(tabId);
    owners.set(regionId, tabId);
    result.tabs.push({ tabId, workspaceId: source.workspaceId, zoneId: source.zoneId, name: null, regionIds: [regionId] });
    result.tabLayouts[tabId] = createWorkbenchViewLayout(regionId);
    const metadata = local.resources['tab:' + sourceId];
    const details = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {};
    result.resources['tab:' + tabId] = { titleRegionId: regionId,
      ...(details.space ? { space: details.space } : {}), ...(details.topicId ? { topicId: details.topicId } : {}) };
  }
  result.regions = result.regions.map(region => {
    const owner = owners.get(region.regionId);
    return owner && owner !== region.tabId ? { ...region, tabId: owner } : region;
  });
  placeSurvivors(result, local, targets);
  if (targets.size) throw new Error('The new split has no remaining display Workspace. Pending work is retained.');
}

/** A promoted Region retains its identity. Compare the source splits without leaves now owned by another Tab. */
function withoutMovedRegions(layout: TabLayout, tabId: string, owners: ReadonlyMap<string, string>): TabLayout | undefined {
  for (const id of regionIds(layout.root)) {
    if (!owners.has(id) || owners.get(id) === tabId) continue;
    if (layout.root.type === 'leaf') return undefined;
    layout = closeWorkbenchRegion(layout, id);
  }
  return layout;
}

// Promotion moves an existing surface. Merge its position separately, keeping
// the chosen content (including execution identity) as one complete record.
function mergeMovedRegion(key: string, before: Region, middle: Region, local: Region, remote: Region,
  conflicts: SpatialConflict[]): Region {
  const placement = choose(key, before.tabId, middle.tabId, local.tabId, remote.tabId, conflicts);
  const tabId = placement.take === 'local' ? local.tabId : remote.tabId;
  const atDestination = (region: Region) => region.tabId === tabId ? region : { ...region, tabId };
  const mine = atDestination(local), theirs = atDestination(remote);
  return choose(key + ':content', atDestination(before), atDestination(middle), mine, theirs, conflicts).take === 'local'
    ? mine : theirs;
}

// Match the reader: a Region still pointing at its old Tab is also incomplete.
// Allow the writer to fill a gap only when it saw that same placement and content.
function unobservedLeaves(remote: AgentMuxSpatialGraph, records: ReadonlyMap<string, Region>,
  base: AgentMuxSpatialGraph, intermediate: AgentMuxSpatialGraph): Set<string> {
  const missing = new Map<string, string>();
  for (const tab of remote.tabs) for (const id of tab.regionIds) {
    if (records.get(id)?.tabId !== tab.tabId) missing.set(id, tab.tabId);
  }
  for (const known of intermediate === base ? [base] : [base, intermediate]) {
    if (!missing.size) break;
    const observed = new Map(known.regions.map(region => [region.regionId, region]));
    for (const tab of known.tabs) for (const id of tab.regionIds) {
      if (missing.get(id) !== tab.tabId || !sameSpatialValue(observed.get(id), records.get(id))) continue;
      const key = 'region:' + id;
      if (sameSpatialValue(known.resources[key], remote.resources[key])) missing.delete(id);
    }
  }
  return new Set(missing.keys());
}

/**
 * Rebase local intent onto the committed remote graph. Every key merges independently; a conflict on one
 * key keeps the remote value for that key, is returned by name, and never blocks the other keys.
 */
export function reconcileSpatialGraphs(base: AgentMuxSpatialGraph, local: AgentMuxSpatialGraph, remote: AgentMuxSpatialGraph,
  intermediate: AgentMuxSpatialGraph = base): SpatialMerge {
  const result = structuredClone(remote), conflicts: SpatialConflict[] = [];
  const records = new Map(remote.regions.map(region => [region.regionId, region]));
  const retainedRegions = unobservedLeaves(remote, records, base, intermediate);
  const { retained: retainedTabs, layouts: retainedLayouts } =
    tabsChangedDuringRemoval(base, local, remote, intermediate, retainedRegions);
  // A new placement needs the original tree. A changed binding protects
  // only that leaf, so unrelated sibling edits can still be applied.
  for (const [id, change] of retainedLayouts) conflicts.push({ key: 'tabs:' + id + ':' + change });
  const closedRegions = new Set<string>();
  if (retainedTabs.size) {
    for (const region of remote.regions) if (retainedTabs.has(region.tabId)) retainedRegions.add(region.regionId);
    for (const tab of remote.tabs) if (retainedTabs.has(tab.tabId)) for (const id of tab.regionIds) retainedRegions.add(id);
    for (const [id, change] of retainedTabs) conflicts.push({ key: 'tabs:' + id + ':' + change });
  }
  for (const [field, key] of ENTITY_FIELDS) {
    if (field === 'projectGroups' && !base.projectGroups && !local.projectGroups && !remote.projectGroups && !intermediate.projectGroups) continue;
    const identity = (value: unknown) => key ? String((value as Record<string, unknown>)[key])
      : JSON.stringify([(value as { zoneId: string }).zoneId, (value as { spaceId: string }).spaceId]);
    const index = (values: readonly unknown[] | undefined) => new Map((values ?? []).map(value => [identity(value), value]));
    const original = index(base[field]), changed = index(local[field]);
    const current: Map<string, unknown> = field === 'regions' ? records : index(remote[field]);
    const between = intermediate === base ? original : index(intermediate[field]);
    for (const id of new Set([...original.keys(), ...changed.keys(), ...between.keys()])) {
      if (field === 'tabs' && retainedTabs.has(id) || field === 'regions' && retainedRegions.has(id)) continue;
      let before = original.get(id), after = changed.get(id), middle = between.get(id);
      // A name has its own exact label revision and a Tab's Regions follow its merged split tree, so
      // neither decides the Tab entity: the rebase keeps the confirmed remote name and projects the Regions.
      if (field === 'tabs' && current.has(id)) {
        const { name, nameRevision, regionIds } = current.get(id) as Tab;
        const owned = (tab: unknown) => {
          if (!tab) return tab;
          const value = { ...tab as Tab, name, regionIds };
          if (nameRevision === undefined) delete value.nameRevision;
          else value.nameRevision = nameRevision;
          return value;
        };
        before = owned(before); after = owned(after); middle = owned(middle);
      }
      let theirs = current.get(id);
      if (field === 'regions' && before && middle && after && theirs && (after as Region).tabId !== (theirs as Region).tabId) {
        current.set(id, mergeMovedRegion('regions:' + id, before as Region, middle as Region, after as Region, theirs as Region, conflicts));
        continue;
      }
      const closingRegion = field === 'regions' && after === undefined && theirs !== undefined;
      if (closingRegion) {
        // A close applies to the content the writer knew, including its own unacknowledged save.
        const content = (region: unknown, graph: AgentMuxSpatialGraph) => region && [region, graph.resources['region:' + id]];
        before = content(before, base); middle = content(middle, intermediate); theirs = content(theirs, remote);
      }
      if (choose(`${field}:${id}`, before, middle, after, theirs, conflicts).take !== 'local') {
        if (closingRegion) retainedRegions.add(id);
        continue;
      }
      // A missing Region record alone cannot authorize removing an unknown leaf.
      if (closingRegion) closedRegions.add(id);
      if (after === undefined) current.delete(id);
      else current.set(id, after);
    }
    (result as unknown as Record<string, unknown>)[field] = [...current.values()];
  }
  const tabs = new Set(result.tabs.map(tab => tab.tabId));
  const owners = new Map(result.regions.map(region => [region.regionId, region.tabId]));
  const regions = { retained: retainedRegions, closed: closedRegions, owners };
  // Each writer may detach a different half of a split. Neither can detach the
  // last remaining leaf. Reject the losing move together with its source layout.
  const retainedSplits = new Set<string>();
  for (const tab of remote.tabs) {
    if (tabs.has(tab.tabId) && tab.regionIds.length &&
        tab.regionIds.every(id => owners.has(id) && owners.get(id) !== tab.tabId)) retainedSplits.add(tab.tabId);
  }
  if (retainedSplits.size) {
    const originals = new Map(remote.regions.filter(region => retainedSplits.has(region.tabId)).map(region => [region.regionId, region]));
    result.regions = result.regions.map(region => {
      const original = originals.get(region.regionId);
      if (!original) return region;
      conflicts.push({ key: 'regions:' + region.regionId });
      owners.set(region.regionId, original.tabId);
      return { ...region, tabId: original.tabId };
    });
  }
  for (const field of ['layouts', 'tabLayouts', 'resources'] as const) {
    for (const id of new Set([...Object.keys(base[field]), ...Object.keys(local[field]), ...Object.keys(intermediate[field])])) {
      if (field === 'resources' && (id === AGENTMUX_DISPLAY_LABEL_RESOURCE || id === AGENTMUX_SPATIAL_AGENT_OPEN_RESOURCE)) continue;
      if (field === 'tabLayouts' && (retainedTabs.has(id) || retainedSplits.has(id) || retainedLayouts.get(id) === 'new-placement') || field === 'resources' &&
        (id.startsWith('tab:') && retainedTabs.has(id.slice(4)) || id.startsWith('region:') && retainedRegions.has(id.slice(7)))) continue;
      const before = base[field][id], after = local[field][id], middle = intermediate[field][id], current = remote[field][id];
      // Closing a source Tab must not clear the resource of its detached leaf.
      if (field === 'resources' && after === undefined && id.startsWith('region:') && owners.has(id.slice(7))) continue;
      if (field === 'layouts' && after && current && !sameSpatialValue(after, current)) {
        result.layouts[id] = mergeLayout(`layout:${id}`, before as Layout | undefined, middle as Layout | undefined, after as Layout, current as Layout, tabs, retainedTabs, conflicts);
        continue;
      }
      if (field === 'tabLayouts' && after && current && !sameSpatialValue(after, current)) {
        const source = (layout: TabLayout) => withoutMovedRegions(layout, id, owners);
        const mine = source(after as TabLayout), theirs = source(current as TabLayout);
        // A Region close cannot leave an empty Tab or borrow a leaf promoted to another Tab.
        if (!mine || !theirs) {
          conflicts.push({ key: `tabLayout:${id}:tree` });
          result.tabLayouts[id] = mine ?? theirs!;
          continue;
        }
        result.tabLayouts[id] = mergeTabLayout(`tabLayout:${id}`, before ? source(before as TabLayout) : undefined, middle ? source(middle as TabLayout) : undefined,
          mine, theirs, regions, conflicts);
        continue;
      }
      if (choose(`${field}:${id}`, before, middle, after, current, conflicts).take !== 'local') continue;
      // A competing promotion may win only one leaf of a newly created Tab.
      const value = field === 'tabLayouts' && after && !current ? withoutMovedRegions(after as TabLayout, id, owners) : after;
      if (value === undefined) delete result[field][id];
      else (result[field] as Record<string, unknown>)[id] = value;
    }
  }
  // A stale placement cannot recreate a Tab whose deletion was already committed.
  const removed = new Set(base.tabs.filter(tab => !tabs.has(tab.tabId)).map(tab => tab.tabId));
  // Concurrent promotions of the same leaf have one confirmed owner. Discard only
  // the empty proposal whose entire contents now live in a different Tab.
  const confirmed = new Set(remote.tabs.map(tab => tab.tabId));
  result.tabs = result.tabs.filter(tab => {
    if (confirmed.has(tab.tabId) || !tab.regionIds.length ||
        tab.regionIds.some(id => !owners.has(id) || owners.get(id) === tab.tabId)) return true;
    removed.add(tab.tabId);
    delete result.tabLayouts[tab.tabId];
    delete result.resources['tab:' + tab.tabId];
    return false;
  });
  if (retainedTabs.size) {
    const missing = new Map<string, string[]>();
    for (const [id, reason] of retainedTabs) if (reason !== 'new-placement') missing.set(id, [id]);
    if (missing.size) {
      for (const layout of Object.values(result.layouts)) for (const id of placed(layout)) missing.delete(id);
      placeSurvivors(result, remote, missing);
    }
  }
  if (removed.size) {
    const rejected = new Set<string>();
    rescueNewSplits(result, base, local, removed, owners, rejected);
    for (const [workspace, layout] of Object.entries(result.layouts)) {
      for (const group of layout.groups) for (const id of group.tabOrder) {
        if (!removed.has(id)) continue;
        result.layouts[workspace] = removeTab(result.layouts[workspace]!, group.id, id);
        rejected.add(id);
      }
    }
    for (const id of rejected) conflicts.push({ key: 'tabs:' + id + ':removed' });
  }
  return { graph: withShownRegions(result, local, remote, regions), conflicts };
}

/**
 * A Tab holds exactly the Regions its merged split tree shows, as Core requires. A Region one side closed
 * stays, with its resource, while the other side's winning tree still shows it; restore needs every one.
 */
function withShownRegions(graph: AgentMuxSpatialGraph, local: AgentMuxSpatialGraph, remote: AgentMuxSpatialGraph,
  { owners, retained }: { owners: Map<string, string>; retained: ReadonlySet<string> }): AgentMuxSpatialGraph {
  const index = () => [remote, local].map(source => ({ source, regions: new Map(source.regions.map(region => [region.regionId, region])) }));
  let originals: ReturnType<typeof index> | undefined;
  graph.tabs = graph.tabs.map(tab => {
    const layout = graph.tabLayouts[tab.tabId];
    if (!layout) return tab;
    const leaves = regionIds(layout.root);
    for (const regionId of leaves) {
      if (owners.has(regionId) || retained.has(regionId)) continue;
      originals ??= index();
      const original = originals.find(side => side.regions.get(regionId)?.tabId === tab.tabId);
      if (!original) continue;
      const { source, regions } = original;
      graph.regions.push(structuredClone(regions.get(regionId)!));
      owners.set(regionId, tab.tabId);
      const resource = source.resources['region:' + regionId];
      if (resource !== undefined && !Object.hasOwn(graph.resources, 'region:' + regionId)) graph.resources['region:' + regionId] = structuredClone(resource);
    }
    return leafIdsMatchRecords(leaves, tab.regionIds) ? tab : { ...tab, regionIds: leaves };
  });
  return graph;
}
