// @vitest-environment happy-dom
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { expect, it, vi } from 'vitest'
import { connectionOfferUrl } from '@agentmux/relay/offer'
import { meshDeviceMapId } from '../src/shared/mesh-device-link'
import { parseFocusParams, parseFocusResult, type FocusResults } from '@agentmux/core/focus-control'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server'
import { createFocusObservation } from '../src/main/focus-observation'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import * as sourceModel from '../src/renderer/src/lib/focus-source-model'
import * as sessionNames from '../src/renderer/src/lib/session-name-metadata'
import * as metadata from '../src/renderer/src/lib/conversation-sender-details'
import * as agentTime from '@agentmux/core/agent-time'
import * as focusContext from '../src/renderer/src/lib/focus-context'
import { createAgentDirectorySelector, filterAgentDirectory } from '../src/renderer/src/lib/agent-directory'
import { readFocusAgents } from '../src/renderer/src/lib/focus-read-projection'
import { focusSourceMembers, focusSourceReadingKey, mergeFocusSourceReadings } from '../src/renderer/src/lib/focus-source-model'
import { spaceMountKey } from '../src/shared/space-mount'
import { installFocusDirectorySource } from './helpers/focus-agent-directory-source'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'

composerDOM()
function roster() {
  const at = Date.now() - 60000
  const agent = composerSession('older')
  useAppStore.setState({ config: composerConfig, sessions: [agent, composerSession('exact'), composerSession('pinned')],
    loading: false, agentNames: { older: 'Read the notes', exact: 'Read', pinned: 'Read this first' },
    pinnedItems: { 'focus:agents:any-project': ['pinned-only:' + JSON.stringify(['host', 'local', 'pinned'])] },
    timelines: { older: { agentSessionId: 'older', sourceHostId: 'local', revision: 1, items: [
      { id: 'reply', agentSessionId: 'older', kind: 'assistant_message', title: 'Reply', source: 'native-hook',
        status: 'complete', createdAt: at, updatedAt: at, content: 'Original short reply' }
    ] } } })
  return at
}

type ReadDirectory = (...args: string[]) => Promise<FocusResults['focus.agents']>
async function withDirectoryCLI(verify: (read: ReadDirectory) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'focus-agents-'))
  const renderer = { kind: 'bundled' as const, id: 'a'.repeat(64), identity: { shell: 'shell', ctxmux: 'ctxmux' } }
  const read = createFocusObservation({ renderer: () => renderer, generation: () => 1,
    execute: (request, signal) => useAppStore.getState().executeControl(request, signal) })
  const server = new AgentMuxControlServer({ execute(request, _name, context) {
    if (request.operation !== 'focus.agents') throw Error('Expected Focus directory read')
    return read(request, context?.signal)
  } }, join(dir, 'read.sock'))
  const cli = promisify(execFile)
  await server.start()
  try {
    const run = async (...args: string[]): Promise<FocusResults['focus.agents']> => JSON.parse((await cli(process.execPath,
      [resolve('packages/core/bin/amux'), '--endpoint', `unix:${server.path}`, 'focus', 'agents', ...args],
      { timeout: 10000, env: { ...process.env, AGENTMUX_ENV: undefined, AGENTMUX_AGENT_SESSION_ID: undefined, AGENTMUX_AGENT_CAPABILITY: undefined } })).stdout).result
    await verify(run)
  } finally { await server.stop(); await rm(dir, { recursive: true, force: true }) }
}

it('shares pin, recent task activity, exact name and excerpt ordering with the actual Focus CLI over the original Desktop owner', async () => {
  const at = roster()
  useAppStore.setState({ sessionNameMetadata: sessionNames.sessionNameMetadataRecord([
    { ...retained('older', at), retainedTaskCompletedAt: at - 1000 }
  ]) })
  const before = useAppStore.getState()
  const history = vi.spyOn(api.sessions, 'historyPage')
  await withDirectoryCLI(async run => {
    const result = await run('--include-completion')
    expect(result.items.map(item => item.agentSessionId)).toEqual(['pinned', 'older', 'exact'])
    expect(result.items[0]).toMatchObject({ pinned: true, priority: 0, lastActivityAt: null, lastCompletedAt: null, recap: null })
    expect(result.items[1]).toMatchObject({ pinned: false, priority: 1, hostId: 'local', lastActivityAt: at,
      lastCompletedAt: at - 1000, recap: 'Original short reply', reference: 'amux://agent/older' })
    expect(result.coverage).toMatchObject({ complete: true, total: 3, returned: 3 })
    const found = await run('--query', 'read', '--limit', '1')
    expect(found.items[0]).not.toHaveProperty('lastCompletedAt')
    expect(found.items.map(item => item.agentSessionId)).toEqual(['exact'])
    expect(found.coverage.complete).toBe(false)
    const next = await run('--query', 'read', '--cursor', found.nextCursor!)
    expect(next.items.map(item => item.agentSessionId)).toEqual(['pinned', 'older'])
    expect(next.coverage.complete).toBe(true)
    const previous = found.nextCursor!
    useAppStore.setState({ pinnedItems: {} })
    expect(await run('--query', 'read', '--cursor', previous)).toMatchObject({ items: [], status: 'changed', nextCursor: null })
    expect(useAppStore.getState().agentComposerDrafts).toBe(before.agentComposerDrafts)
    expect(useAppStore.getState().sessions).toBe(before.sessions)
    expect(history).not.toHaveBeenCalled()
  })
}, 30000)

it('keeps the default directory shape and validates completion only on the requested projection', () => {
  const at = roster()
  const state = { ...useAppStore.getState(), sessionNameMetadata: sessionNames.sessionNameMetadataRecord([
    { ...retained('older', at), retainedTaskCompletedAt: at - 1000 }
  ]) }
  const source = { rendererId: 'r', clientId: 'c', documentGeneration: 1 }
  const plain = readFocusAgents(state, { limit: 1 }, source)
  expect(plain.items[0]).not.toHaveProperty('lastCompletedAt')
  expect(parseFocusResult('focus.agents', plain, {})).toEqual(plain)
  const input = { includeCompletion: true }
  const full = readFocusAgents(state, input, source)
  expect(full.items.map(row => row.lastCompletedAt)).toEqual([null, at - 1000, null])
  expect(parseFocusResult('focus.agents', full)).toEqual(full)
  expect(() => parseFocusResult('focus.agents', plain, input)).toThrow()
  expect(() => parseFocusResult('focus.agents', full, {})).toThrow()
  expect(() => parseFocusParams('focus.agents', { includeCompletion: 'true' })).toThrow()
  expect(readFocusAgents(state, { ...input, cursor: plain.nextCursor! }, source).status).toBe('changed')
})

function retained(agentSessionId: string, retainedTaskActivityAt: number, hostId = 'local') {
  const { providerId, executorId, label, workspacePath } = composerSession(agentSessionId)
  return { hostId, agentSessionId, providerId, executorId, label, workspacePath, state: 'active' as const, retainedTaskActivityAt }
}

it('reads retained task activity by original Host and SID and invalidates an old Focus page when only activity changes', () => {
  const at = roster(), state = useAppStore.getState(), exact = composerSession('exact')
  const sessions = state.sessions.map(row => row.id === exact.id ? { ...exact, control: { ...exact.control, agentSessionId: 'original' } } : row)
  const source = { rendererId: 'r', clientId: 'c', documentGeneration: 1 }
  const page = (time: number, cursor?: string) => readFocusAgents({ ...state, sessions,
    sessionNameMetadata: sessionNames.sessionNameMetadataRecord([
      retained('original', time), retained('original', at + 3000, 'remote'), retained('exact', at + 4000),
      retained('older', at - 1000), retained('pinned', Number.MAX_SAFE_INTEGER)
    ]) }, { limit: 2, ...(cursor ? { cursor } : {}) }, source)
  const first = page(at - 2000)
  expect(first.items.map(row => [row.agentSessionId, row.lastActivityAt])).toEqual([['pinned', null], ['older', at]])
  expect(first.nextCursor).toBeTruthy()
  const latest = page(at + 1000)
  expect(latest.items[0]).toEqual(first.items[0])
  expect(latest.items[1]).toMatchObject({ name: 'Read', presentationSessionId: 'exact', agentSessionId: 'original',
    pinned: false, lastActivityAt: at + 1000, recap: null })
  expect(page(at + 1000, first.nextCursor!)).toMatchObject({ status: 'changed', items: [] })
})

it('updates retained task activity without reading peer timelines, names or additional history', () => {
  const at = roster(), state = useAppStore.getState(), select = createAgentDirectorySelector()
  const history = vi.spyOn(api.sessions, 'historyPage')
  const names = vi.spyOn(metadata, 'createConversationSpeakerMetadataReader')
  const activity = vi.spyOn(agentTime, 'projectAgentTimelineTimes')
  const readings = vi.spyOn(focusContext, 'focusTimelineReadingFacts')
  const initial = select(state)
  expect(readings).toHaveBeenCalled()
  names.mockClear(); activity.mockClear(); readings.mockClear()
  const read = (time: number) => select({ ...state, sessionNameMetadata: sessionNames.sessionNameMetadataRecord([retained('exact', time)]) })
  const updated = read(at + 1000)
  expect(updated[1]).toMatchObject({ agentSessionId: 'exact', lastActivityAt: at + 1000 })
  expect(updated[0]).toBe(initial[0])
  expect(updated[2]).toBe(initial[1])
  expect(read(at + 1000)).toBe(updated)
  expect(select(state)).toEqual(initial)
  expect(names).not.toHaveBeenCalled()
  expect(activity).not.toHaveBeenCalled()
  expect(readings).not.toHaveBeenCalled()
  expect(history).not.toHaveBeenCalled()
})

it('keeps live task updates while a later retained timestamp wins and falls back when it is withdrawn', () => {
  const at = roster(), state = useAppStore.getState(), select = createAgentDirectorySelector()
  const sessionNameMetadata = sessionNames.sessionNameMetadataRecord([retained('older', at + 3000)])
  const live = (stateEnteredAt: number) => state.sessions.map(row => row.kind === 'agent' && row.id === 'older'
    ? { ...row, semanticStatus: { state: 'working' as const, source: 'native-hook' as const, observedAt: Date.now(), stateEnteredAt } } : row)
  const first = select({ ...state, sessionNameMetadata })
  expect(first[1]!.lastActivityAt).toBe(at + 3000)
  const sessions = live(at + 2000)
  expect(select({ ...state, sessions, sessionNameMetadata })).toBe(first)
  expect(select({ ...state, sessions })[1]!.lastActivityAt).toBe(at + 2000)
  expect(select({ ...state, sessions: live(at + 4000), sessionNameMetadata })[1]!.lastActivityAt).toBe(at + 4000)
})

it('preserves both Host owners of the same SID and scopes recap and recency to the exact loaded timeline', () => {
  const at = roster(), first = composerSession('local-view'), second = composerSession('remote-view')
  useAppStore.setState({ sessions: [{ ...first, control: { ...first.control, agentSessionId: 'same' } },
    { ...second, hostId: 'remote', control: { ...second.control, hostId: 'remote', agentSessionId: 'same' } }],
    agentNames: { 'local-view': 'Editor', 'remote-view': 'Editor' },
    timelines: { 'local-view': { agentSessionId: 'same', sourceHostId: 'remote', revision: 1, items: [{
      agentSessionId: 'same', id: 'private', title: 'Reply', kind: 'assistant_message', status: 'complete',
      source: 'native-hook', content: 'Other Host reply', createdAt: at, updatedAt: at }] } },
    pinnedItems: { 'focus:agents': [JSON.stringify(['host', 'remote', 'same'])] } })
  const select = createAgentDirectorySelector(), state = useAppStore.getState(), items = select(state)
  expect(items.map(item => [item.hostId, item.pinned, item.reference, item.recap, item.lastActivityAt])).toEqual([
    ['remote', true, null, null, null], ['local', false, null, null, null] ])
  expect(filterAgentDirectory(items, 'remote').map(item => item.hostId)).toEqual(['remote'])
  expect(select({ ...state, agentComposerDrafts: {} })).toBe(items)
  const runtimeId = 'remote-runtime', offer = { v: 2 as const, serverId: 'receiver',
    daemonPublicKeyB64: Buffer.alloc(32, 1).toString('base64'), relay: { endpoint: 'localhost:4123', useTls: false } }
  const saved = [connectionOfferUrl('http://localhost:4123/', offer)]
  const qualified = select({ ...state, meshDeviceLinks: { saved, draft: '', bindings: { [meshDeviceMapId(offer)]: { runtimeId, alias: 'receiver' } } },
    hostTransports: { remote: { state: 'connected', transport: 'ssh', fallback: false, establishedAt: 1, observedAt: at, runtimeId } },
    pinnedItems: { 'focus:agents:group': ['pinned-only:' + JSON.stringify(['runtime', runtimeId, 'same'])] } })
  expect(qualified.map(row => [row.hostId, row.pinned, row.reference])).toEqual([
    ['remote', true, 'amux://host/receiver/agent/same?runtime=remote-runtime'], ['local', false, null] ])
  expect(() => parseFocusParams('focus.agents', { limit: 0 })).toThrow()
  expect(() => parseFocusParams('focus.agents', { scope: 'another' })).toThrow()
  const source = { rendererId: 'r', clientId: 'c', documentGeneration: 1 }
  const wire = { presentationSessionId: 'p', agentSessionId: 'same', hostId: 'local', runtimeId: null, name: 'Editor', hostLabel: 'Host',
    projectName: 'Project', workspacePath: 'repo', priority: 1, pinned: false, lastActivityAt: null, lastCompletedAt: null, recap: null, reference: 'amux://agent/other' }
  expect(() => parseFocusResult('focus.agents', { schemaVersion: 1, source, readAt: at, status: 'observed', items: [wire], nextCursor: null,
    coverage: { complete: true, total: 1, selected: 1, returned: 1, sourceStatuses: [] }, issues: [] })).toThrow()
})

it('reuses unaffected entries, their activity reads and the original identity directory across streaming updates', () => {
  roster()
  const state = useAppStore.getState(), select = createAgentDirectorySelector()
  const names = vi.spyOn(metadata, 'createConversationSpeakerMetadataReader')
  const activity = vi.spyOn(agentTime, 'projectAgentTimelineTimes')
  const original = select(state), initialTimes = activity.mock.calls.length
  expect(names).toHaveBeenCalledTimes(1)
  expect(initialTimes).toBeGreaterThan(0)
  const item = state.timelines.older!.items[0]!
  let latest = original
  for (let revision = 1; revision < 4; revision++) {
    latest = select({ ...state, timelines: { ...state.timelines, exact: { agentSessionId: 'exact', sourceHostId: 'local', revision,
      items: [{ ...item, id: 'stream', agentSessionId: 'exact', content: 'Reply ' + revision, status: 'streaming' }] } } })
    expect(latest.find(row => row.agentSessionId === 'older')).toBe(original.find(row => row.agentSessionId === 'older'))
  }
  expect(names).toHaveBeenCalledTimes(1)
  expect(activity.mock.calls.slice(initialTimes).map(([target]) => target.agentSessionId)).toEqual(['exact', 'exact', 'exact'])
  const peer = latest.find(entry => entry.agentSessionId === 'exact')
  expect(peer?.recap).toBe('Reply 3')
})


it('reads previously observed source-only and same-SID Agents over the CLI using exact execution owners and published addresses', async () => {
  const at = installFocusDirectorySource()
  const watch = vi.spyOn(api.spaceMounts, 'watch'), sessions = vi.spyOn(api.spaceMounts, 'sessions'), member = vi.spyOn(api.spaceMounts, 'member')
  await withDirectoryCLI(async run => {
    const page = await run()
    expect(page.items[0]).toMatchObject({ name: 'Original investigation', pinned: true, priority: 0, agentSessionId: 'pinned-foreign',
      runtimeId: 'worker-runtime', projectName: 'Source Project', hostLabel: 'remote-worker', lastActivityAt: at, recap: null,
      reference: 'amux://host/remote-worker/agent/pinned-foreign?runtime=worker-runtime' })
    expect((await run('--query', 'same')).items.map(item => [item.runtimeId, item.reference]).sort()).toEqual([
      ['space-runtime', null], ['worker-runtime', 'amux://host/remote-worker/agent/same?runtime=worker-runtime'] ])
    expect((await run('--query', 'unpublished')).items).toMatchObject([{ runtimeId: 'unpublished-runtime', reference: null, lastActivityAt: null }])
    expect(page.items.map(item => item.agentSessionId).sort()).toEqual(['agent-1', 'pinned-foreign', 'same', 'same', 'unpublished'])
    const hostPin = 'pinned-only:' + JSON.stringify(['host', 'local', 'same'])
    useAppStore.setState(state => ({ sessions: state.sessions.filter(session => session.id !== 'same'), pinnedItems: { 'focus:agents:project': [hostPin] } }))
    const same = (await run('--query', 'same')).items
    expect(same.find(item => item.runtimeId === 'space-runtime')?.pinned).toBe(true)
    expect(same.find(item => item.runtimeId === 'worker-runtime')?.pinned).toBe(false)
    useAppStore.setState({ meshDeviceLinks: { saved: [], draft: '' } })
    expect((await run('--query', 'same')).items.map(item => item.reference)).toEqual([null, null])
  })
  expect(watch).not.toHaveBeenCalled()
  expect(sessions).not.toHaveBeenCalled()
  expect(member).not.toHaveBeenCalled()
}, 30000)


it('keeps exact readings across independent Focus surfaces and releases departed observations without resurrecting a stale reader', () => {
  installFocusDirectorySource()
  const state = useAppStore.getState(), observation = Object.values(state.mountedSpaceObservations)[0]!, snapshot = observation.snapshot!
  const source = spaceMountKey(snapshot.reference)
  const readings = focusSourceMembers(snapshot, state.mountedSpaceSessions[source]).filter(item => item.runtimeId === 'worker-runtime')
  expect(readings).toHaveLength(2)
  const batch = (index: number) => {
    const row = readings[index]!
    return new Map([[snapshot, new Map([[focusSourceReadingKey(snapshot, row.member, row.runtimeId!), {
      name: 'Observed ' + row.sid, recap: 'Original ' + row.sid, lastActivityAt: null }]])]])
  }
  const combined = mergeFocusSourceReadings(mergeFocusSourceReadings(new Map(), state.mountedSpaceObservations, batch(0)), state.mountedSpaceObservations, batch(1))
  useAppStore.setState({ focusSourceDirectoryReadings: combined, mainSurface: 'workbench' })
  const select = createAgentDirectorySelector()
  expect(filterAgentDirectory(select(useAppStore.getState()), 'Observed')).toHaveLength(2)
  expect(mergeFocusSourceReadings(combined, state.mountedSpaceObservations, new Map())).toBe(combined)
  const target = { hostId: 'local', reference: snapshot.reference, zoneId: 'zone', workspaceId: 'original-project' }
  state.observeSpaceMount(target, { snapshot: { ...snapshot, revision: 2, scope: { ...snapshot.scope, space: null } }, reading: false })
  const after = useAppStore.getState()
  expect(after.focusSourceDirectoryReadings.size).toBe(0)
  expect(mergeFocusSourceReadings(after.focusSourceDirectoryReadings, after.mountedSpaceObservations, batch(0))).toBe(after.focusSourceDirectoryReadings)
  expect(select(after).map(row => row.agentSessionId).sort()).toEqual(['agent-1', 'same'])
})

it.each([4, 40])('updates one observed Agent without reading %i unrelated local and mounted peers again', count => {
  const at = installFocusDirectorySource(), state = useAppStore.getState()
  const original = Object.values(state.mountedSpaceObservations)[0]!.snapshot!
  const peers = Array.from({ length: count }, (_, i) => i)
  const space = (spaceId: string) => {
    const regions = peers.map(i => ({ ...original.scope.regions[1]!, regionId: 'peer-' + i, tabId: 'peer-' + i, agentSessionId: spaceId + '-peer-' + i }))
    const tabs = regions.map(region => ({ ...original.scope.tabs[1]!, tabId: region.tabId, regionIds: [region.regionId] }))
    return { ...original, reference: { ...original.reference, spaceId }, scope: { ...original.scope,
      space: { ...original.scope.space!, spaceId }, bindings: original.scope.bindings.map(binding => ({ ...binding, spaceId })),
      regions: [...original.scope.regions, ...regions], tabs: [...original.scope.tabs, ...tabs] } }
  }
  const first = space(original.reference.spaceId), second = space('sibling')
  const observations = { [spaceMountKey(first.reference)]: { snapshot: first, reading: false },
    [spaceMountKey(second.reference)]: { snapshot: second, reading: false } }
  let peerReads = 0
  const batch = (snapshot: typeof first) => new Map(focusSourceMembers(snapshot, undefined)
    .filter(row => row.sid.includes('-peer-')).map(({ member, sid, runtimeId }) =>
      [focusSourceReadingKey(snapshot, member, runtimeId!), { name: sid, get recap() { peerReads++; return sid }, lastActivityAt: null }]))
  const readings = mergeFocusSourceReadings(new Map(), observations, new Map([[first, batch(first)], [second, batch(second)]]))
  const workerKey = (snapshot: typeof first) => focusSourceReadingKey(snapshot, focusSourceMembers(snapshot, undefined).find(row =>
    row.sid === 'same' && row.runtimeId === 'worker-runtime')!.member, 'worker-runtime')
  const targetKey = workerKey(first), secondKey = workerKey(second)
  const base = { ...state, mountedSpaceObservations: observations, focusSourceDirectoryReadings: readings,
    sessions: [...state.sessions, ...peers.map(i => composerSession('local-peer-' + i))] }
  const keys = vi.spyOn(sourceModel, 'focusSourceReadingKey'), names = vi.spyOn(sessionNames, 'originalSessionNameMetadata')
  const select = createAgentDirectorySelector(), initial = select(base)
  expect(initial.filter(entry => entry.agentSessionId.includes('-peer-'))).toHaveLength(3 * count)
  expect(keys.mock.calls.length).toBeGreaterThanOrEqual(2 * count)
  expect(names.mock.calls.length).toBeGreaterThanOrEqual(count)
  expect(peerReads).toBeGreaterThanOrEqual(2 * count)
  keys.mockClear(); names.mockClear(); peerReads = 0
  const update = (name: string, recap: string, lastActivityAt: number | null) => select({ ...base,
    focusSourceDirectoryReadings: mergeFocusSourceReadings(readings, observations,
      new Map([[first, new Map([[targetKey, { name, recap, lastActivityAt }]])]])) })
  const latest = update('Review', 'Updated reply', at)
  expect({ keys: keys.mock.calls.length, names: names.mock.calls.length, peerReads }).toEqual({ keys: 0, names: 0, peerReads: 0 })
  expect(latest[1]).toMatchObject({ runtimeId: 'worker-runtime', agentSessionId: 'same', name: 'Review', recap: 'Updated reply', lastActivityAt: at })
  expect(latest.filter(row => !initial.includes(row))).toEqual([latest[1]])
  const renamed = update('zzz', 'New reply', null)
  expect(filterAgentDirectory(renamed, 'review')).toHaveLength(0)
  expect(filterAgentDirectory(renamed, 'zzz')).toEqual([renamed.at(-1)])
  expect(renamed.at(-1)).toMatchObject({ runtimeId: 'worker-runtime', name: 'zzz', reference: latest[1]!.reference })
  expect(renamed.find(row => row.agentSessionId === 'same' && row.hostId === 'local')).toMatchObject({ name: 'Local task', reference: null })
  const shared = mergeFocusSourceReadings(readings, observations, new Map([
    [first, new Map([[targetKey, { name: 'First', recap: 'Earlier location', lastActivityAt: at }]])],
    [second, new Map([[secondKey, { name: 'Second', recap: 'Later location', lastActivityAt: at - 1 }]])]
  ]))
  const merged = select({ ...base, focusSourceDirectoryReadings: shared })
  expect(merged[1]).toMatchObject({ name: 'Second', recap: 'Later location', lastActivityAt: at })
  expect(merged.filter(entry => entry.agentSessionId === 'same')).toHaveLength(2)
  expect(select(base)).toEqual(initial)
  peerReads = 0
  expect(select({ ...base, timelines: { ...state.timelines } })).toEqual(initial)
  expect(peerReads).toBe(0)
})
