import { afterEach, describe, expect, it } from 'vitest'
import { deferred } from './helpers/deferred'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import { addTabOccurrence, createWorkspaceLayout, moveTab, moveTabToNewGroup } from '@agentmux/layout'
import { composeSpatialTabs, parseAgentMuxSpatialGraph, spatialCatalog } from '@agentmux/core/spatial-graph'
import { addWorkbenchRegion, createWorkbenchTab, removeWorkbenchRegion } from '../src/renderer/src/lib/workbench-tabs'
import { desktopSpatialGraph, desktopWorkbenchFromSpatial, DesktopSpatialPersistence, SAVE_STALL_AFTER_MS } from '../src/renderer/src/lib/desktop-spatial-state'
import { promoteRegionToTab } from '../src/renderer/src/lib/promote-region-to-tab'
import { reconcileSpatialGraphs } from '../src/renderer/src/lib/spatial-merge'
import { attachLauncherAgentPosition } from '../src/main/goal-discussion-handoff'
import { workfaceSaveRecorder } from '../src/renderer/src/lib/workface-save-diagnostics'
import type { AgentMuxClientIncidentReport } from '@agentmux/core/client-incident'
import type { AgentMuxSpatialGraph } from '@agentmux/core/spatial-graph'
import type { AppConfig } from '../src/shared/contracts'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'

const config: AppConfig = { version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Local' }], executors: {},
  workspaces: [{ id: 'project', name: 'Project', hostId: 'local', path: fixturePath('save-integrity/project'), kind: 'folder' }],
  appearance: { terminalTheme: 'graphite' },
  browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } }
const fileTab = (id: string) => createWorkbenchTab(id, { regionId: id + '-region', kind: 'file', workspaceId: 'project', path: id + '.md' })

/** The Renderer's own derivation of a workbench with these Tabs, in one display Group unless a layout is given. */
function derive(ids: string[], titles: Record<string, string> = {}, layout = createWorkspaceLayout('group', ids)) {
  const tabs = Object.fromEntries(ids.map(id => [id, { ...fileTab(id), ...(titles[id] ? { title: titles[id] } : {}) }]))
  return desktopSpatialGraph({ config, sessions: [], tabs, layouts: { project: layout }, spaceZoneBindings: {}, spatialRequests: {} } as never, [])
}
/** Tabs no display Group of the merged graph shows: they would exist but appear nowhere. */
const unshown = (graph: AgentMuxSpatialGraph) => {
  const shown = new Set(Object.values(graph.layouts).flatMap(layout => layout.groups.flatMap(group => group.tabOrder)))
  return graph.tabs.map(tab => tab.tabId).filter(id => !shown.has(id))
}

const directories: string[] = []
afterEach(async () => { for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true }) })
async function owner() {
  const directory = await mkdtemp(join(tmpdir(), 'amux-save-integrity-'))
  directories.push(directory)
  return new AgentMuxSpatialStateStore(join(directory, 'state.json'))
}
function client(store: AgentMuxSpatialStateStore, warnings: unknown[] = []) {
  return new DesktopSpatialPersistence({ read: () => store.read(), commit: input => store.commit(input), onChange: listener => store.subscribe(listener) },
    error => warnings.push(error))
}
/** Another writer changes one existing resource while the Renderer holds an older baseline. */
async function writeElsewhere(store: AgentMuxSpatialStateStore, edit: (graph: AgentMuxSpatialGraph) => void) {
  const current = (await store.read())!
  const graph = structuredClone(current.graph)
  edit(graph)
  await store.commit({ expectedRevision: current.revision, graph })
}

describe('one conflicting entity never stalls unrelated workface saves', () => {
  it('commits a new Tab while another writer holds a different value for one existing resource', async () => {
    const store = await owner()
    await store.commit({ expectedRevision: 0, graph: derive(['a']) })
    const warnings: unknown[] = [], persistence = client(store, warnings)
    await persistence.read()
    // Core accepts another writer's edit to Tab a. The Renderer has not observed it yet.
    await writeElsewhere(store, graph => { graph.resources['tab:a'] = { ...graph.resources['tab:a'] as object, title: 'Elsewhere' } })
    // The user retitles a and opens a new Tab b in the same Group.
    persistence.stage(derive(['a', 'b'], { a: 'Local' }))
    await persistence.flush().catch(() => undefined)
    const saved = (await store.read())!.graph
    expect(saved.tabs.map(tab => tab.tabId)).toContain('b')
    expect(saved.layouts.project!.groups[0]!.tabOrder).toEqual(['a', 'b'])
    // The conflicting key keeps the confirmed remote value and is reported by name.
    expect(saved.resources['tab:a']).toMatchObject({ title: 'Elsewhere' })
    expect(persistence.conflicts.map(conflict => conflict.key)).toEqual(['resources:tab:a'])
    expect(warnings.at(-1)).toMatchObject({ code: 'SPATIAL_ENTITY_CONFLICT' })
  })

  it('names a later local edit to an item another writer changed while this save was in flight', async () => {
    const store = await owner()
    await store.commit({ expectedRevision: 0, graph: derive(['a']) })
    const warnings: unknown[] = []
    let raced = false
    const persistence: DesktopSpatialPersistence = new DesktopSpatialPersistence({ read: () => store.read(), onChange: listener => store.subscribe(listener),
      commit: async input => {
        if (!raced) {
          raced = true
          // Another writer retitles a, and the user retitles it here from the value still on screen.
          await writeElsewhere(store, graph => { graph.resources['tab:a'] = { ...graph.resources['tab:a'] as object, title: 'Elsewhere' } })
          persistence.stage(derive(['a', 'b'], { a: 'Local' }))
        }
        return store.commit(input)
      } }, error => warnings.push(error))
    await persistence.read()
    persistence.stage(derive(['a', 'b']))
    await persistence.flush().catch(() => undefined)
    const saved = (await store.read())!.graph
    expect(saved.tabs.map(tab => tab.tabId)).toEqual(['a', 'b'])
    expect(saved.resources['tab:a']).toMatchObject({ title: 'Elsewhere' })
    expect(warnings).toContainEqual(expect.objectContaining({ code: 'SPATIAL_ENTITY_CONFLICT', conflicts: [expect.objectContaining({ key: 'resources:tab:a' })] }))
  })

  it('names a later local edit to an item a failed attempt had already taken from another writer', async () => {
    const store = await owner()
    await store.commit({ expectedRevision: 0, graph: derive(['a']) })
    const warnings: unknown[] = []
    let offline = true
    const persistence = new DesktopSpatialPersistence({ read: () => store.read(), onChange: listener => store.subscribe(listener),
      commit: input => offline ? Promise.reject(Object.assign(new Error('Disk unavailable'), { code: 'EIO' })) : store.commit(input) }, error => warnings.push(error))
    await persistence.read()
    await writeElsewhere(store, graph => { graph.resources['tab:a'] = { ...graph.resources['tab:a'] as object, title: 'Elsewhere' } })
    persistence.stage(derive(['a', 'b']))
    await persistence.flush().catch(() => undefined)
    offline = false
    persistence.stage(derive(['a', 'b'], { a: 'Local' }))
    await persistence.flush()
    expect((await store.read())!.graph.resources['tab:a']).toMatchObject({ title: 'Elsewhere' })
    expect(warnings).toContainEqual(expect.objectContaining({ code: 'SPATIAL_ENTITY_CONFLICT', conflicts: [expect.objectContaining({ key: 'resources:tab:a' })] }))
  })

  it('keeps saving later unrelated work after a conflict, without any user resolution', async () => {
    const store = await owner()
    await store.commit({ expectedRevision: 0, graph: derive(['a']) })
    const persistence = client(store)
    await persistence.read()
    await writeElsewhere(store, graph => { graph.resources['tab:a'] = { ...graph.resources['tab:a'] as object, title: 'Elsewhere' } })
    persistence.stage(derive(['a'], { a: 'Local' }))
    await persistence.flush().catch(() => undefined)
    // Hours of later work: each new Tab must reach Core as it is made.
    for (const id of ['b', 'c', 'd']) {
      persistence.stage(derive(['a', ...['b', 'c', 'd'].slice(0, ['b', 'c', 'd'].indexOf(id) + 1)], { a: 'Local' }))
      await persistence.flush().catch(() => undefined)
      expect((await store.read())!.graph.tabs.map(tab => tab.tabId)).toContain(id)
    }
    expect(persistence.pendingChanges).toBe(false)
  })

  it('applies another process’s later commit while a conflict is retained', async () => {
    const store = await owner()
    await store.commit({ expectedRevision: 0, graph: derive(['a']) })
    const applied: number[] = [], persistence = client(store)
    await persistence.read()
    const dispose = persistence.connect(state => applied.push(state.revision))
    await writeElsewhere(store, graph => { graph.resources['tab:a'] = { ...graph.resources['tab:a'] as object, title: 'Elsewhere' } })
    persistence.stage(derive(['a'], { a: 'Local' }))
    await persistence.flush().catch(() => undefined)
    await writeElsewhere(store, graph => { graph.resources.separate = { from: 'cli' } })
    const latest = (await store.read())!.revision
    await expect.poll(() => applied.at(-1)).toBe(latest)
    dispose()
  })
})

describe('an occurrence belongs to its exact display Workspace and Group', () => {
  function split(ids: string[]) {
    return derive(ids, {}, moveTabToNewGroup(createWorkspaceLayout('group', ids), 'anchor', 'group', 'group', 'right', 'side'))
  }

  it.each(['add', 'move', 'other workspace'] as const)('keeps the new position and its file after a stale close (%s)', async mode => {
    const store = await owner()
    const original = split(['a', 'b', 'anchor'])
    await store.commit({ expectedRevision: 0, graph: original })
    const warnings: unknown[] = []
    const closer = client(store, warnings)
    await closer.read()
    const workspace = mode === 'other workspace' ? 'mirror' : 'project'
    const group = mode === 'other workspace' ? 'group' : 'side'
    await writeElsewhere(store, graph => {
      if (mode === 'move') graph.layouts.project = moveTab(graph.layouts.project!, 'b', 'group', 'side', 1)
      else graph.layouts[workspace] = addTabOccurrence(graph.layouts[workspace] ?? createWorkspaceLayout(group), group, 'b')!
    })
    closer.removeEntity('b')
    closer.stage(split(['a', 'anchor', 'another']))
    await closer.flush()
    const saved = (await new AgentMuxSpatialStateStore(store.path).read())!.graph
    expect(saved.layouts[workspace]!.groups.find(g => g.id === group)!.tabOrder).toContain('b')
    expect(saved.layouts.project!.groups.find(g => g.id === 'group')!.tabOrder).toEqual(['a', 'another'])
    expect(saved.tabs.find(tab => tab.tabId === 'b')).toEqual(original.tabs.find(tab => tab.tabId === 'b'))
    expect(saved.tabLayouts.b).toEqual(original.tabLayouts.b)
    expect(desktopWorkbenchFromSpatial(saved).tabs.b!.regions['b-region']).toMatchObject({ kind: 'file', path: 'b.md' })
    expect(warnings.at(-1)).toMatchObject({ code: 'SPATIAL_ENTITY_CONFLICT' })
    expect(saved.resources['region:b-region']).toEqual(original.resources['region:b-region'])
    expect(closer.conflicts).toContainEqual({ key: 'tabs:b:new-placement' })
  })

  it('does not resurrect a confirmed close or leave a dangling reference when the stale writer adds a placement', async () => {
    const store = await owner()
    await store.commit({ expectedRevision: 0, graph: split(['a', 'b', 'anchor']) })
    const warnings: unknown[] = []
    const writer = client(store, warnings)
    await writer.read()
    await store.commit({ expectedRevision: 1, graph: split(['a', 'anchor']), allowEntityRemoval: true })
    const local = split(['a', 'b', 'anchor', 'another'])
    local.layouts.project = addTabOccurrence(local.layouts.project!, 'side', 'b')!
    writer.stage(local)
    await writer.flush()
    const saved = (await new AgentMuxSpatialStateStore(store.path).read())!.graph
    expect(saved.tabs.map(tab => tab.tabId)).toEqual(['a', 'anchor', 'another'])
    expect(saved.layouts.project!.groups.flatMap(group => group.tabOrder)).not.toContain('b')
    expect(saved.regions.some(region => region.tabId === 'b')).toBe(false)
    expect(saved.resources).not.toHaveProperty('region:b-region')
    expect(warnings.at(-1)).toMatchObject({ code: 'SPATIAL_ENTITY_CONFLICT' })
    expect(writer.conflicts).toContainEqual({ key: 'tabs:b:removed' })
  })

  it('keeps a newly committed split visible when a stale writer removes the old Tab', () => {
    const base = derive(['a', 'b'])
    const tab = addWorkbenchRegion(fileTab('a'), 'a-region', 'right',
      { kind: 'file', workspaceId: 'project', regionId: 'notes', path: 'notes.md' })
    const remote = desktopSpatialGraph({ config, sessions: [], tabs: { a: tab, b: fileTab('b') }, layouts: base.layouts,
      spatialRequests: {}, spaceZoneBindings: {} } as never, [])
    const { graph, conflicts } = reconcileSpatialGraphs(base, derive(['b']), remote)
    expect(conflicts).toContainEqual({ key: 'tabs:a:new-region' })
    expect(graph.layouts.project!.groups[0]!.tabOrder).toContain('a')
    const restored = desktopWorkbenchFromSpatial(parseAgentMuxSpatialGraph(graph))
    expect(restored.tabs.a!.regions.notes).toMatchObject({ path: 'notes.md' })
    expect(restored.tabs.a!.regions['a-region']).toMatchObject({ path: 'a.md' })
  })

  it.each(['unresolved split', 'new Zone'] as const)('keeps the whole Tab after a stale close in the same Group (%s)', async change => {
    const store = await owner()
    const base = derive(['a', 'b'])
    await store.commitLayout({ expectedRevision: 0, graph: base })
    const closer = new DesktopSpatialPersistence({ read: () => store.readForLayout(), commit: input => store.commitLayout(input),
      onChange: listener => store.subscribe(listener) }, () => {})
    await closer.read()
    let remote = structuredClone(base)
    if (change === 'unresolved split') {
      const a = addWorkbenchRegion(fileTab('a'), 'a-region', 'right',
        { kind: 'file', workspaceId: 'project', regionId: 'notes', path: 'notes.md' })
      remote = desktopSpatialGraph({ config, sessions: [], tabs: { a, b: fileTab('b') }, layouts: base.layouts,
        spatialRequests: {}, spaceZoneBindings: {} }, [])
      remote.regions = remote.regions.filter(region => region.regionId !== 'notes')
    } else {
      const target = { zoneId: 'destination', workspaceId: 'project' }
      remote.zones.push({ ...base.zones[0]!, ...target })
      remote = composeSpatialTabs(remote, { target, tabs: [base.tabs[0]!] })
    }
    await store.commitLayout({ expectedRevision: 1, graph: remote })
    const state = { config, sessions: [], tabs: { b: fileTab('b'), extra: fileTab('extra') },
      layouts: { project: createWorkspaceLayout('group', ['b', 'extra']) }, spatialRequests: {}, spaceZoneBindings: {},
      scratchTopicSnapshots: {}, projectGroups: [] }
    await closer.commitClose(() => ({ state, removed: new Set(['a']) }))
    const saved = (await new AgentMuxSpatialStateStore(store.path).readForLayout())!.graph
    expect(saved.tabs.find(tab => tab.tabId === 'a')).toEqual(remote.tabs[0])
    expect(saved.tabLayouts.a).toEqual(remote.tabLayouts.a)
    expect(saved.regions.filter(region => region.tabId === 'a')).toEqual(remote.regions.filter(region => region.tabId === 'a'))
    for (const key of ['tab:a', ...remote.tabs[0]!.regionIds.map(id => 'region:' + id)]) expect(saved.resources[key]).toEqual(remote.resources[key])
    expect(spatialCatalog(saved, { tabId: 'a' }).locations).toEqual(spatialCatalog(remote, { tabId: 'a' }).locations)
    expect(saved.layouts.project!.groups[0]!.tabOrder).toContain('a')
    const unavailable: string[] = []
    const cold = desktopWorkbenchFromSpatial(saved, id => unavailable.push(id))
    expect(unavailable).toEqual(change === 'unresolved split' ? ['a'] : [])
    expect(cold.tabs.extra?.regions['extra-region']).toMatchObject({ path: 'extra.md' })
    expect(closer.conflicts).toContainEqual({ key: change === 'unresolved split' ? 'tabs:a:new-region' : 'tabs:a:new-owner' })
    // The exact attempted composition or split is known even if its receipt was lost.
    const known = reconcileSpatialGraphs(base, derive(['b']), remote, structuredClone(remote))
    expect(known.graph.tabs.map(tab => tab.tabId)).toEqual(['b'])
    expect(known.graph.tabLayouts.a).toBeUndefined()
    expect(known.graph.resources['region:notes']).toBeUndefined()
    expect(known.conflicts).toEqual([])
  })

  it('keeps the new occurrence reachable if its destination Group was concurrently collapsed', () => {
    const base = split(['a', 'b', 'anchor'])
    const remote = structuredClone(base)
    remote.layouts.project = addTabOccurrence(remote.layouts.project!, 'side', 'b')!
    const { graph } = reconcileSpatialGraphs(base, derive(['a']), remote)
    expect(graph.layouts.project!.groups.flatMap(group => group.tabOrder)).toEqual(['a', 'b'])
    expect(desktopWorkbenchFromSpatial(parseAgentMuxSpatialGraph(graph)).tabs.b!.regions['b-region']).toMatchObject({ path: 'b.md' })
  })

  it('does not confuse a renamed, reordered occurrence with a new placement or a change of owner', () => {
    const base = split(['a', 'b', 'anchor'])
    const remote = structuredClone(base)
    Object.assign(remote.tabs.find(tab => tab.tabId === 'b')!, { name: 'Other window', nameRevision: 2 })
    remote.layouts.project = moveTab(remote.layouts.project!, 'b', 'group', 'group', 0)
    const result = reconcileSpatialGraphs(base, split(['a', 'anchor']), remote)
    expect(result.graph.tabs.map(tab => tab.tabId)).toEqual(['a', 'anchor'])
    expect(result.conflicts).toEqual([])
  })

  it('preserves an undo after losing the acknowledgement of a reorder', async () => {
    const store = await owner()
    const base = derive(['a', 'b'])
    await store.commit({ expectedRevision: 0, graph: base })
    const reordered = structuredClone(base)
    reordered.layouts.project = moveTab(reordered.layouts.project!, 'b', 'group', 'group', 0)
    let disconnected = false
    const writer = new DesktopSpatialPersistence({
      read: () => disconnected ? Promise.reject(new Error('Offline')) : store.read(),
      onChange: listener => store.subscribe(listener),
      commit: async input => {
        const saved = await store.commit(input)
        if (saved.revision === 2) {
          disconnected = true
          throw new Error('Lost reorder receipt')
        }
        return saved
      }
    }, () => {})
    await writer.read()
    writer.stage(reordered)
    await expect(writer.flush()).rejects.toThrow('Lost reorder receipt')
    expect((await store.read())!.graph.layouts.project!.groups[0]!.tabOrder).toEqual(['b', 'a'])
    disconnected = false
    writer.stage(base)
    await writer.flush()
    const saved = (await new AgentMuxSpatialStateStore(store.path).read())!
    expect(saved.graph.layouts.project!.groups[0]!.tabOrder).toEqual(['a', 'b'])
    expect(saved.revision).toBe(3)
    expect(writer.pendingChanges).toBe(false)
  })

  for (const count of [8, 256]) it(`resolves a stale close in one conflict and one write with ${count} other Tabs`, async ({ task }) => {
    const noise = Array.from({ length: count }, (_, i) => 'file-' + i)
    const store = await owner()
    await store.commit({ expectedRevision: 0, graph: split(['b', 'anchor', ...noise]) })
    let reads = 0, writes = 0
    const closer = new DesktopSpatialPersistence({
      read: () => { reads++; return store.readForLayout() },
      commit: input => { writes++; return store.commit(input) },
      onChange: listener => store.subscribe(listener)
    }, () => {})
    await closer.read()
    await store.bind({ kind: 'tab-group', displayWorkspaceId: 'project', groupId: 'side', tabId: 'b' }, false)
    closer.removeEntity('b')
    closer.stage(split(['anchor', ...noise]))
    await closer.flush()
    const saved = (await store.read())!.graph
    const retained = saved.regions.filter(region => region.tabId === 'b').length
    expect(saved.layouts.project!.groups.find(g => g.id === 'group')!.tabOrder).toEqual(noise)
    expect(saved.tabs).toHaveLength(count + 2)
    expect({ reads, writes, retained }).toEqual({ reads: 2, writes: 2, retained: 1 })
    expect(closer.pendingChanges).toBe(false)
    Object.assign(task.meta, { benchmark: { [`tabs-${count}`]: { count, reads, writes, retained } } })
  })

  function promotion() {
    const original = addWorkbenchRegion(fileTab('a'), 'a-region', 'right',
      { kind: 'file', workspaceId: 'project', regionId: 'notes', path: 'notes.md' })
    const work = { tabs: { a: original }, layouts: { project: createWorkspaceLayout('group', ['a']) } }
    const project = (state: { tabs: Record<string, typeof original>, layouts: Record<string, ReturnType<typeof createWorkspaceLayout>> }) =>
      desktopSpatialGraph({ config, sessions: [], ...state, spatialRequests: {}, spaceZoneBindings: {} } as never, [])
    const promote = (tabId: string, regionId = 'notes') => {
      const promoted = promoteRegionToTab({ ...work, workspaceId: 'project', tabId: 'a', regionId, mint: { tabId } })
      if (promoted.kind !== 'promoted') throw new Error('Expected the original Region to move')
      return project(promoted)
    }
    return { original, project, work, promote }
  }

  it('keeps a new split only at the surviving mirror after a stale close', async () => {
    const store = await owner()
    await store.commit({ expectedRevision: 0, graph: derive(['a']) })
    const closer = client(store)
    await closer.read()
    const { project, work } = promotion()
    const remote = project(work)
    remote.layouts.mirror = createWorkspaceLayout('group', ['a'])
    await store.commit({ expectedRevision: 1, graph: remote })
    closer.removeEntity('a')
    closer.stage(derive([]))
    await closer.flush()
    const saved = (await new AgentMuxSpatialStateStore(store.path).read())!.graph
    expect(saved.layouts.project!.groups[0]!.tabOrder).toEqual([])
    expect(saved.layouts.mirror!.groups[0]!.tabOrder).toEqual(['a'])
    expect(desktopWorkbenchFromSpatial(saved).tabs.a!.regions.notes).toMatchObject({ path: 'notes.md' })
    expect(closer.conflicts).toContainEqual({ key: 'tabs:a:new-region' })
  })

  it('recovers a late split without reopening its already closed parent', async () => {
    const store = await owner()
    await store.commit({ expectedRevision: 0, graph: derive(['a']) })
    const warnings: unknown[] = []
    const writer = client(store, warnings)
    await writer.read()
    await store.commit({ expectedRevision: 1, graph: derive([]), allowEntityRemoval: true })
    const { project, work } = promotion()
    const proposed = project({ ...work, tabs: { ...work.tabs, b: fileTab('b') },
      layouts: { project: createWorkspaceLayout('group', ['a', 'b']) } })
    writer.stage(proposed)
    await writer.flush()
    const saved = (await new AgentMuxSpatialStateStore(store.path).read())!.graph
    const rescued = saved.regions.find(region => region.regionId === 'notes')!.tabId
    expect(rescued).not.toBe('a')
    expect(saved.tabs.map(tab => tab.tabId).sort()).toEqual(['b', rescued].sort())
    expect(saved.regions.map(region => region.regionId).sort()).toEqual(['b-region', 'notes'])
    expect(saved.tabLayouts).not.toHaveProperty('a')
    expect(saved.layouts.project!.groups[0]!.tabOrder).toContain(rescued)
    const restored = desktopWorkbenchFromSpatial(saved)
    expect(restored.tabs.b!.regions['b-region']).toMatchObject({ path: 'b.md' })
    expect(restored.tabs[rescued]).toMatchObject({ titleRegionId: 'notes', regions: { notes: { path: 'notes.md' } } })
    const retry = reconcileSpatialGraphs(derive(['a']), proposed, saved)
    expect(retry.graph.tabs).toEqual(saved.tabs)
    expect(retry.graph.regions).toEqual(saved.regions)
    expect(writer.conflicts).toContainEqual({ key: 'tabs:a:removed' })
    expect(warnings.at(-1)).toMatchObject({ code: 'SPATIAL_ENTITY_CONFLICT' })
  })

  it('allows a Region to move to a separate Tab while another Group acquires the source Tab', () => {
    const { project, work, promote } = promotion()
    const remote = project(work)
    remote.layouts.mirror = createWorkspaceLayout('group', ['a'])
    const merged = reconcileSpatialGraphs(project(work), promote('moved'), remote)
    expect(merged.graph.tabs.find(tab => tab.tabId === 'a')!.regionIds).toEqual(['a-region'])
    expect(merged.graph.regions.filter(region => region.regionId === 'notes').map(region => region.tabId)).toEqual(['moved'])
    expect(merged.conflicts).not.toContainEqual({ key: 'tabs:a:new-placement' })
  })

  it('keeps an unacknowledged new leaf visible when another display mirrors the original and a sibling closes', async () => {
    const { project, work, original } = promotion()
    const added = { kind: 'file', workspaceId: 'project', regionId: 'added', path: 'added.md' } as const
    const withAdded = (tab: typeof original) => project({ ...work, tabs: { a: addWorkbenchRegion(tab, 'a-region', 'right', added) } })
    const store = await owner()
    await store.commit({ expectedRevision: 0, graph: project(work) })
    let offline = true
    const writer = new DesktopSpatialPersistence({
      read: () => store.read(), onChange: listener => store.subscribe(listener),
      commit: input => offline ? Promise.reject(new Error('Lost split save')) : store.commit(input)
    }, () => {})
    await writer.read()
    writer.stage(withAdded(original))
    await expect(writer.flush()).rejects.toThrow('Lost split save')
    await writeElsewhere(store, graph => { graph.layouts.mirror = createWorkspaceLayout('group', ['a']) })
    offline = false
    writer.removeEntity('notes')
    writer.stage(withAdded(fileTab('a')))
    await writer.flush()
    const saved = (await new AgentMuxSpatialStateStore(store.path).read())!.graph
    expect([...saved.tabs[0]!.regionIds].sort()).toEqual(['a-region', 'added'])
    expect(saved.regions.map(region => region.regionId).sort()).toEqual(['a-region', 'added'])
    expect(desktopWorkbenchFromSpatial(saved).tabs.a!.regions.added).toMatchObject({ path: 'added.md' })
    expect(saved.layouts.mirror!.groups[0]!.tabOrder).toEqual(['a'])
    expect(writer.conflicts).not.toContainEqual({ key: 'tabs:a:new-placement' })
  })

  it('shares a new split with a concurrent mirror without rolling back the original edit', () => {
    const { project, work } = promotion()
    const remote = project(work)
    remote.layouts.mirror = createWorkspaceLayout('group', ['a'])
    const changed = addWorkbenchRegion(fileTab('a'), 'a-region', 'right',
      { kind: 'file', workspaceId: 'project', regionId: 'added', path: 'added.md' })
    const { graph } = reconcileSpatialGraphs(project(work), project({ ...work, tabs: { a: changed } }), remote)
    const restored = desktopWorkbenchFromSpatial(parseAgentMuxSpatialGraph(graph))
    expect(graph.layouts.mirror!.groups[0]!.tabOrder).toEqual(['a'])
    expect(Object.keys(restored.tabs.a!.regions).sort()).toEqual(['a-region', 'added'])
    expect(restored.tabs.a!.regions.added).toMatchObject({ path: 'added.md' })
  })

  it('keeps the confirmed final leaf if both writers detach different halves of a split', () => {
    const { project, work, promote } = promotion()
    const mine = promote('mine', 'a-region')
    const file = mine.regions.find(region => region.regionId === 'a-region')!
    file.file = { ...file.file!, path: 'renamed.md' }
    mine.resources['region:a-region'] = { workspaceId: 'project', path: 'renamed.md' }
    const { graph, conflicts } = reconcileSpatialGraphs(project(work), mine, promote('theirs'))
    expect(conflicts).toContainEqual({ key: 'regions:a-region' })
    expect(graph.tabs.map(tab => tab.tabId)).toEqual(['a', 'theirs'])
    expect(graph.layouts.project!.groups[0]!.tabOrder).toEqual(['a', 'theirs'])
    const restored = desktopWorkbenchFromSpatial(parseAgentMuxSpatialGraph(graph))
    expect(spatialCatalog(graph, { regionId: 'a-region' }).regions).toMatchObject([{ tabId: 'a', file: { path: 'renamed.md' } }])
    expect(restored.tabs.a!.regions['a-region']).toMatchObject({ path: 'renamed.md' })
    expect(restored.tabs.theirs!.regions.notes).toMatchObject({ path: 'notes.md' })
  })

  it('keeps a detached file readable when an old window closes its former Tab', async () => {
    const { project, work, promote } = promotion()
    const store = await owner()
    await store.commit({ expectedRevision: 0, graph: project(work) })
    const closer = client(store)
    await closer.read()
    await store.commit({ expectedRevision: 1, graph: promote('theirs') })
    closer.removeEntity('a')
    closer.stage(derive([]))
    await closer.flush()
    const saved = (await new AgentMuxSpatialStateStore(store.path).read())!.graph
    expect(saved.layouts.project!.groups[0]!.tabOrder).toEqual(['theirs'])
    expect(desktopWorkbenchFromSpatial(saved).tabs.theirs!.regions.notes).toMatchObject({ path: 'notes.md' })
  })

  it('keeps only the confirmed destination when two writers detach the same Region', () => {
    const { project, work, promote } = promotion()
    const { graph, conflicts } = reconcileSpatialGraphs(project(work), promote('mine'), promote('theirs'))
    expect(conflicts).toContainEqual({ key: 'regions:notes' })
    expect(graph.tabs.map(tab => tab.tabId)).toEqual(['a', 'theirs'])
    expect(graph.layouts.project!.groups[0]!.tabOrder).toEqual(['a', 'theirs'])
    expect(graph.resources['tab:mine']).toBeUndefined()
    expect(graph.tabLayouts.mine).toBeUndefined()
    expect(desktopWorkbenchFromSpatial(parseAgentMuxSpatialGraph(graph)).tabs.theirs!.regions.notes).toMatchObject({ path: 'notes.md' })
  })

  it.each(['move first', 'rename first', 'competing move'] as const)('restores the moved file once and keeps its new neighbor (%s)', order => {
    const { work, project, promote } = promotion()
    const moved = promoteRegionToTab({ ...work, workspaceId: 'project', tabId: 'a', regionId: 'notes', mint: { tabId: 'next' } })
    if (moved.kind !== 'promoted') throw new Error('Expected the file to move')
    moved.tabs.next = addWorkbenchRegion(moved.tabs.next!, 'notes', 'down',
      { kind: 'file', workspaceId: 'project', regionId: 'extra', path: 'extra.md' })
    const renamed = structuredClone(work)
    renamed.tabs.a.regions.notes = { kind: 'file', workspaceId: 'project', regionId: 'notes', path: 'renamed.md' }
    const competing = order === 'competing move'
    const other = competing ? promote('theirs') : project(renamed)
    const [local, remote] = order === 'move first' ? [other, project(moved)] as const : [project(moved), other] as const
    const { graph, conflicts } = reconcileSpatialGraphs(project(work), local, remote)
    const restored = desktopWorkbenchFromSpatial(parseAgentMuxSpatialGraph(graph))
    const { locations, regions } = spatialCatalog(graph, { regionId: 'notes' })
    const tabId = competing ? 'theirs' : 'next', path = competing ? 'notes.md' : 'renamed.md'
    if (competing) expect(conflicts).toContainEqual({ key: 'regions:notes' })
    else expect(conflicts).toEqual([])
    expect(locations).toMatchObject([{ tabId }])
    expect(regions).toMatchObject([{ tabId, file: { path } }])
    expect(restored.tabs[tabId]?.regions.notes).toMatchObject({ kind: 'file', path })
    expect(spatialCatalog(graph, { regionId: 'extra' }).locations).toMatchObject([{ tabId: 'next' }])
    expect(restored.tabs.next?.regions.extra).toMatchObject({ kind: 'file', path: 'extra.md' })
  })

  it('retains an added split while its neighbor becomes a separate Tab, with each Region exactly once', () => {
    const { original, project, work, promote } = promotion()
    const moved = promote('next')
    const more = addWorkbenchRegion(original, 'a-region', 'down',
      { kind: 'file', workspaceId: 'project', regionId: 'extra', path: 'extra.md' })
    const split = project({ ...work, tabs: { a: more } })
    for (const [local, remote] of [[moved, split], [split, moved]] as const) {
      const { graph } = reconcileSpatialGraphs(project(work), local, remote)
      const restored = desktopWorkbenchFromSpatial(parseAgentMuxSpatialGraph(graph))
      expect(Object.keys(restored.tabs.a!.regions).sort()).toEqual(['a-region', 'extra'])
      expect(restored.tabs.next!.regions.notes).toMatchObject({ kind: 'file', path: 'notes.md' })
      expect(graph.regions.filter(region => region.regionId === 'notes')).toHaveLength(1)
    }
  })
})

describe('display layouts merge per Group', () => {
  it('keeps both Tabs when two writers add different Tabs to one display Workspace', () => {
    const base = derive(['a'])
    const local = derive(['a', 'b'])
    const remote = structuredClone(base)
    remote.tabs.push({ ...remote.tabs[0]!, tabId: 'c', regionIds: ['c-region'] })
    remote.layouts.project = addTabOccurrence(remote.layouts.project!, 'group', 'c')!
    const merged = reconcileSpatialGraphs(base, local, remote)
    expect(merged.graph.layouts.project!.groups[0]!.tabOrder).toEqual(['a', 'c', 'b'])
    expect(merged.conflicts).toEqual([])
  })

  it('keeps a reorder made on one side while the other side opens a Tab or changes the selection', () => {
    const base = derive(['a', 'b', 'c'])
    const local = structuredClone(base)
    local.layouts.project = moveTab(local.layouts.project!, 'c', 'group', 'group', 0)
    const opened = derive(['a', 'b', 'c', 'd'])
    expect(reconcileSpatialGraphs(base, local, opened).graph.layouts.project!.groups[0]!.tabOrder).toEqual(['c', 'a', 'b', 'd'])
    const selected = structuredClone(base)
    selected.layouts.project!.groups[0]!.activeTabId = 'b'
    const merged = reconcileSpatialGraphs(base, local, selected)
    expect(merged.graph.layouts.project!.groups[0]).toMatchObject({ tabOrder: ['c', 'a', 'b'], activeTabId: 'b' })
  })

  it('closes a Tab one side closed while the other side reordered the Group', () => {
    const base = derive(['a', 'b', 'c'])
    const local = derive(['a', 'c'])
    const remote = structuredClone(base)
    remote.layouts.project = moveTab(remote.layouts.project!, 'c', 'group', 'group', 0)
    expect(reconcileSpatialGraphs(base, local, remote).graph.layouts.project!.groups[0]!.tabOrder).toEqual(['c', 'a'])
    const reordered = structuredClone(base), closed = structuredClone(base)
    reordered.layouts.project = moveTab(reordered.layouts.project!, 'c', 'group', 'group', 0)
    closed.layouts.project!.groups[0]!.tabOrder = ['a', 'c']
    expect(reconcileSpatialGraphs(base, reordered, closed).graph.layouts.project!.groups[0]!.tabOrder).toEqual(['c', 'a'])
  })

  it('names the order when both sides moved the same Tabs differently, keeping every Tab', () => {
    const base = derive(['a', 'b', 'c'])
    const local = structuredClone(base), remote = derive(['a', 'b', 'c', 'd'])
    local.layouts.project = moveTab(local.layouts.project!, 'c', 'group', 'group', 0)
    remote.layouts.project = moveTab(remote.layouts.project!, 'a', 'group', 'group', 2)
    const merged = reconcileSpatialGraphs(base, local, remote)
    expect(merged.conflicts.map(conflict => conflict.key)).toEqual(['layout:project:group:order'])
    expect(merged.graph.layouts.project!.groups[0]!.tabOrder).toEqual(remote.layouts.project!.groups[0]!.tabOrder)
  })

  it('keeps the remote selection and both occurrences when only the selection conflicts', () => {
    const base = derive(['a', 'b'])
    const local = structuredClone(base), remote = structuredClone(base)
    local.layouts.project!.groups[0]!.activeTabId = 'b'
    remote.layouts.project!.groups[0]!.activeTabId = 'a'
    remote.layouts.project!.groups[0]!.recentTabIds = ['a']
    base.layouts.project!.groups[0]!.activeTabId = null
    const merged = reconcileSpatialGraphs(base, local, remote)
    expect(merged.graph.layouts.project!.groups[0]).toMatchObject({ activeTabId: 'a', tabOrder: ['a', 'b'] })
    expect(merged.conflicts.map(conflict => conflict.key)).toEqual(['layout:project:group:selection'])
  })
})

describe('a merge never hides a Tab or produces a graph Core rejects', () => {
  const split = (ids: string[]) => moveTabToNewGroup(createWorkspaceLayout('group', ids), 'c', 'group', 'group', 'right', 'side')
  function original() {
    const b = addWorkbenchRegion(fileTab('b'), 'b-region', 'right', {
      regionId: 'agent', kind: 'agent', phase: 'attached', workspaceId: 'project', sessionId: 'original-session'
    })!
    const graph = desktopSpatialGraph({ config, sessions: [], tabs: { a: fileTab('a'), b, c: fileTab('c') },
      layouts: { project: split(['a', 'b', 'c']) }, spaceZoneBindings: {}, spatialRequests: {} } as never, [])
    const agent = graph.regions.find(region => region.regionId === 'agent')!
    agent.runId = 'original-run'
    agent.execution = { hostId: 'local', cwd: config.workspaces[0]!.path, runtimeId: 'original-runtime' }
    return graph
  }

  it.each(['added', 'moved', 'other workspace', 'initially unplaced'])('keeps the committed %s placement of the same Tab through a stale close and cold read', async kind => {
    const base = original()
    if (kind === 'initially unplaced') base.layouts.project = split(['a', 'c'])
    const store = await owner()
    await store.commit({ expectedRevision: 0, graph: base })
    const warnings: unknown[] = [], persistence = client(store, warnings)
    await persistence.read()
    const elsewhere = kind === 'other workspace'
    await writeElsewhere(store, graph => {
      if (elsewhere) graph.layouts.another = createWorkspaceLayout('group', ['b'])
      else graph.layouts.project = kind === 'moved'
        ? moveTab(graph.layouts.project!, 'b', 'group', 'side', 0)
        : addTabOccurrence(graph.layouts.project!, 'side', 'b')!
    })
    const remote = (await store.read())!.graph
    persistence.removeEntity('b')
    persistence.stage(derive(['a', 'c', 'd'], {}, split(['a', 'c', 'd'])))
    await persistence.flush()
    const saved = (await new AgentMuxSpatialStateStore(store.path).read())!.graph
    const workbench = desktopWorkbenchFromSpatial(saved)
    expect(saved.layouts.project!.groups.find(group => group.id === 'group')!.tabOrder).toEqual(['a', 'd'])
    const target = elsewhere ? saved.layouts.another : saved.layouts.project
    expect(target!.groups.find(group => group.id === (elsewhere ? 'group' : 'side'))!.tabOrder).toContain('b')
    expect(saved.tabs.find(tab => tab.tabId === 'b')).toEqual(remote.tabs.find(tab => tab.tabId === 'b'))
    expect(saved.regions.filter(region => region.tabId === 'b')).toEqual(remote.regions.filter(region => region.tabId === 'b'))
    expect(saved.tabLayouts.b).toEqual(remote.tabLayouts.b)
    for (const key of ['tab:b', 'region:b-region', 'region:agent']) expect(saved.resources[key]).toEqual(remote.resources[key])
    expect(workbench.tabs.b!.regions).toMatchObject({ 'b-region': { path: 'b.md' }, agent: { sessionId: 'original-session' } })
    expect(persistence.conflicts).toContainEqual({ key: 'tabs:b:new-placement' })
    expect(warnings).toContainEqual(expect.objectContaining({ code: 'SPATIAL_ENTITY_CONFLICT' }))
  })

  it('does not commit dangling references when another writer already closed the Tab before this window adds a placement', async () => {
    const base = original(), local = structuredClone(base)
    const store = await owner()
    await store.commit({ expectedRevision: 0, graph: base })
    const warnings: unknown[] = [], persistence = client(store, warnings)
    await persistence.read()
    await store.commit({ expectedRevision: 1, graph: derive(['a', 'c'], {}, split(['a', 'c'])), allowEntityRemoval: true })
    local.layouts.project = addTabOccurrence(local.layouts.project!, 'side', 'b')!
    local.layouts.another = createWorkspaceLayout('group', ['b', 'a'])
    local.resources.separate = { draft: 'local' }
    persistence.stage(local)
    await persistence.flush()
    const saved = (await new AgentMuxSpatialStateStore(store.path).read())!.graph
    expect(saved.tabs.map(tab => tab.tabId)).toEqual(['a', 'c'])
    expect(saved.layouts.project!.groups.map(group => group.tabOrder)).toEqual([['a'], ['c']])
    expect(saved.layouts.another!.groups[0]).toMatchObject({ tabOrder: ['a'], activeTabId: 'a', recentTabIds: [] })
    expect(saved.resources.separate).toEqual({ draft: 'local' })
    expect(persistence.conflicts).toContainEqual({ key: 'tabs:b:removed' })
    expect(warnings).toContainEqual(expect.objectContaining({ code: 'SPATIAL_ENTITY_CONFLICT' }))
  })

  it.each([16, 256])('reads a concurrent display Group once per pass when closing %i Tabs', count => {
    const ids = Array.from({ length: count }, (_, index) => 'tab-' + index)
    const base = derive(['a', ...ids]), remote = structuredClone(base)
    const layout = createWorkspaceLayout('group', ids)
    let reads = 0
    const order = layout.groups[0]!.tabOrder
    Object.defineProperty(layout.groups[0]!, 'tabOrder', { get: () => { reads++; return order } })
    remote.layouts.another = layout
    const merged = reconcileSpatialGraphs(base, derive(['a']), remote)
    expect(merged.graph.layouts.another!.groups[0]!.tabOrder).toEqual(ids)
    expect(merged.graph.tabs).toHaveLength(count + 1)
    expect(merged.conflicts).toHaveLength(count)
    // Clone the confirmed graph and index the new occurrences, independent of the number of removals.
    expect(reads).toBeLessThanOrEqual(2)
  })

  it('preserves a split Region the confirmed new placement still uses, even when the original Group stays', () => {
    const base = original(), remote = structuredClone(base)
    remote.layouts.project = addTabOccurrence(remote.layouts.project!, 'side', 'b')!
    const local = derive(['a', 'b', 'c'], { b: 'Independent edit' }, split(['a', 'b', 'c']))
    const merged = reconcileSpatialGraphs(base, local, remote)
    expect(merged.graph.resources['tab:b']).toMatchObject({ title: 'Independent edit' })
    expect(merged.graph.tabLayouts.b).toEqual(remote.tabLayouts.b)
    expect(merged.graph.regions.find(region => region.regionId === 'agent')).toMatchObject({
      runId: 'original-run', agentSessionId: 'original-session', execution: { runtimeId: 'original-runtime' }
    })
    expect(merged.conflicts).toContainEqual({ key: 'tabs:b:new-placement' })
  })

  it('keeps a new placement reachable while moving the original neighbor out of the collapsed Group', () => {
    const base = original(), remote = structuredClone(base)
    remote.layouts.project = addTabOccurrence(remote.layouts.project!, 'side', 'b')!
    const merged = reconcileSpatialGraphs(base, derive(['a', 'c']), remote)
    expect(merged.graph.layouts.project!.groups.map(group => [group.id, group.tabOrder])).toEqual([['group', ['a', 'c', 'b']]])
    expect(unshown(merged.graph)).toEqual([])
  })

  it('closes a placement known to the same writer from an attempted save whose reply was lost', () => {
    const base = original(), attempted = structuredClone(base)
    attempted.layouts.project = addTabOccurrence(attempted.layouts.project!, 'side', 'b')!
    const local = derive(['a', 'c'], {}, split(['a', 'c']))
    const merged = reconcileSpatialGraphs(base, local, structuredClone(attempted), attempted)
    expect(merged.conflicts).toEqual([])
    expect(merged.graph.tabs.map(tab => tab.tabId)).toEqual(['a', 'c'])
    expect(merged.graph.layouts.project!.groups.map(group => group.tabOrder)).toEqual([['a'], ['c']])
  })

  it.each(['Tab', 'Region'])('retains a %s first written during a lost acknowledgement if another Group acquired it', kind => {
    const ids = kind === 'Tab' ? ['a', 'c'] : ['a', 'b', 'c']
    const base = derive(ids, {}, split(ids)), attempted = original(), remote = structuredClone(attempted)
    remote.layouts.project = addTabOccurrence(remote.layouts.project!, 'side', 'b')!
    const merged = reconcileSpatialGraphs(base, structuredClone(base), remote, attempted)
    expect(merged.graph.layouts.project!.groups.find(group => group.id === 'side')?.tabOrder).toContain('b')
    expect(merged.graph.tabs.find(tab => tab.tabId === 'b')).toEqual(remote.tabs.find(tab => tab.tabId === 'b'))
    expect(merged.graph.tabLayouts.b).toEqual(remote.tabLayouts.b)
    expect(merged.graph.regions.find(region => region.regionId === 'agent')).toMatchObject({ agentSessionId: 'original-session' })
    expect(merged.conflicts).toContainEqual({ key: 'tabs:b:new-placement' })
  })

  it.each(['first', 'last'])('leaves no dangling selection when the last Tab in a Group closes %s during a focus conflict', order => {
    const base = derive(['a', 'c'], {}, split(['a', 'c'])), focused = structuredClone(base)
    focused.layouts.project!.activeGroupId = base.layouts.project!.activeGroupId === 'side' ? 'group' : 'side'
    const closed = derive(['a'])
    const merged = order === 'first' ? reconcileSpatialGraphs(base, focused, closed) : reconcileSpatialGraphs(base, closed, focused)
    expect(merged.graph.tabs.map(tab => tab.tabId)).toEqual(['a'])
    const groups = merged.graph.layouts.project!.groups
    expect(groups.flatMap(group => group.tabOrder)).toEqual(['a'])
    expect(groups.flatMap(group => [group.activeTabId, ...group.recentTabIds])).not.toContain('c')
  })

  it('keeps a Tab this window moved into a new Group when another writer changed the split tree', () => {
    const base = derive(['a', 'b'])
    const local = structuredClone(base)
    local.layouts.project = moveTabToNewGroup(local.layouts.project!, 'b', 'group', 'group', 'right', 'mine')
    const remote = derive(['a', 'b', 'c'], {}, moveTabToNewGroup(createWorkspaceLayout('group', ['a', 'b', 'c']), 'c', 'group', 'group', 'down', 'theirs'))
    const merged = reconcileSpatialGraphs(base, local, remote)
    // The tree conflict keeps the remote tree, which has no Group for b; b stays shown in a remaining Group.
    expect(merged.conflicts.map(conflict => conflict.key)).toEqual(['layout:project:tree'])
    expect(unshown(merged.graph)).toEqual([])
    expect(() => parseAgentMuxSpatialGraph(merged.graph)).not.toThrow()
  })

  it('keeps a Tab this window added to a Group another writer closed', () => {
    const split = derive(['a', 'b'], {}, moveTabToNewGroup(createWorkspaceLayout('group', ['a', 'b']), 'b', 'group', 'group', 'right', 'side'))
    const local = derive(['a', 'b', 'c'], {}, structuredClone(split.layouts.project!))
    local.layouts.project!.groups.find(group => group.id === 'side')!.tabOrder.push('c')
    const remote = structuredClone(split)
    remote.layouts.project = moveTab(remote.layouts.project!, 'b', 'side', 'group', 1)
    const merged = reconcileSpatialGraphs(split, local, remote)
    expect(merged.graph.layouts.project!.groups.map(group => [group.id, group.tabOrder])).toEqual([['group', ['a', 'b', 'c']]])
    expect(unshown(merged.graph)).toEqual([])
  })

  it('still closes a Tab that one side closed', () => {
    const base = derive(['a', 'b'])
    const local = derive(['a'])
    const remote = structuredClone(base)
    remote.layouts.project!.groups[0]!.activeTabId = 'b'
    const merged = reconcileSpatialGraphs(base, local, remote)
    expect(merged.graph.tabs.map(tab => tab.tabId)).toEqual(['a'])
    expect(merged.graph.layouts.project!.groups[0]!.tabOrder).toEqual(['a'])
  })

  it('keeps an intentionally removed display occurrence removed while the Tab itself stays', () => {
    const base = derive(['a', 'b'])
    // This window unbinds b from the display; the Tab entity remains, shown nowhere on purpose.
    const local = derive(['a', 'b'], {}, createWorkspaceLayout('group', ['a']))
    const remote = structuredClone(base)
    remote.layouts.project!.groups[0]!.activeTabId = 'b'
    remote.layouts.project!.groups[0]!.recentTabIds = ['b']
    const merged = reconcileSpatialGraphs(base, local, remote)
    expect(merged.graph.tabs.map(tab => tab.tabId)).toEqual(['a', 'b'])
    expect(merged.graph.layouts.project!.groups[0]!.tabOrder).toEqual(['a'])
  })

  it('keeps a Tab’s Regions equal to its merged split tree when another writer changed the Tab itself', () => {
    const base = derive(['a'])
    const tab = addWorkbenchRegion(fileTab('a'), 'a-region', 'right', { regionId: 'a-notes', kind: 'file', workspaceId: 'project', path: 'notes.md' })
    const local = desktopSpatialGraph({ config, sessions: [], tabs: { a: tab }, layouts: { project: createWorkspaceLayout('group', ['a']) },
      spaceZoneBindings: {}, spatialRequests: {} } as never, [])
    const remote = structuredClone(base)
    remote.tabs[0]!.zoneId = null
    const merged = reconcileSpatialGraphs(base, local, remote)
    // The split lands and the remote Zone change is kept; Core accepts the graph instead of refusing every later save.
    expect(merged.conflicts).toEqual([])
    expect(merged.graph.tabs[0]).toMatchObject({ zoneId: null, regionIds: ['a-region', 'a-notes'] })
    expect(() => parseAgentMuxSpatialGraph(merged.graph)).not.toThrow()
    expect(Object.keys(desktopWorkbenchFromSpatial(merged.graph).tabs.a!.regions)).toEqual(['a-region', 'a-notes'])
  })

  it('keeps a Region this window closed while another writer’s winning split tree still shows it', () => {
    const tab = addWorkbenchRegion(fileTab('a'), 'a-region', 'right', { regionId: 'a-notes', kind: 'file', workspaceId: 'project', path: 'notes.md' })
    const base = desktopSpatialGraph({ config, sessions: [], tabs: { a: tab }, layouts: { project: createWorkspaceLayout('group', ['a']) },
      spaceZoneBindings: {}, spatialRequests: {} } as never, [])
    const local = derive(['a'])
    const remote = structuredClone(base), root = remote.tabLayouts.a!.root
    if (root.type !== 'split') throw new Error('The fixture Tab must be split')
    root.ratio = 0.8
    const merged = reconcileSpatialGraphs(base, local, remote)
    expect(merged.conflicts.map(conflict => conflict.key)).toEqual(['tabLayout:a:tree'])
    expect(() => parseAgentMuxSpatialGraph(merged.graph)).not.toThrow()
    expect(Object.keys(desktopWorkbenchFromSpatial(merged.graph).tabs.a!.regions)).toEqual(['a-region', 'a-notes'])
  })
})

/** A controllable clock: timers fire only when the test advances time. */
function testClock(start = 1_000_000) {
  let now = start, next = 0
  const timers = new Map<number, { at: number; run: () => void }>()
  return {
    now: () => now,
    setTimeout: (run: () => void, delay: number) => { const id = ++next; timers.set(id, { at: now + delay, run }); return id },
    clearTimeout: (id: unknown) => { timers.delete(id as number) },
    pending: () => timers.size,
    /** Fire every timer due by the new time, including ones armed while firing. */
    async advance(ms: number) {
      now += ms
      for (;;) {
        const due = [...timers].filter(([, timer]) => timer.at <= now).sort((a, b) => a[1].at - b[1].at)[0]
        if (!due) return
        timers.delete(due[0]); due[1].run()
        await new Promise(resolve => setTimeout(resolve, 20))
      }
    }
  }
}

describe('a stalled or failing background save is visible while the user works', () => {
  it('announces a save that never answers within the bound, without any further edit', async () => {
    const store = await owner()
    await store.commit({ expectedRevision: 0, graph: derive(['a']) })
    const clock = testClock(), warnings: unknown[] = []
    const persistence = new DesktopSpatialPersistence({ read: () => store.read(), commit: () => new Promise(() => {}),
      onChange: listener => store.subscribe(listener) }, error => warnings.push(error), clock)
    await persistence.read()
    persistence.stage(derive(['a', 'b']))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(warnings).toEqual([])
    await clock.advance(SAVE_STALL_AFTER_MS)
    expect(warnings).toEqual([expect.objectContaining({ code: 'SPATIAL_SAVE_STALLED' })])
    expect(persistence.saveObservation).toMatchObject({ stalled: true, pendingSince: 1_000_000 })
    // Repeated checks do not repeat the same announcement.
    await clock.advance(SAVE_STALL_AFTER_MS * 2)
    expect(warnings).toHaveLength(1)
    persistence.dispose()
  })

  it('retries a failed save in the background and reports recovery once it is confirmed', async () => {
    const store = await owner()
    await store.commit({ expectedRevision: 0, graph: derive(['a']) })
    const clock = testClock(), warnings: unknown[] = []
    let offline = true, recovered = 0
    const persistence = new DesktopSpatialPersistence({ read: () => store.read(),
      commit: input => offline ? Promise.reject(Object.assign(new Error('Disk unavailable'), { code: 'EIO' })) : store.commit(input),
      onChange: listener => store.subscribe(listener) }, error => warnings.push(error), clock)
    persistence.onRecovered = () => { recovered++ }
    await persistence.read()
    persistence.stage(derive(['a', 'b']))
    // Wait for the first save to fail, not for a fixed tick, so a loaded runner cannot reorder them.
    await expect.poll(() => persistence.saveObservation.lastFailureCode).toBe('EIO')
    expect((await store.read())!.graph.tabs.map(tab => tab.tabId)).toEqual(['a'])
    await clock.advance(SAVE_STALL_AFTER_MS)
    await expect.poll(() => warnings).toContainEqual(expect.objectContaining({ code: 'SPATIAL_SAVE_STALLED', lastFailureCode: 'EIO' }))
    // Storage comes back. No user edit happens; the background retry saves the Tab.
    offline = false
    // Reach the first backoff retry only, then let the real file write settle in real time.
    await clock.advance(SAVE_STALL_AFTER_MS * 8)
    await expect.poll(async () => (await store.read())!.graph.tabs.map(tab => tab.tabId)).toEqual(['a', 'b'])
    // Recovery is confirmed once the save's own reply settles, just after the file holds the Tab.
    await expect.poll(() => recovered).toBe(1)
    expect(persistence.saveObservation).toMatchObject({ stalled: false, pendingSince: null, lastFailureCode: null })
    expect(clock.pending()).toBe(0)
    persistence.dispose()
  })

  it('stops waiting for a reply that never comes and saves through the next attempt', async () => {
    const store = await owner()
    await store.commit({ expectedRevision: 0, graph: derive(['a']) })
    const clock = testClock(), warnings: unknown[] = []
    let commits = 0
    const persistence = new DesktopSpatialPersistence({ read: () => store.read(), onChange: listener => store.subscribe(listener),
      commit: input => ++commits === 1 ? new Promise(() => {}) : store.commit(input) }, error => warnings.push(error), clock)
    await persistence.read()
    persistence.stage(derive(['a', 'b']))
    await expect.poll(() => commits).toBe(1)
    // The bound announces the stall and gives up on the silent reply; the next check saves for real.
    await clock.advance(SAVE_STALL_AFTER_MS)
    await clock.advance(SAVE_STALL_AFTER_MS * 2)
    // Wait for the retry the watchdog started, not for a time budget a loaded runner can exceed.
    await persistence.flush()
    expect((await store.read())!.graph.tabs.map(tab => tab.tabId)).toEqual(['a', 'b'])
    expect(persistence.pendingChanges).toBe(false)
    expect(warnings.map(warning => (warning as { code?: string }).code)).toEqual(['SPATIAL_SAVE_STALLED'])
    persistence.dispose()
  })

  it('recognises a silent write that did land as agreement, not as a conflict', async () => {
    const store = await owner()
    await store.commit({ expectedRevision: 0, graph: derive(['a']) })
    const clock = testClock(), warnings: unknown[] = []
    const landed = deferred<void>()
    let commits = 0
    const persistence = new DesktopSpatialPersistence({
      read: () => store.read(), onChange: listener => store.subscribe(listener),
      commit: input => {
        const write = store.commit(input)
        if (++commits > 1) return write
        // The test observes completion on disk. The client never sees this first reply.
        void write.then(() => landed.resolve(), landed.reject)
        return new Promise(() => {})
      }
    }, error => warnings.push(error), clock)
    await persistence.read()
    persistence.stage(derive(['a', 'b']))
    await landed.promise
    expect((await store.read())!.graph.tabs.map(tab => tab.tabId)).toEqual(['a', 'b'])
    await clock.advance(SAVE_STALL_AFTER_MS)
    // Only the lost reply is stalled. Let the automatic re-read finish without
    // advancing the watchdog across healthy disk I/O or requesting another save.
    await expect.poll(() => persistence.pendingChanges, { timeout: 10_000 }).toBe(false)
    expect((await store.read())!.graph.tabs.map(tab => tab.tabId)).toEqual(['a', 'b'])
    expect(warnings.map(warning => (warning as { code?: string }).code)).toEqual(['SPATIAL_SAVE_STALLED'])
    expect(persistence.conflicts).toEqual([])
    persistence.dispose()
  })

  it('adds no timer or save work for a stage that repeats the confirmed graph', async () => {
    const store = await owner()
    await store.commit({ expectedRevision: 0, graph: derive(['a']) })
    const clock = testClock(), persistence = new DesktopSpatialPersistence({ read: () => store.read(),
      commit: input => store.commit(input), onChange: listener => store.subscribe(listener) }, () => {}, clock)
    await persistence.read()
    persistence.stage(derive(['a']))
    expect(clock.pending()).toBe(0)
    expect(persistence.pendingChanges).toBe(false)
  })
})

describe('a Launcher Agent position is recorded by Core at creation', () => {
  const launcherTab = () => createWorkbenchTab('launch-tab', { regionId: 'launch-region', kind: 'launcher', workspaceId: 'project' } as never)
  const launcherGraph = (tab = launcherTab()) => desktopSpatialGraph({ config, sessions: [], tabs: { 'launch-tab': tab },
    layouts: { project: createWorkspaceLayout('group', ['launch-tab']) }, spaceZoneBindings: {}, spatialRequests: {} } as never, [])
  const launch = { launcher: { tabId: 'launch-tab', regionId: 'launch-region' }, executionWorkspaceId: 'project', executorId: 'codex',
    hostId: 'local', workspacePath: config.workspaces[0]!.path, prompt: 'Original first instruction', agentSessionId: 'created-agent',
    createOperationId: 'original-creation' } as never
  const result = (runId = 'created-run', workspacePath = config.workspaces[0]!.path) => ({ created: { kind: 'agent', agentSessionId: 'created-agent', hostId: 'local',
    workspacePath, creation: { createOperationId: 'original-creation', createdRun: { runId } } }, projectionFailures: [] }) as never

  async function openSplit() {
    const store = await owner()
    const tab = addWorkbenchRegion(fileTab('launch-tab'), 'launch-tab-region', 'right', launcherTab().regions['launch-region']!)
    const work = { tabs: { 'launch-tab': tab }, layouts: { project: createWorkspaceLayout('group', ['launch-tab']) } }
    const project = (state: Pick<Parameters<typeof desktopSpatialGraph>[0], 'tabs' | 'layouts'>) =>
      desktopSpatialGraph({ config, sessions: [], ...state, spaceZoneBindings: {}, spatialRequests: {} } as never, [])
    await store.commitLayout({ expectedRevision: 0, graph: project(work) })
    const closer = new DesktopSpatialPersistence({ read: () => store.readForLayout(), commit: input => store.commitLayout(input),
      onChange: listener => store.subscribe(listener) }, () => {})
    await closer.read()
    return { store, closer, work, project }
  }

  it.each(['original', 'promoted'] as const)('keeps a newly attached Agent addressable after a stale close of its Launcher split (%s Tab)', async mode => {
    const { store, closer, work, project } = await openSplit()
    const target = { tabId: mode === 'original' ? 'launch-tab' : 'promoted', regionId: 'launch-region' }
    if (mode === 'promoted') {
      const promoted = promoteRegionToTab({ ...work, workspaceId: 'project', tabId: 'launch-tab', regionId: target.regionId, mint: { tabId: target.tabId } })
      if (promoted.kind !== 'promoted') throw new Error('Expected the Launcher split to move')
      await store.commitLayout({ expectedRevision: 1, graph: project(promoted) })
    }
    const input = { ...(launch as object), launcher: target } as never
    expect(await attachLauncherAgentPosition(input, result(), null, config.workspaces, store)).toBeUndefined()
    closer.removeEntity('launch-region')
    closer.stage(derive(['launch-tab', 'another']))
    await closer.flush()
    const saved = (await new AgentMuxSpatialStateStore(store.path).readForLayout())!.graph
    expect(spatialCatalog(saved, { regionId: target.regionId }).locations).toMatchObject([{ ...target, displayWorkspaceId: 'project', groupId: 'group' }])
    const restored = desktopWorkbenchFromSpatial(saved)
    expect(restored.tabs[target.tabId]!.regions[target.regionId]).toMatchObject({ kind: 'agent', sessionId: 'created-agent', phase: 'attached' })
    expect(restored.tabs['launch-tab']!.regions['launch-tab-region']).toMatchObject({ path: 'launch-tab.md' })
    expect(restored.tabs.another!.regions['another-region']).toMatchObject({ path: 'another.md' })
    expect(closer.conflicts).toContainEqual({ key: 'regions:launch-region' })
  })

  it.each([false, true])('keeps the new file and the attached Agent in their Tab when closing the old Launcher (also close original file: %s)', async closeOriginal => {
    const { store, closer, work, project } = await openSplit()
    expect(await attachLauncherAgentPosition(launch, result(), null, config.workspaces, store)).toBeUndefined()
    const added = addWorkbenchRegion(fileTab('launch-tab'), 'launch-tab-region', 'down',
      { kind: 'file', workspaceId: 'project', regionId: 'next-file', path: 'next.md' })
    closer.removeEntity('launch-region')
    if (closeOriginal) closer.removeEntity('launch-tab-region')
    const local = closeOriginal ? removeWorkbenchRegion(added, 'launch-tab-region')! : added
    closer.stage(project({ ...work, tabs: { 'launch-tab': local } }))
    await closer.flush()
    const saved = (await new AgentMuxSpatialStateStore(store.path).readForLayout())!.graph
    const tab = desktopWorkbenchFromSpatial(saved).tabs['launch-tab']!
    expect(tab.regions['next-file']).toMatchObject({ path: 'next.md' })
    expect(tab.regions['launch-region']).toMatchObject({ kind: 'agent', sessionId: 'created-agent' })
    expect(tab.layout.activeRegionId).toBe('next-file')
    const ids = [...(closeOriginal ? [] : ['launch-tab-region']), 'next-file', 'launch-region']
    expect(spatialCatalog(saved).locations.map(location => location.regionId)).toEqual(ids)
    expect(saved.regions.map(region => region.regionId).sort()).toEqual(ids.sort())
    if (closeOriginal) expect(saved.resources).not.toHaveProperty('region:launch-tab-region')
    else expect(tab.layout.root).toMatchObject({ type: 'split', first: local.layout.root })
  })

  it('keeps a new unresolved leaf while rejecting the stale Launcher close', async () => {
    const { store, closer, work, project } = await openSplit()
    const tab = addWorkbenchRegion(work.tabs['launch-tab'], 'launch-tab-region', 'down',
      { kind: 'file', workspaceId: 'project', regionId: 'unresolved', path: 'later.md' })
    const remote = project({ ...work, tabs: { 'launch-tab': tab } })
    remote.regions = remote.regions.filter(region => region.regionId !== 'unresolved')
    await store.commitLayout({ expectedRevision: 1, graph: remote })
    expect(await attachLauncherAgentPosition(launch, result(), null, config.workspaces, store)).toBeUndefined()
    closer.removeEntity('launch-region')
    closer.stage(derive(['launch-tab']))
    await closer.flush()
    const saved = (await new AgentMuxSpatialStateStore(store.path).readForLayout())!.graph
    expect(saved.tabLayouts['launch-tab']!.root).toEqual(tab.layout.root)
    expect(saved.regions.some(region => region.regionId === 'unresolved')).toBe(false)
    expect(saved.resources['region:unresolved']).toMatchObject({ path: 'later.md' })
  })

  it('distinguishes filling missing file details from replaying an old projection', () => {
    const original = derive(['a'])
    const gap = structuredClone(original)
    gap.regions = []
    const restored = structuredClone(original)
    restored.resources['region:a-region'] = { workspaceId: 'project', path: 'corrected.md' }
    const filled = reconcileSpatialGraphs(gap, restored, gap).graph
    expect(desktopWorkbenchFromSpatial(filled).tabs.a?.regions['a-region']).toMatchObject({ path: 'corrected.md' })
    const unchanged = reconcileSpatialGraphs(original, original, gap).graph
    expect(unchanged.regions).toEqual([])
    expect(unchanged.tabLayouts).toEqual(gap.tabLayouts)
  })

  it.each(['new', 'renamed'] as const)('keeps an unresolved %s file addressable after a stale whole Tab close', async change => {
    const { store, closer, work, project } = await openSplit()
    const tabId = 'launch-tab', regionId = change === 'new' ? 'unresolved' : 'launch-tab-region'
    const tab = change === 'new' ? addWorkbenchRegion(work.tabs[tabId], 'launch-tab-region', 'down',
      { kind: 'file', workspaceId: 'project', regionId, path: 'later.md' }) : work.tabs[tabId]
    const remote = project({ ...work, tabs: { [tabId]: tab } })
    if (change === 'renamed') remote.resources['region:' + regionId] = { workspaceId: 'project', path: 'later.md' }
    const missing = remote.regions.find(region => region.regionId === regionId)!
    remote.regions = remote.regions.filter(region => region !== missing)
    await store.commitLayout({ expectedRevision: 1, graph: remote, allowEntityRemoval: change === 'renamed' })

    const state = { config, sessions: [], tabs: {}, layouts: { project: createWorkspaceLayout('group') },
      spaceZoneBindings: {}, spatialRequests: {}, scratchTopicSnapshots: {}, projectGroups: [] }
    await closer.commitClose(() => ({ state, removed: new Set([tabId]) }))
    const reader = new AgentMuxSpatialStateStore(store.path)
    const { graph, revision } = (await reader.readForLayout())!
    expect(spatialCatalog(graph, { regionId }).locations).toMatchObject([{ tabId, regionId, displayWorkspaceId: 'project', groupId: 'group' }])
    expect(graph.tabLayouts[tabId]!.root).toEqual(tab.layout.root)
    expect(graph.regions.some(region => region.regionId === regionId)).toBe(false)
    expect(graph.resources['region:' + regionId]).toMatchObject({ path: 'later.md' })
    const restored = await reader.commitLayout({ expectedRevision: revision, graph: { ...graph, regions: [...graph.regions, missing] } })
    expect(desktopWorkbenchFromSpatial(restored.graph).tabs[tabId]?.regions[regionId]).toMatchObject({ kind: 'file', path: 'later.md' })
  })

  it.each([
    ['Tab', 'missing'], ['Region', 'missing'], ['Tab', 'at source'], ['Region', 'at source']
  ] as const)('keeps a promoted file during a stale %s close (Region record %s)', async (target, record) => {
    const { store, closer, work, project } = await openSplit()
    const tabId = 'launch-tab', regionId = 'launch-tab-region'
    const moved = promoteRegionToTab({ ...work, workspaceId: 'project', tabId, regionId, mint: { tabId: 'moved' } })
    if (moved.kind !== 'promoted') throw new Error('Expected the file to move')
    const remote = project(moved)
    const promoted = remote.regions.find(region => region.regionId === regionId)!
    remote.regions = record === 'missing' ? remote.regions.filter(region => region !== promoted) : project(work).regions
    await store.commitLayout({ expectedRevision: 1, graph: remote, allowEntityRemoval: record === 'missing' })

    const next: Pick<typeof moved, 'tabs' | 'layouts'> = target === 'Tab'
      ? { tabs: {}, layouts: { project: createWorkspaceLayout('group') } }
      : { tabs: { [tabId]: removeWorkbenchRegion(work.tabs[tabId], regionId)! }, layouts: work.layouts }
    const state = { ...next, config, sessions: [], spaceZoneBindings: {}, spatialRequests: {}, scratchTopicSnapshots: {}, projectGroups: [] }
    await closer.commitClose(() => ({ state, removed: new Set([target === 'Tab' ? tabId : regionId]) }))
    const reader = new AgentMuxSpatialStateStore(store.path)
    const { graph, revision } = (await reader.readForLayout())!
    expect(spatialCatalog(graph, { regionId }).locations).toMatchObject([{ tabId: 'moved', regionId, displayWorkspaceId: 'project', groupId: 'group' }])
    expect(graph.regions.find(region => region.regionId === regionId)).toEqual(remote.regions.find(region => region.regionId === regionId))
    expect(graph.resources['region:' + regionId]).toMatchObject({ path: 'launch-tab.md' })
    const regions = [...graph.regions.filter(region => region.regionId !== regionId), promoted]
    const repaired = await reader.commitLayout({ expectedRevision: revision, graph: { ...graph, regions } })
    expect(desktopWorkbenchFromSpatial(repaired.graph).tabs.moved?.regions[regionId]).toMatchObject({ kind: 'file', path: 'launch-tab.md' })
  })

  it('rejects the stale last-leaf close when the only other split was promoted', async () => {
    const { store, closer, work, project } = await openSplit()
    const moved = promoteRegionToTab({ ...work, workspaceId: 'project', tabId: 'launch-tab', regionId: 'launch-tab-region', mint: { tabId: 'moved' } })
    if (moved.kind !== 'promoted') throw new Error('Expected the file to move')
    await store.commitLayout({ expectedRevision: 1, graph: project(moved) })
    closer.removeEntity('launch-region')
    closer.stage(derive(['launch-tab']))
    await closer.flush()
    const saved = (await new AgentMuxSpatialStateStore(store.path).readForLayout())!.graph
    expect(spatialCatalog(saved).locations.map(({ tabId, regionId }) => [tabId, regionId])).toEqual([
      ['launch-tab', 'launch-region'], ['moved', 'launch-tab-region']
    ])
    const restored = desktopWorkbenchFromSpatial(saved)
    expect(restored.tabs['launch-tab']!.regions['launch-region']).toMatchObject({ kind: 'launcher' })
    expect(restored.tabs.moved!.regions['launch-tab-region']).toMatchObject({ path: 'launch-tab.md' })
    expect(closer.conflicts).toContainEqual({ key: 'tabLayout:launch-tab:tree' })
  })

  it('still closes the original file split when its neighboring Launcher becomes an Agent', async () => {
    const { store, closer } = await openSplit()
    expect(await attachLauncherAgentPosition(launch, result(), null, config.workspaces, store)).toBeUndefined()
    closer.removeEntity('launch-tab-region')
    closer.stage(launcherGraph())
    await closer.flush()
    const saved = (await new AgentMuxSpatialStateStore(store.path).readForLayout())!.graph
    expect(saved.regions.map(region => region.regionId)).toEqual(['launch-region'])
    expect(spatialCatalog(saved).locations).toMatchObject([{ tabId: 'launch-tab', regionId: 'launch-region' }])
    expect(desktopWorkbenchFromSpatial(saved).tabs['launch-tab']!.regions['launch-region']).toMatchObject({ kind: 'agent', sessionId: 'created-agent' })
    expect(closer.conflicts).toEqual([])
  })

  it('protects a changed Launcher resource only until the closer has observed it', async () => {
    const { store, closer, work, project } = await openSplit()
    const graph = project(work)
    graph.resources['region:launch-region'] = { workspaceId: 'project', executorId: 'new-executor' }
    await store.commitLayout({ expectedRevision: 1, graph })
    const close = async () => {
      closer.removeEntity('launch-region')
      closer.stage(derive(['launch-tab']))
      await closer.flush()
      return (await new AgentMuxSpatialStateStore(store.path).readForLayout())!.graph
    }
    const kept = await close()
    expect(desktopWorkbenchFromSpatial(kept).tabs['launch-tab']!.regions['launch-region']).toMatchObject({ kind: 'launcher', executorId: 'new-executor' })
    expect(closer.conflicts).toContainEqual({ key: 'regions:launch-region' })
    const closed = await close()
    expect(spatialCatalog(closed, { regionId: 'launch-region' }).locations).toEqual([])
    expect(closed.resources).not.toHaveProperty('region:launch-region')
    expect(closer.conflicts).toEqual([])
  })

  it.each(['Tab', 'Region'])('keeps the actual Agent attached after another window closed its former Launcher %s', async kind => {
    const store = await owner()
    const file = fileTab('launch-tab')
    const tab = kind === 'Tab' ? launcherTab() : addWorkbenchRegion(file, 'launch-tab-region', 'right', launcherTab().regions['launch-region']!)
    await store.commit({ expectedRevision: 0, graph: launcherGraph(tab) })
    const closer = client(store)
    await closer.read()
    expect(await attachLauncherAgentPosition(launch, result(), null, config.workspaces, store)).toBeUndefined()
    closer.removeEntity(kind === 'Tab' ? 'launch-tab' : 'launch-region')
    closer.stage(kind === 'Tab' ? derive(['another']) : launcherGraph(file))
    await closer.flush()
    const saved = (await new AgentMuxSpatialStateStore(store.path).read())!.graph
    expect(saved.layouts.project!.groups[0]!.tabOrder).toContain('launch-tab')
    expect(saved.tabs.find(tab => tab.tabId === 'launch-tab')!.regionIds).toContain('launch-region')
    if (kind === 'Region') expect(saved.tabs[0]!.regionIds).toContain('launch-tab-region')
    expect(desktopWorkbenchFromSpatial(saved).tabs['launch-tab']!.regions['launch-region']).toMatchObject({
      kind: 'agent', sessionId: 'created-agent', phase: 'attached'
    })
    expect(closer.conflicts).toContainEqual({ key: 'tabs:launch-tab:new-region' })
  })

  it('attaches the exact Launcher Region with no Renderer save, and a repeat is settled without a new revision', async () => {
    const store = await owner()
    await store.commit({ expectedRevision: 0, graph: launcherGraph() })
    expect(await attachLauncherAgentPosition(launch, result(), null, config.workspaces, store)).toBeUndefined()
    const saved = (await store.read())!
    expect(saved.graph.regions.find(region => region.regionId === 'launch-region')).toEqual({ tabId: 'launch-tab', regionId: 'launch-region',
      kind: 'agent', agentSessionId: 'created-agent', runId: 'created-run', execution: { hostId: 'local', cwd: config.workspaces[0]!.path } })
    expect(desktopWorkbenchFromSpatial(saved.graph).tabs['launch-tab']!.regions['launch-region']).toMatchObject({ kind: 'agent', sessionId: 'created-agent', phase: 'attached' })
    expect(await attachLauncherAgentPosition(launch, result(), null, config.workspaces, store)).toBeUndefined()
    expect((await store.read())!.revision).toBe(saved.revision)
  })

  it('reports a placement issue for a Region that is gone or holds another Agent, and leaves Core unchanged', async () => {
    const store = await owner()
    await store.commit({ expectedRevision: 0, graph: launcherGraph() })
    await attachLauncherAgentPosition(launch, result(), null, config.workspaces, store)
    const before = (await store.read())!
    const other = { ...(launch as object), agentSessionId: 'another-agent' } as never
    const otherResult = { created: { kind: 'agent', agentSessionId: 'another-agent', hostId: 'local', workspacePath: config.workspaces[0]!.path,
      creation: { createOperationId: 'original-creation', createdRun: { runId: 'another-run' } } }, projectionFailures: [] } as never
    expect(await attachLauncherAgentPosition(other, otherResult, null, config.workspaces, store)).toMatch(/Launcher position is not yet recorded/)
    const gone = { ...(launch as object), launcher: { tabId: 'launch-tab', regionId: 'missing-region' } } as never
    expect(await attachLauncherAgentPosition(gone, result(), null, config.workspaces, store)).toMatch(/not in the spatial document/)
    expect((await store.read())!).toEqual(before)
  })

  it('records the directory the created Session runs in, such as its scratch Topic folder', async () => {
    const store = await owner()
    await store.commit({ expectedRevision: 0, graph: launcherGraph() })
    const topic = fixturePath('save-integrity/project/topics/first-topic')
    expect(await attachLauncherAgentPosition(launch, result('created-run', topic), null, config.workspaces, store)).toBeUndefined()
    expect((await store.read())!.graph.regions.find(region => region.regionId === 'launch-region')!.execution).toEqual({ hostId: 'local', cwd: topic })
  })

  it('leaves a Goal discussion Launcher to its own owned binding commit', async () => {
    const store = await owner()
    await store.commit({ expectedRevision: 0, graph: launcherGraph() })
    const before = (await store.read())!
    const goal = { originals: [], workspaceId: 'project', hostId: 'local', agentSessionId: 'created-agent', createOperationId: 'original-creation' } as never
    expect(await attachLauncherAgentPosition(launch, result(), goal, config.workspaces, store)).toBeUndefined()
    expect((await store.read())!).toEqual(before)
  })

  it('still records an ordinary Launcher position when the Goal discussion check could not read its document', async () => {
    const store = await owner()
    await store.commit({ expectedRevision: 0, graph: launcherGraph() })
    expect(await attachLauncherAgentPosition(launch, result(), { metadataIssue: 'The original Launcher placement could not be read.' }, config.workspaces, store)).toBeUndefined()
    expect((await store.read())!.graph.regions.find(region => region.regionId === 'launch-region')).toMatchObject({ kind: 'agent', agentSessionId: 'created-agent' })
  })
})

describe('a stalled workface save leaves a bounded record that survives restart', () => {
  it('files one record per stall and one recovery, readable by a fresh archive owner, with no workface text', async () => {
    const { ClientIncidentArchive } = await import('../../host/src/client-incident-archive')
    const directory = await mkdtemp(join(tmpdir(), 'amux-save-incidents-')); directories.push(directory)
    const archive = new ClientIncidentArchive(directory)
    await archive.flush()
    const producer = { kind: 'renderer' as const, appInstanceId: 'application', producerInstanceId: 'window-document', windowId: '1', documentGeneration: '1', buildId: null }
    const sent: unknown[] = []
    const recorder = workfaceSaveRecorder('local', report => { sent.push(report); expect(archive.enqueue(report, producer).accepted).toBe(true) })
    const stalled = { pendingSince: 1_000, lastConfirmedAt: null, stalled: true, lastFailureCode: 'SPATIAL_STATE_BUSY', conflicts: 2 }
    recorder.stalled(stalled, 41, 31_000)
    recorder.stalled(stalled, 41, 61_000)
    recorder.recovered({ ...stalled, pendingSince: null, stalled: false, lastFailureCode: null }, 42, 90_000)
    expect(sent).toHaveLength(2)
    await archive.flush()
    // A second process reads the same durable namespace after restart.
    const reopened = new ClientIncidentArchive(directory)
    await reopened.flush()
    const page = (await reopened.read({ domain: 'client.incident', hostId: 'local', recent: {} }, { signal: new AbortController().signal, maxBytes: 256 * 1024 })).data as { items: { kind: string; code: string | null; logId?: string; recordRef: { logId: string } }[] }
    expect(page.items.map(item => [item.kind, item.code])).toEqual(expect.arrayContaining([['workface-save-failed', 'SPATIAL_STATE_BUSY'], ['workface-save-recovered', null]]))
    const failed = page.items.find(item => item.kind === 'workface-save-failed')!
    const record = (await reopened.read({ domain: 'client.incident', hostId: 'local', logId: failed.recordRef.logId }, { signal: new AbortController().signal, maxBytes: 256 * 1024 })).data as { report: AgentMuxClientIncidentReport }
    expect(record.report).toMatchObject({ stage: 'save-stalled', metadata: { spatialRevision: 41, unsavedForMs: 30_000, spatialConflicts: 2 } })
    // Only bounded facts: no Region, Agent or Run identity and no free text travels with the record.
    expect(record.report).toMatchObject({ regionId: null, agentSessionId: null, runId: null, references: [] })
    expect(Object.keys(record.report.metadata).sort()).toEqual(['spatialConflicts', 'spatialRevision', 'unsavedForMs'])
  })
})

describe('a replaced spatial owner stays quiet', () => {
  it('never retries or reports after dispose, even when its in-flight save fails afterwards', async () => {
    const store = await owner()
    await store.commit({ expectedRevision: 0, graph: derive(['a']) })
    const clock = testClock(), warnings: unknown[] = []
    let fail!: (error: Error) => void, commits = 0
    const persistence = new DesktopSpatialPersistence({ read: () => store.read(),
      commit: () => { commits++; return new Promise((_, reject) => { fail = reject }) }, onChange: listener => store.subscribe(listener) },
    error => warnings.push(error), clock)
    await persistence.read()
    persistence.stage(derive(['a', 'b']))
    await expect.poll(() => commits).toBe(1)
    persistence.dispose()
    fail(Object.assign(new Error('Disk unavailable'), { code: 'EIO' }))
    await new Promise(resolve => setTimeout(resolve, 20))
    await clock.advance(SAVE_STALL_AFTER_MS * 64)
    expect(clock.pending()).toBe(0)
    expect(commits).toBe(1)
    // Not the late failure of its own save either: nobody owns that outcome any more.
    expect(warnings).toEqual([])
  })
})
