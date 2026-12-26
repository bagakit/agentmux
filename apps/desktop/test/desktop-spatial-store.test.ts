import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentMuxSpatialStateStore } from '../../../packages/core/src/spatial-state';
import { createWorkspaceLayout, setWorkbenchRegionSplitRatio } from '@agentmux/layout';
import { createWorkbenchTab, addWorkbenchRegion } from '../src/renderer/src/lib/workbench-tabs';
import { desktopSpatialGraph, SAVE_STALL_AFTER_MS } from '../src/renderer/src/lib/desktop-spatial-state';
import { api } from '../src/renderer/src/lib/api';
import { currentCoreSpatialGraph, useAppStore } from '../src/renderer/src/store';
import { clientIncidentDispatcher } from '../src/renderer/src/lib/client-incident-recorder';
import type { AppConfig, SessionSnapshot, RuntimeSnapshot, AgentTimelineSnapshot } from '../src/shared/contracts';
import { directoryIdentity, workspaceZoneId } from '../src/shared/space-addresses';
import { editTabLabel } from './helpers/spatial-label-edit';
import { agent } from './helpers/workface-control-fixture';
import { deferred } from './helpers/deferred';
import { historySourcesReader } from './helpers/startup-observation-api-fixture';
import { AGENTMUX_RUNTIME_OWNER_PROTOCOL_VERSION } from '../../../packages/core/src/runtime-owner-protocol';
import { originalSourceRegionProjectionId, originalSourceSessionId, originalSourceTabProjectionId, originalSourceWorkspaceId } from '../src/shared/original-source-address';
import { spaceMountKey } from '../src/shared/space-mount';
import { originalSourceInputOwnerKey } from '../src/renderer/src/lib/original-space-navigation';
const project = { id: 'resource', name: 'Project', hostId: 'local', path: _hygiene_fixturePath("project"), kind: 'folder' } as const;
const config: AppConfig = {
  version: 9, hosts: [{ id: project.hostId, kind: 'local', label: 'Local' }], executors: {}, workspaces: [project],
  appearance: { terminalTheme: 'graphite' },
  browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } }
};
const original = useAppStore.getState(), directories: string[] = [], disposers: (() => void)[] = [];
function workbench(name: string) { const tab = createWorkbenchTab('file', { regionId: 'file-region', kind: 'file', workspaceId: 'resource', path: 'research.md' }, name); return { config, sessions: [], tabs: { file: tab }, layouts: { resource: createWorkspaceLayout('group', ['file']) }, spaceZoneBindings: {}, spatialRequests: {} }; }
let pendingSpatialWrite = false;
afterEach(async () => {
  if (vi.isFakeTimers()) vi.useRealTimers();
  try {
    // A name receipt can queue layout writes. Join that writer after the assertions,
    // while the original subscription and filesystem owner are still connected.
    if (pendingSpatialWrite) await useAppStore.getState().refreshSpatialState();
  } finally {
    pendingSpatialWrite = false;
    for (const dispose of disposers.splice(0)) dispose();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    useAppStore.setState(original, true);
    for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true });
  }
});
async function fixture(sessions: SessionSnapshot[] = [], recoveryCandidates: RuntimeSnapshot['recoveryCandidates'] = []) {
  const dir = await mkdtemp(join(tmpdir(), 'amux-spatial-client-'));
  directories.push(dir);
  const store = new AgentMuxSpatialStateStore(join(dir, 'state.json'));
  vi.spyOn(api.spatial, 'read').mockImplementation(() => store.readForLayout());
  vi.spyOn(api.spatial, 'retainLabels').mockImplementation(values => store.retainDisplayLabels(values));
  vi.spyOn(api.spatial, 'renameLabel').mockImplementation(input => store.mutateDisplayLabel(input, {
    actor: { kind: 'device', id: 'original-device', verified: true }, source: 'desktop-ui',
    entryPoint: 'spatial:renameLabel', transport: 'electron-ipc', location: { windowId: 'original-window' }
  }));
  vi.spyOn(api.spatial, 'commit').mockImplementation(input => store.commit(input));
  vi.spyOn(api.spatial, 'onChange').mockImplementation(listener => store.subscribe(state => {
    if (state.nameCommit) pendingSpatialWrite = true;
    listener(state);
  }));
  vi.spyOn(api.config, 'get').mockResolvedValue(config);
  const snapshot = await api.sessions.snapshot();
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ ...snapshot, sessions, recoveryCandidates });
  return store;
}
function splitWorkbench() {
  const work = workbench('Original');
  const file = addWorkbenchRegion(work.tabs.file, 'file-region', 'right',
    { regionId: 'notes-region', kind: 'file', workspaceId: 'resource', path: 'notes.md' });
  const spaceId = directoryIdentity(project.hostId, project.path);
  file.space = { spaceId, zoneId: workspaceZoneId(spaceId, 'resource') };
  return { ...work, tabs: { file }, projectGroups: [] };
}
function mirror(id: string, runtimeId = 'original-runtime') {
  const source = { reference: { runtimeId, spaceId: 'original-space' }, zoneId: 'source-zone', workspaceId: 'source-workspace', tabId: 'tab-' + id };
  const region = 'region-' + id;
  const tab = createWorkbenchTab(originalSourceTabProjectionId(source, source.tabId), {
    kind: 'agent', phase: 'attached', workspaceId: originalSourceWorkspaceId(source),
    regionId: originalSourceRegionProjectionId(source, region), sessionId: originalSourceSessionId(source, source.tabId, region, id),
    source: { ...source, regionId: region, agentSessionId: id, runId: 'run-' + id }
  });
  return { ...tab, source };
}
it('starts an exact dormant Mesh read after hydration without waiting on the device and cancels on disposal', async () => {
  const store = await fixture(), graph = desktopSpatialGraph(workbench('Original'), []);
  await store.commit({ expectedRevision: 0, graph });
  const tab = mirror('mesh', 'original-peer');
  const reference = tab.source.reference, key = spaceMountKey(reference);
  const target = { hostId: 'mesh-space:isolated-test-route', reference, zoneId: 'source-zone', workspaceId: 'source-workspace' };
  const calls = vi.spyOn(api.spaceMounts, 'call').mockImplementation((_method, _input, signal) =>
    new Promise<never>((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason))));
  useAppStore.setState({ ...workbench('Original'), restoredWorkbench: { tabs: { [tab.id]: tab }, layouts: {} },
    mountedSpaceInputs: { [key]: { target, drafts: {} } }, mountedSpaceObservations: {}, mountedSpaceSessions: {} });
  const release = await useAppStore.getState().initialize();
  try {
    expect(calls).toHaveBeenCalledOnce();
    expect(calls).toHaveBeenCalledWith('snapshot', { hostId: target.hostId, reference }, expect.anything());
    expect(useAppStore.getState().tabs[tab.id]).toBeDefined();
  } finally { release(); }
  expect(calls.mock.calls[0]![2]?.aborted).toBe(true);
});

it('cold restore drops only detached private mirrors with exact local retirement and rechecks newer input before saving', async () => {
  const store = await fixture(), graph = desktopSpatialGraph(workbench('Original'), []);
  await store.commit({ expectedRevision: 0, graph });
  const remove = mirror('retired'), moved = mirror('placed'), remote = mirror('remote', 'other-runtime');
  const split = mirror('split'), draft = mirror('draft'), pending = mirror('reopening'), changed = mirror('changed');
  const mounted = mirror('mounted'), stopped = mirror('stopped'), legacy = mirror('legacy');
  const retained = [moved, remote, draft, pending, changed, mounted, mirror('reopened'), mirror('queued'), mirror('active'), mirror('unknown'), mirror('other-host'), mirror('foreign-run'),
    addWorkbenchRegion(split, split.titleRegionId, 'right', { regionId: 'private-file', kind: 'file', workspaceId: split.workspaceId, path: 'notes.md' })];
  const tabs = Object.fromEntries([remove, stopped, legacy, ...retained].map(tab => [tab.id, tab]));
  const layouts = { [moved.workspaceId]: createWorkspaceLayout('private', [moved.id]) };
  const mount = (tab: typeof remove) => ({ target: { reference: tab.source.reference, hostId: 'local', zoneId: 'selected-elsewhere', workspaceId: 'other' }, drafts: {} });
  const mountedSpaceInputs = { [spaceMountKey(remove.source.reference)]: mount(remove), [spaceMountKey(remote.source.reference)]: mount(remote) };
  const owner = { availability: 'connected' as const, runtimeId: remove.source.reference.runtimeId, ownerInstanceId: 'original-instance',
    protocolVersion: AGENTMUX_RUNTIME_OWNER_PROTOCOL_VERSION, processId: 1, ctxmux: null } as const;
  vi.spyOn(api.spatial, 'owner').mockResolvedValue({ owner });
  const gate = deferred<void>();
  const inspection = vi.spyOn(api.sessions, 'inspectStop').mockImplementation(async ({ agentSessionId, run }) => ({
    agentSessionId, expectedRun: run, phase: ['stopped', 'legacy'].includes(agentSessionId) ? 'retired' : 'unconfirmed',
    retiredAt: 42, observedAt: 55, canRetry: false
  }));
  let reopen = false;
  const read = vi.spyOn(api.sessions, 'historySource').mockImplementation(async reference => {
    await gate.promise;
    const id = reference.agentSessionId;
    const active = id === 'active' || id === 'reopened' && reopen;
    if (id === 'reopened') reopen = true;
    if (id === 'unknown') throw Error('Temporary metadata outage');
    return { reference, issue: null, source: { agentSessionId: id, hostId: id === 'other-host' ? 'other' : 'local',
      state: active ? 'active' : 'retired', retiredAt: 42, ...(id === 'reopening' ? { pendingReopen: {} } : {}),
      history: { providerId: 'codex', executorId: 'codex', workspacePath: project.path, createdAt: 1,
        ...(id !== 'legacy' && { creation: { createOperationId: 'create-' + id, initialPrompt: 'confirmed',
          createdRun: { runId: id === 'stopped' || id === 'foreign-run' ? 'prior-' + id : 'run-' + id } } }) } } };
  });
  const agentComposerDrafts = { retired: 'retained ordinary draft', [originalSourceInputOwnerKey(owner.runtimeId, 'draft')]: 'source draft' };
  useAppStore.setState({ ...workbench('Original'), restoredWorkbench: { tabs, layouts }, mountedSpaceInputs, agentComposerDrafts });
  disposers.push(await useAppStore.getState().initialize());
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
  expect(useAppStore.getState().tabs[remove.id]).toBeDefined();
  expect(useAppStore.getState().tabs[split.id]?.regions['private-file']?.kind).toBe('file');
  const queue = originalSourceInputOwnerKey(owner.runtimeId, 'queued');
  const key = spaceMountKey(mounted.source.reference);
  useAppStore.setState({ agentComposerDrafts: { ...agentComposerDrafts, [changed.titleRegionId]: 'new draft' },
    agentSteerQueues: { [queue]: [{ operationId: 'original', text: 'new input', status: 'queued' }] },
    mountedSpaceObservations: { [key]: { reading: false, snapshot: {
      reference: mounted.source.reference, source: owner, revision: 7,
      scope: { space: { ...graph.spaces[0]!, spaceId: mounted.source.reference.spaceId }, bindings: [], zones: [],
        tabs: [{ ...graph.tabs[0]!, tabId: mounted.source.tabId }], regions: [] }
    } } }
  });
  gate.resolve();
  await vi.waitFor(() => expect(useAppStore.getState().tabs[remove.id]).toBeUndefined());
  const live = useAppStore.getState(), saved = useAppStore.persist.getOptions().partialize!(live);
  expect(saved.restoredWorkbench!.tabs).not.toHaveProperty([remove.id]);
  expect(saved.restoredWorkbench!.tabs).not.toHaveProperty([stopped.id]);
  expect(saved.restoredWorkbench!.tabs).not.toHaveProperty([legacy.id]);
  for (const tab of retained) expect(saved.restoredWorkbench!.tabs[tab.id], tab.id).toBeDefined();
  expect(saved.agentComposerDrafts).toEqual({ ...agentComposerDrafts, [changed.titleRegionId]: 'new draft' });
  expect(saved.agentSteerQueues?.[queue]?.[0]?.text).toBe('new input');
  expect(live.mountedSpaceInputs).toEqual(mountedSpaceInputs);
  expect((await store.read())!.graph.tabs).toEqual(graph.tabs);
  expect(read.mock.calls.map(([item]) => item.agentSessionId).sort()).toEqual(['active', 'changed', 'foreign-run', 'legacy', 'legacy', 'mounted', 'other-host', 'queued', 'reopened', 'reopened', 'reopening', 'retired', 'retired', 'stopped', 'stopped', 'unknown']);
  expect(inspection.mock.calls).toEqual(['stopped', 'legacy', 'foreign-run'].map(agentSessionId => [
    { kind: 'agent', hostId: 'local', agentSessionId, run: { runId: 'run-' + agentSessionId } }
  ]));
});
function aliasSession() {
  const session = agent('original-pane-alias');
  return { ...session, hostId: project.hostId, workspacePath: project.path,
    control: { ...session.control, hostId: project.hostId, agentSessionId: 'original-core-session' } };
}
async function seedAlias(store: AgentMuxSpatialStateStore, session = aliasSession(), aliases = [session.id]) {
  const tabs = Object.fromEntries(aliases.map((alias, index) => {
    const tab = createWorkbenchTab('agent-tab-' + index, { regionId: 'agent-region-' + index, kind: 'agent', phase: 'attached', workspaceId: 'resource', sessionId: alias });
    return [tab.id, tab];
  }));
  const work = { ...workbench('unused'), sessions: aliases.map(id => ({ ...session, id })), tabs, layouts: { resource: createWorkspaceLayout('agent-group', Object.keys(tabs)) } };
  await store.commit({ expectedRevision: 0, graph: desktopSpatialGraph(work, []) });
  useAppStore.setState({ ...work, sessions: [], restoredWorkbench: { tabs: work.tabs, layouts: work.layouts }, agentComposerDrafts: { [session.id]: 'Original unsent alias draft' } });
  disposers.push(await useAppStore.getState().initialize());
  return work;
}
describe('actual Desktop Store spatial cutover', () => {
  it('applies real Core save ACKs without replacing the original alias Region, Session, focus or draft', async () => {
    const session = aliasSession();
    const store = await fixture([session]);
    const tab = addWorkbenchRegion(createWorkbenchTab('agent-tab', { regionId: 'agent-region', kind: 'agent', phase: 'attached', workspaceId: 'resource', sessionId: session.id }), 'agent-region', 'right', { regionId: 'file-region', kind: 'file', workspaceId: 'resource', path: 'research.md' });
    const work = { ...workbench('unused'), sessions: [session], tabs: { [tab.id]: tab }, layouts: { resource: createWorkspaceLayout('agent-group', [tab.id]) } };
    await store.commit({ expectedRevision: 0, graph: desktopSpatialGraph(work, []) });
    useAppStore.setState({ ...work, restoredWorkbench: { tabs: work.tabs, layouts: work.layouts } });
    disposers.push(await useAppStore.getState().initialize());
    const before = useAppStore.getState(), region = before.tabs[tab.id]!.regions['agent-region'], sessions = before.sessions;
    const focus = { execution: { sessionId: session.id, history: [{ sessionId: session.id, focusedAt: 1 }] }, pmo: { sessionId: null } };
    const drafts = { [session.id]: 'Original unsent alias draft' };
    useAppStore.setState({ agentComposerDrafts: drafts, agentFocus: focus });
    const controls = ['launchAgent', 'recover', 'resume', 'stop'].map(name => vi.spyOn(api.sessions, name as 'stop'));
    // The source-mutation harness can arm the reader defect only after cold restore,
    // so its failure must pass through this real Store ACK application.
    vi.stubGlobal('__ALIAS_SPATIAL_ACK_MUTANT_ARMED__', true);
    useAppStore.getState().updateRegionSplitRatio('resource', tab.id, '', 0.63);
    await vi.waitFor(async () => expect((await store.read())!.graph.tabLayouts[tab.id]!.root).toHaveProperty('ratio', 0.63));
    await useAppStore.getState().retryWorkbenchSave();
    const after = useAppStore.getState(), durable = (await store.read())!.graph;
    expect(after.tabs[tab.id]!.regions['agent-region']).toBe(region);
    expect(region).toHaveProperty('sessionId', session.id);
    expect(after.sessions).toBe(sessions);
    expect(after.agentFocus).toBe(focus); expect(after.agentComposerDrafts).toBe(drafts);
    expect(durable.regions.find(value => value.regionId === 'agent-region')).toMatchObject({ agentSessionId: session.control.agentSessionId, runId: session.control.run.runId });
    expect(durable.resources['region:agent-region']).toMatchObject({ agentPresentation: { sessionId: session.id, hostId: session.control.hostId, agentSessionId: session.control.agentSessionId } });
    expect(after.tabs[tab.id]!.layout.root).toHaveProperty('ratio', 0.63);
    expect(after.tabs[tab.id]!.layout.activeRegionId).toBe(work.tabs[tab.id]!.layout.activeRegionId);
    for (const control of controls) expect(control).not.toHaveBeenCalled();
  });
  it('admits a real canonical startup observation into its unique original alias without changing Core control', async () => {
    const source = aliasSession(), canonical = { ...source, id: source.control.agentSessionId };
    const store = await fixture([canonical]); await seedAlias(store);
    await vi.waitFor(() => expect(useAppStore.getState().sessions.find(session => session.id === source.id)?.control).toEqual(source.control));
    expect(useAppStore.getState().sessions.some(session => session.id === canonical.id)).toBe(false);
    expect(useAppStore.getState().tabs['agent-tab-0']!.regions['agent-region-0']).toHaveProperty('sessionId', source.id);
    expect(useAppStore.getState().agentComposerDrafts[source.id]).toBe('Original unsent alias draft');
    await vi.waitFor(() => expect(useAppStore.getState().error).toBeNull());
  });
  it.each(['canonical', 'Host'] as const)('rejects a saved alias observation with another %s control and retains its original surface', async mismatch => {
    const source = aliasSession(), wrong = mismatch === 'canonical'
      ? { ...source, control: { ...source.control, agentSessionId: 'another-core-session' } }
      : { ...source, hostId: 'other-host', control: { ...source.control, hostId: 'other-host' } };
    const store = await fixture([wrong]); await seedAlias(store);
    await vi.waitFor(() => expect(vi.mocked(api.sessions.snapshot).mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(useAppStore.getState().sessions.some(session => session.id === source.id)).toBe(false);
    expect(useAppStore.getState().tabs['agent-tab-0']!.regions['agent-region-0']).toHaveProperty('sessionId', source.id);
    expect(useAppStore.getState().error).toContain('saved Session reference');
  });
  it('retains the original alias when ordinary startup receives the real canonical reattachment shape', async () => {
    const source = aliasSession(), canonical = { ...source, id: source.control.agentSessionId };
    const store = await fixture([canonical]);
    const recover = vi.spyOn(api.sessions, 'recover').mockResolvedValue({ kind: 'reattachable', session: canonical });
    await seedAlias(store);
    await vi.waitFor(() => expect(recover).toHaveBeenCalled());
    await vi.waitFor(() => expect(useAppStore.getState().sessions.find(session => session.id === source.id)?.control).toEqual(source.control));
    expect(recover.mock.calls[0]![0]).toEqual(source.control);
    expect(useAppStore.getState().sessions.some(session => session.id === canonical.id)).toBe(false);
    expect(useAppStore.getState().tabs['agent-tab-0']!.regions['agent-region-0']).toHaveProperty('sessionId', source.id);
    expect(useAppStore.getState().agentComposerDrafts[source.id]).toBe('Original unsent alias draft');
  });
  it('keeps multiple distinct saved aliases unknown instead of selecting the first canonical occurrence', async () => {
    const source = aliasSession(), canonical = { ...source, id: source.control.agentSessionId };
    const store = await fixture([canonical]); await seedAlias(store, source, [source.id, 'second-original-alias']);
    await vi.waitFor(() => expect(useAppStore.getState().sessions.some(session => session.id === canonical.id)).toBe(true));
    expect(useAppStore.getState().sessions.some(session => session.id === source.id || session.id === 'second-original-alias')).toBe(false);
    expect(useAppStore.getState().tabs['agent-tab-0']!.regions['agent-region-0']).toHaveProperty('sessionId', source.id);
    expect(useAppStore.getState().tabs['agent-tab-1']!.regions['agent-region-1']).toHaveProperty('sessionId', 'second-original-alias');
  });
  it.each(['canonical', 'alias'] as const)('keeps original history and both healthy Hosts when a %s startup cut has one ambiguous Timeline slot', async key => {
    const source = aliasSession(), canonical = { ...source, id: source.control.agentSessionId };
    const other = { ...canonical, hostId: 'other-host', control: { ...canonical.control, hostId: 'other-host', run: { runId: 'other-host-run' } } };
    const retained: AgentTimelineSnapshot = { agentSessionId: source.control.agentSessionId, revision: 1, items: [{
      id: 'original-history', agentSessionId: source.control.agentSessionId, kind: 'lifecycle', status: 'complete', source: 'user',
      title: 'Original Host history', createdAt: 1, updatedAt: 1
    }] };
    const incoming: AgentTimelineSnapshot = { agentSessionId: source.control.agentSessionId, revision: 2, items: [{
      ...retained.items[0]!, id: 'other-host-history', title: 'History from another Host'
    }] };
    const primary = key === 'canonical' ? canonical : source;
    const store = await fixture([primary, other]), snapshot = await api.sessions.snapshot();
    vi.spyOn(api.config, 'get').mockResolvedValue({ ...config, hosts: [...config.hosts, { id: 'other-host', kind: 'ssh', label: 'Other Host', hostname: 'private.example' }] });
    // A stale transport may include history keyed by presentation alone. Membership cannot admit it.
    const legacyCut = { ...snapshot, timelines: { [primary.id]: incoming } };
    vi.mocked(api.sessions.snapshot).mockResolvedValue(legacyCut);
    const history = vi.spyOn(api.sessions, 'timeline').mockRejectedValueOnce(new Error('Original Host history unavailable'));
    const batch = vi.spyOn(api.sessions, 'timelineObservations');
    useAppStore.setState({ timelines: { [source.id]: retained } });
    const replaced: unknown[] = [], off = useAppStore.subscribe(state => {
      if (state.timelines[source.id] !== retained) replaced.push(state.timelines[source.id]);
    });
    disposers.push(off); await seedAlias(store);
    await vi.waitFor(() => expect(useAppStore.getState().sessions.find(session => session.id === source.id)?.control).toEqual(source.control));
    expect(useAppStore.getState().sessions.find(session => session.id === other.id)).toMatchObject({ control: other.control, processState: 'running' });
    expect(useAppStore.getState().timelines[source.id]).toBe(retained); expect(replaced).toEqual([]);
    expect(useAppStore.getState().timelines[canonical.id]).toBeUndefined();
    expect(history).not.toHaveBeenCalled();
    expect(batch).not.toHaveBeenCalled();
    const originalSession = () => useAppStore.getState().sessions.find(session => session.id === source.id);
    expect(originalSession()).toMatchObject({ control: source.control, processState: 'running' });
    expect(originalSession()).not.toHaveProperty('timelineObservation');
    disposers.push(useAppStore.getState().observeTimeline(source.id, source.control));
    await useAppStore.getState().resyncTimeline(source.id, { observationOnly: true });
    expect(history.mock.calls).toEqual([[source.control]]);
    expect(originalSession()).toMatchObject({ control: source.control, processState: 'running',
      timelineObservation: { code: 'TIMELINE_OBSERVATION_FAILED', run: source.control.run } });
    expect(useAppStore.getState().timelines[source.id]).toBe(retained);
    expect(replaced).toEqual([]);
    off();
    const refreshed = { ...retained, revision: 3, items: [...retained.items, { ...retained.items[0]!, id: 'later-original-history' }] };
    history.mockResolvedValueOnce(refreshed);
    await useAppStore.getState().resyncTimeline(source.id, { observationOnly: true });
    expect(history.mock.calls).toEqual([[source.control], [source.control]]);
    expect(useAppStore.getState().timelines[source.id]).toEqual(refreshed);
    expect(useAppStore.getState().timelines[other.id]).toBeUndefined();
    expect(originalSession()).not.toHaveProperty('timelineObservation');
    expect(originalSession()).toMatchObject({ control: source.control, processState: 'running' });
    expect(useAppStore.getState().sessions.find(session => session.id === other.id)).toMatchObject({ control: other.control, processState: 'running' });
    expect(useAppStore.getState().tabs['agent-tab-0']!.regions['agent-region-0']).toHaveProperty('sessionId', source.id);
  });
  it('projects a canonical recovery candidate into the original alias while keeping its semantic Core recovery target', async () => {
    const source = aliasSession(), candidate = { ...source, agentSessionId: source.control.agentSessionId, run: source.control.run };
    const store = await fixture([], [candidate]);
    const recover = vi.spyOn(api.sessions, 'recover').mockResolvedValue({ kind: 'unavailable', reason: 'native-handle-unavailable', agentSessionId: candidate.agentSessionId, previousRun: candidate.run, evidence: { kind: 'run-ended', state: 'exited', observedAt: 1 } });
    await seedAlias(store);
    await vi.waitFor(() => expect(recover).toHaveBeenCalled());
    expect(recover.mock.calls[0]![0]).toEqual(source.control);
    expect(useAppStore.getState().sessions.find(session => session.id === source.id)?.control).toEqual(source.control);
    expect(useAppStore.getState().tabs['agent-tab-0']!.regions['agent-region-0']).toHaveProperty('sessionId', source.id);
  });
  it('follows a pending alias through successor metadata, process observation and the original manual receipt', async () => {
    const source = aliasSession(), { agentSessionId, hostId } = source.control
    const candidate = { ...source, agentSessionId, run: source.control.run, nativeSessionId: 'original-native' }
    const store = await fixture([], [candidate])
    const reply = deferred<Awaited<ReturnType<typeof api.sessions.recover>>>()
    const recover = vi.spyOn(api.sessions, 'recover').mockResolvedValueOnce({ kind: 'pending', reason: 'runtime-unverified',
      agentSessionId, previousRun: candidate.run, evidence: { kind: 'run-unknown', observedAt: 1, message: 'Unknown' } })
      .mockReturnValueOnce(reply.promise)
    await seedAlias(store)
    await vi.waitFor(() => expect(recover).toHaveBeenCalledOnce())
    const before = useAppStore.getState()
    expect(before.recoveryCandidates).toEqual([candidate])
    pendingSpatialWrite = true
    const manual = before.recoverSession(agentSessionId, undefined, { candidate })
    expect(recover).toHaveBeenLastCalledWith(source.control, source.workspacePath, expect.any(String), { trigger: 'manual' })
    const run = { runId: 'accepted-next' }
    const restored = { ...source, id: agentSessionId, agentSessionUpdatedAt: 2, control: { ...source.control, run },
      nativeSessionId: candidate.nativeSessionId }
    before.applyEvent({ type: 'core', hostId, event: { type: 'agent-session', session: {
      kind: 'agent', hostId, agentSessionId, providerId: source.providerId, executorId: source.executorId,
      workspacePath: source.workspacePath, createdAt: 1, updatedAt: 2, retiredRuns: [candidate.run], run,
      nativeHandle: { kind: 'provider', providerId: source.providerId, sessionId: candidate.nativeSessionId }
    } } })
    expect(useAppStore.getState().sessions).toMatchObject([{ id: source.id, control: restored.control, runUnobserved: true }])
    expect(useAppStore.getState().recoveryCandidates).toMatchObject([{ hostId, agentSessionId, run }])
    before.applyEvent({ type: 'core', hostId, event: { type: 'process-state', agentSessionId, run,
      state: 'running', pid: 42, evidence: { source: 'run-process', run, observedAt: 3 } } })
    expect(useAppStore.getState().recoveryCandidates).toEqual([])
    reply.resolve({ kind: 'resumed', session: restored })
    await expect(manual).resolves.toMatchObject({ id: source.id, control: restored.control, nativeSessionId: candidate.nativeSessionId })
    expect(recover).toHaveBeenCalledTimes(2)
    expect(useAppStore.getState().tabs).toEqual(before.tabs)
    expect(useAppStore.getState().agentComposerDrafts[source.id]).toBe('Original unsent alias draft')
    const refresh = vi.spyOn(api.sessions, 'refresh').mockResolvedValue(restored)
    await expect(before.refreshSession(source.id)).resolves.toMatchObject({ id: source.id, control: restored.control })
    expect(refresh).toHaveBeenCalledExactlyOnceWith(restored.control)
    expect(useAppStore.getState().sessions.map(session => session.id)).toEqual([source.id])
  })
  it('maps exact canonical retirement metadata to its alias notice without removing the original surface', async () => {
    const source = aliasSession(), store = await fixture();
    vi.spyOn(api.sessions, 'historySources').mockImplementation(historySourcesReader([
      { agentSessionId: source.control.agentSessionId, hostId: source.control.hostId, state: 'retired' }
    ]));
    await seedAlias(store);
    await vi.waitFor(() => expect(useAppStore.getState().error).toBeNull());
    expect(api.sessions.historySources).toHaveBeenCalledWith({ observation: true, hostId: source.control.hostId });
    expect(useAppStore.getState().tabs['agent-tab-0']!.regions['agent-region-0']).toHaveProperty('sessionId', source.id);
  });
  it('keeps the exact canonical saved Session when another Host supplies the same SID in the cold snapshot', async () => {
    const alias = aliasSession(), source = { ...alias, id: alias.control.agentSessionId };
    const other = { ...source, hostId: 'other-host', control: { ...source.control, hostId: 'other-host', run: { runId: 'other-host-run' } } };
    const store = await fixture([source, other]);
    const recover = vi.spyOn(api.sessions, 'recover').mockResolvedValue({ kind: 'reattachable', session: source });
    await seedAlias(store, source);
    await vi.waitFor(() => expect(useAppStore.getState().sessions.find(session => session.id === source.id)?.control).toEqual(source.control));
    expect(useAppStore.getState().sessions.some(session => session.hostId === other.hostId)).toBe(false);
    expect(useAppStore.getState().tabs['agent-tab-0']!.regions['agent-region-0']).toHaveProperty('sessionId', source.id);
    await vi.waitFor(() => expect(recover).toHaveBeenCalled());
    for (const [control] of recover.mock.calls) expect(control).toEqual(source.control);
  });
  it('keeps the exact canonical saved recovery candidate when another Host supplies the same SID', async () => {
    const alias = aliasSession(), source = { ...alias, id: alias.control.agentSessionId };
    const candidate = { ...source, agentSessionId: source.control.agentSessionId, run: source.control.run };
    const other = { ...candidate, hostId: 'other-host', run: { runId: 'other-host-run' } };
    const store = await fixture([], [candidate, other]);
    const recover = vi.spyOn(api.sessions, 'recover').mockResolvedValue({ kind: 'unavailable', reason: 'native-handle-unavailable', agentSessionId: candidate.agentSessionId, previousRun: candidate.run, evidence: { kind: 'run-ended', state: 'exited', observedAt: 1 } });
    await seedAlias(store, source);
    await vi.waitFor(() => expect(recover).toHaveBeenCalled());
    for (const [control] of recover.mock.calls) expect(control).toEqual(source.control);
    expect(useAppStore.getState().sessions.find(session => session.id === source.id)?.control).toEqual(source.control);
    expect(useAppStore.getState().tabs['agent-tab-0']!.regions['agent-region-0']).toHaveProperty('sessionId', source.id);
  });
  it('restores Core facts instead of stale UI layout, omits the old UI owner and retains live file content across CLI edits', async () => {
    const store = await fixture(), graph = desktopSpatialGraph(workbench('Canonical'), []);
    await store.commit({ expectedRevision: 0, graph });
    useAppStore.setState({ ...workbench('Stale UI'), restoredWorkbench: { tabs: workbench('Stale UI').tabs, layouts: workbench('Stale UI').layouts } });
    disposers.push(await useAppStore.getState().initialize());
    expect(useAppStore.getState().tabs.file?.name).toBe('Canonical');
    const partialize = useAppStore.persist.getOptions().partialize!;
    const persisted = partialize(useAppStore.getState());
    expect(persisted).not.toHaveProperty('restoredWorkbench');
    expect(persisted).not.toHaveProperty('spaceZoneBindings');
    const surface = useAppStore.getState().tabs.file!.regions['file-region'];
    const draft = { path: 'research.md', revision: 'original', content: 'unsaved thought' };
    useAppStore.setState(state => ({ documents: { ...state.documents, ['resource\0research.md']: draft },
      dirtyDocuments: { ...state.dirtyDocuments, ['resource\0research.md']: true } }));
    const changed = await editTabLabel(store, 'file', 'CLI title');
    expect(changed).toMatchObject({ applied: true, diskDurability: 'confirmed',
      record: { status: 'applied', target: { kind: 'tab', id: 'file' }, before: 'Canonical', actual: 'CLI title' } });
    await vi.waitFor(() => expect(useAppStore.getState().tabs.file?.name).toBe('CLI title'));
    expect(useAppStore.getState().tabs.file!.regions['file-region']).toBe(surface);
    expect(useAppStore.getState().documents['resource\0research.md']).toBe(draft);
    expect(useAppStore.getState().dirtyDocuments['resource\0research.md']).toBe(true);
  });
  it('imports the original workbench only when Core has no document and writes later structural changes through the same owner', async () => {
    const store = await fixture(), work = workbench('Original');
    useAppStore.setState({ ...work, restoredWorkbench: { tabs: work.tabs, layouts: work.layouts } });
    disposers.push(await useAppStore.getState().initialize());
    expect((await store.read())!.graph.tabs[0]!.name).toBe('Original');
    await expect(useAppStore.getState().renameTab('file', 'Saved edit')).resolves.toBe(true);
    expect(api.spatial.renameLabel).toHaveBeenCalledOnce();
    const [edit] = vi.mocked(api.spatial.renameLabel).mock.calls[0]!;
    expect(edit).toMatchObject({ target: { kind: 'tab', id: 'file' }, value: 'Saved edit', source: 'manual', expectedNameRevision: 1 });
    expect(await store.readDisplayLabel(edit.target, edit.operationId)).toMatchObject({
      label: { nameRevision: 2, value: 'Saved edit' }, record: { status: 'applied', before: 'Original', actual: 'Saved edit' }
    });
    expect((await store.read())!.graph.tabs[0]!.name).toBe('Saved edit');
    expect((await store.read())!.graph.tabLayouts.file!.root).toEqual(work.tabs.file.layout.root);
  });
  it.each(['missing', 'late'] as const)('keeps the saved shell and accepts later edits when the first Core read is %s', async outcome => {
    const store = await fixture(), work = splitWorkbench(), graph = desktopSpatialGraph(work, []);
    graph.tabLayouts.file = setWorkbenchRegionSplitRatio(graph.tabLayouts.file!, '', 0.8);
    await store.commit({ expectedRevision: 0, graph });
    const first = deferred<Awaited<ReturnType<typeof api.spatial.read>>>();
    const read = vi.mocked(api.spatial.read).mockReturnValueOnce(first.promise);
    useAppStore.setState({ ...work, restoredWorkbench: { tabs: work.tabs, layouts: work.layouts } });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const startup = useAppStore.getState().initialize();
    try {
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
      await vi.advanceTimersByTimeAsync(SAVE_STALL_AFTER_MS);
      expect(api.config.get).toHaveBeenCalled();
    } catch (error) {
      first.resolve(null);
      disposers.push(await startup);
      throw error;
    }
    disposers.push(await startup);
    expect(useAppStore.getState().loading).toBe(false);
    expect(useAppStore.getState().workbenchSaveWarning).toContain('has not been read');
    const live = useAppStore.getState().tabs.file!.regions['file-region'];
    expect(live).toMatchObject({ path: 'research.md' });
    useAppStore.getState().openLauncher({ workspaceId: 'resource', tabGroupId: 'group', reveal: false });
    const launcher = Object.keys(useAppStore.getState().tabs).find(id => id !== 'file')!;
    expect(api.spatial.commit).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(1);
    if (outcome === 'missing') {
      await vi.advanceTimersByTimeAsync(SAVE_STALL_AFTER_MS);
      expect(read).toHaveBeenCalledTimes(2);
      await vi.waitFor(() => expect(useAppStore.getState().workbenchSaveWarning).toBeNull(), { timeout: 4_000 });
    } else await useAppStore.getState().retryWorkbenchSave();
    expect(read).toHaveBeenCalledTimes(2);
    if (outcome === 'late') { first.resolve(null); await first.promise; }
    expect(useAppStore.getState().tabs.file!.regions['file-region']).toBe(live);
    expect(useAppStore.getState().tabs.file!.layout.root).toHaveProperty('ratio', 0.8);
    expect(useAppStore.getState().workbenchSaveWarning).toBeNull();
    const writes = vi.mocked(api.spatial.commit).mock.calls.map(([input]) => input);
    expect(writes[0]!.expectedRevision).toBe(1);
    for (const write of writes) {
      expect(write.expectedRevision).toBeGreaterThan(0);
      expect(write.graph.tabLayouts.file!.root).toHaveProperty('ratio', 0.8);
    }
    expect((await store.read())!.graph.layouts.resource!.groups[0]!.tabOrder).toEqual(['file', launcher]);
  });
  it('shows the original Tab before the merged save answers and keeps both newer edits', async () => {
    const store = await fixture(), graph = desktopSpatialGraph(workbench('Original'), []);
    await store.commit({ expectedRevision: 0, graph });
    vi.mocked(api.spatial.read).mockRejectedValueOnce(new Error('Original owner offline'));
    useAppStore.setState({ config, sessions: [], tabs: {}, layouts: { resource: createWorkspaceLayout('group') },
      restoredWorkbench: { tabs: {}, layouts: { resource: createWorkspaceLayout('group') } } });
    disposers.push(await useAppStore.getState().initialize());
    const open = () => useAppStore.getState().openLauncher({ workspaceId: 'resource', tabGroupId: 'group', reveal: false });
    open();
    const entered = deferred<void>(), release = deferred<void>();
    vi.mocked(api.spatial.commit).mockImplementationOnce(async input => {
      entered.resolve();
      await release.promise;
      return store.commit(input);
    });
    const retry = useAppStore.getState().retryWorkbenchSave();
    await entered.promise;
    const visible = useAppStore.getState().layouts.resource!.groups[0]!.tabOrder;
    const confirmed = currentCoreSpatialGraph();
    open();
    const edited = useAppStore.getState().layouts.resource!.groups[0]!.tabOrder;
    release.resolve();
    await retry;
    const saved = (await store.read())!.graph;
    expect(confirmed!.layouts.resource!.groups[0]!.tabOrder).toEqual(['file']);
    expect(visible).toContain('file');
    expect(visible).toHaveLength(2);
    expect(saved.layouts.resource!.groups[0]!.tabOrder).toEqual(edited);
    expect(saved.layouts.resource!.groups[0]!.tabOrder).toContain('file');
    expect(saved.layouts.resource!.groups[0]!.tabOrder).toHaveLength(3);
    expect(useAppStore.getState().tabs.file!.regions['file-region']).toMatchObject({ path: 'research.md' });
  });
  it.each([1, 256])('projects the latest Core split once despite %i stale notices while loading configuration', async count => {
    const store = await fixture(), work = splitWorkbench(), graph = desktopSpatialGraph(work, []);
    const first = await store.commit({ expectedRevision: 0, graph });
    let notify: Parameters<typeof api.spatial.onChange>[0] | undefined;
    vi.mocked(api.spatial.onChange).mockImplementation(listener => {
      notify = listener;
      return store.subscribe(listener);
    });
    // The independent name handoff must not have to publish one more revision to fill a subscription gap.
    vi.mocked(api.spatial.retainLabels).mockRejectedValueOnce(new Error('Name metadata unavailable'));
    vi.mocked(api.config.get).mockImplementationOnce(async () => {
      for (const [index, ratio] of [0.62, 0.71].entries()) {
        graph.tabLayouts.file = setWorkbenchRegionSplitRatio(graph.tabLayouts.file!, '', ratio);
        await store.commit({ expectedRevision: index + 1, graph });
      }
      for (let i = 0; i < count; i++) notify?.(first);
      return config;
    });
    useAppStore.setState({ ...work, restoredWorkbench: { tabs: work.tabs, layouts: work.layouts } });
    const changes: number[] = [];
    disposers.push(useAppStore.subscribe((state, previous) => {
      const root = state.tabs.file?.layout.root;
      if (root?.type === 'split' && root !== previous.tabs.file?.layout.root && root.ratio !== 0.5) changes.push(root.ratio);
    }));
    disposers.push(await useAppStore.getState().initialize());
    expect(useAppStore.getState().tabs.file!.layout.root).toHaveProperty('ratio', 0.71);
    expect(changes).toEqual([0.71]);
    expect(api.spatial.read).toHaveBeenCalledTimes(1);
    expect(api.spatial.onChange).toHaveBeenCalledTimes(1);
    expect(api.spatial.commit).not.toHaveBeenCalled();
    expect((await store.read())!.graph.tabLayouts.file).toEqual(useAppStore.getState().tabs.file!.layout);
  });
  it('retries a failed cold read through the actual Store, preserves edits and consumes remote facts without replacing live content', async () => {
    const store = await fixture(), graph = desktopSpatialGraph(workbench('Core title'), []);
    await store.commit({expectedRevision: 0, graph});
    const read = vi.spyOn(api.spatial, 'read').mockRejectedValue(new Error('Storage offline'));
    const work = workbench('Stale UI');
    useAppStore.setState({...work, restoredWorkbench: {tabs: work.tabs, layouts: work.layouts}});
    disposers.push(await useAppStore.getState().initialize());
    expect(useAppStore.getState().workbenchSaveWarning).toContain('has not been read');
    const live = useAppStore.getState().tabs.file!.regions['file-region'];
    const draft = { path: 'research.md', revision: 'original', content: 'thought retained during read failure' };
    useAppStore.setState({ documents: { 'resource\0research.md': draft }, dirtyDocuments: { 'resource\0research.md': true } });
    // New entities are a disjoint local edit; the unchanged stale title must not overwrite Core.
    useAppStore.getState().openLauncher({ workspaceId: 'resource', tabGroupId: 'group', reveal: false });
    const [note] = Object.values(useAppStore.getState().tabs).filter(tab => tab.id !== 'file');
    expect(note!.regions[note!.layout.activeRegionId]).toMatchObject({ kind: 'launcher', workspaceId: 'resource' });
    await useAppStore.getState().retryWorkbenchSave();
    expect(useAppStore.getState().workbenchSaveWarning).not.toBeNull();
    expect((await store.read())!.revision).toBe(1);
    read.mockImplementation(() => store.readForLayout());
    await useAppStore.getState().retryWorkbenchSave();
    const saved = (await store.read())!;
    expect(saved.graph.tabs.find(tab => tab.tabId === 'file')!.name).toBe('Core title');
    expect(saved.graph.tabs.find(tab => tab.tabId === note!.id)?.regionIds).toEqual([note!.layout.activeRegionId]);
    expect(saved.graph.layouts.resource!.groups[0]!.tabOrder).toEqual(['file', note!.id]);
    expect(useAppStore.getState().tabs.file!.regions['file-region']).toBe(live);
    expect(useAppStore.getState().documents['resource\0research.md']).toBe(draft);
    expect(useAppStore.getState().dirtyDocuments['resource\0research.md']).toBe(true);
    expect(useAppStore.getState().workbenchSaveWarning).toBeNull();
    expect(useAppStore.persist.getOptions().partialize!(useAppStore.getState())).not.toHaveProperty('restoredWorkbench');
    expect(await editTabLabel(store, 'file', 'Later CLI title')).toMatchObject({
      applied: true, diskDurability: 'confirmed', record: { before: 'Core title', actual: 'Later CLI title' }
    });
    await vi.waitFor(() => expect(useAppStore.getState().tabs.file!.name).toBe('Later CLI title'));
  });
  it('isolates a conflicting split during cold-read retry, preserves the durable winner and accepts the next edit', async () => {
    const store = await fixture(), work = splitWorkbench(), graph = desktopSpatialGraph(work, []);
    graph.tabLayouts.file = setWorkbenchRegionSplitRatio(graph.tabLayouts.file!, '', 0.8);
    await store.commit({ expectedRevision: 0, graph });
    const read = vi.spyOn(api.spatial, 'read').mockRejectedValue(new Error('Storage offline'));
    useAppStore.setState({ ...work, restoredWorkbench: { tabs: work.tabs, layouts: work.layouts } });
    disposers.push(await useAppStore.getState().initialize());
    useAppStore.getState().updateRegionSplitRatio('resource', 'file', '', 0.3);
    expect(useAppStore.getState().tabs.file!.layout.root).toHaveProperty('ratio', 0.3);
    expect((await store.read())!.graph).toEqual(graph);
    read.mockImplementation(() => store.readForLayout());
    await useAppStore.getState().retryWorkbenchSave();
    expect(useAppStore.getState().notificationEvents.map(event => event.context?.event)).toContainEqual(
      expect.objectContaining({ source: 'workface-save-conflict', key: 'tabLayout:file:tree' }));
    expect(useAppStore.getState().tabs.file!.layout).toEqual(graph.tabLayouts.file);
    expect((await store.read())!.graph).toEqual(graph);
    expect(useAppStore.getState().workbenchSaveWarning).toBeNull();
    useAppStore.getState().updateRegionSplitRatio('resource', 'file', '', 0.62);
    await useAppStore.getState().retryWorkbenchSave();
    expect((await store.read())!.graph.tabLayouts.file!.root).toHaveProperty('ratio', 0.62);
    expect(useAppStore.getState().workbenchSaveWarning).toBeNull();
  });
  it('retries a failed first document write and saves the edits made while storage was unavailable', async () => {
    const store = await fixture(), work = splitWorkbench();
    const commit = vi.spyOn(api.spatial, 'commit').mockRejectedValue(new Error('Disk write unavailable'));
    useAppStore.setState({...work, restoredWorkbench: {tabs: work.tabs, layouts: work.layouts}});
    disposers.push(await useAppStore.getState().initialize());
    expect(useAppStore.getState().workbenchSaveWarning).not.toBeNull();
    useAppStore.getState().updateRegionSplitRatio('resource', 'file', '', 0.67);
    expect(useAppStore.getState().tabs.file!.layout.root).toHaveProperty('ratio', 0.67);
    await useAppStore.getState().retryWorkbenchSave();
    expect(await store.read()).toBeNull();
    commit.mockImplementation(input => store.commit(input));
    await useAppStore.getState().retryWorkbenchSave();
    const saved = (await store.read())!.graph;
    expect(saved.tabs[0]!).toMatchObject({ tabId: 'file', name: 'Original', regionIds: ['file-region', 'notes-region'] });
    expect(saved.tabLayouts.file).toEqual(setWorkbenchRegionSplitRatio(work.tabs.file.layout, '', 0.67));
    expect(useAppStore.getState().workbenchSaveWarning).toBeNull();
  });
  it('still saves drafts and asks Main to flush when the spatial checkpoint is refused', async () => {
    const store = await fixture(), work = workbench('Original');
    await store.commit({ expectedRevision: 0, graph: desktopSpatialGraph(work, []) });
    useAppStore.setState({...work, restoredWorkbench: {tabs: work.tabs, layouts: work.layouts}});
    disposers.push(await useAppStore.getState().initialize());
    const commit = vi.spyOn(api.spatial, 'commit').mockRejectedValue(new Error('Disk write unavailable'));
    const flush = vi.spyOn(api.ui, 'requestStorageFlush');
    // A spatial edit the Core owner cannot save (a new Tab), and a draft typed meanwhile.
    const second = createWorkbenchTab('second', { regionId: 'second-region', kind: 'file', workspaceId: 'resource', path: 'second.md' });
    useAppStore.setState(state => ({ tabs: { ...state.tabs, second }, layouts: { resource: createWorkspaceLayout('group', ['file', 'second']) },
      agentComposerDrafts: { 'some-session': 'Unsent draft typed while the space could not save' } }));
    localStorage.removeItem('agentmux-workbench-v1');
    const { prepareRendererUpdate } = await import('../src/renderer/src/store');
    // The spatial failure is still reported to the caller and in the warning.
    await expect(prepareRendererUpdate('quit')).rejects.toThrow('Disk write unavailable');
    expect(useAppStore.getState().workbenchSaveWarning).toContain('Disk write unavailable');
    // The user document and the Main flush are separate owners: neither waits on the space.
    expect(JSON.parse(localStorage.getItem('agentmux-workbench-v1')!).state.agentComposerDrafts)
      .toEqual({ 'some-session': 'Unsent draft typed while the space could not save' });
    expect(flush).toHaveBeenCalled();
    expect((await store.read())!.graph.tabs.map(tab => tab.tabId)).not.toContain('second'); commit.mockRestore();
  });

});
describe('a conflict on one workface item never stalls the actual Store', () => {
  it('reports the conflicting item, keeps saving new Tabs and leaves Quit unblocked', async () => {
    const store = await fixture()
    const tab = addWorkbenchRegion(createWorkbenchTab('file', { regionId: 'file-region', kind: 'file', workspaceId: 'resource', path: 'research.md' }), 'file-region', 'right',
      { regionId: 'notes-region', kind: 'file', workspaceId: 'resource', path: 'notes.md' })
    const work = { ...workbench('unused'), tabs: { file: tab } }
    await store.commit({ expectedRevision: 0, graph: desktopSpatialGraph(work, []) })
    useAppStore.setState({ ...work, restoredWorkbench: { tabs: work.tabs, layouts: work.layouts } })
    disposers.push(await useAppStore.getState().initialize())
    // Another process changes the split as the original window's commit reaches Core.
    let raced = false
    vi.mocked(api.spatial.commit).mockImplementation(async input => {
      if (!raced) {
        raced = true
        const observed = (await store.read())!
        const remote = structuredClone(observed.graph), split = remote.tabLayouts.file!.root
        if (split.type !== 'split') throw new Error('The fixture Tab must be split')
        split.ratio = 0.8
        await store.commit({ expectedRevision: observed.revision, graph: remote })
      }
      return store.commit(input)
    })
    // The user drags the same split elsewhere and opens a second Tab.
    useAppStore.setState(state => {
      const live = state.tabs.file!, root = live.layout.root
      if (root.type !== 'split') throw new Error('The live Tab must be split')
      const second = createWorkbenchTab('second', { regionId: 'second-region', kind: 'file', workspaceId: 'resource', path: 'second.md' })
      return { tabs: { ...state.tabs, file: { ...live, layout: { ...live.layout, root: { ...root, ratio: 0.3 } } }, second },
        layouts: { resource: createWorkspaceLayout('group', ['file', 'second']) } }
    })
    await vi.waitFor(async () => expect((await store.read())!.graph.tabs.map(value => value.tabId)).toContain('second'))
    const savedRoot = (await store.read())!.graph.tabLayouts.file!.root
    expect(savedRoot.type === 'split' && savedRoot.ratio).toBe(0.8)
    await vi.waitFor(() => expect(useAppStore.getState().notificationEvents.some(event => event.context?.event?.source === 'workface-save-conflict')).toBe(true))
    expect(useAppStore.getState().workbenchSaveWarning).toBeNull()
    // A checkpoint is a confirmed save of every other change, so Quit is not paused by the conflict.
    const { checkpointSpatialWorkbench } = await import('../src/renderer/src/store')
    await expect(checkpointSpatialWorkbench()).resolves.toBeUndefined()
  })
})
describe('a stalled workface save in the actual Store', () => {
  it('raises the existing unsaved warning while working and clears it after the background retry saves', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const store = await fixture()
      const work = workbench('Original')
      await store.commit({ expectedRevision: 0, graph: desktopSpatialGraph(work, []) })
      useAppStore.setState({ ...work, restoredWorkbench: { tabs: work.tabs, layouts: work.layouts } })
      const ready = useAppStore.getState().initialize()
      await vi.runOnlyPendingTimersAsync()
      disposers.push(await ready)
      let offline = true
      vi.mocked(api.spatial.commit).mockImplementation(input => offline ? Promise.reject(new Error('Disk unavailable')) : store.commit(input))
      const second = createWorkbenchTab('second', { regionId: 'second-region', kind: 'file', workspaceId: 'resource', path: 'second.md' })
      useAppStore.setState(state => ({ tabs: { ...state.tabs, second }, layouts: { resource: createWorkspaceLayout('group', ['file', 'second']) } }))
      const incidents = vi.spyOn(clientIncidentDispatcher(), 'send')
      await vi.advanceTimersByTimeAsync(SAVE_STALL_AFTER_MS)
      expect(useAppStore.getState().workbenchSaveWarning).toContain('have not reached storage')
      expect(incidents.mock.calls.map(([report]) => report.kind)).toEqual(['workface-save-failed'])
      offline = false
      // Fire only the first backoff retry, then let the real file write settle in real time: later fake
      // watchdog ticks would outrun it and treat its reply as overdue.
      await vi.advanceTimersByTimeAsync(SAVE_STALL_AFTER_MS * 2)
      vi.useRealTimers()
      await vi.waitFor(async () => expect((await store.read())!.graph.tabs.map(tab => tab.tabId)).toContain('second'))
      await vi.waitFor(() => expect(useAppStore.getState().workbenchSaveWarning).toBeNull())
      expect(incidents.mock.calls.map(([report]) => report.kind)).toEqual(['workface-save-failed', 'workface-save-recovered'])
    } finally { vi.useRealTimers() }
  })

  it('keeps another unresolved failure visible when the stalled save recovers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const store = await fixture()
      const work = workbench('Original')
      await store.commit({ expectedRevision: 0, graph: desktopSpatialGraph(work, []) })
      useAppStore.setState({ ...work, restoredWorkbench: { tabs: work.tabs, layouts: work.layouts } })
      const ready = useAppStore.getState().initialize()
      await vi.runOnlyPendingTimersAsync()
      disposers.push(await ready)
      let offline = true
      vi.mocked(api.spatial.commit).mockImplementation(input => offline ? Promise.reject(new Error('Disk unavailable')) : store.commit(input))
      const second = createWorkbenchTab('second', { regionId: 'second-region', kind: 'file', workspaceId: 'resource', path: 'second.md' })
      useAppStore.setState(state => ({ tabs: { ...state.tabs, second }, layouts: { resource: createWorkspaceLayout('group', ['file', 'second']) } }))
      const incidents = vi.spyOn(clientIncidentDispatcher(), 'send')
      await vi.advanceTimersByTimeAsync(SAVE_STALL_AFTER_MS)
      expect(useAppStore.getState().workbenchSaveWarning).toContain('have not reached storage')
      // A different save step fails while the space is stalled; nothing has retried it yet.
      useAppStore.getState().reportWorkbenchSaveFailure(new Error('The Tab name was not recorded'))
      offline = false
      await vi.advanceTimersByTimeAsync(SAVE_STALL_AFTER_MS * 2)
      vi.useRealTimers()
      await vi.waitFor(async () => expect((await store.read())!.graph.tabs.map(tab => tab.tabId)).toContain('second'))
      // The recovery record is filed from the same recovery step that decides the warning.
      await vi.waitFor(() => expect(incidents.mock.calls.map(([report]) => report.kind)).toContain('workface-save-recovered'))
      expect(useAppStore.getState().workbenchSaveWarning).toContain('The Tab name was not recorded')
    } finally { vi.useRealTimers() }
  })
})
it('finishes a deferred retirement check when both original readers settle and folds a concurrent refresh into that check', async () => {
  const store = await fixture(), graph = desktopSpatialGraph(workbench('Original'), []);
  await store.commit({ expectedRevision: 0, graph });
  const tab = mirror('waiting'), { reference } = tab.source, key = spaceMountKey(reference);
  const target = { reference, hostId: 'local', zoneId: 'selected', workspaceId: 'elsewhere' };
  const owner = { availability: 'connected' as const, runtimeId: reference.runtimeId, ownerInstanceId: 'first',
    protocolVersion: AGENTMUX_RUNTIME_OWNER_PROTOCOL_VERSION, processId: 1, ctxmux: null } as const;
  const opening = { reference, source: owner, revision: 1 };
  const gate = deferred<void>();
  vi.spyOn(api.spatial, 'owner').mockResolvedValue({ owner });
  let retried = false;
  const read = vi.spyOn(api.sessions, 'historySource').mockImplementation(async reference => {
    if (!retried) { retried = true; await gate.promise; throw Error('Initial observation unavailable') }
    return { reference, issue: null, source: { agentSessionId: reference.agentSessionId, hostId: 'local',
      state: 'retired', retiredAt: 42, history: { providerId: 'codex', executorId: 'codex', workspacePath: project.path,
        createdAt: 1, creation: { createOperationId: 'waiting', initialPrompt: 'confirmed', createdRun: { runId: 'run-waiting' } } } } };
  });
  useAppStore.setState({ ...workbench('Original'), restoredWorkbench: { tabs: { [tab.id]: tab }, layouts: {} },
    mountedSpaceInputs: { [key]: { target, drafts: {} } } });
  const state = useAppStore.getState;
  state().observeSpaceMount(target, { reading: true });
  state().observeSpaceMountSessions(target, { begin: true });
  disposers.push(await state().initialize());
  expect(state().tabs[tab.id]).toBeDefined();
  const snapshot = { ...opening, scope: { space: null, bindings: [], zones: [], tabs: [], regions: [] } };
  state().observeSpaceMount(target, { reading: false, snapshot });
  expect(read).not.toHaveBeenCalled();
  state().observeSpaceMountSessions(target, { opening });
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
  await state().refreshSpatialState();
  expect(read).toHaveBeenCalledOnce();
  gate.resolve();
  await vi.waitFor(() => expect(state().tabs[tab.id]).toBeUndefined());
  expect(read).toHaveBeenCalledTimes(3);
  const saved = useAppStore.persist.getOptions().partialize!(state());
  expect(saved.restoredWorkbench?.tabs[tab.id]).toBeUndefined();
  expect(saved.mountedSpaceInputs).toEqual({ [key]: { target, drafts: {} } });
});


it('rechecks only on local readiness and ignores a retired result after the workbench is disposed', async () => {
  const store = await fixture(), graph = desktopSpatialGraph(workbench('Original'), []);
  await store.commit({ expectedRevision: 0, graph });
  const tab = mirror('disconnected'), { reference } = tab.source;
  const owner = { availability: 'connected', runtimeId: reference.runtimeId, ownerInstanceId: 'original-owner',
    protocolVersion: AGENTMUX_RUNTIME_OWNER_PROTOCOL_VERSION, processId: 1, ctxmux: null } as const;
  const readOwner = vi.spyOn(api.spatial, 'owner').mockRejectedValueOnce(Error('offline')).mockResolvedValue({ owner });
  const pending = deferred<void>();
  const read = vi.spyOn(api.sessions, 'historySource').mockImplementation(async reference => {
    await pending.promise;
    return { reference, issue: null, source: { agentSessionId: reference.agentSessionId, hostId: 'local', state: 'retired', retiredAt: 42 } };
  });
  const inspection = vi.spyOn(api.sessions, 'inspectStop');
  const state = useAppStore.getState;
  useAppStore.setState({ ...workbench('Original'), restoredWorkbench: { tabs: { [tab.id]: tab }, layouts: {} },
    mountedSpaceInputs: { [spaceMountKey(reference)]: { target: { reference, hostId: 'local', zoneId: 'zone', workspaceId: 'folder' }, drafts: {} } } });
  const dispose = await state().initialize();
  disposers.push(dispose);
  await vi.waitFor(() => expect(readOwner).toHaveBeenCalledOnce());
  const ready = (hostId: string) => state().applyEvent({ type: 'core', hostId, event: {
    type: 'session-observation-state', observation: { state: 'ready', hasSnapshot: true }, evidence: { source: 'agentmux', observedAt: Date.now() }
  } });
  ready('remote');
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(readOwner).toHaveBeenCalledOnce();
  ready('local');
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
  disposers.pop()!();
  pending.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(inspection).not.toHaveBeenCalled();
  expect(state().tabs[tab.id]).toBeDefined();
});

it('discards retirement evidence when a layout save overlaps the final owner check and the original reopens', async () => {
  const store = await fixture(), work = workbench('Original');
  await store.commit({ expectedRevision: 0, graph: desktopSpatialGraph(work, []) });
  const tab = mirror('reopening'), { reference } = tab.source;
  const owner = { availability: 'connected', runtimeId: reference.runtimeId, ownerInstanceId: 'original-owner',
    protocolVersion: AGENTMUX_RUNTIME_OWNER_PROTOCOL_VERSION, processId: 1, ctxmux: null } as const;
  let reopening = false;
  vi.spyOn(api.spatial, 'owner').mockImplementation(async expected => {
    if (expected && !reopening) {
      const second = createWorkbenchTab('second', { regionId: 'second-region', kind: 'file', workspaceId: 'resource', path: 'second.md' });
      useAppStore.setState(state => ({ tabs: { ...state.tabs, second }, layouts: { resource: createWorkspaceLayout('group', ['file', 'second']) } }));
      reopening = true;
    }
    return { owner };
  });
  const read = vi.spyOn(api.sessions, 'historySource').mockImplementation(async reference => ({
    reference, issue: null, source: { agentSessionId: reference.agentSessionId, hostId: 'local', state: 'retired', retiredAt: 42,
      ...(reopening && { pendingReopen: {} }),
      history: { providerId: 'codex', executorId: 'codex', workspacePath: project.path, createdAt: 1,
        creation: { createOperationId: 'reopening', initialPrompt: 'confirmed', createdRun: { runId: 'run-reopening' } } } }
  }));
  useAppStore.setState({ ...work, restoredWorkbench: { tabs: { [tab.id]: tab }, layouts: {} },
    mountedSpaceInputs: { [spaceMountKey(reference)]: { target: { reference, hostId: 'local', zoneId: 'zone', workspaceId: 'folder' }, drafts: {} } } });
  disposers.push(await useAppStore.getState().initialize());
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3));
  expect((await store.read())!.graph.tabs.map(item => item.tabId)).toContain('second');
  expect(useAppStore.getState().tabs[tab.id]).toBeDefined();
});

it('revisits a held mirror on original membership removal and requires exact retirement before release', async () => {
  const store = await fixture(), graph = desktopSpatialGraph(workbench('Original'), []);
  await store.commit({ expectedRevision: 0, graph });
  const tab = mirror('held'), { reference } = tab.source, key = spaceMountKey(reference);
  const target = { reference, hostId: 'local', zoneId: 'selected', workspaceId: 'folder' };
  const owner = { availability: 'connected' as const, runtimeId: reference.runtimeId, ownerInstanceId: 'first',
    protocolVersion: AGENTMUX_RUNTIME_OWNER_PROTOCOL_VERSION, processId: 1, ctxmux: null } as const;
  const opening = { reference, source: owner, revision: 1 };
  vi.spyOn(api.spatial, 'owner').mockResolvedValue({ owner });
  const read = vi.spyOn(api.sessions, 'historySource').mockImplementation(async reference => ({ reference, issue: null,
    source: { agentSessionId: reference.agentSessionId, hostId: 'local', state: 'retired', retiredAt: 42,
      history: { providerId: 'codex', executorId: 'codex', workspacePath: project.path, createdAt: 1,
        creation: { createOperationId: 'held', initialPrompt: 'confirmed', createdRun: { runId: 'run-held' } } } } }));
  useAppStore.setState({ ...workbench('Original'), restoredWorkbench: { tabs: { [tab.id]: tab }, layouts: {} },
    mountedSpaceInputs: { [key]: { target, drafts: {} } }, mountedSpaceObservations: {}, mountedSpaceSessions: {} });
  const state = useAppStore.getState;
  const member = { runtimeId: owner.runtimeId, hostId: 'local', agentSessionId: 'held' };
  state().observeSpaceMountSessions(target, { observation: { ...opening, type: 'member', member, state: { status: 'pending' } } });
  disposers.push(await state().initialize());
  expect(state().tabs[tab.id]).toBeDefined();
  expect(read).not.toHaveBeenCalled();
  state().observeSpaceMountSessions(target, { observation: { ...opening, type: 'removed', member } });
  await vi.waitFor(() => expect(state().tabs[tab.id]).toBeUndefined());
  expect(read).toHaveBeenCalledTimes(2);
})
