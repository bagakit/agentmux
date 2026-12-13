import { fixturePath } from './helpers/fixture-values.js'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxClient } from '../src/client.js'
import { AgentMuxFileAgentSessionStore, AgentMuxMemoryAgentSessionStore, loadAgentSessions, type AgentMuxAgentSessionStore } from '../src/agent-session-store.js'
import { commitCapturedMutation } from '../src/captured-history.js'
import type { AgentHookServer } from '../src/hook-server.js'
import { advanceAgentActivityCommit, agentActivityTimelineItem } from '../src/agent-activity-state.js'
import { applyAgentTimelineMutation, normalizeAgentTimeline, projectAgentWorkHistory, MAX_AGENT_TIMELINE_STATUS_ITEMS } from '../src/session-timeline.js'
import type { AgentMuxAcpBridge } from '../src/acp-adapter.js'
import type { AgentMuxAgentSessionRegistry } from '../src/agent-session-registry.js'
import type { CtxmuxAdapterEvent } from '../src/ctxmux-run-adapter.js'
import type { AgentActivityObservation, AgentMuxAcpEvent, AgentMuxClientEvent, AgentMuxStoredAgentSession, AgentTimelineItem, NativeHookEnvelope } from '../src/types.js'

const roots: string[] = []
const clients: AgentMuxClient[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(clients.splice(0).map(client => client.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})
const sid = 'work-history-agent'
function session(root = fixturePath("repo")): AgentMuxStoredAgentSession {
  return { kind: 'agent', agentSessionId: sid, providerId: 'cursor', executorId: 'cursor', hostId: 'local',
    workspacePath: root, run: { runId: 'work-run' }, retiredRuns: [], hookBindingId: 'b'.repeat(43), hookToken: 't'.repeat(43), createdAt: 1, updatedAt: 1 }
}
type Internals = {
  registry: AgentMuxAgentSessionRegistry
  kernel: { status: (...args: unknown[]) => Promise<unknown>; disconnect(): void }
  acp: AgentMuxAcpBridge
  acceptHookEvent(envelope: NativeHookEnvelope, signal: AbortSignal): Promise<void>
  acceptKernelEvent(event: CtxmuxAdapterEvent): void
  persistActivityBoundary(session: AgentMuxStoredAgentSession, boundary: 'lost' | 'restored', at: number): Promise<void>
}
async function harness(store: AgentMuxAgentSessionStore = new AgentMuxMemoryAgentSessionStore()) {
  await store.compareAndSwap(null, session())
  const client = new AgentMuxClient({ store }); clients.push(client)
  const inner = client as unknown as Internals
  await inner.registry.load('local')
  inner.kernel.status = async () => ({ latestOutputBytes: 0 })
  const events: AgentMuxClientEvent[] = []
  client.onEvent(event => events.push(event))
  const hook = (eventName: string, receiptId: string) => inner.acceptHookEvent({ receiptId, agentSessionId: sid,
    providerId: 'cursor', runId: 'work-run', eventName, payload: { hook_event_name: eventName, status: 'completed' } }, AbortSignal.timeout(5_000))
  return { store, client, inner, events, hook, current: () => inner.registry.get(sid),
    history: async () => (await client.sessionTimeline(sid)).items }
}
async function fileHarness() {
  const root = await mkdtemp(join(tmpdir(), 'agentmux-work-history-')); roots.push(root)
  const path = join(root, 'agent-sessions.json')
  const store = new AgentMuxFileAgentSessionStore(path)
  const h = await harness(store)
  const timelinePath = join(root, 'agent-timelines', `${createHash('sha256').update(sid).digest('base64url')}.jsonl`)
  return { ...h, root, path, timelinePath }
}
function observation(id: string, at: number, state: 'working' | 'waiting' | 'done', previous?: string, runId = 'work-run'): AgentTimelineItem {
  return agentActivityTimelineItem(sid, { id, source: 'acp', createdAt: at,
    activityState: { run: { runId }, state, stateEnteredAt: at, ...(previous ? { previousObservationId: previous } : {}) } })
}
async function retire(store: AgentMuxAgentSessionStore, value: AgentMuxStoredAgentSession) {
  const reservation = { kind: 'stop' as const, reservationId: 'history-stop', ownerId: 'history-owner', ownerPid: process.pid,
    agentSessionId: sid, expectedRun: value.run, operationId: 'history-stop', expiresAt: Date.now() + 60_000,
    stopOperation: { daemonInstance: 'isolated-unconnected', operationKey: 'history-stop', runId: value.run.runId } }
  await store.reserveLifecycle(reservation)
  await store.commitLifecycle(reservation, null)
}

it('accepted native Hook transitions retain two exact work rounds without per-tool history scans or byte writes', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100)
  const h = await harness()
  await h.hook('beforeSubmitPrompt', 'round-one')
  clock.mockReturnValue(200); await h.hook('stop', 'done-one')
  const loads = vi.spyOn(h.store, 'loadTimeline')
  for (let i = 0; i < 40; i++) await h.hook('preToolUse', `late-tool-${i}`)
  expect(loads).not.toHaveBeenCalled()
  clock.mockReturnValue(300); await h.hook('beforeSubmitPrompt', 'round-two')
  clock.mockReturnValue(350); await h.hook('beforeSubmitPrompt', 'same-working')
  h.inner.acceptKernelEvent({ type: 'data', runId: 'work-run', startByte: 0, endByte: 4, data: 'text', dataBytes: Buffer.from('text') })
  clock.mockReturnValue(400); await h.hook('stop', 'done-two')
  const typed = (await h.history()).filter(item => item.activityState)
  expect(typed.map(item => [item.createdAt, 'state' in item.activityState! ? item.activityState.state : null])).toEqual([[100, 'working'], [200, 'done'], [300, 'working'], [400, 'done']])
  expect(projectAgentWorkHistory(typed).segments).toEqual([
    { run: { runId: 'work-run' }, startAt: 100, endAt: 200, end: 'state-change', startKnown: true },
    { run: { runId: 'work-run' }, startAt: 300, endAt: 400, end: 'state-change', startKnown: true }
  ])
})

it('actual ACP status accepts working/waiting/done independently of raw tool activity', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100)
  const h = await harness()
  let emit!: (event: AgentMuxAcpEvent) => void
  let closed = 0
  await h.inner.acp.bind(sid, { adapterId: 'history-adapter', sessionId: 'history-native',
    onEvent: listener => { emit = listener; return () => {} }, respondPermission: async () => {}, close: async () => { closed++ } }, h.current().run)
  const feed = async (state: 'working' | 'waiting' | 'done') => {
    emit({ type: 'status', state })
    await (h.inner.acp as unknown as { bindings: Map<string, { eventTail: Promise<void> }> }).bindings.get(sid)!.eventTail
  }
  await feed('working'); clock.mockReturnValue(200); await feed('working')
  clock.mockReturnValue(300); await feed('waiting')
  clock.mockReturnValue(400); await feed('working')
  clock.mockReturnValue(500); await feed('done')
  expect(closed).toBe(0)
  expect(projectAgentWorkHistory(await h.history()).segments.map(s => [s.startAt, s.endAt])).toEqual([[100, 300], [400, 500]])
  expect(h.client.agentSession(sid)).not.toHaveProperty('activityCommit')
})

it('true FileStore I/O failure preserves the first accepted identity/time through done and an old native retry', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100)
  const h = await fileHarness()
  await mkdir(h.timelinePath, { recursive: true }) // real invalid-file I/O, not a mocked exception
  await h.hook('beforeSubmitPrompt', 'failed-working')
  const accepted = (await loadAgentSessions(h.store))[0]!.activityCommit!.latest
  expect(h.client.agentSession(sid).semanticStatus?.state).toBe('working')
  expect(h.events.some(e => e.type === 'agent-error' && e.code === 'AGENT_WORK_HISTORY_PERSIST_FAILED')).toBe(true)
  clock.mockReturnValue(200); await h.hook('stop', 'accepted-done')
  expect(h.current().activityCommit?.pending).toEqual(accepted)
  expect(h.client.agentSession(sid).semanticStatus?.state).toBe('done')
  await rm(h.timelinePath, { recursive: true })
  clock.mockReturnValue(999); await h.hook('beforeSubmitPrompt', 'failed-working')
  expect(h.client.agentSession(sid).semanticStatus).toMatchObject({ state: 'done', observedAt: 200, stateEnteredAt: 200 })
  const typed = (await h.history()).filter(item => item.activityState)
  expect(typed.map(item => [item.id, item.createdAt])).toEqual([[accepted.id, 100], [h.current().activityCommit!.latest.id, 200]])
  expect(projectAgentWorkHistory(typed).segments[0]).toMatchObject({ startAt: 100, endAt: 200 })
  const before = await h.store.readCapturedHistory(sid, { afterSequence: 0 })
  await h.hook('beforeSubmitPrompt', 'failed-working')
  expect(await h.store.readCapturedHistory(sid, { afterSequence: 0 })).toEqual(before)
})

it('already committed older native receipt cannot roll back latest done after its pending slot was cleared', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100)
  const h = await harness()
  await h.hook('beforeSubmitPrompt', 'old-working')
  clock.mockReturnValue(200); await h.hook('stop', 'new-done')
  const before = await h.history()
  clock.mockReturnValue(900); await h.hook('beforeSubmitPrompt', 'old-working')
  expect(h.client.agentSession(sid).semanticStatus?.state).toBe('done')
  await h.hook('preToolUse', 'still-late-tool')
  expect(h.client.agentSession(sid).semanticStatus?.state).toBe('done')
  expect((await h.history()).filter(item => item.activityState)).toEqual(before.filter(item => item.activityState))
})

it('Hook exact activity reads one committed snapshot after the original receipt leaves the recent window', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100)
  const h = await fileHarness()
  const server = Reflect.get(h.client, 'hookServer') as AgentHookServer
  Object.defineProperty(server, 'port', { value: 0 })
  const reopen = async () => {
    await server.stop()
    await server.start()
    const original = h.current()
    const binding = server.createBinding(sid, 'cursor', original.hookBindingId, original.hookToken)
    await binding.bindRun(original.run.runId)
    return binding.endpoint
  }
  let endpoint = await reopen()
  const submit = async (eventName: string, receiptId: string) => {
    const response = await fetch(endpoint.url, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + endpoint.token, 'content-type': 'application/json' },
      body: JSON.stringify({ receiptId, eventName, payload: { hook_event_name: eventName, status: 'completed' } })
    })
    expect(response.status).toBe(204)
  }
  await submit('beforeSubmitPrompt', 'old-working')
  const oldActivity = h.current().activityCommit!.latest.id
  clock.mockReturnValue(200)
  await submit('stop', 'new-done')
  expect(h.current().semanticStatus?.state).toBe('done')

  const db = new DatabaseSync(h.path)
  try {
    db.exec('BEGIN')
    for (let index = 0; index < 200; index++) {
      const at = index + 1
      for (const item of [observation('unrelated-activity-' + index, at, 'working'), ...(['user_message', 'tool_call'] as const).map(kind => ({
        id: kind + index, agentSessionId: sid, kind, source: 'native-hook' as const, status: 'complete' as const,
        title: 'Unrelated history', content: 'x'.repeat(4096), createdAt: at, updatedAt: at
      }))]) commitCapturedMutation(db, { type: 'append', agentSessionId: sid, item })
    }
    db.exec('COMMIT')
  } finally { db.close() }
  const preview = await h.history()
  expect(preview).toHaveLength(600)
  expect(preview.some(item => item.id === oldActivity)).toBe(false)

  const fullRead = vi.spyOn(h.store, 'loadTimeline')
  const databasePath = await realpath(h.path)
  const close = DatabaseSync.prototype.close
  let handles = 0
  vi.spyOn(DatabaseSync.prototype, 'close').mockImplementation(function(this: DatabaseSync) {
    if (this.location('main') === databasePath) handles++
    close.call(this)
  })
  const exactReads: Array<{ id: string; handles: number; exists: boolean }> = []
  const read = h.store.hasCapturedActivity.bind(h.store)
  vi.spyOn(h.store, 'hasCapturedActivity').mockImplementation(async (id, activityId) => {
    const before = handles
    const exists = await read(id, activityId)
    exactReads.push({ id: activityId, handles: handles - before, exists })
    return exists
  })
  clock.mockReturnValue(900)
  endpoint = await reopen()
  await submit('beforeSubmitPrompt', 'old-working')
  expect(fullRead).not.toHaveBeenCalled()
  expect(exactReads).toEqual([{ id: oldActivity, handles: 1, exists: true }])
  expect(h.current().semanticStatus).toMatchObject({ state: 'done', observedAt: 200 })
  expect(h.current().run).toEqual({ runId: 'work-run' })

  const source = new DatabaseSync(h.path)
  try {
    source.prepare("UPDATE captured_record_versions SET item_json='null' WHERE session_id=? AND record_id=?")
      .run(sid, oldActivity)
  } finally { source.close() }
  endpoint = await reopen()
  await submit('beforeSubmitPrompt', 'old-working')
  expect(h.current().semanticStatus).toMatchObject({ state: 'done', observedAt: 200 })
  expect(h.current().activityCommit?.latest.activityState).toMatchObject({ boundary: 'history-gap' })
  expect(h.events.some(event => event.type === 'agent-error' && event.code === 'AGENT_WORK_HISTORY_PERSIST_FAILED')).toBe(true)
})

it('committed old working replay under a now-unreadable Timeline preserves done and marks an explicit gap', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100)
  const h = await fileHarness()
  await h.hook('beforeSubmitPrompt', 'committed-working')
  const id = h.current().activityCommit!.latest.id
  clock.mockReturnValue(200); await h.hook('stop', 'committed-done')
  const db = new DatabaseSync(h.path)
  const update = db.prepare('UPDATE captured_record_versions SET item_json=? WHERE session_id=? AND record_id=?')
  const body = db.prepare('SELECT item_json FROM captured_record_versions WHERE session_id=? AND record_id=?').get(sid, id)!.item_json
  try {
    expect(update.run('null', sid, id).changes).toBe(1)
    clock.mockReturnValue(900); await h.hook('beforeSubmitPrompt', 'committed-working')
    expect(h.current().semanticStatus).toMatchObject({ state: 'done', observedAt: 200, stateEnteredAt: 200 })
    expect(h.current().activityCommit?.latest.activityState).toMatchObject({ boundary: 'history-gap' })
    await h.hook('beforeSubmitPrompt', 'committed-working')
    expect(h.current().semanticStatus?.state).toBe('done')
  } finally { update.run(body!, sid, id); db.close() }
  await h.hook('beforeSubmitPrompt', 'committed-working')
  const history = await h.history()
  expect(history.filter(item => item.activityState && 'state' in item.activityState && item.activityState.state === 'working').map(item => item.createdAt)).toEqual([100])
  expect(projectAgentWorkHistory(history).coverage.gaps).toBe(true)
})

it('history I/O does not close an actual ACP binding or reject accepted done', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100)
  const h = await fileHarness(); await mkdir(h.timelinePath, { recursive: true })
  let emit!: (event: AgentMuxAcpEvent) => void
  let closed = 0
  await h.inner.acp.bind(sid, { adapterId: 'history-adapter', sessionId: 'history-native',
    onEvent: listener => { emit = listener; return () => {} }, respondPermission: async () => {}, close: async () => { closed++ } }, h.current().run)
  for (const state of ['working', 'done'] as const) {
    emit({ type: 'status', state })
    await (h.inner.acp as unknown as { bindings: Map<string, { eventTail: Promise<void> }> }).bindings.get(sid)!.eventTail
    clock.mockReturnValue(200)
  }
  expect(closed).toBe(0)
  expect(h.current().semanticStatus?.state).toBe('done')
  expect(h.current().activityCommit?.pending?.createdAt).toBe(100)
})

it('status has an independent 200-entry budget under both tool and input floods', () => {
  expect(MAX_AGENT_TIMELINE_STATUS_ITEMS).toBe(200)
  let history = [observation('working', 100, 'working'), observation('done', 200, 'done', 'working')]
  for (let i = 0; i < 250; i++) for (const kind of ['user_message', 'tool_call'] as const) {
    const item: AgentTimelineItem = { id: `${kind}-${i}`, agentSessionId: sid, kind, status: 'complete', source: 'user', createdAt: 300, updatedAt: 300, title: kind }
    history = applyAgentTimelineMutation(history, { type: 'append', agentSessionId: sid, item })
  }
  expect(history.filter(item => item.activityState)).toHaveLength(2)
  expect(history.filter(item => item.kind === 'tool_call')).toHaveLength(200)
  expect(history.filter(item => item.kind === 'user_message')).toHaveLength(200)
  expect(normalizeAgentTimeline(sid, history)).toEqual(history)
  expect(projectAgentWorkHistory(history).segments[0]?.endAt).toBe(200)
  for (let i = 0; i < 210; i++) history = applyAgentTimelineMutation(history, { type: 'append', agentSessionId: sid,
    item: observation(`status-${i}`, 500 + i, i % 2 ? 'done' : 'working', i ? `status-${i - 1}` : 'done') })
  expect(history).toHaveLength(600)
  expect(history.filter(item => item.activityState)).toHaveLength(200)
  expect(projectAgentWorkHistory(history).coverage).toMatchObject({ recorded: true, truncated: true, gaps: true })
})

it('typed legacy JSONL survives handover, recent window rotation and fresh reads, while invalid originals remain rejected', async () => {
  const h = await fileHarness()
  const work = observation('durable-work', 100, 'working')
  const done = observation('durable-done', 200, 'done', work.id)
  await mkdir(dirname(h.timelinePath), { recursive: true })
  const tools = Array.from({ length: 260 }, (_, i) => ({ id: `tool-${i}`, agentSessionId: sid,
    kind: 'tool_call', source: 'acp', status: 'complete', title: 'Tool', createdAt: 300, updatedAt: 300 }))
  await writeFile(h.timelinePath, JSON.stringify({ version: 3, agentSessionId: sid, revision: 262, items: [work, done, ...tools] }))
  const first = await h.store.loadTimeline(sid)
  expect(first.items.filter(item => item.kind === 'tool_call')).toHaveLength(200)
  const restarted = new AgentMuxFileAgentSessionStore(h.path)
  expect(projectAgentWorkHistory((await restarted.loadTimeline(sid)).items).segments[0]).toMatchObject({ startAt: 100, endAt: 200 })
  expect((await restarted.readCapturedHistory(sid, { recordId: done.id })).records[0]?.item).toStrictEqual(done)
  const invalid = await fileHarness()
  await mkdir(dirname(invalid.timelinePath), { recursive: true })
  const rejected = JSON.stringify({ version: 3, agentSessionId: 'different', revision: 0, items: [] }).padEnd(8 * 1024 * 1024 + 1)
  await writeFile(invalid.timelinePath, rejected)
  await expect(invalid.store.loadTimeline(sid)).rejects.toMatchObject({ code: 'INVALID_AGENT_TIMELINE_STORE' })
  expect(await readFile(invalid.timelinePath, 'utf8')).toBe(rejected)
  await expect(restarted.compareAndSwap(h.current(), { ...h.current(), hookToken: 'x'.repeat(1024 * 1024) })).rejects.toBeTruthy()
})

it('keeps the last accepted task and delivery across repeated connection boundaries without reporting a new completion', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100)
  const h = await fileHarness()
  const row = async () => (await new AgentMuxFileAgentSessionStore(h.path).readSessionDirectory('local'))[0]
  await h.hook('beforeSubmitPrompt', 'first')
  clock.mockReturnValue(200); await h.hook('stop', 'first-done')
  clock.mockReturnValue(300); await h.hook('beforeSubmitPrompt', 'second')
  for (let turn = 0; turn < 3; ++turn) {
    await h.inner.persistActivityBoundary(h.current(), 'lost', 310 + turn * 2)
    await h.inner.persistActivityBoundary(h.current(), 'restored', 311 + turn * 2)
  }
  expect(await row()).toMatchObject({ retainedTaskActivityAt: 300, retainedTaskCompletedAt: 200 })
  expect(h.current().activityCommit?.latest.activityState).toMatchObject({ boundary: 'restored' })
  expect(h.client.agentSession(sid).semanticStatus).toMatchObject({ state: 'working', stateEnteredAt: 300 })
  expect(h.client.agentSession(sid)).not.toHaveProperty('activityCommit')
  clock.mockReturnValue(400); await h.hook('stop', 'second-done')
  await h.inner.persistActivityBoundary(h.current(), 'lost', 450)
  expect(await row()).toMatchObject({ retainedTaskActivityAt: 400, retainedTaskCompletedAt: 400 })
  expect((await h.history()).filter(item => item.activityState && 'state' in item.activityState && item.activityState.state === 'done')
    .map(item => item.createdAt)).toEqual([200, 400])
})

it('actual process end closes its exact Run, while lost/restored never invent completion or working continuation', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100)
  const h = await harness(); await h.hook('beforeSubmitPrompt', 'before-gap')
  await h.inner.persistActivityBoundary(h.current(), 'lost', 150)
  await h.inner.persistActivityBoundary(h.current(), 'restored', 200)
  expect(projectAgentWorkHistory(await h.history(), { now: 250, current: { run: h.current().run, processState: 'running', semanticStatus: h.current().semanticStatus!, available: true } }).segments).toMatchObject([{ startAt: 100, endAt: 150, end: 'observation-gap' }])
  clock.mockReturnValue(300); await h.hook('beforeSubmitPrompt', 'confirmed-after-gap')
  h.inner.acceptKernelEvent({ type: 'exit', runId: 'work-run', state: { type: 'exited', code: 0, signal: null }, observedAt: 400 })
  await vi.waitFor(async () => { expect((await h.history()).some(item => item.activityState && 'boundary' in item.activityState && item.activityState.boundary === 'exited')).toBe(true) })
  expect(projectAgentWorkHistory(await h.history()).segments.map(segment => [segment.startAt, segment.endAt, segment.end, segment.startKnown])).toEqual([[100, 150, 'observation-gap', true], [300, 400, 'run-ended', false]])
  expect(h.current().semanticStatus?.state).toBe('working') // Run end is not a fabricated semantic done.
})

it('pure projection respects exact current entry identity, predecessor links, clock reversal and cross-Run gaps', () => {
  const work = observation('work', 100, 'working')
  const current = { run: { runId: 'work-run' }, processState: 'running' as const, semanticStatus: { state: 'working' as const, source: 'acp' as const, observedAt: 100, stateEnteredAt: 100 }, available: true }
  expect(projectAgentWorkHistory([work], { now: 200, current }).segments[0]).toMatchObject({ endAt: 200, end: 'current' })
  expect(projectAgentWorkHistory([work], { now: 200, current: { ...current, semanticStatus: { ...current.semanticStatus, stateEnteredAt: 150 } } }).segments[0]).toMatchObject({ endAt: null, end: 'unknown' })
  expect(projectAgentWorkHistory([work], { now: 200, current: { ...current, available: false } }).segments[0]?.endAt).toBeNull()
  expect(projectAgentWorkHistory([work], { now: 100 + 15 * 60_000, current }).segments[0]).toMatchObject({ endAt: null, end: 'unknown' })
  expect(projectAgentWorkHistory([work, observation('reverse', 90, 'done', work.id)]).segments[0]?.endAt).toBeNull()
  expect(projectAgentWorkHistory([work, observation('other-run', 200, 'done', work.id, 'different-run')]).segments[0]?.endAt).toBeNull()
  expect(projectAgentWorkHistory([observation('partial', 300, 'working', 'missing'), observation('partial-close', 400, 'done', 'partial')]).coverage).toEqual({ recorded: true, truncated: true, gaps: true })
  expect(projectAgentWorkHistory([]).coverage).toEqual({ recorded: false, truncated: false, gaps: false })
  expect(projectAgentWorkHistory([observation('end', 200, 'done', 'work'), work]).segments[0]).toMatchObject({ endAt: 200, end: 'state-change' }) // late physical append is not causal order
})

it('bounded pending metadata reveals an unretained intermediate state instead of fabricating a continuous round', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100)
  const h = await fileHarness(); await mkdir(h.timelinePath, { recursive: true })
  await h.hook('beforeSubmitPrompt', 'work-1'); clock.mockReturnValue(200); await h.hook('stop', 'done-1')
  clock.mockReturnValue(300); await h.hook('beforeSubmitPrompt', 'work-2'); clock.mockReturnValue(400); await h.hook('stop', 'done-2')
  expect(Object.keys(h.current().activityCommit!)).toEqual(['latest', 'latestCommitted', 'pending', 'priorTasks'])
  expect(h.current().activityCommit!.priorTasks!.map(observation => observation.createdAt)).toEqual([300, 200])
  await rm(h.timelinePath, { recursive: true }); clock.mockReturnValue(999); await h.hook('beforeSubmitPrompt', 'work-1')
  const projection = projectAgentWorkHistory(await h.history())
  expect(projection.segments[0]).toMatchObject({ startAt: 100, endAt: null, end: 'unknown' })
  expect(projection.coverage).toEqual({ recorded: true, truncated: true, gaps: true })
  expect(h.current().semanticStatus?.state).toBe('done')
})

it('retirement racing an accepted append authorizes only the exact durable observation, and public archived reads stay read-only', async () => {
  const h = await fileHarness()
  const accepted: AgentActivityObservation = { id: 'accepted-before-retire', source: 'acp', createdAt: 100,
    activityState: { run: { runId: 'work-run' }, state: 'working', stateEnteredAt: 100 } }
  const next = { ...h.current(), activityCommit: advanceAgentActivityCommit(undefined, accepted) }
  await h.store.compareAndSwap(h.current(), next)
  await retire(h.store, next)
  const item = agentActivityTimelineItem(sid, accepted)
  await expect(h.store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item })).resolves.toMatchObject({ changed: true })
  await expect(h.store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item: { ...item, id: 'forged', activityState: { run: { runId: 'another-run' }, state: 'working' } } })).rejects.toMatchObject({ code: 'UNKNOWN_AGENT_SESSION' })
  await expect(h.store.applyTimelineMutation({ type: 'update', agentSessionId: sid, itemId: item.id, updatedAt: 200, title: 'Altered archive' })).rejects.toMatchObject({ code: 'UNKNOWN_AGENT_SESSION' })
  const before = await readFile(h.path, 'utf8')
  const fresh = new AgentMuxClient({ store: new AgentMuxFileAgentSessionStore(h.path) }); clients.push(fresh)
  expect((await fresh.sessionHistorySources()).find(source => source.agentSessionId === sid)?.state).toBe('retired')
  expect(projectAgentWorkHistory((await fresh.sessionTimeline(sid)).items).segments[0]?.end).toBe('unknown')
  expect(await readFile(h.path, 'utf8')).toBe(before)
})
