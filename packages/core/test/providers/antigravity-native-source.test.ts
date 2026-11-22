import { fixtureIso } from '../../../../test/fixture-values.mjs'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { appendFile, mkdir, mkdtemp, open, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxClient } from '../../src/client.js'
import { AgentProviderRegistry } from '../../src/agent-provider.js'
import { AgentMuxFileAgentSessionStore, loadAgentSessions } from '../../src/agent-session-store.js'
import { consumeConversationWindowPage } from '../../src/conversation.js'
import type { CtxmuxRunAdapter } from '../../src/ctxmux-run-adapter.js'
import { connectAgentMuxRpc } from '../../src/public-rpc-client.js'
import { AgentMuxControlServer } from '../../src/public-rpc-server.js'
import type { AgentMuxStoredAgentSession, AgentProviderNativeSessionDiscoveryContext, AgentSessionHistoryObservation } from '../../src/types.js'
import { projectConversationRecords, projectConversationWindow } from '../../../client-ui/src/lib/conversation-records.js'
import { objectCliEnvironment, runCompiledObjectCli } from '../helpers/object-cli-rpc.js'

const nativeFiles = vi.hoisted(() => ({ failOpen: '', countReads: '', bytes: 0 }))
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, open: async (...args: Parameters<typeof actual.open>) => {
    if (String(args[0]) === nativeFiles.failOpen && typeof args[1] === 'number') throw Object.assign(new Error('controlled presence open race'), { code: 'ENOENT' })
    const handle = await actual.open(...args)
    if (String(args[0]) === nativeFiles.countReads) {
      handle.read = new Proxy(handle.read, { async apply(read, receiver, input) {
        const receipt = await Reflect.apply(read, receiver, input)
        nativeFiles.bytes += receipt.bytesRead
        return receipt
      } })
    }
    return handle
  } }
})

const NATIVE = '5831805a-da5e-4121-b02e-f8085c84c330'
const CHILD = 'cf0287d4-ab04-4c34-8ba4-79b104ddf0cb'
const SID = 'antigravity-owned-session'
const SOURCE = { providerId: 'antigravity', nativeSessionId: NATIVE }
const provider = () => new AgentProviderRegistry().get('antigravity')
const jsonl = (records: unknown[]) => records.map(record => JSON.stringify(record)).join('\n') + '\n'
const user = (index: number, body: string) => ({ step_index: index, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content: `<USER_REQUEST>${body}</USER_REQUEST>` })
const assistant = (index: number, body: string) => ({ step_index: index, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', content: body })
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { Object.assign(nativeFiles, { failOpen: '', countReads: '', bytes: 0 }); for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.restoreAllMocks() })

async function fixture(records: unknown[] = [user(0, 'Original question'), assistant(1, 'Original answer')], boundFile: 'compact' | 'full' = 'compact') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amx-antigravity-native-')))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'native-app', 'brain', NATIVE, '.system_generated', 'logs', 'transcript.jsonl')
  const full = join(dirname(path), 'transcript_full.jsonl')
  const transcriptPath = boundFile === 'full' ? full : path
  await mkdir(dirname(path), { recursive: true })
  await writeFile(transcriptPath, jsonl(records))
  const storePath = join(root, 'sessions.json'), store = new AgentMuxFileAgentSessionStore(storePath)
  const session: AgentMuxStoredAgentSession = { kind: 'agent', agentSessionId: SID, providerId: 'antigravity', executorId: 'antigravity', hostId: 'local', workspacePath: root,
    run: { runId: 'owned-antigravity-run' }, retiredRuns: [], createdAt: 1, updatedAt: 1, hookBindingId: 'private-binding', hookToken: 'private-token',
    nativeHandle: { kind: 'provider', providerId: 'antigravity', sessionId: NATIVE, transcriptPath } }
  await store.compareAndSwap(null, session)
  const client = new AgentMuxClient({ store }), kernel = Reflect.get(client, 'kernel') as CtxmuxRunAdapter
  const controls = (['connect', 'start', 'input', 'resize', 'stop', 'attach'] as const).map(name => vi.spyOn(kernel, name).mockImplementation(() => { throw new Error('Forbidden fixture Run control: ' + name) }))
  const before = await readFile(storePath)
  const physicalReads: Promise<unknown>[] = [], load = store.load.bind(store)
  vi.spyOn(store, 'load').mockImplementation(() => { const reading = load(); physicalReads.push(reading); return reading })
  cleanups.push(async () => { await client.dispose(); await Promise.allSettled(physicalReads); for (const control of controls) expect(control).not.toHaveBeenCalled() })
  return { root, path, full, storePath, store, client, kernel, session, before }
}

/** Controlled OS descriptor holder. It is not an Antigravity native writer. */
async function holder(root: string, ids = [NATIVE], childOnly = false) {
  const paths: string[] = []
  for (const id of ids) {
    const path = join(root, 'native-app', 'presence', id + '.lock')
    await mkdir(dirname(path), { recursive: true }); await writeFile(path, ''); paths.push(path)
  }
  const script = childOnly
    ? `const {spawn}=require('node:child_process');const c=spawn(process.execPath,['-e',${JSON.stringify("const fs=require('node:fs');for(const p of process.argv.slice(1))fs.openSync(p,'r+');console.log('ready');setInterval(()=>{},1000);")},...process.argv.slice(1)],{stdio:['ignore','pipe','inherit']});c.stdout.once('data',()=>console.log('ready'));process.on('SIGTERM',()=>{c.kill();process.exit()});setInterval(()=>{},1000);`
    : `const fs=require('node:fs');for(const p of process.argv.slice(1))fs.openSync(p,'r+');console.log('ready');setInterval(()=>{},1000);`
  const child = spawn(process.execPath, ['-e', script, ...paths], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  await once(child.stdout!, 'data')
  cleanups.push(async () => { if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill('SIGTERM'); await exited } })
  const context: AgentProviderNativeSessionDiscoveryContext = { processId: child.pid!, command: 'agy', args: [], env: {}, workspacePath: root, signal: new AbortController().signal }
  return { child, context, paths }
}

it('wires exact native discovery and both-file observation into the builtin Provider', () => {
  expect(provider().discoverNativeSession).toBeTypeOf('function')
  expect(provider().observeSessionHistory).toBeTypeOf('function')
})

it('discovers the confirmed entrance PID presence and rejects its later physical replacement', async () => {
  const f = await fixture(), h = await holder(f.root)
  const native = await provider().discoverNativeSession!(h.context)
  expect(native?.handle).toEqual({ kind: 'provider', providerId: 'antigravity', sessionId: NATIVE, transcriptPath: f.path })
  const foreignProfile = join(f.root, 'other-profile', 'brain', NATIVE, '.system_generated', 'logs', 'transcript_full.jsonl')
  const withForeignHint = await provider().discoverNativeSession!({ ...h.context, nativeHandle: {
    kind: 'provider', providerId: 'antigravity', sessionId: NATIVE, transcriptPath: foreignProfile
  } })
  expect(withForeignHint?.handle).toEqual(native?.handle)
  await native!.assertCurrent()
  await rename(h.paths[0]!, h.paths[0]! + '.old'); await writeFile(h.paths[0]!, '')
  await expect(native!.assertCurrent()).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_IDENTITY_UNAVAILABLE' })
})

it('does not promote a sole child-process presence to the main native identity', async () => {
  const f = await fixture(), h = await holder(f.root, [CHILD], true)
  expect(await provider().discoverNativeSession!(h.context)).toBeNull()
})

it('rejects ambiguous entrance native subjects instead of ordering the presence files', async () => {
  const f = await fixture(), h = await holder(f.root, [NATIVE, CHILD])
  await expect(provider().discoverNativeSession!(h.context)).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_IDENTITY_UNAVAILABLE' })
})

it('public Client current-source binding consumes the real descriptor witness and persists the exact source', async () => {
  const f = await fixture(), h = await holder(f.root)
  const current = (await loadAgentSessions(f.store))[0]!
  await f.store.compareAndSwap(current, { ...current, nativeHandle: undefined })
  await (Reflect.get(f.client, 'registry') as { load(hostId: string): Promise<void> }).load('local')
  Reflect.set(f.client, 'connected', true); vi.spyOn(f.kernel, 'isConnected').mockReturnValue(true)
  vi.spyOn(f.kernel, 'status').mockResolvedValue({ runId: f.session.run.runId, state: { type: 'running' }, pid: h.child.pid!, workspacePath: f.root } as Awaited<ReturnType<CtxmuxRunAdapter['status']>>)
  const page = await f.client.sessionHistoryPage(SID, { refreshNativeSource: true, requireCurrentSource: true })
  expect(page.source).toEqual(SOURCE); expect(page.items).toHaveLength(2)
  expect((await loadAgentSessions(f.store))[0]!.nativeHandle).toEqual({ kind: 'provider', providerId: 'antigravity', sessionId: NATIVE, transcriptPath: f.path })
  const projected = projectConversationRecords({ agentSessionId: SID, executionHostId: 'local', historyPage: page })
  expect(projected.map(record => [record.kind, record.content])).toEqual([['user-message', 'Original question'], ['assistant-message', 'Original answer']])
  expect(projected[0]!.input!.author).toEqual({ kind: 'unknown' }); expect(projected[0]!.input!.source).not.toHaveProperty('device')
})

it('compact append through an already-open writer invalidates public history and projects appended cards with stable source identities', async () => {
  const f = await fixture(), events: AgentSessionHistoryObservation[] = []
  const writer = await open(f.path, 'a'); cleanups.push(() => writer.close())
  const observed = await f.client.observeSessionHistory(SID, event => events.push(event))
  const prior = await f.client.sessionHistoryPage(SID, { limit: 1 })
  await writer.writeFile(jsonl([user(2, '追加问题'), assistant(3, '追加回答')]))
  await vi.waitFor(() => expect(events.some(event => event.kind === 'invalidated')).toBe(true))
  expect(events.every(event => event.source?.nativeSessionId === NATIVE)).toBe(true)
  const newest = await f.client.sessionHistoryPage(SID), projected = projectConversationRecords({ agentSessionId: SID, historyPage: newest })
  expect(projected.map(record => [record.rawId, record.kind, record.content])).toEqual([
    [NATIVE + ':0', 'user-message', 'Original question'], [NATIVE + ':1', 'assistant-message', 'Original answer'],
    [NATIVE + ':2', 'user-message', '追加问题'], [NATIVE + ':3', 'assistant-message', '追加回答']])
  const older = await f.client.sessionHistoryPage(SID, { limit: 1, cursor: prior.nextCursor! })
  expect(older.items.map(item => item.id)).toEqual([NATIVE + ':0']); expect(older.nextCursor).toBeNull()
  observed.dispose(); observed.dispose(); expect(await readFile(f.storePath)).toEqual(f.before)
})

it.each(['full', 'compact'] as const)('the public watch and real CLI preserve the retained %s transcript of an active AGY Run', async binding => {
  const f = await fixture([user(0, 'Original question'), assistant(1, 'Complete answer')], binding)
  const h = await holder(f.root)
  const [retained, sibling] = binding === 'full' ? [f.full, f.path] : [f.path, f.full]
  await writeFile(sibling, jsonl([user(0, 'Sibling question'), assistant(1, 'Sibling answer')]))
  const stored = (await loadAgentSessions(f.store))[0]!
  if (binding === 'full') await f.store.compareAndSwap(stored, { ...stored,
    updatedAt: 2,
    nativeBinding: { source: 'native-hook', run: stored.run, observedAt: 1 },
    observedNativeHandle: { kind: 'provider', providerId: 'antigravity', sessionId: NATIVE, transcriptPath: f.path },
    nativeSourceObservation: { state: 'changed', reason: 'current-main-differs', run: stored.run, observedAt: 2 }
  })
  await (Reflect.get(f.client, 'registry') as { load(hostId: string): Promise<void> }).load('local')
  Reflect.set(f.client, 'connected', true); vi.spyOn(f.kernel, 'isConnected').mockReturnValue(true)
  vi.spyOn(f.kernel, 'status').mockResolvedValue({ runId: f.session.run.runId, state: { type: 'running' }, pid: h.child.pid!,
    workspacePath: f.root } as Awaited<ReturnType<CtxmuxRunAdapter['status']>>)
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), coreClients: () => [{ hostId: 'local', client: f.client }] })
  await server.start()
  cleanups.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  cleanups.push(() => rpc.dispose())
  const cli = async (args: string[], stdin?: string) => {
    const result = await runCompiledObjectCli(['--endpoint', `unix:${server.path}`, 'agent', ...args], objectCliEnvironment(f.root), stdin)
    expect(result.code, result.stderr).toBe(0)
    return JSON.parse(result.stdout).result
  }
  const target = ['--host', 'local', '--session', SID]
  const nativeHistory = ['history', ...target, '--source', 'native', '--limit', '1']

  const history = await cli(nativeHistory)
  expect(history.items).toMatchObject([{ kind: 'item', item: { id: NATIVE + ':1', kind: 'assistant-message',
    contentParts: [{ kind: 'text', text: 'Complete answer' }] } }])
  const older = await cli([...nativeHistory, '--cursor', history.nextCursor])
  expect(older.items).toMatchObject([{ kind: 'item', item: { id: NATIVE + ':0', kind: 'user-message',
    contentParts: [{ kind: 'text', text: 'Original question' }] } }])
  expect(older.nextCursor).toBeNull()

  const ref = { hostId: 'local', agentSessionId: SID }
  const open = vi.fn()
  const current = await rpc.subscribe('agent.conversation.watch', ref, { onInitial: open, onEvent() {} })
  cleanups.push(() => current.dispose())
  expect((await f.store.readMetadata(SID))?.observedNativeHandle).toBeUndefined()
  expect((await f.store.readMetadata(SID))?.nativeSourceObservation).toBeUndefined()
  expect(open).toHaveBeenCalledWith(expect.objectContaining({
    coverage: expect.arrayContaining([expect.objectContaining({ source: { kind: 'native', ...SOURCE }, gaps: [] })])
  }))
  const page = await cli(['conversation', 'inspect', ...target])
  expect(page.coverage).toContainEqual(expect.objectContaining({
    source: { kind: 'native', ...SOURCE }, gaps: []
  }))
  const consumed = consumeConversationWindowPage(page)
  if (consumed.kind !== 'complete') throw Error('Expected the complete conversation window')
  const projected = projectConversationWindow(consumed.snapshot)
  expect(projected.records.map(record => [record.kind, record.content])).toEqual([
    ['user-message', 'Original question'], ['assistant-message', 'Complete answer']
  ])

  const onEvent = vi.fn()
  const bound = await rpc.subscribe('agent.conversation.watch', { ...ref, view: page.window.view }, { onInitial() {}, onEvent })
  cleanups.push(() => bound.dispose())
  await current.dispose()
  if (binding === 'compact') {
    await appendFile(sibling, jsonl([{ step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'Appended answer' }]))
    await appendFile(retained, jsonl([{ ...assistant(2, 'Appended'), created_at: fixtureIso(0).replace('.000Z', 'Z'), truncated_fields: ['content'] }]))
  } else await appendFile(retained, jsonl([assistant(2, 'Appended answer')]))
  await vi.waitFor(() => expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({
    type: 'snapshot', data: expect.objectContaining({ kind: 'invalidated', source: { kind: 'native', ...SOURCE } })
  })))
  const changes = await cli(['conversation', 'changes', '--input', '-'], JSON.stringify({
    hostId: 'local', agentSessionId: SID, checkpoint: page.window.checkpoint, view: page.window.view
  }))
  const updated = consumeConversationWindowPage(changes)
  if (updated.kind !== 'complete') throw Error('Expected the complete updated conversation window')
  expect(changes.window.id).toBe(page.window.id)
  expect(projectConversationWindow(updated.snapshot).records.map(record => [record.rawId, record.content])).toEqual([
    [NATIVE + ':0', 'Original question'], [NATIVE + ':1', 'Complete answer'], [NATIVE + ':2', 'Appended answer']
  ])
  if (binding === 'compact') {
    await appendFile(sibling, jsonl([assistant(2, 'A later native version of the full record')]))
    const replayPaired = () => cli(['conversation', 'changes', '--input', '-'], JSON.stringify({
      ...ref, checkpoint: page.window.checkpoint, through: changes.window.checkpoint
    }))
    const paired = await replayPaired()
    expect(paired.coverage).toContainEqual(expect.objectContaining({ source: { kind: 'native', ...SOURCE }, gaps: [] }))
    const replayed = consumeConversationWindowPage(paired)
    if (replayed.kind !== 'complete') throw Error('Expected the exact paired range')
    expect(projectConversationWindow(replayed.snapshot).records.map(record => [record.rawId, record.content]))
      .toEqual([[NATIVE + ':2', 'Appended answer']])
    await cli(['conversation', 'release', ...target, '--view', paired.window.view])
    await rename(sibling, sibling + '.old')
    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: 'snapshot', data: expect.objectContaining({ kind: 'unavailable', code: 'AGENT_SESSION_HISTORY_OBSERVATION_UNAVAILABLE' })
    })))
    onEvent.mockClear()
    await appendFile(retained, jsonl([user(3, 'Compact source stays live')]))
    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: 'snapshot', data: expect.objectContaining({ kind: 'invalidated', source: { kind: 'native', ...SOURCE } })
    })))
    const continued = await cli(['conversation', 'changes', '--input', '-'], JSON.stringify({
      ...ref, checkpoint: changes.window.checkpoint, view: changes.window.view
    }))
    const live = consumeConversationWindowPage(continued)
    if (live.kind !== 'complete') throw Error('Expected the same live window after companion loss')
    expect(continued.window.id).toBe(page.window.id)
    expect(projectConversationWindow(live.snapshot).records.at(-1)?.content).toBe('Compact source stays live')
    await appendFile(retained, jsonl([assistant(4, 'Outside the bounded replay')]))
    const replay = await cli(['conversation', 'changes', '--input', '-'], JSON.stringify({
      ...ref, checkpoint: changes.window.checkpoint, through: continued.window.checkpoint
    }))
    expect(replay.coverage).toContainEqual(expect.objectContaining({ source: { kind: 'native', ...SOURCE }, gaps: [] }))
    const fixed = consumeConversationWindowPage(replay)
    if (fixed.kind !== 'complete') throw Error('Expected the replay of the exact accepted range')
    expect(projectConversationWindow(fixed.snapshot).records.map(record => [record.rawId, record.content]))
      .toEqual([[NATIVE + ':3', 'Compact source stays live']])
    await cli(['conversation', 'release', ...target, '--view', replay.window.view])
    const missing = await replayPaired()
    expect(missing.coverage).toContainEqual(expect.objectContaining({ source: { kind: 'native', ...SOURCE },
      gaps: [expect.objectContaining({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })] }))
    await cli(['conversation', 'release', ...target, '--view', missing.window.view])
  }
  await cli(['conversation', 'release', ...target, '--view', changes.window.view])
  expect(await f.store.readMetadata(SID)).toMatchObject({ nativeHandle: f.session.nativeHandle, run: f.session.run })
}, 25_000)

it('does not borrow full text from a different version of an AGY step', async () => {
  const compact = { ...assistant(1, 'retained preview'), created_at: fixtureIso(0).replace('.000Z', 'Z'), truncated_fields: ['content'] }
  const f = await fixture([compact])
  await writeFile(f.full, jsonl([{ ...assistant(1, 'different branch content'), created_at: fixtureIso(23_000).replace('.000Z', 'Z') }]))
  const oldest = await f.client.sessionHistoryPage(SID)
  expect(oldest.items[0]!.contentParts).toMatchObject([
    { kind: 'text', text: 'retained preview' },
    { kind: 'text', text: '[Antigravity truncated fields: omitted fields content]' }
  ])
})

it('replays the same companion fields when append and replay pages have different sizes', async () => {
  const f = await fixture()
  const ref = { hostId: 'local', agentSessionId: SID }
  const opened = await f.client.readAgentConversation(ref)
  await writeFile(f.full, jsonl([assistant(3, 'Full second'), assistant(2, 'Full first')]))
  await appendFile(f.path, jsonl([
    { ...assistant(2, 'First preview'), truncated_fields: ['content'] },
    { ...assistant(3, 'Second preview'), truncated_fields: ['content'] }
  ]))
  const first = await f.client.readConversationChanges({ ...ref, checkpoint: opened.window.checkpoint, limit: 1 })
  const second = await f.client.readConversationChanges({ ...ref, checkpoint: first.window.checkpoint, limit: 1 })
  const replay = await f.client.readConversationChanges({ ...ref, checkpoint: opened.window.checkpoint, through: second.window.checkpoint, limit: 10 })
  const consumed = consumeConversationWindowPage(replay)
  if (consumed.kind !== 'complete') throw Error('Expected one complete paired replay frame')
  expect(projectConversationWindow(consumed.snapshot).records.map(record => record.content)).toEqual(['Full first', 'Full second'])
})

it('bounds companion reads and keeps partial matches stable across an incomplete native tail', async () => {
  const f = await fixture()
  const ref = { hostId: 'local', agentSessionId: SID }
  const opened = await f.client.readAgentConversation(ref)
  await writeFile(f.full, jsonl([assistant(99, 'x'.repeat(17 * 1024 * 1024)), assistant(3, 'Known content')]) +
    JSON.stringify(assistant(2, 'A row without its original delimiter')))
  await appendFile(f.path, jsonl([
    { ...assistant(2, 'First preview'), truncated_fields: ['content'] },
    { ...assistant(3, 'Second preview'), truncated_fields: ['content', 'thinking'] },
    { ...assistant(4, 'Unaddressed preview'), id: 'unaddressed', step_index: undefined, truncated_fields: ['content'] }
  ]))
  nativeFiles.countReads = f.full
  const first = await f.client.readConversationChanges({ ...ref, checkpoint: opened.window.checkpoint, limit: 1 })
  expect(nativeFiles.bytes).toBeGreaterThanOrEqual(15 * 1024 * 1024)
  expect(nativeFiles.bytes).toBeLessThanOrEqual(16 * 1024 * 1024 + 256 * 1024)
  const second = await f.client.readConversationChanges({ ...ref, checkpoint: first.window.checkpoint, limit: 1 })
  const third = await f.client.readConversationChanges({ ...ref, checkpoint: second.window.checkpoint, limit: 1 })
  await appendFile(f.full, '\n')
  const replay = await f.client.readConversationChanges({ ...ref, checkpoint: opened.window.checkpoint, through: third.window.checkpoint, limit: 10 })
  const consumed = consumeConversationWindowPage(replay)
  if (consumed.kind !== 'complete') throw Error('Expected one complete paired replay frame')
  const records = projectConversationWindow(consumed.snapshot).historyPage!.items
  expect(records.map(item => item.contentParts)).toMatchObject([
    [{ text: 'First preview' }, { text: '[Antigravity full transcript budget exceeded: omitted fields content]' }],
    [{ text: 'Known content' }, { text: '[Antigravity truncated fields: omitted fields thinking]' }],
    [{ text: 'Unaddressed preview' }, { text: '[Antigravity truncated fields: omitted fields content]' }]
  ])
})

it('observes the bound full transcript even without a compact sibling', async () => {
  const f = await fixture(undefined, 'full'), events: AgentSessionHistoryObservation[] = []
  const writer = await open(f.full, 'a'); cleanups.push(() => writer.close())
  const observed = await f.client.observeSessionHistory(SID, event => events.push(event))
  cleanups.push(() => observed.dispose())
  await writer.writeFile(jsonl([assistant(2, 'Appended to the full transcript')]))
  await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ kind: 'invalidated', source: SOURCE })))
  const newest = await f.client.sessionHistoryPage(SID, { limit: 1 })
  expect(newest.items).toMatchObject([{ id: NATIVE + ':2', contentParts: [{ kind: 'text', text: 'Appended to the full transcript' }] }])
  expect(events).toHaveLength(1)
})

it('full-only file creation recovers compact truncation and invalidates without changing compact bytes', async () => {
  const f = await fixture([{ ...assistant(0, 'cut'), truncated_fields: ['content'] }]), events: AgentSessionHistoryObservation[] = []
  const compactBefore = await readFile(f.path)
  const observed = await f.client.observeSessionHistory(SID, event => events.push(event))
  const initial = await f.client.sessionHistoryPage(SID)
  expect(initial.items[0]!.contentParts).toContainEqual({ kind: 'text', text: '[Antigravity full transcript unavailable: omitted fields content]', contentEligibility: 'public' })
  await writeFile(f.full, jsonl([assistant(0, 'Full original answer')]))
  await vi.waitFor(() => expect(events.some(event => event.kind === 'invalidated')).toBe(true))
  expect((await f.client.sessionHistoryPage(SID)).items[0]!.contentParts).toEqual([{ kind: 'text', text: 'Full original answer', contentEligibility: 'public' }])
  expect(await readFile(f.path)).toEqual(compactBefore); expect(await readFile(f.storePath)).toEqual(f.before); observed.dispose()
})

it('replays the original paired history pages when the full transcript appears after opening', async () => {
  const f = await fixture([assistant(0, 'First preview'), assistant(1, 'Second preview')]
    .map(item => ({ ...item, truncated_fields: ['content'] })))
  const opened = await f.client.sessionHistoryPage(SID, { limit: 1 })
  expect(opened.nextCursor).toBeTruthy()
  expect(opened.replayCursor).toBeTruthy()
  await writeFile(f.full, jsonl([assistant(0, 'First complete answer'), assistant(1, 'Second complete answer')]))
  const [replay, older, reopened] = await Promise.all([
    f.client.sessionHistoryPage(SID, { limit: 1, cursor: opened.replayCursor! }),
    f.client.sessionHistoryPage(SID, { limit: 1, cursor: opened.nextCursor! }),
    f.client.sessionHistoryPage(SID, { limit: 2 })
  ])
  expect(replay.items).toEqual(opened.items)
  expect(older.items[0]?.contentParts[0]).toMatchObject({ text: 'First preview' })
  expect(older.changesCursor).toBe(opened.changesCursor)
  expect(reopened.items.map(item => item.contentParts[0])).toMatchObject([{ text: 'First complete answer' }, { text: 'Second complete answer' }])
})

it('finds an earlier compact record whose full body is physically newer than the latest compact record', async () => {
  const f = await fixture([assistant(0, 'First preview'), assistant(1, 'Second preview')]
    .map(item => ({ ...item, truncated_fields: ['content'] })))
  await writeFile(f.full, jsonl([assistant(1, 'Second full body'), assistant(0, 'First full body')]))
  const opening = await f.client.sessionHistoryPage(SID, { limit: 1 })
  expect(opening.items[0]?.contentParts[0]).toMatchObject({ text: 'Second full body' })
  expect(opening.nextCursor).toBeTruthy()
  const older = await f.client.sessionHistoryPage(SID, { limit: 1, cursor: opening.nextCursor! })
  expect(older.items[0]?.contentParts[0]).toMatchObject({ text: 'First full body' })
  expect(older.changesCursor).toBe(opening.changesCursor)
})

it('full append through an already-open writer refreshes recovered fields and disposal cancels both exact sources', async () => {
  const f = await fixture([{ ...assistant(0, 'cut'), truncated_fields: ['content'] }]), events: AgentSessionHistoryObservation[] = []
  await writeFile(f.full, jsonl([assistant(99, 'unrelated full step')]))
  const writer = await open(f.full, 'a'); cleanups.push(() => writer.close())
  const observed = await f.client.observeSessionHistory(SID, event => events.push(event))
  await writer.writeFile(jsonl([assistant(0, 'Full recovered answer')]))
  await vi.waitFor(() => expect(events.some(event => event.kind === 'invalidated')).toBe(true))
  expect((await f.client.sessionHistoryPage(SID)).items[0]!.contentParts).toEqual([{ kind: 'text', text: 'Full recovered answer', contentEligibility: 'public' }])
  observed.dispose(); const afterDispose = events.length
  await writer.writeFile(jsonl([assistant(2, 'after dispose')]))
  await appendFile(f.path, jsonl([user(1, 'after dispose')]))
  await new Promise(resolve => setTimeout(resolve, 30)); expect(events).toHaveLength(afterDispose)
})

it('physical companion replacement discloses a supplemental failure and retains the bound source', async () => {
  const f = await fixture([{ ...assistant(0, 'cut'), truncated_fields: ['content'] }]), events: AgentSessionHistoryObservation[] = []
  await writeFile(f.full, jsonl([assistant(0, 'Preserved answer')]))
  const preserved = await f.client.sessionHistoryPage(SID), observed = await f.client.observeSessionHistory(SID, event => events.push(event))
  await rename(f.full, f.full + '.old'); await writeFile(f.full, jsonl([assistant(0, 'Replacement answer')]))
  await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ kind: 'unavailable', code: 'AGENT_SESSION_HISTORY_OBSERVATION_UNAVAILABLE' })))
  await appendFile(f.path, jsonl([user(1, 'New primary record')]))
  await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ kind: 'invalidated', source: SOURCE })))
  expect(preserved.items[0]!.contentParts).toEqual([{ kind: 'text', text: 'Preserved answer', contentEligibility: 'public' }]); expect(await readFile(f.storePath)).toEqual(f.before)
  observed.dispose()
})

it.each(['transcript.jsonl', 'transcript_full.jsonl'])('aborted observation and foreign %s locator cannot acquire native source authority', async filename => {
  const f = await fixture(), cancelled = new AbortController(); cancelled.abort(new Error('cancel owning observer'))
  await expect(f.client.observeSessionHistory(SID, () => {}, { signal: cancelled.signal })).rejects.toThrow('cancel owning observer')
  const foreign = join(f.root, 'native-app', 'brain', CHILD, '.system_generated', 'logs', filename)
  await mkdir(dirname(foreign), { recursive: true }); await writeFile(foreign, jsonl([assistant(0, 'Foreign answer')]))
  const original = (await loadAgentSessions(f.store))[0]!
  await f.store.compareAndSwap(original, { ...original, nativeHandle: { kind: 'provider', providerId: 'antigravity', sessionId: NATIVE, transcriptPath: foreign } })
  await expect(f.client.sessionHistoryPage(SID)).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })
  await expect(f.client.observeSessionHistory(SID, () => {})).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })
})

it.each(['compact', 'full'] as const)('same-inode full truncation preserves the retained %s source identity', async binding => {
  const f = await fixture(undefined, binding), events: AgentSessionHistoryObservation[] = []
  await writeFile(f.full, jsonl([assistant(0, 'Original full row')]))
  const observed = await f.client.observeSessionHistory(SID, event => events.push(event))
  const writer = await open(f.full, 'r+'); await writer.truncate(0); await writer.close()
  await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ kind: 'unavailable',
    code: binding === 'full' ? 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' : 'AGENT_SESSION_HISTORY_OBSERVATION_UNAVAILABLE' })))
  expect((await loadAgentSessions(f.store))[0]!.nativeHandle).toEqual(f.session.nativeHandle)
  expect(await readFile(f.storePath)).toEqual(f.before); observed.dispose()
})

it('late reader result is rejected when the retained source changed while the real Provider read was pending', async () => {
  const f = await fixture(), ownedProvider = f.client.providers.get('antigravity'), read = ownedProvider.readSessionHistoryPage!
  let release!: () => void, began!: () => void
  const pending = new Promise<void>(resolve => { began = resolve }), hold = new Promise<void>(resolve => { release = resolve })
  vi.spyOn(ownedProvider, 'readSessionHistoryPage').mockImplementationOnce(async context => { const page = await read(context); began(); await hold; return page })
  const response = f.client.sessionHistoryPage(SID), rejected = expect(response).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' })
  await pending
  const original = (await loadAgentSessions(f.store))[0]!
  await f.store.compareAndSwap(original, { ...original, nativeHandle: { kind: 'provider', providerId: 'antigravity', sessionId: CHILD, transcriptPath: f.path } })
  release(); await rejected
})

it('semantic resume uses the retained exact conversation token and preserves old history in a fresh public Client', async () => {
  const f = await fixture()
  const launch = provider().buildResumeLaunch({ nativeHandle: f.session.nativeHandle!, prompt: 'Continue same conversation', args: ['--effort', 'high'], env: {} })
  expect(launch.args).toEqual(['--conversation', NATIVE, '--effort', 'high', '--prompt-interactive', 'Continue same conversation'])
  const fresh = new AgentMuxClient({ store: new AgentMuxFileAgentSessionStore(f.storePath) }); cleanups.push(() => fresh.dispose())
  const page = await fresh.sessionHistoryPage(SID)
  expect(page.source).toEqual(SOURCE); expect(page.items.map(item => item.id)).toEqual([NATIVE + ':0', NATIVE + ':1'])
  expect(await readFile(f.storePath)).toEqual(f.before)
})

it('maps a presence unlink race to a structured unknown identity without controlling the process', async () => {
  const f = await fixture(), h = await holder(f.root); nativeFiles.failOpen = h.paths[0]!
  await expect(provider().discoverNativeSession!(h.context)).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_IDENTITY_UNAVAILABLE' })
})

it('an existing full file without the truncated step keeps its exact compact content and honest omission', async () => {
  const f = await fixture([{ ...assistant(0, 'Kept compact body'), truncated_fields: ['content'] }])
  await writeFile(f.full, jsonl([assistant(1, 'Other real step')]))
  const page = await f.client.sessionHistoryPage(SID)
  expect(page.items).toHaveLength(1)
  expect(page.items[0]!.contentParts).toEqual([{ kind: 'text', text: 'Kept compact body', contentEligibility: 'public' }, { kind: 'text', text: '[Antigravity truncated fields: omitted fields content]', contentEligibility: 'public' }])
})

it('revises the already-visible compact record after a companion-only write', async () => {
  const f = await fixture([user(0, 'Earlier question'), { ...assistant(1, 'Retained preview'), truncated_fields: ['content'] }])
  const ref = { hostId: 'local', agentSessionId: SID }
  const server = new AgentMuxControlServer({ socketPath: join(f.root, 'control.sock'), coreClients: () => [{ hostId: 'local', client: f.client }] })
  await server.start(); cleanups.push(() => server.stop())
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  cleanups.push(() => rpc.dispose())
  const opened = await rpc.call('agent.conversation.inspect', { ...ref, limit: 1 })
  const initial = consumeConversationWindowPage(opened)
  if (initial.kind !== 'complete') throw Error('An accepted original opening is required')
  expect(opened.window.id).toBeTruthy()
  expect(projectConversationWindow(initial.snapshot).records.map(row => row.rawId)).toEqual([NATIVE + ':1'])
  const notices = vi.fn()
  const observed = await rpc.subscribe('agent.conversation.watch', { ...ref, view: opened.window.view }, { onInitial() {}, onEvent: notices })
  cleanups.push(() => observed.dispose())
  const compact = await readFile(f.path)
  await writeFile(f.full, jsonl([assistant(1, 'Late full answer')]))
  await vi.waitFor(() => expect(notices).toHaveBeenCalledWith(expect.objectContaining({
    type: 'snapshot', data: expect.objectContaining({ kind: 'invalidated', source: { kind: 'native', ...SOURCE } })
  })))
  const updated = await rpc.call('agent.conversation.changes', { ...ref, checkpoint: opened.window.checkpoint, view: opened.window.view })
  const next = consumeConversationWindowPage(updated)
  if (next.kind !== 'complete') throw Error('The original window must complete after invalidation')
  expect(await readFile(f.path)).toEqual(compact)
  expect(updated.window.id).toBe(opened.window.id)
  expect(projectConversationWindow(next.snapshot).records.map(row => [row.rawId, row.content])).toEqual([[NATIVE + ':1', 'Late full answer']])
  const frozen = await rpc.call('agent.conversation.inspect', { ...ref, cursor: opened.window.replay! })
  const old = consumeConversationWindowPage(frozen)
  if (old.kind !== 'complete') throw Error('The frozen original window must still complete')
  expect(projectConversationWindow(old.snapshot).records.map(row => row.content)).toEqual(
    projectConversationWindow(initial.snapshot).records.map(row => row.content))
  await rename(f.full, f.full + '.retained')
  expect(updated.window.navigation.older).toBeTruthy()
  let page = await rpc.call('agent.conversation.inspect', { ...ref, cursor: updated.window.navigation.older!, limit: 1 })
  let older = consumeConversationWindowPage(page, undefined, next.snapshot)
  if (older.kind === 'pending') {
    expect(page.nextCursor).toBeTruthy()
    page = await rpc.call('agent.conversation.inspect', { ...ref, cursor: page.nextCursor!, limit: 1 })
    older = consumeConversationWindowPage(page, older.pending, next.snapshot)
  }
  if (older.kind !== 'complete') throw Error('Expected the earlier primary record')
  expect(projectConversationWindow(older.snapshot).records.map(row => [row.rawId, row.content])).toEqual([
    [NATIVE + ':0', 'Earlier question'], [NATIVE + ':1', 'Late full answer']
  ])
})

it('keeps primary appends readable when an already-open window cannot read the supplemental write', async () => {
  const f = await fixture([{ ...assistant(0, 'Retained preview'), truncated_fields: ['content'] }])
  const ref = { hostId: 'local', agentSessionId: SID }
  const opened = await f.client.readAgentConversation(ref)
  await writeFile(f.full, 'Invalid supplemental JSON\n')
  await appendFile(f.path, jsonl([assistant(1, 'Healthy primary append')]))
  const updated = await f.client.readConversationChanges({ ...ref, checkpoint: opened.window.checkpoint, view: opened.window.view! })
  const accepted = consumeConversationWindowPage(updated)
  if (accepted.kind !== 'complete') throw Error('Expected the primary append in the original live window')
  expect(updated.window.id).toBe(opened.window.id)
  expect(projectConversationWindow(accepted.snapshot).records.map(row => row.rawId)).toEqual([NATIVE + ':0', NATIVE + ':1'])
  expect(updated.coverage).toContainEqual(expect.objectContaining({ source: { kind: 'native', ...SOURCE },
    gaps: expect.arrayContaining([expect.objectContaining({ code: 'AGENT_CONVERSATION_SUPPLEMENT_UNAVAILABLE' })]) }))
})
