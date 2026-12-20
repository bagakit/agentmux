import { browserSourceBuild } from '../../../packages/browser/scripts/source-build.mjs'
import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
import { describe, expect, it, afterEach, afterAll, beforeAll, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
const { build } = browserSourceBuild(createRequire(resolve('packages/core/package.json'))('esbuild')) as typeof import('esbuild');
import { AgentMuxSpatialStateStore } from '../../../packages/core/src/spatial-state';
import { admitSpatialAgentOpen } from '../../../packages/core/src/spatial-agent-open';
import { createWorkspaceLayout, addTabOccurrence, moveTabToNewGroup, regionIds, setWorkbenchRegionSplitRatio } from '@agentmux/layout';
import { createWorkbenchTab, addWorkbenchRegion, removeWorkbenchRegion } from '../src/renderer/src/lib/workbench-tabs';
import { projectPersistedWorkbench, restorePersistedWorkbench } from '../src/renderer/src/lib/workbench-persistence';
import { desktopSpatialGraph, desktopWorkbenchFromSpatial, desktopBindingsFromSpatial, DesktopSpatialPersistence } from '../src/renderer/src/lib/desktop-spatial-state';
import { reconcileSpatialGraphs } from '../src/renderer/src/lib/spatial-merge';
import { directoryIdentity, spaceZoneMembership, workspaceZoneId } from '../src/shared/space-addresses';
import type { AppConfig } from '../src/shared/contracts';
import { editTabLabel } from './helpers/spatial-label-edit';
import { agent } from './helpers/workface-control-fixture';
const config: AppConfig = { version: 9, hosts: [{ id: 'host', kind: 'local', label: 'Local' }], executors: {}, workspaces: [{ id: 'resource', name: 'Project', hostId: 'host', path: _hygiene_fixturePath("project"), kind: 'folder' }], appearance: { terminalTheme: 'graphite' }, browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } } };
function workbench() {
  const tab = createWorkbenchTab('tab', { regionId: 'agent', kind: 'agent', phase: 'attached', workspaceId: 'resource', sessionId: 'original-session' });
  const mixed = addWorkbenchRegion(tab, 'agent', 'right', { regionId: 'file', kind: 'file', workspaceId: 'resource', path: 'research.md' });
  return { config, sessions: [], tabs: { tab: mixed }, layouts: { resource: createWorkspaceLayout('group', ['tab']) }, spaceZoneBindings: {}, spatialRequests: {} };
}
function originalProjection(original: ReturnType<typeof workbench>) {
  const expected = projectPersistedWorkbench(original);
  const workspace = original.config.workspaces[0]!, spaceId = directoryIdentity(workspace.hostId, workspace.path);
  expected.tabs.tab!.space = { spaceId, zoneId: workspaceZoneId(spaceId, workspace.id) };
  return expected;
}
function resizeTab(graph: ReturnType<typeof desktopSpatialGraph>, ratio: number) {
  const edited = structuredClone(graph);
  edited.tabLayouts.tab = setWorkbenchRegionSplitRatio(graph.tabLayouts.tab!, '', ratio);
  return edited;
}
// Resolve the external native file lock from its owning Core package in a clean checkout.
const worker = resolve(`packages/core/.tmp/durable-spatial-index/desktop-restore-${process.pid}-${crypto.randomUUID()}.mjs`);
afterAll(() => rm(worker, { force: true }));
beforeAll(async () => {
  await build({ stdin: { contents: `
    import { AgentMuxSpatialStateStore } from './packages/core/src/spatial-state.ts';
    import { DesktopSpatialPersistence, desktopWorkbenchFromSpatial } from './apps/desktop/src/renderer/src/lib/desktop-spatial-state.ts';
    import { restorePersistedWorkbench } from './apps/desktop/src/renderer/src/lib/workbench-persistence.ts';
    import { editTabLabel } from './apps/desktop/test/helpers/spatial-label-edit.ts';
    const owner = new AgentMuxSpatialStateStore(process.argv[2]);
    const client = new DesktopSpatialPersistence({
      read: () => owner.readForLayout(), commit: input => owner.commit(input), onChange: listener => owner.subscribe(listener)
    }, error => { throw error });
    const state = await client.read();
    if (process.argv[3] === 'edit') {
      console.log(JSON.stringify(await editTabLabel(owner, 'tab', 'CLI process edit')));
    } else {
      const config = JSON.parse(process.argv[3]);
      const restored = restorePersistedWorkbench({
        config, sessions: [], persisted: desktopWorkbenchFromSpatial(state.graph), createTabGroupId: () => 'unused',
        preserveEntityIds: new Set(state.graph.tabs.map(tab => tab.tabId))
      });
      console.log(JSON.stringify(restored));
    }
  `, resolveDir: process.cwd() }, outfile: worker, bundle: true, platform: 'node', format: 'esm', external: ['fs-native-extensions'], banner: { js: "import { createRequire as __workerRequire } from 'node:module'; const require = __workerRequire(import.meta.url);" }, alias: { '@agentmux/core/agent-session-id': resolve('packages/core/src/agent-session-id.ts'), '@agentmux/core/spatial-graph': resolve('packages/core/src/spatial-graph.ts'), '@agentmux/core/space-control': resolve('packages/core/src/space-control.ts'), '@agentmux/core/public-rpc': resolve('packages/core/src/public-rpc.ts'), '@agentmux/core/errors': resolve('packages/core/src/errors.ts'), '@agentmux/layout': resolve('packages/core/src/spatial-layout.ts'), '@agentmux/client-ui/ime-keyboard-event': resolve('packages/client-ui/src/lib/ime-keyboard-event.ts') }, logLevel: 'silent' });
});
function processWorker(args: string[]): Promise<any> { return new Promise((yes, no) => { const child = spawn(process.execPath, [worker, ...args], { stdio: ['ignore', 'pipe', 'pipe'] }); let out = '', err = ''; child.stdout.on('data', value => out += value); child.stderr.on('data', value => err += value); child.once('error', no); child.once('close', code => { try {
  if (code !== 0)
    throw new Error(err);
  yes(JSON.parse(out));
}
catch (error) {
  no(error);
} }); }); }
const directories: string[] = [];
afterEach(async () => { for (const dir of directories.splice(0))
  await rm(dir, { recursive: true, force: true }); });
async function owner() { const dir = await mkdtemp(join(tmpdir(), 'amux-desktop-spatial-')); directories.push(dir); return new AgentMuxSpatialStateStore(join(dir, 'state.json')); }
describe('Desktop consumes the Core spatial owner', () => {
  it.each([16, 256])('projects original Source placement without rescanning Tabs for %i layouts', count => {
    const original = workbench();
    const mounted = { ...createWorkbenchTab('mounted-source', { kind: 'file', regionId: 'mounted-file', workspaceId: 'mounted-display', path: 'original.md' }),
      source: { reference: { runtimeId: 'original-source-runtime', spaceId: 'original-source-space' }, zoneId: 'original-source-zone',
        workspaceId: 'original-source-workspace', tabId: 'original-source-tab' } };
    const tabs = { ...original.tabs, [mounted.id]: mounted };
    const layouts = Object.fromEntries(Array.from({ length: count }, (_, index) => [`extra-${index}`, createWorkspaceLayout(`group-${index}`, [])]));
    let scans = 0;
    const graph = desktopSpatialGraph({ ...original, tabs: new Proxy(tabs, { ownKeys(target) { scans++; return Reflect.ownKeys(target); } }),
      layouts: { ...layouts, ...original.layouts, 'mounted-display': createWorkspaceLayout('source-group', [mounted.id]) } }, []);
    expect(scans).toBe(1);
    expect(graph.layouts.resource).toEqual(original.layouts.resource);
    expect(graph.layouts).not.toHaveProperty('mounted-display');
    expect(graph.tabs.map(tab => tab.tabId)).toEqual(['tab']);
    expect(graph.regions.map(region => region.regionId)).toEqual(['agent', 'file']);
  });

  it.each([16, 256])('checks retained Tab labels under the original commit lock with linear identity reads (%i Tabs)', async count => {
    const store = await owner(), original = workbench();
    const tabs = Object.fromEntries(Array.from({ length: count }, (_, index) => {
      const id = `original-tab-${index}`;
      return [id, createWorkbenchTab(id, { kind: 'file', regionId: `file-${index}`, workspaceId: 'resource', path: `note-${index}.md` })];
    }));
    const graph = desktopSpatialGraph({ ...original, tabs, layouts: { resource: createWorkspaceLayout('original-group', Object.keys(tabs)) } }, []);
    await store.commit({ expectedRevision: 0, graph });
    const read = store.read.bind(store);
    let idReads = 0;
    const observed = vi.spyOn(store, 'read').mockImplementation(async () => {
      const state = await read();
      for (const tab of state?.graph.tabs ?? []) {
        const id = tab.tabId;
        Object.defineProperty(tab, 'tabId', { enumerable: true, get: () => { idReads++; return id; } });
      }
      return state;
    });
    try {
      const edited = structuredClone(graph);
      edited.resources['independent-edit'] = { draft: 'retain exact resource' };
      const saved = await store.commit({ expectedRevision: 1, graph: edited });
      expect(idReads).toBeGreaterThanOrEqual(count);
      expect(idReads).toBeLessThanOrEqual(count * 7);
      expect(saved.graph.tabs).toEqual(graph.tabs);
      expect(saved.graph.regions).toEqual(graph.regions);
      expect(saved.graph.resources['independent-edit']).toEqual({ draft: 'retain exact resource' });
      const wrong = structuredClone(saved.graph);
      wrong.tabs[count - 1]!.name = 'Unowned rename';
      await expect(store.commit({ expectedRevision: saved.revision, graph: wrong })).rejects.toMatchObject({ code: 'NAME_AUTHORITY_CONFLICT' });
      expect((await read())?.revision).toBe(saved.revision);
    } finally { observed.mockRestore(); }
  });

  it('round-trips the original entity metadata and topology without duplicate workbench snapshots', () => {
    const original = workbench(), graph = desktopSpatialGraph(original, []);
    expect(Object.keys(projectPersistedWorkbench(original).tabs)).toEqual(['tab']);
    expect(graph.tabs[0]!.regionIds).toEqual(['agent', 'file']);
    expect(desktopWorkbenchFromSpatial(graph)).toEqual(originalProjection(original));
    expect(graph.resources['tab:tab']).not.toHaveProperty('layout');
    expect(graph.resources['region:agent']).not.toHaveProperty('sessionId');
    expect(graph.regions.find(r => r.regionId === 'agent')!.agentSessionId).toBe('original-session');
  });
  it('retains the exact presentation alias and canonical Host binding through ACK projection and missing observations', () => {
    const original = workbench(), session = agent('original-session');
    session.control = { ...session.control, agentSessionId: 'canonical-session' };
    const observed = { ...original, sessions: [session] }, graph = desktopSpatialGraph(observed, []);
    expect(graph.regions.find(region => region.regionId === 'agent')).toMatchObject({ agentSessionId: 'canonical-session', runId: session.control.run.runId });
    expect(graph.resources['region:agent']).toMatchObject({ agentPresentation: { sessionId: session.id, agentSessionId: 'canonical-session', hostId: session.control.hostId } });
    expect(desktopWorkbenchFromSpatial(graph)).toMatchObject(projectPersistedWorkbench(original));
    const missing = desktopSpatialGraph(original, [], graph);
    expect(missing.regions).toEqual(graph.regions);
    expect(missing.resources['region:agent']).toEqual(graph.resources['region:agent']);
    expect(desktopWorkbenchFromSpatial(missing)).toMatchObject(projectPersistedWorkbench(original));
    const unknownExecution = structuredClone(missing);
    unknownExecution.regions.find(region => region.regionId === 'agent')!.execution = null;
    expect(desktopWorkbenchFromSpatial(unknownExecution).tabs.tab!.regions.agent).toHaveProperty('sessionId', session.id);
    expect(desktopWorkbenchFromSpatial(missing).tabs.tab!.regions.agent).not.toHaveProperty('agentPresentation');
  });
  it('does not attach a saved alias to a different canonical Session, Host or Region occurrence', () => {
    const original = workbench(), session = agent('original-session');
    session.control = { ...session.control, agentSessionId: 'canonical-session' };
    const graph = desktopSpatialGraph({ ...original, sessions: [session] }, []);
    for (const changed of ['session', 'host'] as const) {
      const replaced = structuredClone(graph), region = replaced.regions.find(value => value.regionId === 'agent')!;
      if (changed === 'session') region.agentSessionId = 'replacement-session';
      else region.execution = { hostId: 'other-host', cwd: 'other-directory' };
      expect(desktopWorkbenchFromSpatial(replaced).tabs.tab!.regions.agent).toHaveProperty('sessionId', region.agentSessionId);
    }
    const moved = structuredClone(graph);
    moved.regions.find(region => region.regionId === 'agent')!.tabId = 'other-tab';
    const missing = desktopSpatialGraph(original, [], moved);
    expect(missing.regions.find(region => region.regionId === 'agent')!.agentSessionId).toBe(session.id);
    expect(missing.resources['region:agent']).not.toHaveProperty('agentPresentation');
  });
  it('retains missing observations and permits only explicit entity removal', () => {
    const original = workbench(), graph = desktopSpatialGraph(original, []);
    const missing = { ...original, tabs: {}, layouts: {} };
    expect(desktopSpatialGraph(missing, [], graph).tabs).toEqual(graph.tabs);
    expect(desktopSpatialGraph(missing, [], graph).regions).toEqual(graph.regions);
    const closed = desktopSpatialGraph(missing, [], graph, new Set(['tab']));
    expect(closed.tabs).toEqual([]);
    expect(closed.regions).toEqual([]);
    expect(closed.resources).not.toHaveProperty('tab:tab');
    expect(closed.resources).not.toHaveProperty('region:agent');
  });
  it('keeps disjoint remote edits and names an overlapping change without blocking the rest', () => {
    const base = desktopSpatialGraph(workbench(), []), local = structuredClone(base), remote = structuredClone(base);
    local.tabLayouts.tab!.activeRegionId = 'agent';
    remote.resources['separate-resource'] = { draft: 'remote' };
    expect(reconcileSpatialGraphs(base, local, remote)).toMatchObject({ graph: { tabLayouts: { tab: { activeRegionId: 'agent' } }, resources: { 'separate-resource': { draft: 'remote' } } }, conflicts: [] });
    local.resources['local-resource'] = { draft: 'local' };
    local.resources['region:file'] = { ...local.resources['region:file'] as object, note: 'local' };
    remote.resources['region:file'] = { ...remote.resources['region:file'] as object, note: 'remote' };
    const merged = reconcileSpatialGraphs(base, local, remote);
    expect(merged.graph.resources['region:file']).toMatchObject({ note: 'remote' });
    expect(merged.graph.resources['local-resource']).toEqual({ draft: 'local' });
    expect(merged.conflicts.map(conflict => conflict.key)).toEqual(['resources:region:file']);
  });
  it('imports only an absent Core document, receives CLI-owner updates and persists local changes', async () => {
    const store = await owner(), warnings: unknown[] = [], client = new DesktopSpatialPersistence({ read: () => store.readForLayout(), commit: i => store.commit(i), onChange: f => store.subscribe(f) }, e => warnings.push(e));
    expect(await client.read()).toBeNull();
    const graph = desktopSpatialGraph(workbench(), []);
    await client.bootstrap(graph);
    const applied: unknown[] = [], dispose = client.connect(state => applied.push(state));
    const native = await editTabLabel(store, 'tab', 'From CLI');
    expect(native).toMatchObject({ applied: true, diskDurability: 'confirmed',
      record: { target: { kind: 'tab', id: 'tab' }, status: 'applied', actual: 'From CLI' } });
    expect(applied).toHaveLength(1);
    expect(client.current!.graph.tabs[0]!.name).toBe('From CLI');
    const edited = structuredClone(client.current!.graph);
    expect(edited.tabLayouts.tab!.activeRegionId).toBe('file');
    edited.tabLayouts.tab!.activeRegionId = 'agent';
    client.stage(edited);
    await client.flush();
    const saved = (await store.read())!;
    expect(saved.revision).toBe(native.state.revision + 1);
    expect(saved.graph.tabLayouts.tab!.activeRegionId).toBe('agent');
    expect((await store.readDisplayLabel(native.record.target, native.record.id)).record).toEqual(native.record);
    await client.bootstrap(graph);
    expect((await store.read())!.graph.tabs[0]!.name).toBe('From CLI');
    expect(warnings).toEqual([]);
    dispose();
  });
  it('preserves local pending work and the durable original on a failed write', async () => {
    const store = await owner(), graph = desktopSpatialGraph(workbench(), []);
    await store.commit({ expectedRevision: 0, graph });
    const client = new DesktopSpatialPersistence({ read: () => store.readForLayout(), commit: async () => { throw new Error('Disk unavailable'); }, onChange: f => store.subscribe(f) }, () => { });
    await client.read();
    const local = resizeTab(graph, 0.61);
    client.stage(local);
    await expect(client.flush()).rejects.toThrow('Disk unavailable');
    expect((await store.read())!.graph).toEqual(graph);
    await expect(client.flush()).rejects.toThrow('Disk unavailable');
  });
  it('keeps unbound launchers and original resources after client discovery disappears', () => {
    const launcher = createWorkbenchTab('temporary', { regionId: 'new', kind: 'launcher', workspaceId: 'resource' });
    const state = { ...workbench(), tabs: { temporary: launcher }, layouts: { resource: createWorkspaceLayout('g', ['temporary']) } };
    const graph = desktopSpatialGraph(state, []);
    expect(graph.tabs.map(t => t.tabId)).toEqual(['temporary']);
    expect(graph.resources['region:new']).toEqual({ workspaceId: 'resource' });
    const restored = restorePersistedWorkbench({ config: { ...config, workspaces: [] }, sessions: [], persisted: desktopWorkbenchFromSpatial(graph), createTabGroupId: () => 'new-g', preserveEntityIds: new Set(['temporary']) });
    expect(restored.tabs.temporary!.regions.new!.kind).toBe('launcher');
    expect(restored.layouts.resource).toEqual(state.layouts.resource);
  });
  it('preserves every typed binding and foreign or repeated Group occurrence', () => {
    const state = workbench(), initial = desktopSpatialGraph(state, []), zone = initial.zones[0]!, space = initial.spaces[0]!;
    state.spaceZoneBindings = { [zone.zoneId]: { spaceId: space.spaceId, workspaceId: 'resource', relations: { [space.spaceId]: false, [JSON.stringify(["host", _hygiene_fixturePath("topic-a")])]: true, [JSON.stringify(["host", _hygiene_fixturePath("topic-b")])]: true } } } as typeof state.spaceZoneBindings;
    (state.tabs as Record<string, typeof state.tabs.tab>).placeholder = createWorkbenchTab('placeholder', { regionId: 'placeholder-region', kind: 'file', workspaceId: 'resource', path: 'other.md' });
    state.layouts.resource = addTabOccurrence(moveTabToNewGroup(createWorkspaceLayout('group', ['tab', 'placeholder']), 'tab', 'group', 'group', 'right', 'second'), 'group', 'tab')!;
    const graph = desktopSpatialGraph({ ...state, layouts: { ...state.layouts, foreign: createWorkspaceLayout('other', ['tab']) } }, []);
    expect(graph.bindings).toHaveLength(2);
    const bindings = desktopBindingsFromSpatial(graph);
    expect(spaceZoneMembership(bindings[zone.zoneId], space.spaceId)).toBe(false);
    expect(bindings[zone.zoneId]!.relations![JSON.stringify(["host", _hygiene_fixturePath("topic-a")])]).toBe(true);
    expect(bindings[zone.zoneId]!.relations![JSON.stringify(["host", _hygiene_fixturePath("topic-b")])]).toBe(true);
    const roundTrip = desktopSpatialGraph({ ...state, spaceZoneBindings: bindings, layouts: graph.layouts }, [], graph);
    expect(roundTrip.bindings).toEqual(graph.bindings);
    expect(roundTrip.layouts.foreign!.groups[0]!.tabOrder).toEqual(['tab']);
    expect(roundTrip.layouts.resource!.groups.filter(g => g.tabOrder.includes('tab'))).toHaveLength(2);
  });
  it('reports missing host descriptors without silently manufacturing or deleting an entity', () => {
    const graph = desktopSpatialGraph(workbench(), []), missing: string[] = [];
    delete graph.resources['region:file'];
    expect(desktopWorkbenchFromSpatial(graph, id => missing.push(id)).tabs).toEqual({});
    expect(missing).toEqual(['tab']);
    expect(graph.tabs[0]!.regionIds).toEqual(['agent', 'file']);
  });
  it('preserves the later local edit and disjoint remote data during an in-flight write', async () => {
    const store = await owner(), graph = desktopSpatialGraph(workbench(), []);
    await store.commit({ expectedRevision: 0, graph });
    let release!: () => void, entered!: () => void;
    const waiting = new Promise<void>(yes => { release = yes; }), started = new Promise<void>(yes => { entered = yes; });
    let first = true;
    const client = new DesktopSpatialPersistence({ read: () => store.readForLayout(), commit: async (input) => { if (first) {
        first = false;
        entered();
        await waiting;
      } return store.commit(input); }, onChange: f => store.subscribe(f) }, () => { });
    await client.read();
    const remote = structuredClone(graph);
    remote.resources.separate = { text: 'from remote' };
    await store.commit({ expectedRevision: 1, graph: remote });
    const a = resizeTab(graph, 0.61);
    client.stage(a);
    const saving = client.flush();
    await started;
    const b = resizeTab(a, 0.73);
    client.stage(b);
    release();
    await saving;
    expect((await store.read())!.graph.tabLayouts.tab).toEqual(b.tabLayouts.tab);
    expect((await store.read())!.graph.regions).toEqual(graph.regions);
    expect((await store.read())!.graph.resources.separate).toEqual({ text: 'from remote' });
  });
  it('reads back a durable close after a lost reply without replaying it on flush or refresh', async () => {
    const store = await owner(), original = workbench();
    await store.commit({ expectedRevision: 0, graph: desktopSpatialGraph(original, []) });
    const frames: string[][] = [];
    let commits = 0;
    const client = new DesktopSpatialPersistence({ read: () => store.readForLayout(), onChange: f => store.subscribe(f),
      commit: async input => { commits++; await store.commitLayout(input); throw new Error('Lost close reply'); } }, error => { throw error; });
    await client.read();
    client.connect(({ graph }, _baseline, visible = graph) => frames.push(visible.layouts.resource!.groups[0]!.tabOrder));
    try {
      const state = { ...original, tabs: {}, layouts: { resource: createWorkspaceLayout('group') }, scratchTopicSnapshots: {}, projectGroups: [] };
      await expect(client.commitClose(() => ({ state, removed: new Set(['tab']) }))).rejects.toThrow('Lost close reply');
      expect(client.pendingChanges).toBe(false);
      await client.flush();
      expect(frames).toEqual([]);
      const durable = (await new AgentMuxSpatialStateStore(store.path).readForLayout())!;
      expect(durable).toMatchObject({ revision: 2, graph: { tabs: [], regions: [] } });
      await client.refresh();
      expect(frames).toEqual([[]]);
      expect(client.current).toEqual(durable);
      expect(commits).toBe(1);
    } finally { client.dispose(); }
  });

  it('keeps a split added while its neighbor closes and drains that edit before proposing another close', async () => {
    const file = (regionId: string) => ({ kind: 'file' as const, workspaceId: 'resource', regionId, path: regionId + '.md' });
    let tab = addWorkbenchRegion(createWorkbenchTab('T', file('A')), 'A', 'right', file('B'));
    const other = createWorkbenchTab('other', file('other-file'));
    const work = (current: typeof tab, keepOther = true): Parameters<DesktopSpatialPersistence['capture']>[0] => ({
      config, sessions: [], tabs: { T: current, ...(keepOther ? { other } : {}) },
      layouts: { resource: createWorkspaceLayout('group', keepOther ? ['T', 'other'] : ['T']) },
      spaceZoneBindings: {}, spatialRequests: {}, scratchTopicSnapshots: {}, projectGroups: []
    });
    const store = await owner();
    await store.commit({ expectedRevision: 0, graph: desktopSpatialGraph(work(tab), []) });
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>(yes => { entered = yes; }), waiting = new Promise<void>(yes => { release = yes; });
    const frames: string[][] = [], writes: [number, boolean, string[], string[]][] = [], diagnostics: unknown[] = [];
    const client = new DesktopSpatialPersistence({ read: () => store.readForLayout(), onChange: f => store.subscribe(f),
      commit: async input => {
        writes.push([input.expectedRevision, input.allowEntityRemoval === true, input.graph.layouts.resource!.groups[0]!.tabOrder,
          regionIds(input.graph.tabLayouts.T!.root)]);
        const saved = await store.commitLayout(input);
        if (input.expectedRevision === 1) { entered(); await waiting; }
        return saved;
      } }, error => diagnostics.push(error));
    await client.read();
    client.connect(({ graph }, _baseline, visible = graph) => {
      tab = restorePersistedWorkbench({ config, sessions: [], persisted: desktopWorkbenchFromSpatial(visible), createTabGroupId: () => 'unused' }).tabs.T!;
      frames.push(regionIds(tab.layout.root));
    });
    try {
      const first = client.commitClose(() => ({ state: work(removeWorkbenchRegion(tab, 'B')!), removed: new Set(['B']) }));
      await Promise.race([started, first]);
      tab = addWorkbenchRegion(tab, 'A', 'down', file('C'));
      const pending = regionIds(tab.layout.root);
      client.stage(client.capture(work(tab)));
      const proposals: number[] = [];
      const second = client.commitClose(() => {
        proposals.push(client.current!.revision);
        return { state: work(tab, false), removed: new Set(['other']) };
      });
      release(); await Promise.all([first, second]); await client.flush();
      expect(pending).toEqual(['A', 'C', 'B']);
      expect(proposals).toEqual([3]);
      expect(writes).toEqual([[1, true, ['T', 'other'], ['A']], [2, false, ['T', 'other'], ['A', 'C']], [3, true, ['T'], ['A', 'C']]]);
      expect(frames[0], diagnostics.map(String).join('\n')).toEqual(['A', 'C']);
      const saved = (await new AgentMuxSpatialStateStore(store.path).readForLayout())!.graph;
      expect(saved.layouts.resource!.groups[0]!.tabOrder).toEqual(['T']);
      expect(saved.tabs).toMatchObject([{ tabId: 'T', regionIds: ['A', 'C'] }]);
      expect(saved.regions.map(region => region.regionId).sort()).toEqual(['A', 'C']);
      expect(desktopWorkbenchFromSpatial(saved).tabs.T!.regions.C).toMatchObject(file('C'));
    } finally { release(); client.dispose(); }
  });

  it('observes a different filesystem owner without an App or shared in-memory listeners', async () => {
    const store = await owner(), graph = desktopSpatialGraph(workbench(), []);
    await store.commit({ expectedRevision: 0, graph });
    const client = new DesktopSpatialPersistence({ read: () => store.readForLayout(), commit: i => store.commit(i), onChange: f => store.subscribe(f) }, () => { });
    await client.read();
    const applied: string[] = [], dispose = client.connect(state => applied.push(state.graph.tabs[0]!.name!));
    try {
      const receipt = await processWorker([store.path, 'edit']);
      expect(receipt).toMatchObject({ applied: true, diskDurability: 'confirmed',
        record: { target: { kind: 'tab', id: 'tab' }, status: 'applied', actual: 'CLI process edit' } });
      expect((await store.readDisplayLabel(receipt.record.target, receipt.record.id)).record).toEqual(receipt.record);
      await vi.waitFor(() => expect(applied).toContain('CLI process edit'));
    }
    finally {
      dispose();
    }
  });
  it('reopens a concurrently bound Agent and neighboring file after the old window closed its last known occurrence', async () => {
    const store = await owner(), original = workbench();
    original.layouts.resource = createWorkspaceLayout('group', ['tab']);
    const graph = desktopSpatialGraph(original, []);
    graph.layouts.mirror = createWorkspaceLayout('group');
    await store.commit({ expectedRevision: 0, graph });
    const warnings: unknown[] = [];
    const closer = new DesktopSpatialPersistence({ read: () => store.readForLayout(), commit: input => store.commit(input),
      onChange: listener => store.subscribe(listener) }, warning => warnings.push(warning));
    await closer.read();
    const another = new AgentMuxSpatialStateStore(store.path);
    await another.bind({ kind: 'tab-group', displayWorkspaceId: 'mirror', groupId: 'group', tabId: 'tab' }, false);
    closer.removeEntity('tab');
    const closing = desktopSpatialGraph({ ...original, tabs: {}, layouts: {
      resource: createWorkspaceLayout('group'), mirror: createWorkspaceLayout('group')
    } }, [], graph, closer.removedEntities);
    closer.stage(closing);
    await closer.flush();
    expect(warnings).toContainEqual(expect.objectContaining({ code: 'SPATIAL_ENTITY_CONFLICT' }));
    const restoredConfig = { ...config, workspaces: [...config.workspaces, { ...config.workspaces[0]!,
      id: 'mirror', path: _hygiene_fixturePath('mirror') }] };
    for (let restart = 0; restart < 2; restart++) {
      const restored = await processWorker([store.path, JSON.stringify(restoredConfig)]);
      expect(restored.layouts.resource.groups[0].tabOrder).toEqual([]);
      expect(restored.layouts.mirror.groups[0].tabOrder).toEqual(['tab']);
      expect(restored.tabs.tab.layout).toEqual(graph.tabLayouts.tab);
      expect(restored.tabs.tab.regions.agent.sessionId).toBe('original-session');
      expect(restored.tabs.tab.regions.file.path).toBe('research.md');
    }
  });

  it('restores the original resource and split tree in two actual fresh client processes', async () => {
    const store = await owner(), graph = desktopSpatialGraph(workbench(), []);
    await store.commit({ expectedRevision: 0, graph });
    for (let restart = 0; restart < 2; restart++) {
      const restored = await processWorker([store.path, JSON.stringify(config)]);
      expect(Object.keys(restored.tabs)).toEqual(['tab']);
      expect(restored.tabs.tab.layout).toEqual(graph.tabLayouts.tab);
      expect(restored.tabs.tab.regions.agent.sessionId).toBe('original-session');
      expect(restored.tabs.tab.regions.file.path).toBe('research.md');
      expect(restored.layouts).toEqual(graph.layouts);
    }
  });
  it('keeps a Launcher execution resource separate from its Tab after save ACK and two fresh processes', async () => {
    const original = workbench();
    const launcher = addWorkbenchRegion(original.tabs.tab, 'file', 'down', {
      regionId: 'launcher', kind: 'launcher', workspaceId: 'resource', executorId: 'review'
    });
    launcher.regions.launcher = { regionId: 'launcher', kind: 'launcher', workspaceId: 'remote-project', executorId: 'review' };
    const remoteConfig: AppConfig = { ...config, hosts: [...config.hosts, { id: 'remote-host', kind: 'ssh', label: 'Server', hostname: 'server.example' }],
      workspaces: [...config.workspaces, { id: 'remote-project', hostId: 'remote-host', name: 'Remote project', path: _hygiene_fixturePath("srv/project"), kind: 'folder' }] };
    const session = agent('original-session');
    const source = { ...original, config: remoteConfig, sessions: [{ ...session, hostId: 'host', workspacePath: config.workspaces[0]!.path,
      control: { ...session.control, hostId: 'host', agentSessionId: 'canonical-session' } }], tabs: { tab: launcher }, layouts: {
      resource: createWorkspaceLayout('original'), foreign: createWorkspaceLayout('visible', ['tab'])
    } };
    const graph = desktopSpatialGraph(source, []), store = await owner();
    const client = new DesktopSpatialPersistence({ read: () => store.readForLayout(), commit: input => store.commit(input), onChange: listener => store.subscribe(listener) }, error => { throw error });
    await client.read(); await client.bootstrap(graph);
    const applied: ReturnType<typeof desktopWorkbenchFromSpatial>[] = [];
    const dispose = client.connect(state => applied.push(desktopWorkbenchFromSpatial(state.graph)));
    try {
      const edited = resizeTab(graph, 0.65);
      client.stage(edited); await client.flush();
      expect(applied).toHaveLength(1);
      expect(applied[0]!.tabs.tab!.layout.root).toHaveProperty('ratio', 0.65);
      expect(applied[0]!.tabs.tab!.workspaceId).toBe('resource');
      expect(applied[0]!.tabs.tab!.regions.launcher).toEqual(source.tabs.tab.regions.launcher);
      const saved = (await store.read())!.graph;
      expect(saved.resources['region:launcher']).toEqual({ workspaceId: 'remote-project', executorId: 'review' });
      expect(saved.regions.find(region => region.regionId === 'agent')).toMatchObject({
        tabId: 'tab', agentSessionId: 'canonical-session', runId: session.control.run.runId,
        execution: { hostId: 'host', cwd: config.workspaces[0]!.path }
      });
      for (let restart = 0; restart < 2; restart++) {
        const restored = await processWorker([store.path, JSON.stringify(remoteConfig)]);
        expect(restored.tabs.tab.workspaceId).toBe('resource');
        expect(restored.tabs.tab.regions.launcher).toEqual(source.tabs.tab.regions.launcher);
        expect(restored.tabs.tab.regions.agent.sessionId).toBe('original-session');
        expect(restored.tabs.tab.layout).toEqual(edited.tabLayouts.tab);
        // Only the saved display Groups return. A remote execution resource grants no new placement.
        expect(restored.layouts).toEqual(source.layouts);
      }
    } finally { dispose(); }
  });
  it('retains the recorded Tab binding of earlier Region descriptors without an explicit resource', () => {
    const original = workbench(), graph = desktopSpatialGraph(original, []);
    for (const data of Object.values(graph.resources)) {
      if (data && typeof data === 'object' && !Array.isArray(data)) delete data.workspaceId;
    }
    expect(desktopWorkbenchFromSpatial(graph)).toEqual(originalProjection(original));
  });
  it('gives a Tab that Core opened in a Topic Zone that Topic, and keeps a recorded one', () => {
    const zoneId = 'mote-home', spaceId = 'mote-space', cwd = _hygiene_fixturePath('mote');
    const graph = { spaces: [{ spaceId, kind: 'mote' as const, name: 'Mote', hostId: 'local', directoryPath: cwd, projectId: null, topicId: 'original-mote' }],
      zones: [{ zoneId, workspaceId: '__scratch__', kind: 'home' as const, hostId: 'local', directoryPath: cwd, branch: null }], tabs: [], regions: [],
      bindings: [{ spaceId, zoneId }], layouts: {}, tabLayouts: {}, resources: {} };
    const open = (requestId: string, from: typeof graph) => admitSpatialAgentOpen(from, { agentSessionId: requestId + '-session',
      request: { schemaVersion: 5, requestId, operation: 'agent.open', content: { kind: 'new-agent', executorId: 'original' }, destination: { spaceId, zoneId, newTab: true }, focus: false },
      execution: { hostId: 'local', workspacePath: cwd, workspaceId: '__scratch__' }, regionResource: { workspaceId: '__scratch__', phase: 'launching' } });
    const first = open('first-main', graph), second = open('second-main', first.graph as typeof graph);
    const opened = second.graph, recorded = second.record.address.tabId;
    expect(opened.resources['tab:' + first.record.address.tabId]).not.toHaveProperty('topicId');
    opened.resources['tab:' + recorded] = { ...(opened.resources['tab:' + recorded] as object), topicId: 'recorded-topic' };
    const tabs = desktopWorkbenchFromSpatial(opened).tabs;
    expect(tabs[first.record.address.tabId]).toMatchObject({ topicId: 'original-mote', space: { spaceId, zoneId } });
    expect(tabs[recorded]!.topicId).toBe('recorded-topic');
    expect(desktopBindingsFromSpatial(opened)[zoneId]).toMatchObject({ spaceId, topicId: 'original-mote', contentKind: 'mote' });
  });
  it('retains an edit made during the retry read and an edit made during the bootstrap write', async () => {
    const store = await owner(), graph = desktopSpatialGraph(workbench(), []);
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>(resolve => {release = resolve}), started = new Promise<void>(resolve => {entered = resolve});
    const client = new DesktopSpatialPersistence({read: async () => {entered(); await gate; return store.readForLayout()}, commit: input => store.commit(input), onChange: listener => store.subscribe(listener)}, () => {});
    await expect(client.bootstrap(graph)).rejects.toThrow('has not been read');
    const saving = client.flush();
    await started;
    const edit = resizeTab(graph, 0.62); client.stage(edit);
    release(); await saving;
    expect((await store.read())!.graph).toEqual(edit);
    // A different cold client sees an absent document, and then edits while its write is in flight.
    const other = await owner();
    const writeGate = new Promise<void>(resolve => {release = resolve}), writing = new Promise<void>(resolve => {entered = resolve});
    const second = new DesktopSpatialPersistence({read: () => other.readForLayout(), commit: async input => {entered(); await writeGate; return other.commit(input)}, onChange: listener => other.subscribe(listener)}, () => {});
    await second.read();
    const bootstrap = second.bootstrap(graph); await writing;
    const latest = resizeTab(graph, 0.76); second.stage(latest);
    release(); await bootstrap; await second.flush();
    expect((await other.read())!.graph).toEqual(latest);
  });

});
