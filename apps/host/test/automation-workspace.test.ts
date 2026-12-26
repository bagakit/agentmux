import { fixturePath, fixtureEpoch, fixtureDay, fixtureClock } from '../../../test/fixture-values.mjs'
import { DatabaseSync } from 'node:sqlite'
import { scopeKey } from '../src/automation-hook-journal.js'
import { fixture, identity, person, ref, source, target } from './helpers/context-heartbeat.js'
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { BatchPlan, BatchPreview, Row } from '@agentmux/automation'
import { AutomationRuntime } from '@agentmux/automation/runtime'
import * as core from '@agentmux/core'
import { automationHomeRef, observeAgent, type AgentMuxRpcCallContext } from '@agentmux/core'
import { ContinuousProgressLoopStore } from '../src/continuous-progress-loop-store.js'
import { ContinuousProgressLoopManager } from '../src/continuous-progress-loop-manager.js'
import { createAutomationPort } from '../src/automation-workspace.js'
import { AgentMuxRpcService } from '../../../packages/core/src/public-rpc-service.js'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { arrangement, workspaceFixture } from './automation-workspace-fixture.js'

const user: AgentMuxRpcCallContext = { transport: 'unix', principal: { kind: 'user', id: 'local-user:' + (process.getuid?.() ?? 'current') } }
const all = { scope: { kind: 'authorized' }, view: 'all' } as const
const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => { vi.restoreAllMocks(); for (const dispose of cleanup.splice(0).reverse()) await dispose() })

async function open(records: Parameters<typeof workspaceFixture>[1], directory?: string, read?: Parameters<typeof workspaceFixture>[2]) {
  const root = directory ?? await mkdtemp(join(tmpdir(), 'automation-workspace-'))
  if (!directory) cleanup.push(() => rm(root, { recursive: true, force: true }))
  const f = await workspaceFixture(root, records, read)
  const service = new AgentMuxRpcService({ coreClients: () => [], automation: f.automation,
    schedules: f.progress, progress: { call: f.progress.callProgress.bind(f.progress) } })
  const stop = async () => { await service.dispose(); await f.stop() }
  cleanup.push(stop)
  return { ...f, service, stop, root,
    list: () => service.call('automation.list', all, user),
    preview: (batchId: string, rows: Row[], action: BatchPreview['action'] = 'pause') =>
      service.call('automation.batch.preview', { action, batchId, items: rows.map(({ ref, basis }, i) => ({ ref, basis, itemId: 'i' + i })) }, user),
    inspect: (batchId: string) => service.call('automation.batch.inspect', { batchId }, user),
    apply: (plan: BatchPlan) => service.call('automation.batch.apply', apply(plan), user)
  }
}

function apply({ batchId, planId, items }: BatchPlan) {
  return { batchId, planId, items: items.filter(i => i.eligibility === 'ready').map(({ itemId }) => ({ itemId, operationId: batchId + '-' + itemId })) }
}

it('changes the original schedule and progress only once and retains older receipts across Host recreation', async () => {
  const progress = arrangement('second')
  delete progress.everyMs
  const f = await open([arrangement('first'), progress])
  const { rows } = await f.list()
  expect(rows.map(row => row.ref.kind)).toEqual(['schedule', 'progress'])
  expect(rows.map(row => row.title)).toEqual(['Every 1 min', 'Continuous progress · every 1 min'])
  expect(JSON.stringify(rows)).not.toMatch(/Reminder|private body/u)
  const plan = await f.preview('pause-both', rows)
  expect(plan.items.map(item => item.eligibility)).toEqual(['ready', 'ready'])
  expect(await f.inspect(plan.batchId)).toBeNull()
  const result = await f.apply(plan)
  expect(result.items.map(item => item.status)).toEqual(['confirmed', 'confirmed'])
  const inspect = await f.service.call('schedule.inspect', { scheduleId: 'first' }, user)
  expect(inspect.schedule).toMatchObject({ revision: 2, status: 'paused', lastMutation: { operationId: 'pause-both-i0', phase: 'settled' } })
  const paused = (await f.list()).rows
  expect(paused.map(row => row.state)).toEqual(['paused', 'paused'])
  const resume = await f.preview('resume-future', paused, 'resume-schedule')
  expect(resume.items.map(item => item.eligibility)).toEqual(['ready', 'denied'])
  expect((await f.apply(resume)).items.map(item => item.status)).toEqual(['confirmed'])
  expect(await f.apply(plan)).toEqual(result)
  expect(f.probes).toEqual([])
  await f.stop()
  cleanup.pop()
  const reopened = await open([], f.root)
  expect(await reopened.inspect(plan.batchId)).toEqual(result)
  expect(await reopened.apply(plan)).toEqual(result)
  expect((await reopened.list()).rows.map(row => row.state)).toEqual(['active', 'paused'])
  expect(reopened.probes).toEqual([])
})

it('rejects altered, expired, unauthorized and foreign plans without accepting work', async () => {
  const f = await open([arrangement('a'), arrangement('b')])
  const { rows } = await f.list()
  const plan = await f.preview('subset', rows)
  const altered = { ...apply(plan), items: [{ itemId: 'extra', operationId: 'another-action' }] }
  await expect(f.service.call('automation.batch.apply', altered, user)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  await expect(f.service.call('automation.batch.apply', apply(plan), { ...user, principal: { kind: 'user', id: 'other' } }))
    .rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  await expect(f.preview('foreign', [{ ...rows[0]!, ref: { ...rows[0]!.ref, hostId: 'other-host' } }]))
    .rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  f.advance(120000)
  await expect(f.apply(plan)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  expect(await f.inspect(plan.batchId)).toBeNull()
  expect((await f.list()).rows.map(row => row.state)).toEqual(['active','active'])
})

it('keeps exactly the accepted subset on concurrent retries and rejects reused operation keys', async () => {
  const f = await open([arrangement('a'), arrangement('b')])
  const plan = await f.preview('same-batch', (await f.list()).rows)
  const subset = { ...plan, items: plan.items.slice(0,1) }
  const mutate = vi.spyOn(f.progress, 'call')
  const receipts = await Promise.all([f.apply(subset), f.apply(subset)])
  expect(receipts.some(r => r.items[0]?.status === 'confirmed')).toBe(true)
  expect(mutate).toHaveBeenCalledTimes(1)
  expect((await f.list()).rows.map(row => row.state)).toEqual(['paused','active'])
  await expect(f.apply(plan)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  const other = apply(await f.preview('collision', (await f.list()).rows))
  other.items[0]!.operationId = apply(subset).items[0]!.operationId
  await expect(f.service.call('automation.batch.apply', other, user)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  expect(await f.inspect('collision')).toBeNull()
  expect(mutate).toHaveBeenCalledTimes(1)
})

it('rechecks version, target and the next occurrence, never following a same-named replacement', async () => {
  const f = await open([arrangement('first'), arrangement('second'), arrangement('third')])
  const paused = await f.preview('changed', (await f.list()).rows)
  await f.progress.call('schedule.pause', { scheduleId: 'first', operationId: 'from-session', expectedRevision: 1 }, user)
  f.agents.set('original-second', 'replacement')
  expect((await f.apply(paused)).items.map(item => item.status)).toEqual(['conflict', 'unknown', 'confirmed'])
  const resume = await f.preview('expired-occurrence', (await f.list()).rows, 'resume-schedule')
  f.advance(60000)
  const result = await f.apply(resume)
  expect(result.items.map(item => item.reasonCode)).toEqual(['may-deliver','may-deliver'])
  expect((await f.list()).rows.map(row => row.state)).toEqual(['paused', 'active', 'paused'])
  expect(f.probes).toEqual([])
})

it.each(['before', 'after'] as const)('requires a settled owner receipt if storage fails %s commit', async fault => {
  const f = await open([arrangement('original')])
  const plan = await f.preview('fault', (await f.list()).rows)
  const save = f.store.save.bind(f.store)
  vi.spyOn(f.store, 'save').mockImplementation(async (...args) => {
    const settling = args[3] !== undefined
    if (settling && fault === 'before') throw new Error('lost transaction')
    await save(...args)
    if (settling) throw new Error('lost acknowledgement')
  })
  const status = fault === 'before' ? 'unknown' : 'confirmed'
  expect((await f.apply(plan)).items[0]?.status).toBe(status)
  expect((await f.list()).rows[0]?.state).toBe('paused')
  const stored = (await f.store.load())[0]!
  expect(stored.lastMutation).toMatchObject({ operationId: 'fault-i0', phase: fault === 'before' ? 'prepared' : 'settled' })
  expect((await f.inspect(plan.batchId))?.items[0]?.status).toBe(status)
  expect(f.probes).toEqual([])
})

it('surfaces Goal, recording and event rules through their original owners without collecting or disclosing private data', async () => {
  // Keep the runner attached. Its independent timer must not start a poll
  // while a slow inventory request is proving that it never collects.
  const c = fixture(true, 'private-account', undefined, undefined, new AutomationRuntime(() => 0))
  c.host.runner.start({ resource: async () => ({ path: '/private' }), threads: { validateDestination: async () => {} } as never })
  await c.grant(ref.subscriptionId, 'private-room')
  await c.set(true)
  await c.host.automationHooks.call('automation.hook', { ...ref, target, enabled: true,
    rule: { event: 'group', prompt: 'private event instruction', thread: 'shared', debounceMs: 1000, maxWaitMs: 5000, revision: 0 } }, person)
  const goal = arrangement('goal', { status: 'paused', taskSource: { kind: 'goal', goalId: 'goal-1', alignmentRevision: 1 },
    initialDelivery: { operationId: 'create-goal', prompt: 'private goal', state: 'confirmed', startedAt: 1,
      condition: { expectedRun: { runId: 'run' }, afterSubmissionId: null } } })
  delete goal.everyMs
  const sharing = vi.fn(c.host.readSharing)
  const f = await open([goal], undefined, sharing)
  const page = await f.list()
  expect(page.rows.map(row => row.ref.kind)).toEqual(['progress', 'recording', 'event'])
  expect(page.rows[0]).toMatchObject({ origin: 'goal', goalId: 'goal-1' })
  const scoped = await f.service.call('automation.list', { ...all, scope: { kind: 'mote', id: automationHomeRef(target.spaceId) } }, user)
  expect(scoped.rows).toEqual(page.rows.slice(1))
  const plan = await f.preview('protected', page.rows)
  expect(plan.items.map(item => item.eligibility)).toEqual(['managed','denied','denied'])
  expect(JSON.stringify(page)).not.toContain('private')
  const requests = page.rows.map((row, i) => rename(row, ['Review', 'Archive', 'Escalation'][i]!, 'name-' + i))
  sharing.mockClear()
  for (const request of requests) await f.service.call('automation.rename', request, user)
  expect(sharing.mock.calls).toEqual([['', ref.subscriptionId], ['', ref.subscriptionId]])
  expect((await f.list()).rows).toEqual(page.rows.map((row, i) => ({ ...row, title: requests[i]!.title })))
  const search = await f.service.call('automation.list', { ...all, query: 'escalation' }, user)
  expect(search.rows).toMatchObject([{ ref: page.rows[2]!.ref, title: 'Escalation', ruleLabel: 'group' }])
  expect(c.collect).not.toHaveBeenCalled()
  expect(c.send).not.toHaveBeenCalled()
})

it('reads each event Agent binding once on the authorized page and retains events with unknown identities', async () => {
  const owner = await rpcOwnerFixture(['alice', 'bob'])
  cleanup.push(owner.close)
  const { agentId: a } = await owner.client.retainAgentIdentity('alice')
  const { agentId: b } = await owner.client.retainAgentIdentity('bob')
  const c = fixture(true, undefined, undefined, undefined, new AutomationRuntime(() => 0))
  c.host.runner.start({ resource: async () => ({ path: '/private' }), threads: { validateDestination: async () => {} } as never })
  for (const [subscriptionId, agentId] of [['a', a], ['b', a], ['c', b], ['d', 'missing'], ['e', null]] as const) {
    await c.grant(subscriptionId, subscriptionId)
    await c.host.automationHooks.call('automation.hook', { subscriptionId, target, enabled: true,
      rule: { event: 'group', prompt: 'private event', debounceMs: 0, maxWaitMs: 5000, revision: 0,
        destination: agentId ? { kind: 'agent', agentId } : { kind: 'thread', threadId: a } } }, person)
  }
  const store = ContinuousProgressLoopStore.forUserData(owner.root)
  await store.save([arrangement('saved', { targetAgentId: a })])
  const observe = vi.fn(async () => { throw Error('Unexpected observation') })
  const progress = new ContinuousProgressLoopManager(store, async () => { throw Error('Unexpected delivery') }, () => 100, observe)
  cleanup.push(() => progress.stop())
  await progress.start()
  const read = vi.spyOn(owner.client, 'readAgentIdentity')
  const retain = vi.spyOn(owner.client, 'retainAgentIdentity')
  const automation = createAutomationPort({ progress, store, readSharing: c.host.readSharing,
    readAgentIdentity: id => owner.client.readAgentIdentity(id) })
  const service = new AgentMuxRpcService({ coreClients: owner.coreClients, automation })
  cleanup.push(() => service.dispose())
  const query = { ...all, kind: 'event', limit: 2 } as const
  await expect(service.call('automation.list', query, { ...user, principal: { kind: 'user', id: 'other' } }))
    .rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(read).not.toHaveBeenCalled()
  const first = await service.call('automation.list', query, user)
  expect(first.rows.map(row => row.agentSessionId)).toEqual(['alice', 'alice'])
  expect(read.mock.calls).toEqual([[a]])
  expect(first.nextCursor).toBeTruthy()
  const second = await service.call('automation.list', { ...query, cursor: first.nextCursor! }, user)
  expect(second.rows.map(row => row.agentSessionId)).toEqual(['bob', undefined])
  expect(read.mock.calls).toEqual([[a], [b], ['missing']])
  read.mockClear().mockRejectedValueOnce(Error('Identity unavailable'))
  const page = await service.call('automation.list', all, user)
  expect(read.mock.calls).toEqual([[a], [b], ['missing']])
  expect(page.rows.find(row => row.ref.kind === 'schedule')?.agentSessionId).toBe('original-saved')
  const events = page.rows.filter(row => row.ref.kind === 'event')
  expect(events.map(row => row.agentSessionId)).toEqual([undefined, undefined, 'bob', undefined, undefined])
  expect(events.slice(0, 2)).toEqual(first.rows.map(({ agentSessionId, ...row }) => row))
  expect(events.at(-1)?.target).toMatchObject({ kind: 'thread', id: a })
  read.mockClear()
  const recovered = await service.call('automation.list', all, user)
  expect(read.mock.calls).toEqual([[a], [b], ['missing']])
  expect(recovered.rows[0]).toMatchObject({ agentSessionId: 'original-saved', currentAgentSessionId: 'alice' })
  expect(recovered.rows[0]?.basis).toBe(page.rows[0]?.basis)
  expect(JSON.stringify(page)).not.toContain('private event')
  expect(retain).not.toHaveBeenCalled()
  expect(observe).not.toHaveBeenCalled()
  expect(c.collect).not.toHaveBeenCalled()
  expect(c.send).not.toHaveBeenCalled()
  expect(owner.inner.kernel.input).not.toHaveBeenCalled()
})

it('reads moved, skipped and accepted slots without forecasting unsettled input or exposing its contents', async () => {
  const edited = arrangement('edited', { lastOccurrenceAt: 50, nextCheckAt: 30_100, occurrenceOverrides: {
    anchorAt: 60_100, entries: [{ originalAt: 300_100, at: 30_100 }, { originalAt: 120_100, at: null }],
  } })
  const id = 'scheduled/pending/60100'
  const pending = arrangement('pending', { threadSpace: target, workspacePath: target.expectedResource.workspacePath,
    pendingCompletion: { id, operationId: id, threadInput: null, prompt: 'private instruction' } })
  delete pending.futureIntentId
  const progress = arrangement('progress')
  delete progress.everyMs
  const f = await open([edited, pending, arrangement('unknown', { lastOutcome: 'unknown' }), progress])
  const write = vi.spyOn(f.store, 'save')
  const unchanged = await f.list()
  const window = { from: 50, to: 240_100 }
  const page = await f.service.call('automation.list', { ...all, window }, user)
  expect(page.rows.map(({ occurrences, forecastBlocked, ...row }) => row)).toEqual(unchanged.rows)
  expect(page.rows[0]?.occurrences).toEqual([
    { scheduleId: 'edited', revision: 1, at: 50, kind: 'last-accepted' },
    { scheduleId: 'edited', revision: 1, at: 30_100, kind: 'next-due', originalAt: 300_100 },
    { scheduleId: 'edited', revision: 1, at: 60_100, kind: 'projected', repeat: { everyMs: 60_000, count: 1 } },
    { scheduleId: 'edited', revision: 1, at: 120_100, kind: 'skipped' },
    { scheduleId: 'edited', revision: 1, at: 180_100, kind: 'projected', repeat: { everyMs: 60_000, count: 1 } },
  ])
  expect(page.rows.map(row => row.forecastBlocked)).toEqual([false, true, true, undefined])
  for (const [i, scheduleId] of ['pending', 'unknown'].entries()) {
    expect(page.rows[i + 1]?.state).toBe('active')
    expect(page.rows[i + 1]?.occurrences).toEqual([{ scheduleId, revision: 1, at: 60_100, kind: 'next-due' }])
  }
  expect(page.rows[3]).not.toHaveProperty('occurrences')
  expect(JSON.stringify(page)).not.toMatch(/private|Reminder|workspace|threadInput|overrides|configured/iu)
  expect(write).not.toHaveBeenCalled()
  expect(f.probes).toEqual([])
})

it('keeps a published assignment bound to its coordinating Mote without exposing members', async () => {
  const peer = { ...target, spaceId: 'private-peer' }
  const draft = arrangement('dispatch', {
    workspacePath: target.expectedResource.workspacePath,
    moteWork: { kind: 'direct', mote: target, peer }, lastOccurrenceAt: 50,
    lastMotePublication: { operationId: 'scheduled/dispatch/50', conversationId: 'private-chat', messageId: 'private-post', occurrenceAt: 50 },
  })
  delete draft.futureIntentId
  delete draft.targetAgentId
  const f = await open([draft])
  const read = (from: number) => f.service.call('automation.list', { ...all, window: { from, to: 90_000 } }, user)
  const result = await read(50)
  expect(result.rows[0]).toMatchObject({ target: { kind: 'mote', id: automationHomeRef(target.spaceId) },
    assignment: { kind: 'direct', publishedAt: 50 } })
  expect(JSON.stringify(result)).not.toContain('private-')
  expect((await read(51)).rows[0]?.assignment).toEqual({ kind: 'direct' })
  expect((await f.list()).rows[0]).not.toHaveProperty('assignment')
})

it('finds input awaiting confirmation before the first tick in a windowed attention query over RPC', async () => {
  const f = await open((['input-unconfirmed', 'manual', 'preparation'] as const).map(reason =>
    arrangement(reason, { status: 'paused', pause: { reason }, lastOutcome: 'unknown' })))
  const server = new core.AgentMuxControlServer({ socketPath: join(f.root, 'list.sock'), coreClients: () => [], automation: f.automation })
  await server.start()
  cleanup.push(() => server.stop())
  const rpc = await core.connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  cleanup.push(async () => rpc.dispose())
  const input = { ...all, window: { from: 0, to: 90_000 } }
  const page = await rpc.call('automation.list', input)
  expect(page.rows.map(row => row.inputUnconfirmed)).toEqual([true, undefined, undefined])
  expect(page.rows[0]).toMatchObject({ forecastBlocked: true, occurrences: [{ kind: 'next-due', at: 60_100 }] })
  const attention = await rpc.call('automation.list', { ...input, view: 'attention' })
  expect(attention.rows).toEqual([page.rows[0], page.rows[2]])
  vi.spyOn(core, 'projectScheduleOccurrences').mockImplementationOnce(() => { throw new Error('Calendar unavailable') })
  const first = { ...input, view: 'attention', limit: 1 } as const
  const partial = await rpc.call('automation.list', first)
  expect(partial.rows).toMatchObject([{ ref: { scheduleId: 'input-unconfirmed' }, inputUnconfirmed: true, forecastBlocked: true }])
  expect(partial.rows[0]).not.toHaveProperty('occurrences')
  expect(partial.coverage).toContainEqual({ source: 'timing', state: 'partial', issue: 'schedule-occurrences-unconfirmed' })
  expect(partial.nextCursor).toBeTruthy()
  expect((await rpc.call('automation.list', { ...first, cursor: partial.nextCursor! })).rows).toEqual([page.rows[2]])
  expect((await rpc.call('automation.list', { ...input, view: 'latest' })).rows).toEqual([])
  const inventory = await rpc.call('automation.list', all)
  expect(inventory.rows[0]).not.toHaveProperty('inputUnconfirmed')
  expect((await rpc.call('automation.list', { ...all, view: 'attention' })).rows).toEqual([inventory.rows[2]])
  expect(f.probes).toEqual([])
})

it('keeps the inventory and confirmed calendar rows when one timezone becomes unavailable', async () => {
  const { everyMs, ...daily } = arrangement('daily', { calendar: { kind: 'daily', time: fixtureClock(9, 0), timezone: 'UTC',
    policies: { gap: 'skip', fold: 'earlier', monthEnd: 'clamp', overdue: 'latest' } } })
  const f = await open([daily, arrangement('ready')])
  const source = f.progress.timingSource()!
  const saved = source.scheduleCandidates.bind(source)
  const fault = vi.spyOn(source, 'scheduleCandidates').mockImplementation(function *(...args) {
    for (const { record, ordinal } of saved(...args)) {
      yield { ordinal, record: record.calendar
        ? { ...record, calendar: { ...record.calendar, timezone: 'Unavailable/Zone' } } : record }
    }
  })
  const query = { ...all, window: { from: 0, to: 86_400_000 } }
  const before = await f.list()
  const partial = await f.service.call('automation.list', query, user)
  expect(partial.coverage).toContainEqual({ source: 'timing', state: 'partial', issue: 'schedule-occurrences-unconfirmed' })
  expect(partial.rows[0]).toEqual({ ...before.rows[0], forecastBlocked: true })
  expect(partial.rows[1]?.occurrences?.[0]).toMatchObject({ scheduleId: 'ready', at: 60_100 })
  fault.mockRestore()
  const restored = await f.service.call('automation.list', query, user)
  expect(restored.coverage).toContainEqual({ source: 'timing', state: 'complete' })
  expect(restored.rows[0]?.occurrences?.[1]).toMatchObject({ scheduleId: 'daily', kind: 'projected', at: 9 * 3_600_000 })
  expect(restored.rows[1]).toEqual(partial.rows[1])
  expect(f.probes).toEqual([])
})

it.each([4, 1024])('projects only the returned calendar page among %i schedules and binds its window', async count => {
  const records = Array.from({ length: count }, (_, i) => arrangement('row-' + i, { nextCheckAt: 60_000 + count - i }))
  records.push(arrangement('pending', { status: 'paused', pause: { reason: 'input-unconfirmed' } }))
  const f = await open(records)
  const metadata = vi.spyOn(f.store, 'readReceipt')
  const project = vi.spyOn(core, 'projectScheduleOccurrences')
  const read = vi.spyOn(f.progress.timingSource()!, 'get')
  const window = { from: 0, to: 50 * 86_400_000 }
  const input = { ...all, limit: 2, window }
  await f.service.call('automation.list', { ...all, limit: 2 }, user)
  expect(project).not.toHaveBeenCalled()
  const start = performance.now()
  const first = await f.service.call('automation.list', input, user)
  const cursor = first.nextCursor!
  expect(cursor).toBeTruthy()
  await expect(f.service.call('automation.list', { ...input, cursor, window: { ...window, from: 1 } }, user))
    .rejects.toMatchObject({ code: 'SCHEDULE_LIST_SCOPE_CHANGED' })
  const next = await f.service.call('automation.list', { ...input, cursor }, user)
  const upcoming = await f.service.call('automation.list', { ...input, view: 'upcoming' }, user)
  const attention = await f.service.call('automation.list', { ...input, view: 'attention' }, user)
  expect(attention.rows).toMatchObject([{ ref: { scheduleId: 'pending' }, inputUnconfirmed: true }])
  const projected = project.mock.calls.flatMap(([records]) => records.map(record => record.loopId))
  expect(projected).toEqual(['row-0', 'row-1', 'row-2', 'row-3', 'row-' + (count - 1), 'row-' + (count - 2), 'pending'])
  expect(metadata).toHaveBeenCalledOnce()
  expect(read).not.toHaveBeenCalled()
  for (const row of [...first.rows, ...next.rows, ...upcoming.rows]) {
    expect(row.occurrences).toHaveLength(2)
    expect(row.occurrences?.[1]?.repeat).toEqual({ everyMs: 60_000, count: 71_998 })
  }
  console.log(JSON.stringify({ probe: 'automation-calendar', count, projected: projected.length,
    upcomingBytes: Buffer.byteLength(JSON.stringify(upcoming)), ms: performance.now() - start }))
})

it('pages the original owner with bounded reads and binds the continuation to its query', async () => {
  const records = Array.from({ length: 1024 }, (_, i) => arrangement('row-' + i,
    { prompt: '🕙'.repeat(62) + '\nprivate body', nextCheckAt: 60000 + (1023 - i) }))
  const f = await open(records)
  const source = f.progress.timingSource()!
  const saved = source.scheduleCandidates.bind(source)
  let visits = 0
  vi.spyOn(source, 'scheduleCandidates').mockImplementation(function *(...args) {
    for (const candidate of saved(...args)) { visits++; yield candidate }
  })
  const start = performance.now()
  const page = await f.service.call('automation.list', { ...all, limit: 8 }, user)
  const second = await f.service.call('automation.list', { ...all, limit: 8, cursor: page.nextCursor! }, user)
  const ms = performance.now() - start
  expect(visits).toEqual(18)
  expect(second.rows[0]?.ref).toMatchObject({ scheduleId: 'row-8' })
  expect(JSON.stringify(page)).not.toContain('🕙')
  expect(page.rows.map(row => row.ref)).toEqual(records.slice(0, 8).map(({ loopId }) =>
    ({ kind: 'schedule', hostId: 'local', scheduleId: loopId })))
  await expect(f.service.call('automation.list', { ...all, limit: 8, cursor: page.nextCursor!, query: 'changed' }, user))
    .rejects.toMatchObject({ code: 'SCHEDULE_LIST_SCOPE_CHANGED' })
  const upcomingStart = performance.now()
  const upcoming = await f.service.call('automation.list', { ...all, view: 'upcoming', limit: 8 }, user)
  expect(upcoming.rows[0]?.ref).toMatchObject({ scheduleId: 'row-1023' })
  console.log(JSON.stringify({ probe: 'automation-rpc', records: records.length, naturalPageMs: ms, visited: visits - records.length,
    upcomingMs: performance.now() - upcomingStart, payloadBytes: Buffer.byteLength(JSON.stringify(page)) }))
})

it.each(['finish', 'abort'] as const)('keeps queued items pending until the active owner can %s', async end => {
  const f = await open([arrangement('a'), arrangement('b')])
  const plan = await f.preview('in-flight', (await f.list()).rows)
  const barrier = Promise.withResolvers<void>(), started = Promise.withResolvers<void>()
  const save = f.store.save.bind(f.store)
  vi.spyOn(f.store, 'save').mockImplementationOnce(async (...args) => {
    started.resolve()
    await barrier.promise
    return save(...args)
  })
  const controller = new AbortController()
  const result = f.service.call('automation.batch.apply', apply(plan), { ...user, signal: controller.signal })
  try {
    await started.promise
    expect((await f.inspect(plan.batchId))?.items.map(item => item.status)).toEqual(['pending','pending'])
    expect((await f.apply(plan)).items.map(item => item.status)).toEqual(['pending','pending'])
    if (end === 'abort') controller.abort()
  } finally { barrier.resolve() }
  if (end === 'abort') await expect(result).rejects.toThrow()
  else await result
  const final = await f.inspect(plan.batchId)
  expect(final?.items.map(item => item.status)).toEqual(['confirmed', end === 'abort' ? 'unsubmitted' : 'confirmed'])
  expect((await f.list()).rows[1]?.state).toBe(end === 'abort' ? 'active' : 'paused')
})

it('does not attach the previous submission to a blocked new claim or its durable snapshot', async () => {
  const root = await mkdtemp(join(tmpdir(), 'automation-claim-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const store = ContinuousProgressLoopStore.forUserData(root)
  const { everyMs, targetAgentId, futureIntentId, ...record } = arrangement('continuation', { nextCheckAt: 100 })
  await store.save([record])
  let now = 100, sent = 0
  const claimed = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const preparing = Promise.withResolvers<void>(), submit = Promise.withResolvers<void>()
  const progress = new ContinuousProgressLoopManager(store, async () => {
    if (sent === 1) { preparing.resolve(); await submit.promise }
    sent++
    return 'sent'
  }, () => now, async (loop, tickId) => {
    if (sent === 1) { claimed.resolve(); await release.promise }
    const status = { state: 'done' as const, source: 'native-hook' as const, observedAt: now - 1 }
    return { session: { ...loop, run: { runId: 'fixture-run' }, semanticStatus: status }, tickId, now,
      inputByte: 0, inputOccupied: false, observation: observeAgent({ process: 'running', status,
        timelineCapability: 'complete-events', awaitingRequest: false, terminalCapabilityUnverified: false }, now) }
  })
  const automation = createAutomationPort({ store, progress, now: () => now })
  cleanup.push(() => progress.stop())
  await progress.start()
  const last = async () => (await automation.call('automation.list', all, user)).rows[0]?.last
  await progress.check(now)
  const first = await last()
  expect(first).toMatchObject({ at: 100, kind: 'submitted' })
  now += 60000
  const next = progress.check(now)
  try {
    await claimed.promise
    const second = await last()
    expect(second).toMatchObject({ at: now, kind: 'unknown' })
    expect(second?.occurrenceRef).not.toEqual(first?.occurrenceRef)
    const saved = await store.load()
    const restored = await open(saved)
    expect((await restored.list()).rows[0]?.last).toEqual(second)
    release.resolve()
    await preparing.promise
    expect(await last()).toEqual(second)
    expect((await store.load())[0]?.pendingCompletion?.operationId).toBe(second?.occurrenceRef)
  } finally { release.resolve(); submit.resolve(); await next }
  expect(sent).toBe(2)
  expect(await last()).toMatchObject({ at: now, kind: 'submitted' })
})

it('keeps weekdays distinct without using prompts as display titles', async () => {
  const weekly = (weekday: number) => {
    const { everyMs, ...loop } = arrangement('weekly-' + weekday, { prompt: 'private first line' })
    return { ...loop, calendar: { kind: 'weekly' as const, weekday, time: fixtureClock(9, 0), timezone: 'UTC',
      policies: { gap: 'skip', fold: 'earlier', monthEnd: 'clamp', overdue: 'latest' } as const } }
  }
  const f = await open([weekly(1),weekly(5)])
  const page = await f.list()
  expect(page.rows.map(row => row.ruleLabel)).toEqual([`weekly Mon ${fixtureClock(9, 0)} UTC`,`weekly Fri ${fixtureClock(9, 0)} UTC`])
  expect(page.rows.map(row => row.title)).toEqual([`Weekly · Mon ${fixtureClock(9, 0)}`,`Weekly · Fri ${fixtureClock(9, 0)}`])
  expect(JSON.stringify(page)).not.toContain('private first line')
})

it('pages the hook directory without reading unrelated message history, even when an archive is damaged', async () => {
  const context = fixture(true)
  await context.grant()
  await context.set(true)
  const archive = { ...source, channelId: 'past' }
  await context.host.owner.call('context.source', { source: archive, enabled: false, retention: 'full' }, person)
  await context.host.owner.call('context.subscribe', {
    subscriptionId: 'archive', target, userId: 'local', source: archive,
    scope: { read: 'full', range: { from: 1000, to: 2000 } }
  }, person)
  const owner = await open([arrangement('first-page')], undefined, context.host.readSharing)
  const read = async () => {
    const trace = vi.spyOn(DatabaseSync.prototype, 'prepare')
    try {
      const first = await owner.service.call('automation.list', { ...all, limit: 1 }, user)
      expect(first.rows[0]?.ref).toMatchObject({ scheduleId: 'first-page' })
      expect(first.nextCursor).toBeTruthy()
      const page = await owner.service.call('automation.list', { ...all, limit: 1, cursor: first.nextCursor! }, user)
      const queries = trace.mock.calls.map(([sql]) => sql)
      expect(queries.some(sql => /\bsubscriptions\b/iu.test(sql))).toBe(true)
      expect.soft(queries.filter(sql => /\b(?:personal_|past_)?signals\b/iu.test(sql))).toEqual([])
      expect(page.coverage).toContainEqual({ source: 'subscriptions', state: 'complete' })
      expect(page.rows).toMatchObject([{ ref: { kind: 'recording', subscriptionId: ref.subscriptionId }, state: 'active' }])
      expect(page.nextCursor).toBeUndefined()
      return page.rows
    } finally { trace.mockRestore() }
  }
  const before = await read()
  const database = new DatabaseSync(context.path)
  try {
    const channel = database.prepare("SELECT source FROM subscriptions WHERE id='archive'").get()!.source!
    database.prepare(`WITH RECURSIVE series(num) AS (VALUES(1) UNION ALL SELECT num+1 FROM series WHERE num<8192)
      INSERT INTO personal_signals(seq,source,native,data) SELECT num,?,num,json_object('at',1) FROM series`).run(channel)
    expect(await read()).toEqual(before)
    database.prepare("INSERT INTO personal_signals(seq,source,native,data) VALUES(8193,?,'last','invalid')").run(channel)
    // Time indexes can skip unreadable rows. Address the damaged record itself.
    await expect(context.host.owner.call('context.item', { source: archive, sequence: 8193 }, person))
      .rejects.toThrow(SyntaxError)
    expect(await read()).toEqual(before)
    expect(context.collect).not.toHaveBeenCalled()
    expect(context.send).not.toHaveBeenCalled()
  } finally { database.close() }
})

it('keeps missing timing coverage across subscription pages until a fresh inventory', async () => {
  const context = fixture(true)
  await context.grant()
  await context.set(true)
  const template = context.host.readSharing('').items[0]!
  const owner = await open([arrangement('recovered')], undefined, after => ({
    items: ['first', 'second'].filter(id => id > after).map(subscriptionId => ({
      ...template, subscription: { ...template.subscription, subscriptionId }
    })), next: null, latestRecording: () => undefined, latestEvent: () => undefined
  }))
  vi.spyOn(owner.progress, 'timingSource').mockReturnValueOnce(undefined)
  const query = { ...all, limit: 1 }
  const first = await owner.service.call('automation.list', query, user)
  expect(first.coverage).toContainEqual({ source: 'timing', state: 'unavailable' })
  expect(first.nextCursor).toBeTruthy()
  const last = await owner.service.call('automation.list', { ...query, cursor: first.nextCursor! }, user)
  expect(last.nextCursor).toBeUndefined()
  expect(last.rows).toMatchObject([{ ref: { subscriptionId: 'second' } }])
  expect(last.coverage).toEqual(first.coverage)
  const fresh = await owner.list()
  expect(fresh.rows.map(row => row.ref.kind)).toEqual(['schedule', 'recording', 'recording'])
  expect(fresh.coverage).toContainEqual({ source: 'timing', state: 'complete' })
})

it('continues within a grant without rescanning earlier subscription pages', async () => {
  const c = fixture(true)
  await c.grant()
  await c.set(true)
  const template = c.host.readSharing('').items[0]!
  const grant = (n: number) => 'sub-' + String(n).padStart(3,'0')
  const read = vi.fn((after: string) => {
    const start = after ? Number(after.slice(4)) + 1 : 0
    const items = Array.from({ length: 10 }, (_, i) => ({ ...template,
      subscription: { ...template.subscription, subscriptionId: grant(start + i) } }))
    return { items, next: grant(start + 9), latestRecording: () => undefined, latestEvent: () => undefined }
  })
  const f = await open([], undefined, read)
  let cursor: string | undefined
  for (let page = 0; page < 20; page++) {
    const next = await f.service.call('automation.list', { ...all, limit: 8, ...(cursor && { cursor }) }, user)
    expect(next.rows[0]?.ref).toMatchObject({ subscriptionId: grant(page * 8) })
    cursor = next.nextCursor
  }
  expect(read).toHaveBeenCalledTimes(20)
  expect(read.mock.calls.at(-1)?.[0]).toBe(grant(150))
})

it('uses opaque Home references instead of directory-backed Space paths', async () => {
  const c = fixture(true)
  const ownerPath = ['', 'workspace', 'mote', 'owner'].join('/')
  const spaceId = JSON.stringify(['local', ownerPath])
  const home = { ...target, spaceId }
  await c.grant(ref.subscriptionId, 'room', home)
  await c.set(true,ref.subscriptionId,home)
  const f = await open([], undefined, c.host.readSharing)
  const page = await f.list()
  expect(JSON.stringify(page)).not.toContain(ownerPath)
  const id = automationHomeRef(spaceId)
  expect(page.rows[0]).toMatchObject({ target: { kind: 'mote', id, label: 'Mote' }, homeRef: id })
  const scoped = (id: string) => f.service.call('automation.list', { ...all, scope: { kind: 'mote', id } }, user)
  expect((await scoped(id)).rows).toEqual(page.rows)
  expect((await scoped(spaceId)).rows).toEqual([])
})

it('bounds previews, persists only the selected receipt and keeps duplicate calls read-only', async () => {
  const f = await open([arrangement('one', { prompt: 'sensitive'.repeat(4000) }), arrangement('two')])
  const snapshot = () => f.store.readReceipt(db => {
    const pages = Number(db.prepare('PRAGMA page_count').get()!.page_count)
    const size = Number(db.prepare('PRAGMA page_size').get()!.page_size)
    const stored = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='automation_items'").get()
    const items = stored ? db.prepare('SELECT * FROM automation_items ORDER BY rowid').all() : []
    return { bytes: pages * size, items }
  })
  const before = await snapshot()
  const { rows } = await f.list()
  const plans: BatchPlan[] = []
  const writer = vi.spyOn(f.store, 'writeBatch')
  for (let n = 0; n < 33; n++) plans.push(await f.preview('preview-' + n,rows))
  await expect(f.apply(plans[0]!)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  expect(writer).not.toHaveBeenCalled()
  expect(await snapshot()).toEqual(before)
  const plan = { ...plans[1]!, items: plans[1]!.items.slice(0,1) }
  const accepted = await f.apply(plan)
  const saved = (await snapshot())!
  expect(saved.items).toHaveLength(1)
  expect(JSON.stringify(saved.items)).not.toMatch(/sensitive|fixture/u)
  writer.mockClear()
  for (let i = 0; i < 20; i++) expect(await f.apply(plan)).toEqual(accepted)
  expect(writer).not.toHaveBeenCalled()
  expect(await snapshot()).toEqual(saved)
  console.log(JSON.stringify({ probe: 'automation-receipt', previews: plans.length, duplicates: 20,
    originalBytes: before!.bytes, acceptedBytes: saved.bytes, receiptBytes: Buffer.byteLength(JSON.stringify(saved.items)) }))
})

it('keeps first preparation failures actionable without fabricating a tick or flagging manual pauses', async () => {
  const f = await open([
    arrangement('not-ready', { status: 'paused', pause: { reason: 'preparation' }, lastOutcome: 'unknown' }),
    arrangement('manual', { status: 'paused', pause: { reason: 'manual' } }),
  ])
  const attention = await f.service.call('automation.list', { ...all, view: 'attention' }, user)
  expect(attention.rows).toMatchObject([{ state: 'paused', issue: 'preparation-unconfirmed', ref: { scheduleId: 'not-ready' } }])
  expect(attention.rows[0]?.last).toBeUndefined()
  expect((await f.service.call('automation.list', { ...all, view: 'latest' }, user)).rows).toEqual([])
  expect(f.probes).toEqual([])
})

it('retains healthy rows and marks an unrepresentable saved deadline for repair', async () => {
  const broken = arrangement('far', { nextCheckAt: 8_700_000_000_000_000, afterMs: 8_700_000_000_000_000 })
  delete broken.everyMs
  const f = await open([broken, arrangement('ready')])
  const page = await f.list()
  expect(page.rows).toMatchObject([{ issue: 'invalid-time' }, { nextEligibleAt: 60100 }])
  expect(page.rows[0]?.nextEligibleAt).toBeUndefined()
  expect((await f.service.call('automation.list', { ...all, view: 'upcoming' }, user)).rows).toEqual([page.rows[1]])
  expect((await f.service.call('automation.list', { ...all, view: 'attention' }, user)).rows).toEqual([page.rows[0]])
  expect(f.probes).toEqual([])
})

it('reads only the selected Agent across execution Hosts even on a sparse or absent match', async () => {
  const f = await open([...Array.from({ length: 1024 }, (_, n) => arrangement('unrelated-' + n)),
    arrangement('one', { targetAgentId: 'wanted' }), arrangement('two', { hostId: 'worker', targetAgentId: 'wanted' })])
  const timing = f.progress.timingSource()!
  const original = timing.scheduleCandidates.bind(timing)
  let visits = 0
  vi.spyOn(timing, 'scheduleCandidates').mockImplementation(function *(...args) {
    for (const entry of original(...args)) { visits++; yield entry }
  })
  const read = (id: string, cursor?: string) => f.service.call('automation.list', {
    scope: { kind: 'agent', id }, kind: 'schedule', view: 'all', limit: 1, ...(cursor && { cursor }),
  }, user)
  const first = await read('wanted')
  expect(first.rows).toMatchObject([{ ref: { scheduleId: 'one' } }])
  expect(first.nextCursor).toBeTruthy()
  expect(visits).toBe(2)
  expect((await read('wanted',first.nextCursor)).rows).toMatchObject([{ ref: { scheduleId: 'two' }, targetHostId: 'worker' }])
  expect((await read('absent')).rows).toEqual([])
  expect(visits).toBe(3)
  expect(f.probes).toEqual([])
})

it('keeps the last heartbeat recording when a newer event executes on the same subscription', async () => {
  const c = fixture(true, undefined, undefined, undefined, new AutomationRuntime(() => 0))
  await c.grant()
  await c.set(true)
  c.batch('first')
  await c.sync()
  await c.tick('first-heartbeat')
  const f = await open([], undefined, c.host.readSharing)
  const latest = async () => (await f.service.call('automation.list', { ...all, view: 'latest' }, user)).rows
  const [recording] = await latest()
  expect(recording?.last?.kind).toBe('recorded')
  c.host.runner.start({ resource: async () => ({ path: '/private' }), threads: { validateDestination: async () => {} } as never })
  await c.host.automationHooks.call('automation.hook', { ...ref, target, enabled: true,
    rule: { event: 'group', prompt: 'Review', thread: 'shared', debounceMs: 30000, maxWaitMs: 40000, revision: 0 } }, person)
  c.collect.mockResolvedValueOnce({ cursor: 'two', more: false, events: [
    { id: 'second', senderId: 'other', kind: 'text', text: 'second', automationEvent: 'group', at: Date.now() },
  ] })
  await c.host.runner.poll()
  const rows = await latest()
  expect(rows.find(row => row.ref.kind === 'event')?.last).toBeDefined()
  expect(rows.find(row => row.ref.kind === 'recording')?.last).toEqual(recording!.last)
  expect(c.send).not.toHaveBeenCalled()
})

it('seeks one head per schedule for sparse and absent recordings, even across retired event rules', async () => {
  const c = fixture(true)
  await c.grant()
  await c.set(true)
  await c.host.automationHooks.call('automation.hook', { ...ref, target, enabled: true,
    rule: { event: 'group', prompt: 'Review', thread: 'shared', debounceMs: 30000, maxWaitMs: 40000, revision: 0 } }, person)
  const db = new DatabaseSync(c.path)
  try {
    const burst = (start: number) => {
      db.prepare(`WITH RECURSIVE series(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM series WHERE n<4096)
        INSERT INTO context_ready(scope,at,subscription,schedule,submission,through)
        SELECT ?,?+n,subscription,CASE WHEN n%2=0 THEN id ELSE 'retired-rule' END,?+n,n
        FROM series CROSS JOIN hook_rules`).run(scopeKey(target,identity.moteId),start,start)
      db.prepare(`INSERT INTO hook_batches(id,rule,event,revision,status,due,size,threadId,agentSessionId)
        SELECT id,schedule,'group',1,'accepted',0,1,'thread','original' FROM context_ready WHERE at>? AND at<=?`).run(start,start+4096)
    }
    burst(0)
    const f = await open([], undefined, c.host.readSharing)
    const read = async (kind: 'recording' | 'event', scope: typeof all.scope | {kind:'agent';id:string} = all.scope) => {
      const trace = vi.spyOn(DatabaseSync.prototype,'prepare')
      try {
        const page = await f.service.call('automation.list', { scope, kind, view: 'latest' }, user)
        expect(page.coverage).toEqual([{ source: 'subscriptions', state: 'complete' }])
        const queries = trace.mock.calls.map(([sql]) => sql).filter(sql => sql.includes('FROM context_ready'))
        return { rows: page.rows, queries }
      } finally { trace.mockRestore() }
    }
    const empty = await read('recording')
    expect(empty.rows).toEqual([])
    expect(empty.queries).toHaveLength(1)
    const plan = db.prepare('EXPLAIN QUERY PLAN ' + empty.queries[0]).all().map(step => String(step.detail))
    expect(plan).toContainEqual(expect.stringMatching(/SEARCH context_ready USING COVERING INDEX context_rule_latest .*subscription=.*schedule</u))
    expect(plan.some(step => /SCAN (context_ready|hook_batches)\b/u.test(step))).toBe(false)
    c.batch('older')
    await c.tick('old', { loopId: 'z-first' })
    c.batch('newer')
    await c.tick('new', { loopId: 'a-next' })
    const heartbeat = (await c.history({ limit: 1 })).events[0]!
    expect(heartbeat.scheduleId).toBe('a-next')
    burst(4096)
    const mixed = await read('recording')
    expect(mixed.queries).toEqual(empty.queries)
    expect(mixed.rows).toMatchObject([{ last: { kind: 'recorded', occurrenceRef: String(heartbeat.id) } }])
    const events = await read('event')
    expect(events.queries).toHaveLength(1)
    expect(events.rows).toMatchObject([{ last: { kind: 'submitted', at: 8192 } }])
    expect((await c.host.owner.call('context.sharing',{},person)).items[0]?.latest)
      .toMatchObject({ at: 8192, execution: { status: 'accepted' } })
    expect(await read('event',{ kind: 'agent', id: 'unrelated' })).toEqual({ rows: [], queries: [] })
    await c.set(false)
    expect(await read('recording')).toEqual({ rows: [], queries: [] })
    expect(c.send).not.toHaveBeenCalled()
  } finally { db.close() }
})

const morning = { kind: 'daily', time: fixtureClock(10, 45), timezone: 'Asia/Shanghai',
  policies: { gap: 'skip', fold: 'earlier', monthEnd: 'clamp', overdue: 'latest' } } as const

async function namedAutomation(records: core.ContinuousProgressLoop[] = []) {
  const root = await mkdtemp(join(tmpdir(), 'automation-names-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const spatial = new core.AgentMuxSpatialStateStore(join(root, 'spatial.json'))
  const label = (id: string, value: string, expectedNameRevision = 0) => spatial.mutateDisplayLabel({
    target: { kind: 'agent-session', id }, operationId: 'name-' + id + '-' + expectedNameRevision,
    expectedNameRevision, value, source: 'manual'
  }, { actor: { kind: 'user', id: 'owner', verified: true }, source: 'manual', entryPoint: 'test',
    transport: 'unix', location: {} }, { initializeAgentLabel: true })
  const readNames = vi.fn(() => spatial.readLocalAgentDisplayNames())
  const target = { hostId: 'local', agentSessionId: 'receiver', providerId: 'provider', workspacePath: root }
  await label(target.agentSessionId, '发布助手')
  const store = ContinuousProgressLoopStore.forUserData(root)
  if (records.length) await store.save(records)
  const now = () => 100
  const deliver = vi.fn(async () => { throw new Error('No delivery endpoint') })
  const progress = new ContinuousProgressLoopManager(store, deliver, now, deliver, { saveFutureIntent: async () => {} })
  progress.setAutomationAgentOwner({
    async readScope(target) { return { target, agentId: 'receiver-agent' } },
    async resolve() { return { target, agentId: 'receiver-agent', retired: false, run: { runId: 'run' } } },
    async readIdentity() { throw new Error('No live identity lookup') }
  })
  await progress.start()
  cleanup.push(() => progress.stop())
  const automation = createAutomationPort({ progress, store, now, readLocalAgentDisplayNames: readNames })
  const service = new AgentMuxRpcService({ coreClients: () => [], automation, schedules: progress })
  cleanup.push(() => service.dispose())
  return { service, target, label, readNames, store, deliver, list: () => service.call('automation.list', all, user) }
}

it('names original user schedules by type and order while keeping explicit and subscription names', async () => {
  const f = await namedAutomation()
  const base = { target: f.target, prompt: 'Private instruction' }
  for (const request of [
    { operationId: 'first', afterMs: 60_000 }, { operationId: 'named', everyMs: 60_000, displayTitle: '手动标题' },
    { operationId: 'second', afterMs: 90_000 }, { operationId: 'loop', everyMs: 120_000 }, { operationId: 'morning', calendar: morning }
  ]) await f.service.call('schedule.create', { ...base, ...request }, user)
  const definition = (await f.service.call('schedule.catalog', {}, user)).definitions.find(entry => entry.management !== 'mote-heartbeat')!
  await f.service.call('schedule.subscribe', { operationId: 'subscribe', target: f.target, definition: definition.reference,
    timing: { everyMs: 60_000 } }, user)
  const saved = await f.store.load()
  const { rows } = await f.list()
  expect(rows.map(row => row.title)).toEqual(['发布助手的一次性任务-01', '手动标题', '发布助手的一次性任务-02',
    '发布助手的LOOP任务-01', '发布助手的日历任务-01', definition.title])
  expect(f.readNames).toHaveBeenCalledTimes(1)
  const search = await f.service.call('automation.list', { ...all, query: '发布助手的一次性任务-02' }, user)
  expect(search.rows).toEqual([rows[2]])
  expect(JSON.stringify(rows)).not.toContain(base.prompt)
  expect(await f.store.load()).toEqual(saved)
  expect(f.deliver).not.toHaveBeenCalled()
})

it('names historical rules only from the original local execution Session and degrades to public timing', async () => {
  const agentSessionId = 'receiver'
  const createdByAgent = { hostId: 'local', agentSessionId: 'author' }
  const calendar = arrangement('calendar', { agentSessionId, createdByAgent, calendar: morning })
  const manual = arrangement('manual', { agentSessionId, targetAgentId: calendar.targetAgentId!, calendar: morning })
  const legacy = arrangement('legacy', { agentSessionId, status: 'stopped' })
  const mote = arrangement('dispatch', { agentSessionId, workspacePath: target.expectedResource.workspacePath,
    moteWork: { kind: 'direct', mote: target, peer: { ...target, spaceId: 'peer' } } })
  delete calendar.everyMs
  delete manual.everyMs
  delete legacy.targetAgentId
  delete legacy.everyMs
  delete mote.futureIntentId
  delete mote.targetAgentId
  const f = await namedAutomation([calendar, legacy, arrangement('pulse', { agentSessionId, managedSource: { sourceId: 'pulse', revision: 'v1' } }),
    arrangement('remote', { hostId: 'other', agentSessionId }), arrangement('missing', { createdByAgent }),
    arrangement('path'), arrangement('raw'), mote, manual])
  await f.label('author', '创建人')
  await f.label('original-path', fixturePath('private/file'))
  await f.label('original-raw', 'original-raw')
  const { rows } = await f.list()
  expect(rows.map(row => row.title)).toEqual([`发布助手 · 每天 ${fixtureClock(10, 45)}`, '发布助手的持续推进任务-01', '发布助手的心跳任务-01',
    'Every 1 min', 'Every 1 min', 'Every 1 min', 'Every 1 min', 'Private assignment · every 1 min', '发布助手的日历任务-01'])
  expect(rows[1]!.ref.kind).toBe('legacy')
  f.readNames.mockRejectedValueOnce(new Error('Unconfirmed Session names'))
  const fallback = (await f.list()).rows
  expect(fallback.slice(0, 3).map(row => row.title)).toEqual([`Daily · ${fixtureClock(10, 45)}`, 'Continuous progress · every 1 min', 'Mote heartbeat · every 1 min'])
  expect(fallback.map(row => row.basis)).toEqual(rows.map(row => row.basis))
  expect((await f.list()).rows).toEqual(rows)
})

it('reports incomplete searches only when an unreadable name could affect the result', async () => {
  const f = await namedAutomation([arrangement('loop', { agentSessionId: 'receiver' })])
  const query = '发布助手的LOOP任务-01'
  const search = () => f.service.call('automation.list', { ...all, query }, user)
  const unavailable = () => f.readNames.mockRejectedValueOnce(new Error('Unconfirmed Session names'))
  unavailable()
  const partial = await search()
  expect(partial.rows).toEqual([])
  expect(partial.coverage).toContainEqual({ source: 'agent-names', state: 'partial', issue: 'agent-names-unconfirmed' })
  unavailable()
  const fallback = (await f.list()).rows[0]!
  expect(fallback.title).toBe('Every 1 min')
  expect(fallback.actions).toContain('rename')
  for (const filter of [{ view: 'latest' }, { view: 'attention' }, { scope: { kind: 'mote', id: automationHomeRef('elsewhere') } }] as const) {
    unavailable()
    const unrelated = await f.service.call('automation.list', { ...all, ...filter, query }, user)
    expect(unrelated.rows).toEqual([])
    expect(unrelated.coverage.some(item => item.source === 'agent-names')).toBe(false)
  }
  const fresh = await search()
  expect(fresh.rows[0]?.title).toBe(query)
  expect(fresh.coverage.some(item => item.source === 'agent-names')).toBe(false)
  await f.service.call('automation.rename', rename(fresh.rows[0]!, '核对发布', 'confirmed'), user)
  unavailable()
  const renamed = await f.list()
  expect(renamed.rows[0]?.title).toBe('核对发布')
  expect(renamed.coverage).toEqual(fresh.coverage)
  expect(f.deliver).not.toHaveBeenCalled()
})

it('checks the name used by the transaction after authorization without coupling saved titles to layout changes', async () => {
  const f = await namedAutomation([arrangement('loop', { agentSessionId: 'receiver' })])
  const original = (await f.list()).rows[0]!
  const changeDuringAuthorization = (revision: number, id = 'receiver') => {
    f.readNames.mockClear()
    let changed = false
    return { ...user, assertCurrent: async () => {
      if (changed || !f.readNames.mock.calls.length) return
      changed = true
      await f.label(id, '接收者 ' + revision, revision)
    } }
  }
  await expect(f.service.call('automation.rename', rename(original, '过期草稿', 'race'), changeDuringAuthorization(1)))
    .rejects.toMatchObject({ code: 'SCHEDULE_REVISION_CONFLICT' })
  const fresh = (await f.list()).rows[0]!
  expect(fresh.title).toBe('接收者 1的LOOP任务-01')
  await f.service.call('automation.rename', rename(fresh, '第一次命名', 'first'), changeDuringAuthorization(0, 'other'))
  const saved = (await f.list()).rows[0]!
  await f.service.call('automation.rename', rename(saved, '发布核对', 'second'), changeDuringAuthorization(2))
  expect((await f.list()).rows[0]?.title).toBe('发布核对')
  expect(f.deliver).not.toHaveBeenCalled()
})

it('rechecks the public Session name inside the writer queue and keeps a manual rename across later changes', async () => {
  const f = await namedAutomation([arrangement('loop', { agentSessionId: 'receiver' })])
  const saved = await f.store.load()
  const first = (await f.list()).rows[0]!
  const write = f.store.writeBatch.bind(f.store)
  vi.spyOn(f.store, 'writeBatch').mockImplementationOnce(async (...args) => {
    await f.label('receiver', '校对助手', 1)
    return write(...args)
  })
  await expect(f.service.call('automation.rename', rename(first, '过期编辑', 'stale'), user))
    .rejects.toMatchObject({ code: 'SCHEDULE_REVISION_CONFLICT' })
  const fresh = (await f.list()).rows[0]!
  expect(fresh).toEqual({ ...first, title: '校对助手的LOOP任务-01' })
  const request = rename(fresh, '发版前审核', 'confirmed')
  const receipt = await f.service.call('automation.rename', request, user)
  await f.label('receiver', '终审助手', 2)
  expect(await f.service.call('automation.rename', request, user)).toEqual(receipt)
  expect((await f.list()).rows).toEqual([{ ...first, title: request.title }])
  expect(await f.store.load()).toEqual(saved)
  expect(f.deliver).not.toHaveBeenCalled()
})

it.each([4, 1024])('resolves one public name snapshot for a sparse search across %i schedules', async count => {
  const f = await namedAutomation(Array.from({ length: count }, (_, i) =>
    arrangement('item-' + i, { agentSessionId: 'receiver', targetAgentId: 'receiver-agent' })))
  const query = '发布助手的LOOP任务-' + String(count).padStart(2, '0')
  const { rows } = await f.service.call('automation.list', { ...all, query, limit: 1 }, user)
  expect(rows).toMatchObject([{ ref: { scheduleId: 'item-' + (count - 1) }, title: query }])
  for (const kind of ['event', 'recording'] as const) await f.service.call('automation.list', { ...all, kind }, user)
  expect(f.readNames).toHaveBeenCalledTimes(1)
  expect(f.deliver).not.toHaveBeenCalled()
})

function rename({ ref, basis, title: expectedTitle }: Row, title: string, operationId: string) {
  return { ref, basis, expectedTitle, title, operationId }
}

it('renames only the selected schedule through races, durable retries and a pre-existing batch', async () => {
  const original = [arrangement('one'), arrangement('two')]
  const f = await open(original)
  const [one, two] = (await f.list()).rows
  expect(one!.actions).toContain('rename')
  expect(one!.title).toBe(two!.title)
  const plan = await f.preview('original', [one!])
  const request = rename(one!, '  Release review  ', 'change-one')
  const edit = () => f.service.call('automation.rename', request, user)
  const [receipt, retry] = await Promise.all([edit(), edit()])
  expect(receipt).toEqual({ ref: one!.ref, basis: one!.basis, title: 'Release review', operationId: request.operationId })
  expect(retry).toEqual(receipt)
  const first = { ...one!, title: receipt.title }
  expect((await f.list()).rows).toEqual([first, two])
  await expect(f.service.call('automation.rename', { ...request, title: 'changed' }, user))
    .rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  const next = ['North', 'South'].map(name => rename(first, name, name))
  const attempts = await Promise.allSettled(next.map(input => f.service.call('automation.rename', input, user)))
  expect(attempts.filter(result => result.status === 'rejected')).toMatchObject([{ reason: { code: 'SCHEDULE_REVISION_CONFLICT' } }])
  const winner = next[attempts.findIndex(result => result.status === 'fulfilled')]!.title
  expect(await f.store.load()).toEqual(original)
  expect((await f.apply(plan)).items[0]?.status).toBe('confirmed')
  await f.stop()
  cleanup.pop()
  const reopened = await open([], f.root)
  expect(await reopened.service.call('automation.rename', request, user)).toEqual(receipt)
  const query = { ...all, query: winner, limit: 1 }
  const current = await reopened.service.call('automation.list', query, user)
  expect(current.rows).toMatchObject([{ ref: one!.ref, title: winner, state: 'paused' }])
  expect((await reopened.service.call('automation.list', { ...query, query: 'Release review' }, user)).rows).toEqual([])
  await expect(reopened.service.call('automation.rename', { ...request, operationId: 'stale-basis', expectedTitle: winner }, user))
    .rejects.toMatchObject({ code: 'SCHEDULE_REVISION_CONFLICT' })
  expect((await reopened.list()).rows[1]).toEqual(two)
  expect([f.probes, reopened.probes]).toEqual([[], []])
})

it('names old records without rewriting their JSON, exposing private inputs or confusing daily and fixed intervals', async () => {
  const root = await mkdtemp(join(tmpdir(), 'automation-legacy-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'continuous-progress-loops.json')
  const legacy = arrangement('legacy', { status: 'stopped', intervalMs: 5_400_000 })
  delete legacy.targetAgentId
  const once = arrangement('once', { afterMs: 151526329, nextCheckAt: fixtureEpoch(20817, 38722) })
  const daily = arrangement('daily', { calendar: { kind: 'daily', time: fixtureClock(10, 45), timezone: 'Asia/Shanghai',
    policies: { gap: 'skip', fold: 'earlier', monthEnd: 'clamp', overdue: 'latest' } } })
  for (const loop of [legacy, once, daily]) delete loop.everyMs
  const records = [legacy, once, daily, arrangement('fixed', { everyMs: 86_400_000 }),
    arrangement('heartbeat', { managedSource: { sourceId: 'managed', revision: 'original' } })]
  await writeFile(file, JSON.stringify(records))
  const f = await open([], root)
  const rows = (await f.list()).rows
  expect(rows.map(row => row.title)).toEqual(['Continuous progress · every 1 h 30 min', `Once · ${fixtureDay(20817)} ${fixtureClock(10, 45, 22)} UTC`,
    `Daily · ${fixtureClock(10, 45)}`, 'Every 24 h', 'Mote heartbeat · every 1 min'])
  expect(rows[1]!.ruleLabel).toBe('once · 151526.329 s')
  expect(rows[2]!.ruleLabel).toBe(`daily ${fixtureClock(10, 45)} Asia/Shanghai`)
  expect(JSON.stringify(rows)).not.toMatch(/Reminder|private body|workspace\/fixture/u)
  expect(await readFile(file, 'utf8')).toBe(JSON.stringify(records))
  expect(rows[0]!.ref.kind).toBe('legacy')
  const requests = rows.map((row, i) => rename(row, 'Review ' + i, 'historical-' + i))
  for (const request of requests) await f.service.call('automation.rename', request, user)
  expect(await f.store.load()).toEqual(records)
  await f.stop()
  cleanup.pop()
  const reopened = await open([], root)
  expect((await reopened.list()).rows.map(row => row.title)).toEqual(requests.map(input => input.title))
  expect(reopened.probes).toEqual([])
})

it('retains the inventory on title read failure and recovers a lost rename acknowledgement', async () => {
  const f = await open([arrangement('one')])
  vi.spyOn(f.store, 'readReceipt').mockRejectedValueOnce(new Error('Metadata unavailable'))
  const partial = await f.list()
  expect(partial.coverage).toContainEqual({ source: 'titles', state: 'partial', issue: 'automation-titles-unconfirmed' })
  expect(partial.rows[0]!.actions).not.toContain('rename')
  const [row] = (await f.list()).rows
  expect(row!.actions).toContain('rename')
  const input = rename(row!, 'Retained', 'same')
  const write = f.store.writeBatch.bind(f.store)
  vi.spyOn(f.store, 'writeBatch').mockImplementationOnce(async (...args) => {
    await write(...args)
    throw new Error('Lost acknowledgement')
  })
  await expect(f.service.call('automation.rename', input, user)).rejects.toThrow('Lost acknowledgement')
  expect((await f.list()).rows[0]?.title).toBe('Retained')
  expect(await f.service.call('automation.rename', input, user)).toMatchObject({ title: 'Retained', operationId: 'same' })
})

it('rejects a changed authority, foreign Host and wrong rule identity before renaming', async () => {
  const f = await open([arrangement('original')])
  const [row] = (await f.list()).rows
  const input = rename(row!, 'Changed', 'rename')
  const denied = { code: 'CONTROL_PERMISSION_DENIED' }
  await expect(f.service.call('automation.rename', input, { ...user, principal: { kind: 'user', id: 'other' } })).rejects.toMatchObject(denied)
  await expect(f.service.call('automation.rename', { ...input, ref: { ...input.ref, hostId: 'remote' } }, user)).rejects.toMatchObject(denied)
  const wrong = { kind: 'legacy' as const, hostId: 'local', scopeRef: 'original-original', sourceRef: 'original' }
  await expect(f.service.call('automation.rename', { ...input, ref: wrong }, user)).rejects.toMatchObject({ code: 'SCHEDULE_REVISION_CONFLICT' })
  let revoked = false
  const write = f.store.writeBatch.bind(f.store)
  vi.spyOn(f.store, 'writeBatch').mockImplementationOnce((...args) => {
    revoked = true
    return write(...args)
  })
  await expect(f.service.call('automation.rename', input, { ...user, assertCurrent: async () => {
    if (revoked) throw new core.AgentMuxError('Revoked', 'CONTROL_PERMISSION_DENIED')
  } })).rejects.toMatchObject(denied)
  expect((await f.list()).rows).toEqual([row])
  await f.store.save([arrangement('original', { revision: 2, status: 'paused' })])
  await expect(f.service.call('automation.rename', input, user)).rejects.toMatchObject({ code: 'SCHEDULE_REVISION_CONFLICT' })
  expect(f.probes).toEqual([])
})

it('renames a recording with no timing records and fences a retired grant', async () => {
  const c = fixture(true)
  await c.grant()
  await c.set(true)
  const f = await open([], undefined, c.host.readSharing)
  const [recording] = (await f.list()).rows
  const input = rename(recording!, 'Shared notes', 'name-recording')
  await f.service.call('automation.rename', input, user)
  expect((await f.list()).rows).toEqual([{ ...recording!, title: input.title }])
  await c.set(false)
  await expect(f.service.call('automation.rename', { ...input, operationId: 'another', expectedTitle: input.title }, user))
    .rejects.toMatchObject({ code: 'SCHEDULE_REVISION_CONFLICT' })
  expect(await f.service.call('automation.rename', input, user)).toMatchObject({ title: input.title })
  expect(await f.store.load()).toEqual([])
  expect(c.collect).not.toHaveBeenCalled()
  expect(c.send).not.toHaveBeenCalled()
})

it('projects saved progress pauses before the first check only when requested, including across pages', async () => {
  const records = (['manual', 'input-unconfirmed', 'goal-wait', 'source-changed', 'execution-ended',
    'source-disabled', 'persistence-unconfirmed'] as const).map(reason => {
    const loop = arrangement(reason, { status: 'paused', pause: { reason } })
    delete loop.everyMs
    return loop
  })
  const f = await open([...records, arrangement('normal-schedule', { status: 'paused', pause: { reason: 'manual' } })])
  expect((await f.list()).rows.every(row => !row.checkPause)).toBe(true)
  const list = { ...all, includeCheckPause: true } as const
  const page = await f.service.call('automation.list', list, user)
  expect(page.rows.map(row => row.checkPause)).toEqual([...records.map(loop => loop.pause!.reason), undefined])
  const query = { ...list, view: 'attention', limit: 2 } as const
  const first = await f.service.call('automation.list', query, user)
  expect(first.nextCursor).toBeTruthy()
  const second = await f.service.call('automation.list', { ...query, cursor: first.nextCursor }, user)
  expect([...first.rows, ...second.rows].map(row => row.checkPause)).toEqual([
    'input-unconfirmed', 'source-changed', 'execution-ended', 'persistence-unconfirmed',
  ])
  expect(first.rows[0]?.last).toBeUndefined()
  expect(f.probes).toEqual([])
})

it('surfaces an unresolved first Goal input without a tick or a pause reason and respects later confirmation', async () => {
  const loops = (['unknown', 'prepared', 'confirmed'] as const).map(state => {
    const goal = arrangement(state, { status: 'paused', taskSource: { kind: 'goal', goalId: 'goal-' + state, alignmentRevision: 1 },
      initialDelivery: { operationId: 'create-' + state, prompt: 'private goal', state, startedAt: 1,
        condition: { expectedRun: { runId: 'run' }, afterSubmissionId: null } } })
    delete goal.everyMs
    return goal
  })
  const f = await open(loops)
  expect((await f.list()).rows.some(row => row.inputUnconfirmed)).toBe(false)
  const page = await f.service.call('automation.list', { ...all, view: 'attention', includeCheckPause: true }, user)
  expect(page.rows).toMatchObject([{ goalId: 'goal-unknown', inputUnconfirmed: true }])
  expect(page.rows[0]?.last).toBeUndefined()
  expect(JSON.stringify(page)).not.toContain('private goal')
  expect(f.probes).toEqual([])
})

it('lists only the current local Agent’s own schedules without actions or delivery', async () => {
  const f = await open([arrangement('mine', { agentSessionId: 'managed' }), arrangement('other')])
  const owner = await rpcOwnerFixture(['managed'])
  cleanup.push(owner.close)
  const identity = { agentId: 'agent-mine', currentSessionId: 'managed', currentTarget: { hostId: 'local', agentSessionId: 'managed' } }
  const client = Object.assign(owner.client, { readAgentIdentityForSession: async () => identity })
  const service = new AgentMuxRpcService({
    coreClients: () => [{ hostId: 'local', client: client as never }],
    automation: createAutomationPort({ progress: f.progress, store: f.store, readAgentIdentity: async () => identity as never })
  })
  cleanup.push(async () => service.dispose())
  const context = { ...user, caller: owner.credentials }
  const page = await service.call('automation.list', { scope: { kind: 'agent', id: identity.agentId }, view: 'all' }, context)
  expect(page.rows).toHaveLength(1)
  expect(page.rows[0]).toMatchObject({ target: { kind: 'agent', id: identity.agentId }, actions: [] })
  await expect(service.call('automation.list', all, context)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(f.probes).toEqual([])
})
