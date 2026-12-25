import { schedulePreviewImage } from '../scripts/fixtures/agent-schedules/preview.mjs'
import { fixtureCivil as _hygiene_fixtureCivil, fixtureClock as _hygiene_fixtureClock, fixtureIso as _hygiene_fixtureIso, fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createScheduleRpcFixture } from './helpers/schedule-rpc-fixture'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { nextCalendarOccurrence, latestCalendarOccurrence, projectScheduleOccurrences } from '@agentmux/core/schedule-calendar'
import { ContinuousProgressLoopManager, type LoopTickHandler, type LoopObservationProvider, type FutureProgressInputOwner } from '@agentmux/host/continuous-progress-loop-manager'
import { readSchedulePlugins } from '../../host/src/schedule-plugins.js'
import { conversationKey } from '../../host/src/automation-conversation.js'
import { createMoteScheduleThreads } from '../../host/src/mote-schedule-threads.js'
import { ContinuousProgressLoopStore } from '@agentmux/host/continuous-progress-loop-store'
import { AgentMuxControlServer, AgentMuxError, createDefaultAgentMuxPluginRegistry, observeAgent, type ContinuousProgressInputReading, type ContinuousProgressLoop, type AgentMuxRpcCallContext, type AgentMuxPendingInteraction } from '@agentmux/core'
import { parseAgentScheduleCalendar, type AgentScheduleCalendar } from '../../../packages/core/src/agent-schedule.js'
import { moteScheduleInputOperationId, parseScheduleRpcParams, parseScheduleRecord, validateScheduleRpcResult } from '../../../packages/core/src/public-rpc-schedules.js'
import { fixtureEpoch as _historyFixtureEpoch } from '../../../test/fixture-values.mjs'


const rules = (kind: AgentScheduleCalendar['kind'], fields: Partial<AgentScheduleCalendar> = {}): AgentScheduleCalendar => ({ kind, timezone: 'UTC', time: _hygiene_fixtureClock(9, 30), policies: { gap: 'skip', fold: 'earlier', monthEnd: 'clamp', overdue: 'latest' }, ...fields })
const target = { hostId: 'local', agentSessionId: 'agent', providerId: 'generic', workspacePath: _hygiene_fixturePath("repo") }
// Schedule admission can read the Host epoch without starting a Session or delivering input.
function epochOnlyClient() {
  const unexpected = (): never => { throw new Error('Saving a subscription must not use a Session') }
  return { readAgentInputEpoch: async () => undefined, inspectAgentCreation: unexpected, inspectAgentInput: unexpected,
    readAgentIdentity: unexpected, adoptAgentIdentitySession: unexpected, listHostExecutors: unexpected,
    ensureAgentContinuity: unexpected, rejoinAgentInputWaiting: unexpected, submitAgentPrompt: unexpected }
}
const pendingPermission: AgentMuxPendingInteraction = { request: { kind: 'permission', id: 'permission',
  agentSessionId: target.agentSessionId, title: 'Private permission request',
  options: [{ id: 'allow-once', kind: 'allow-once', label: 'Allow' }],
  evidence: { source: 'native-hook', run: { runId: 'run' }, hookReceiptId: 'permission', observedAt: _historyFixtureEpoch(0, 0, 1) } } }
const stamp = (text: string) => Date.parse(text)
const managers: ContinuousProgressLoopManager[] = [], dirs: string[] = []
afterEach(async () => { await Promise.all(managers.splice(0).map(m => m.stop())); await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })
function deferred() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r }); return { promise, resolve } }
async function owner(onTick: LoopTickHandler = async () => 'sent', save = async (_loop: ContinuousProgressLoop, _active: boolean, _context?: AgentMuxRpcCallContext) => {}, authorize = async () => {}, inspectInput?: FutureProgressInputOwner['inspectInput'], readPlugins?: () => Promise<{ registry: ReturnType<typeof createDefaultAgentMuxPluginRegistry>; issues: string[] }>,
  readHistory?: FutureProgressInputOwner['readHistory']) {
  const dir = await mkdtemp(_hygiene_fixturePath("tmp/am-schedule-unit-")); dirs.push(dir)
  const store = new ContinuousProgressLoopStore(join(dir, 'loops.json'))
  const intents: Record<string, { operationId: string; prompt: string; message: { userContent: string }; active: boolean }> = {}
  let now = stamp(_hygiene_fixtureIso(24134400000, "second")), occupied = false, working = false, permission = false, missing = false
  const observe: LoopObservationProvider = async (_loop, tickId) => {
    const status = { state: working ? 'working' as const : 'done' as const, source: 'native-hook' as const, observedAt: 1 }
    return { session: { ...target, run: { runId: 'run' }, promptCompletionAdmission: { submissionId: 'old-input', completionId: '["run",1]', operationId: 'old-input', startByte: 0, endByte: 1 }, semanticStatus: status, futurePromptIntents: intents, ...(permission ? { pendingInteraction: pendingPermission } : {}) },
      observation: observeAgent({ process: 'running', status, timelineCapability: 'complete-events', awaitingRequest: permission, terminalCapabilityUnverified: false }, now), inputOccupied: occupied, inputByte: missing ? null : 0, tickId, now }
  }
  const inputs: FutureProgressInputOwner = { saveFutureIntent: async (loop, active, context) => { await save(loop, active, context); intents[loop.futureIntentId!] = { operationId: loop.creationOperationId!, prompt: loop.prompt, message: { userContent: loop.prompt }, active } }, authorizeFutureIntent: authorize, ...(readHistory ? { readHistory } : {}),
    ...(inspectInput ? { inspectInput, inspectFutureIntent: async (loop: ContinuousProgressLoop) => ({ active: intents[loop.futureIntentId!]?.active === true }) } : {}),
    observeCheckIn: async (_target, at) => ({ known: true, human: { id: 'original-human', createdAt: at - 36 * 3_600_000 } }) }
  const open = (storage: ContinuousProgressLoopStore) => {
    const manager = new ContinuousProgressLoopManager(storage, onTick, () => now, observe, inputs, undefined, readPlugins)
    managers.push(manager)
    return manager
  }
  const manager = open(store)
  return { dir, manager, store, reopen: () => open(new ContinuousProgressLoopStore(join(dir, 'loops.json'))), reload: () => new ContinuousProgressLoopStore(join(dir, 'loops.json')).load(), set: (values: { now?: number; occupied?: boolean; working?: boolean; permission?: boolean; missing?: boolean }) => { if (values.now !== undefined) now = values.now; if (values.occupied !== undefined) occupied = values.occupied; if (values.working !== undefined) working = values.working; if (values.permission !== undefined) permission = values.permission; if (values.missing !== undefined) missing = values.missing } }
}

it('continues a large exact Session list across changing state, without reading unrelated bodies', async () => {
  const records = Array.from({ length: 4100 }, (_, index): ContinuousProgressLoop => ({
    ...target, loopId: 'schedule-' + index, revision: 1, status: index % 4 ? 'stopped' : 'active',
    creationOperationId: 'created-' + index, futureIntentId: 'intent-' + index,
    nextCheckAt: 90_000, intervalMs: 60_000, everyMs: 60_000, prompt: 'Original recurring arrangement'
  }))
  const other = { ...records[0]!, loopId: 'other-scope', agentSessionId: 'another-agent' }
  const f = await createScheduleRpcFixture({ records: [...records, other], futureInputs: {
    saveFutureIntent: async () => {}, authorizeFutureIntent: async () => {}
  } })
  const clone = vi.spyOn(globalThis, 'structuredClone')
  try {
    const query = { target, limit: 128 }
    const first = await f.rpc.call('schedule.list', query)
    expect(first.schedules.map(item => item.loopId)).toEqual(records.slice(0, 128).map(item => item.loopId))
    const copied = clone.mock.calls.flatMap(([value]) => typeof value === 'object' && value !== null && 'loopId' in value ? [value.loopId] : [])
    expect(new Set(copied)).toEqual(new Set(first.schedules.map(schedule => schedule.loopId)))
    const writes = vi.spyOn(f.store, 'save')
    await f.rpc.call('schedule.pause', { scheduleId: records[0]!.loopId, expectedRevision: 1, operationId: 'pause-original' })
    expect(writes.mock.calls.map(([changed]) => changed.map(row => row.loopId))).toEqual([[records[0]!.loopId], [records[0]!.loopId]])
    writes.mockRestore()
    await f.rpc.call('schedule.create', { target, everyMs: 120_000, prompt: 'Next read will include this', operationId: 'concurrent-save' })
    await expect(f.rpc.call('schedule.list', { target: { ...target, agentSessionId: other.agentSessionId }, cursor: first.nextCursor! }))
      .rejects.toMatchObject({ code: 'SCHEDULE_LIST_SCOPE_CHANGED' })
    const all = [...first.schedules]
    let cursor = first.nextCursor
    expect(cursor).toBeDefined()
    while (cursor) {
      const page = await f.rpc.call('schedule.list', { ...query, cursor })
      all.push(...page.schedules)
      cursor = page.nextCursor
    }
    expect(all.map(item => item.loopId)).toEqual(records.map(item => item.loopId))
    const latest = await f.rpc.call('schedule.list', query)
    expect(latest.schedules[0]).toMatchObject({ loopId: records[0]!.loopId, status: 'paused' })
  } finally { clone.mockRestore(); await f.dispose() }
})

it('uses one saved sequence for mixed Mote calendars and rejects a cursor after directory scope changes', async () => {
  const mote = { spaceId: 'mote-space', zoneId: 'mote-zone', expectedResource: { hostId: target.hostId, workspaceId: 'workspace', workspacePath: target.workspacePath } }
  const alias = target.workspacePath + '-alias'
  const make = (id: string): ContinuousProgressLoop => ({ ...target, loopId: id, status: 'stopped', revision: 1,
    creationOperationId: 'create-' + id, futureIntentId: 'intent-' + id, everyMs: 60_000, intervalMs: 60_000,
    nextCheckAt: 90_000, prompt: 'Original Mote work' })
  const { futureIntentId: _, ...base } = make('thread')
  const internal: ContinuousProgressLoop = { ...base, agentSessionId: '', providerId: '', moteWork: { kind: 'internal', mote, thread: 'reuse' } }
  const f = await createScheduleRpcFixture({ records: [make('home'), internal, { ...make('alias'), workspacePath: alias }] })
  try {
    f.manager.setMoteScheduleScope(async () => ({ moteId: 'mote', directoryPaths: [alias, target.workspacePath] }))
    const first = await f.rpc.call('schedule.list', { mote, limit: 1 })
    expect(first.schedules.map(loop => loop.loopId)).toEqual(['home'])
    f.manager.setMoteScheduleScope(async () => ({ moteId: 'mote', directoryPaths: [target.workspacePath, alias] }))
    const second = await f.rpc.call('schedule.list', { mote, cursor: first.nextCursor! })
    expect(second.schedules.map(loop => loop.loopId)).toEqual(['thread', 'alias'])
    expect(second.nextCursor).toBeUndefined()
    f.manager.setMoteScheduleScope(async () => ({ moteId: 'mote', directoryPaths: [target.workspacePath] }))
    await expect(f.rpc.call('schedule.list', { mote, cursor: first.nextCursor! })).rejects.toMatchObject({ code: 'SCHEDULE_LIST_SCOPE_CHANGED' })
  } finally { await f.dispose() }
})

it('saves a single moved or skipped occurrence through the original RPC and recovers the same edits', async () => {
  const first = 180_000, second = first + 120_000, shifted = first - 30_000
  const saved: ContinuousProgressLoop = { ...target, loopId: 'original-series', revision: 1, status: 'active',
    creationOperationId: 'created-original-series', futureIntentId: 'original-series-intent',
    nextCheckAt: first, intervalMs: 120_000, everyMs: 120_000, prompt: 'Original repeating work' }
  const f = await createScheduleRpcFixture({ records: [saved] })
  try {
    const change = { scheduleId: saved.loopId, expectedRevision: 1, operationId: 'move-first', originalAt: first, change: { kind: 'move' as const, at: shifted } }
    const cli = await runCompiledObjectCli(['--endpoint', 'unix:' + f.server.path, 'schedule', 'occurrence', 'edit', '--data', '-'],
      objectCliEnvironment(f.directory), JSON.stringify(change))
    expect(cli.code, cli.stderr).toBe(0)
    const moved = JSON.parse(cli.stdout).result
    expect(moved).toMatchObject({ diskDurability: 'confirmed', schedule: { nextCheckAt: shifted,
      occurrenceOverrides: { anchorAt: first, entries: [{ originalAt: first, at: shifted }] } } })
    expect(await f.rpc.call('schedule.occurrence.edit', change)).toEqual(moved)
    const skip = { scheduleId: saved.loopId, expectedRevision: 2, operationId: 'skip-second', originalAt: second, change: { kind: 'skip' as const } }
    const skipped = await f.rpc.call('schedule.occurrence.edit', skip)
    expect(await new ContinuousProgressLoopStore(join(f.directory, 'loops.json')).load()).toEqual([skipped.schedule])
    expect((await f.rpc.call('schedule.inspect', { operationId: skip.operationId })).schedule).toEqual(skipped.schedule)
    await expect(f.rpc.call('schedule.occurrence.edit', { ...skip, expectedRevision: 3, operationId: 'move-conflict', change: { kind: 'move', at: shifted } }))
      .rejects.toMatchObject({ code: 'SCHEDULE_OCCURRENCE_CONFLICT' })
    const restored = await f.rpc.call('schedule.occurrence.edit', { ...skip, expectedRevision: 3, operationId: 'restore-second', change: { kind: 'restore' } })
    expect(restored.schedule.occurrenceOverrides?.entries).toEqual([{ originalAt: first, at: shifted }])
    expect(restored.schedule.nextCheckAt).toBe(shifted)
    await f.manager.stop()
    const reopened = new ContinuousProgressLoopManager(new ContinuousProgressLoopStore(join(f.directory, 'loops.json')),
      async () => { throw Error('Reading original edits did not authorize a new delivery.') }, () => 0,
      async () => { throw Error('Reading original edits did not authorize an observation.') })
    try {
      await reopened.start()
      const original = await reopened.call('schedule.inspect', { operationId: change.operationId })
      expect(original).toMatchObject({ occurrenceEdit: change, schedule: restored.schedule })
      expect(await reopened.call('schedule.occurrence.edit', change)).toMatchObject({
        occurrenceEdit: change, schedule: restored.schedule, diskDurability: 'confirmed'
      })
    } finally { await reopened.stop() }
  } finally { await f.dispose() }
})

it('dispatches the rescheduled time once, leaves the next regular time intact and skips the original slot', async () => {
  const sent: number[] = []
  const h = await owner(async loop => {
    sent.push(loop.pendingCompletion?.futureIntent?.occurrenceAt ?? -1)
    return 'sent'
  })
  const { schedule } = await h.manager.call('schedule.create', { target, everyMs: 120_000, operationId: 'original-series-create', prompt: 'Original repeating work' })
  const first = schedule.nextCheckAt, second = first + 120_000, shifted = first + 30_000
  await h.manager.call('schedule.occurrence.edit', { scheduleId: schedule.loopId, expectedRevision: 1, operationId: 'move-first', originalAt: first, change: { kind: 'move', at: shifted } })
  await h.manager.call('schedule.occurrence.edit', { scheduleId: schedule.loopId, expectedRevision: 2, operationId: 'skip-second', originalAt: second, change: { kind: 'skip' } })
  await h.manager.stop()
  const restarted = h.reopen()
  await restarted.start()
  h.set({ now: first }); await restarted.check(first)
  expect(sent).toEqual([])
  h.set({ now: shifted }); await restarted.check(shifted)
  expect(sent).toEqual([shifted])
  expect(restarted.inspectLoop(schedule.loopId)).toMatchObject({ lastOccurrenceAt: shifted, nextCheckAt: second + 120_000 })
  h.set({ now: second }); await restarted.check(second)
  expect(sent).toEqual([shifted])
})

it('keeps the next deadline after an interval edit and never restores a previously accepted slot', async () => {
  const ticks: number[] = []
  const h = await owner(async loop => {
    ticks.push(loop.pendingCompletion?.futureIntent?.occurrenceAt ?? -1)
    return 'sent'
  })
  const { schedule } = await h.manager.call('schedule.create', { target, everyMs: 60_000, operationId: 'advance-first', prompt: 'Original repeating work' })
  const accepted = schedule.nextCheckAt, due = accepted + 60_000
  await h.manager.call('schedule.occurrence.edit', { scheduleId: schedule.loopId, expectedRevision: 1,
    originalAt: due + 4 * 60_000, operationId: 'skip-later', change: { kind: 'skip' } })
  h.set({ now: accepted }); await h.manager.check(accepted)
  const changed = await h.manager.call('schedule.occurrence.edit', { scheduleId: schedule.loopId, expectedRevision: 2,
    originalAt: due + 3 * 60_000, operationId: 'skip-future', change: { kind: 'skip' } })
  expect(changed.schedule.nextCheckAt).toBe(due)
  expect(changed.schedule.lastOccurrenceAt).toBe(accepted)
  const updated = await h.manager.call('schedule.update', { scope: 'future', scheduleId: schedule.loopId, expectedRevision: 3,
    operationId: 'update-interval', everyMs: 120_000 })
  expect(updated.schedule.nextCheckAt).toBe(due)
  await h.manager.check(accepted)
  expect(ticks).toEqual([accepted])
  h.set({ now: due }); await h.manager.check(due)
  expect(ticks).toEqual([accepted, due])
  expect(h.manager.inspectLoop(schedule.loopId)?.nextCheckAt).toBe(due + 120_000)
})

it('restores a future occurrence at its original time even after the series changes cadence', async () => {
  const sent: number[] = []
  const h = await owner(async loop => {
    sent.push(loop.pendingCompletion!.futureIntent!.occurrenceAt)
    return 'sent'
  })
  const { schedule } = await h.manager.call('schedule.create', { target, everyMs: 60_000, operationId: 'original-interval', prompt: 'Original recurring work' })
  const first = schedule.nextCheckAt, originalAt = first + 60_000, scheduleId = schedule.loopId
  await h.manager.call('schedule.occurrence.edit', { scheduleId, originalAt, expectedRevision: 1,
    operationId: 'move-original', change: { kind: 'move', at: originalAt + 10_000 } })
  await h.manager.call('schedule.update', { scope: 'future', scheduleId, expectedRevision: 2, operationId: 'new-cadence', everyMs: 120_000 })
  const restored = await h.manager.call('schedule.occurrence.edit', { scheduleId, originalAt,
    expectedRevision: 3, operationId: 'restore-original', change: { kind: 'restore' } })
  expect(projectScheduleOccurrences([restored.schedule], { from: originalAt - 10_000, to: originalAt + 30_000 }, first - 1))
    .toEqual([{ scheduleId, revision: 4, at: originalAt, kind: 'projected' }])
  await h.manager.stop()
  const reopened = h.reopen()
  await reopened.start()
  h.set({ now: first }); await reopened.check(first)
  h.set({ now: originalAt }); await reopened.check(originalAt)
  expect(sent).toEqual([first, originalAt])
  expect(reopened.inspectLoop(scheduleId)?.nextCheckAt).toBe(first + 120_000)
})

it.each(['original time', 'effective time'] as const)('preserves another edited occurrence’s %s across cadence changes', async reservedTime => {
  const h = await owner()
  const usesOrigin = reservedTime === 'original time'
  const { schedule } = await h.manager.call('schedule.create', { target, everyMs: usesOrigin ? 60_000 : 120_000,
    operationId: 'original-interval', prompt: 'Keep each occurrence distinct' })
  const first = schedule.nextCheckAt, earlier = first + 60_000, later = first + 120_000, scheduleId = schedule.loopId
  await h.manager.call('schedule.occurrence.edit', { scheduleId, expectedRevision: 1, operationId: 'edit-original',
    ...(usesOrigin ? { originalAt: earlier, change: { kind: 'skip' as const } }
      : { originalAt: later, change: { kind: 'move' as const, at: earlier } }) })
  const updated = await h.manager.call('schedule.update', { scope: 'future', scheduleId, expectedRevision: 2, operationId: 'new-cadence',
    everyMs: usesOrigin ? 120_000 : 60_000 })
  await expect(h.manager.call('schedule.occurrence.edit', { scheduleId, expectedRevision: 3, operationId: 'edit-reserved-time',
    ...(usesOrigin ? { originalAt: later, change: { kind: 'move' as const, at: earlier } }
      : { originalAt: earlier, change: { kind: 'skip' as const } }) }))
    .rejects.toMatchObject({ code: 'SCHEDULE_OCCURRENCE_CONFLICT' })
  expect(h.manager.inspectLoop(scheduleId)).toEqual(updated.schedule)
  await h.manager.stop()
  const reopened = h.reopen()
  await reopened.start()
  expect(reopened.inspectLoop(scheduleId)).toEqual(updated.schedule)
  expect(projectScheduleOccurrences([updated.schedule], { from: earlier, to: earlier + 1 }, first - 1))
    .toMatchObject([{ scheduleId, at: earlier, kind: usesOrigin ? 'skipped' : 'projected' }])
})

it('keeps an unconfirmed occurrence operation ID with its original arrangement', async () => {
  const h = await owner()
  const create = (operationId: string) => h.manager.call('schedule.create', {
    target, operationId, prompt: 'Keep the original owner', everyMs: 60_000
  })
  const { schedule: first } = await create('first-series')
  const { schedule: other } = await create('other-series')
  const request = { scheduleId: first.loopId, expectedRevision: 1, operationId: 'original-unconfirmed',
    originalAt: first.nextCheckAt, change: { kind: 'move' as const, at: first.nextCheckAt + 10_000 } }
  vi.spyOn(h.store, 'save').mockRejectedValueOnce(new Error('Original transaction is temporarily unavailable'))
  await expect(h.manager.call('schedule.occurrence.edit', request)).rejects.toThrow('Original transaction is temporarily unavailable')
  await expect(h.manager.call('schedule.occurrence.edit', { ...request, scheduleId: other.loopId }))
    .rejects.toMatchObject({ code: 'SCHEDULE_OCCURRENCE_OPERATION_CONFLICT' })
  expect(h.manager.inspectLoop(other.loopId)).toEqual(other)
  await expect(h.manager.call('schedule.occurrence.edit', request)).resolves.toMatchObject({
    diskDurability: 'confirmed', occurrenceEdit: request, schedule: { loopId: first.loopId, nextCheckAt: request.change.at }
  })
  expect((await h.reload()).find(record => record.loopId === other.loopId)).toEqual(other)
})

describe('civil calendar', () => {
  it('computes once/day/week/month/year without fixed-duration drift', () => {
    expect(nextCalendarOccurrence(rules('once', { date: _hygiene_fixtureCivil(12, 31) }), stamp((_hygiene_fixtureCivil(10, 1) + "Z")))).toBe(stamp(_hygiene_fixtureIso(31483800000, "minute")))
    expect(nextCalendarOccurrence(rules('daily'), stamp(_hygiene_fixtureIso(31485600000, "minute")))).toBe(stamp(_hygiene_fixtureIso(31570200000, "minute")))
    expect(nextCalendarOccurrence(rules('weekly', { weekday: 1 }), stamp(_hygiene_fixtureIso(24141600000, "minute")))).toBe(stamp(_hygiene_fixtureIso(24571800000, "minute")))
    expect(nextCalendarOccurrence(rules('monthly', { day: 31 }), stamp(_hygiene_fixtureIso(34164000000, "minute")))).toBe(stamp(_hygiene_fixtureIso(36581400000, "minute")))
    expect(nextCalendarOccurrence(rules('yearly', { month: 2, day: 29 }), stamp(_hygiene_fixtureIso(36583200000, "minute")))).toBe(stamp(_hygiene_fixtureIso(68203800000, "minute")))
    expect(latestCalendarOccurrence(rules('daily'), stamp(_hygiene_fixtureIso(34200000, "minute")), stamp(_hygiene_fixtureIso(24141600000, "minute")))).toBe(stamp(_hygiene_fixtureIso(24139800000, "minute")))
  })
  it('skips DST gaps and selects one explicit fold offset', () => {
    const gap = rules('daily', { timezone: 'America/New_York', time: _hygiene_fixtureClock(2, 30) })
    expect(nextCalendarOccurrence(gap, stamp(_hygiene_fixtureIso(5720400000, "zone-minute", -300)))).toBe(stamp(_hygiene_fixtureIso(5812200000, "zone-minute", -240)))
    const fold = rules('daily', { timezone: 'America/New_York', time: _hygiene_fixtureClock(1, 30) })
    expect(nextCalendarOccurrence(fold, stamp(_hygiene_fixtureIso(26280000000, "zone-minute", -240)))).toBe(stamp(_hygiene_fixtureIso(26285400000, "zone-minute", -240)))
    expect(nextCalendarOccurrence({ ...fold, policies: { ...fold.policies, fold: 'later' } }, stamp(_hygiene_fixtureIso(26280000000, "zone-minute", -240)))).toBe(stamp(_hygiene_fixtureIso(26289000000, "zone-minute", -300)))
    expect(() => parseAgentScheduleCalendar({ ...gap, timezone: 'Invalid/Zone' })).toThrow()
    expect(() => parseAgentScheduleCalendar(rules('once', { date: _hygiene_fixtureCivil(2, 30) }))).toThrow()
  })
})

describe('original schedule owner', () => {
  it('persists the exact authenticated calendar author separately from execution', async () => {
    const h = await owner()
    const author = { hostId: 'author-host', agentSessionId: 'original-author' }
    const request = { target, everyMs: 60_000, prompt: 'Review the original work.', operationId: 'author-proof' }
    expect(() => parseScheduleRpcParams('schedule.create', { ...request, createdByAgent: author })).toThrow()
    const result = await h.manager.call('schedule.create', request, { scheduleCreator: author })
    expect(result.schedule).toMatchObject({ ...target, createdByAgent: author })
    await h.manager.stop()
    const restored = h.reopen()
    expect((await restored.call('schedule.inspect', { scheduleId: result.schedule.loopId })).schedule?.createdByAgent).toEqual(author)
    const again = await restored.call('schedule.create', request)
    expect(again.schedule.createdByAgent).toEqual(author)
  })

  it('runs Mote schedules without an Agent target and recovers their original Thread', async () => {
    const h = await owner()
    const mote = { spaceId: 'original-mote', zoneId: 'mote-home', expectedResource: {
      hostId: 'local', workspaceId: 'mote-workspace', workspacePath: target.workspacePath } }
    const person = { principal: { kind: 'user' as const, id: 'person' } }
    const agents = new Map<string, { kind: 'agent'; agentSessionId: string; run: { runId: string }; workspacePath: string }>()
    const receipts = new Map<string, unknown>()
    const retired = new Set<string>()
    let uncertain = false, resourceOffline = false, launches = 0
    const launch = vi.fn(async (_work, _operationId, executor: string) => {
      const agentSessionId = executor + '-' + (++launches)
      agents.set(agentSessionId, { kind: 'agent', agentSessionId, run: { runId: 'run-' + launches }, workspacePath: target.workspacePath })
      return agentSessionId
    })
    type Client = ReturnType<Parameters<typeof createMoteScheduleThreads>[0]['client']>
    const client = {
      readAgentInputEpoch: async () => undefined,
      listHostExecutors: async () => ({ executors: ['first', 'second'].map(executorId => ({ executorId, availability: 'available' })) }),
      inspectAgentCreation: async (id: string) => retired.has(id) ? { kind: 'retired-agent' } : agents.get(id),
      ensureAgentContinuity: async ({ agentSessionId }: { agentSessionId: string }) => uncertain
        ? { kind: 'unavailable', evidence: { kind: 'runtime-unavailable' }, reason: 'runtime-unavailable' }
        : { kind: 'reattachable', session: agents.get(agentSessionId) },
      inspectAgentInput: async ({ key }: { key: { submissionId: string } }) => receipts.get(key.submissionId) ?? null,
      submitAgentPrompt: async (input: { agentSessionId: string; expectedRun: { runId: string }; operationId: string }) => {
        const key = { kind: 'prompt', agentSessionId: input.agentSessionId, expectedRun: input.expectedRun, submissionId: input.operationId }
        const receipt = { key, ref: { key }, control: { ref: { key } }, persistence: 'confirmed', status: 'admitted' }
        receipts.set(key.submissionId, receipt)
        return receipt
      }
    } as unknown as Client
    const install = (manager: typeof h.manager) => manager.setMoteScheduleThreads(createMoteScheduleThreads({
      path: join(h.dir, 'threads.sqlite'), client: () => client, launch,
      resource: async () => {
        if (resourceOffline) throw new Error('Mote resource temporarily unreadable')
        return { path: target.workspacePath, executors: () => ['first', 'second'] }
      }
    }))
    install(h.manager)
    const definition = (await h.manager.call('schedule.catalog', {})).definitions[0]!.reference
    const request = { mote: { target: mote }, definition, operationId: 'mote-thread-subscription', timing: { everyMs: 60_000 } }
    const { schedule } = await h.manager.call('schedule.subscribe', request, person)
    expect(schedule).toMatchObject({ agentSessionId: '', providerId: '', moteWork: { kind: 'internal', mote, thread: 'reuse' } })
    expect(launch).not.toHaveBeenCalled()
    expect((await h.manager.call('schedule.list', { mote }, person)).schedules).toEqual([schedule])
    expect((await h.manager.call('schedule.list', { scope: { hostId: target.hostId, workspacePath: target.workspacePath } }, person)).schedules).toEqual([])
    await h.manager.stop()
    let next = h.reopen(); install(next)
    const advance = async (at: number) => {
      h.set({ now: at })
      await next.check(at)
      return (await next.call('schedule.inspect', { scheduleId: schedule.loopId }, person)).schedule!
    }
    await next.start()
    const first = await advance(schedule.nextCheckAt)
    expect(first.lastMotePublication).toMatchObject({ agentSessionId: 'first-1', runId: 'run-1' })
    resourceOffline = true
    const unprepared = await advance(first.nextCheckAt)
    expect(unprepared.pendingCompletion).toBeDefined()
    await next.stop()
    next = h.reopen(); install(next); await next.start()
    resourceOffline = false
    const latest = first.nextCheckAt + 4 * 60_000
    const second = await advance(latest)
    expect(second.lastMotePublication?.occurrenceAt).toBe(latest)
    expect(second.lastMotePublication).toMatchObject({ conversationId: first.lastMotePublication!.conversationId, agentSessionId: 'first-1' })
    uncertain = true
    const held = await advance(second.nextCheckAt)
    expect(held).toMatchObject({ lastOutcome: 'unknown', nextCheckAt: second.nextCheckAt })
    expect(launch).toHaveBeenCalledTimes(1)
    retired.add('first-1')
    const third = await advance(second.nextCheckAt + 2 * 60_000)
    expect(third.lastMotePublication?.occurrenceAt).toBe(second.nextCheckAt)
    uncertain = false
    expect(third.lastMotePublication).toMatchObject({ conversationId: first.lastMotePublication!.conversationId, agentSessionId: 'second-2', runId: 'run-2' })
    const query = { scheduleId: schedule.loopId, from: schedule.nextCheckAt, to: third.nextCheckAt, limit: 2 }
    const history = await next.call('schedule.history', query, person)
    expect(history.entries.map(entry => entry.agentSessionId)).toEqual(['second-2', 'first-1'])
    expect((await next.call('schedule.history', { ...query, cursor: history.nextCursor! }, person)).entries[0]).toMatchObject({
      agentSessionId: 'first-1', threadId: first.lastMotePublication!.conversationId, runId: 'run-1'
    })
    const report = { reference: { scheduleId: schedule.loopId, occurrenceAt: first.lastOccurrenceAt!,
      inputOperationId: first.lastMotePublication!.messageId }, result: { kind: 'no-candidate' as const, reason: 'No verified evidence.' } }
    const reporter = (agentSessionId: string, runId: string) => ({ caller: { agentSessionId, capability: 'fixture' },
      scheduleReporter: { agentSessionId, hostId: target.hostId, runId } })
    await expect(next.call('schedule.result.publish', report, reporter('second-2', 'run-2'))).rejects.toMatchObject({ code: 'SCHEDULE_INPUT_SOURCE_UNCONFIRMED' })
    await expect(next.call('schedule.result.publish', report, reporter('first-1', 'run-1'))).resolves.toMatchObject({ record: { author: { runId: 'run-1' } } })
    const { schedule: isolated } = await next.call('schedule.create', { mote: { target: mote, thread: 'per-occurrence' },
      operationId: 'per-occurrence', everyMs: 60_000, prompt: 'Review evidence in an independent Thread.' }, person)
    await advance(isolated.nextCheckAt)
    const inspect = async () => (await next.call('schedule.inspect', { scheduleId: isolated.loopId }, person)).schedule!
    const fourth = await inspect()
    await advance(fourth.nextCheckAt)
    expect((await inspect()).lastMotePublication!.conversationId).not.toBe(fourth.lastMotePublication!.conversationId)
    const latestReuse = next.inspectLoop(schedule.loopId)!
    await rm(join(h.dir, 'threads.sqlite'))
    expect((await next.call('schedule.history', query, person)).coverage).toBe('unconfirmed')
    const missingGeneration = await advance(latestReuse.nextCheckAt)
    expect(missingGeneration.lastMotePublication).toEqual(latestReuse.lastMotePublication)
    expect(missingGeneration.lastDecision).toContain('saved Thread generation is unavailable')
    expect((await inspect()).lastOccurrenceAt).toBe(latestReuse.nextCheckAt)
  })

  it('requires the current Main at Mote subscription commit and reads back the exact creator receipt', async () => {
    const h = await owner(), arrived = deferred(), release = deferred()
    const mote = { spaceId: 'selected-mote', zoneId: 'selected-home', expectedResource: {
      hostId: target.hostId, workspaceId: 'selected-workspace', workspacePath: target.workspacePath } }
    let main = 'first-main'
    h.manager.setMoteWorkOwner({
      withRole: (_mote, commit) => commit(),
      owns: async (_mote, caller) => caller.agentSessionId === main,
      dispatch: async () => { throw new Error('Saving a subscription starts no input') },
      readHistory: async () => ({ coverage: 'recorded-publications', entries: [], nextCursor: null })
    })
    h.manager.setMoteScheduleThreads(createMoteScheduleThreads({
      path: join(h.dir, 'threads.sqlite'),
      resource: async () => { arrived.resolve(); await release.promise; return { path: target.workspacePath, executors: () => [] } },
      launch: async () => { throw new Error('Saving a subscription starts no Thread') },
      client: epochOnlyClient
    }))
    const actor = (id: string) => ({ caller: { agentSessionId: id, capability: 'fixture' },
      scheduleCreator: { hostId: target.hostId, agentSessionId: id } })
    const { definitions } = await h.manager.call('schedule.catalog', {})
    const request = { mote: { target: mote }, definition: definitions[0]!.reference, operationId: 'main-subscribe' }
    const pending = h.manager.call('schedule.subscribe', request, actor(main))
    await arrived.promise
    main = 'successor'
    release.resolve()
    expect(await pending.then(() => 'admitted', error => error.code)).toBe('CONTROL_PERMISSION_DENIED')
    const admitted = await h.manager.call('schedule.subscribe', request, actor(main))
    main = 'later'
    expect(await h.manager.call('schedule.subscribe', request, actor('successor'))).toEqual(admitted)
    await expect(h.manager.call('schedule.subscribe', request, actor('first-main'))).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  })

  it('checks conflicting Session operations without projecting unrelated schedules', async () => {
    const h = await owner(), operationId = 'existing-session-operation'
    await h.manager.call('schedule.create', { target, afterMs: 60_000, prompt: 'Original', operationId })
    const other = await h.manager.call('schedule.create', {
      target, afterMs: 60_000, prompt: 'Unrelated', operationId: 'another-operation'
    })
    const { definitions } = await h.manager.call('schedule.catalog', {})
    const cloned = vi.spyOn(globalThis, 'structuredClone')
    try {
      await expect(h.manager.call('schedule.subscribe', { target, definition: definitions[0]!.reference, operationId }))
        .rejects.toMatchObject({ code: 'SCHEDULE_OPERATION_CONFLICT' })
      await expect(h.manager.call('schedule.create', { target, afterMs: 60_000, prompt: 'Changed', operationId }))
        .rejects.toMatchObject({ code: 'SCHEDULE_OPERATION_CONFLICT' })
      expect(cloned.mock.calls.length).toBeGreaterThan(0)
      expect(cloned.mock.calls.flatMap(([value]) => Array.isArray(value) ? value : [value])
        .some(value => value?.loopId === other.schedule.loopId)).toBe(false)
    } finally { cloned.mockRestore() }
  })

  it('checks subscription authority for new Thread actions and reconciles an accepted claim read-only', async () => {
    const h = await owner()
    const path = join(h.dir, 'threads.sqlite')
    const work = { kind: 'internal' as const, mote: { spaceId: 'mote', zoneId: 'home', expectedResource: {
      hostId: 'local', workspaceId: 'workspace', workspacePath: target.workspacePath } }, thread: 'reuse' as const }
    const tick = { scheduleId: 'subscription', occurrenceAt: 500, operationId: 'tick' }
    const operationId = moteScheduleInputOperationId(tick.scheduleId, tick.occurrenceAt)
    const run = { runId: 'original-run' }, sessionId = 'original-session'
    const key = { kind: 'prompt', agentSessionId: sessionId, expectedRun: run, submissionId: operationId }
    const inspect = vi.fn<() => Promise<unknown>>(async () => null)
    const actions = vi.fn(async () => { throw new Error('Unexpected Thread mutation') })
    const threads = createMoteScheduleThreads({ path, launch: actions,
      resource: async () => ({ path: target.workspacePath, executors: () => [] }),
      client: () => ({ inspectAgentInput: inspect, inspectAgentCreation: async () => ({ kind: 'agent', agentSessionId: sessionId, run, workspacePath: target.workspacePath }),
        listHostExecutors: actions, rejoinAgentInputWaiting: actions, submitAgentPrompt: actions
      } as unknown as ReturnType<Parameters<typeof createMoteScheduleThreads>[0]['client']>)
    })
    const denied = vi.fn(async () => { throw new Error('Definition was removed') })
    const dispatch = () => threads.dispatch(work, 'Frozen input', tick, async () => {}, true, target.workspacePath, denied)
    await expect(dispatch()).rejects.toThrow('Definition was removed')
    expect(actions).not.toHaveBeenCalled()
    const claim = { threadId: conversationKey(work, tick.scheduleId, tick.occurrenceAt), sessionId, run, recap: { text: 'Frozen input', truncated: false } }
    const db = new DatabaseSync(path)
    try {
      db.exec('CREATE TABLE inputs (schedule TEXT, occurrence INTEGER, body TEXT, accepted INTEGER, PRIMARY KEY(schedule,occurrence))')
      db.prepare('INSERT INTO inputs VALUES(?,?,?,0)').run(tick.scheduleId, tick.occurrenceAt, JSON.stringify(claim))
      await expect(dispatch()).rejects.toThrow('Definition was removed')
      const submitted = { ...claim, submission: { phase: 'submitted', owner: 'original-host', pid: process.pid } }
      db.prepare('UPDATE inputs SET body=? WHERE schedule=? AND occurrence=?').run(JSON.stringify(submitted), tick.scheduleId, tick.occurrenceAt)
    } finally { db.close() }
    inspect.mockResolvedValueOnce({ persistence: 'confirmed', continuation: 'rejoin-wait', status: 'waiting', observation: 'rejoin-needed',
      key, ref: { key }, control: { state: 'enabled', ref: { key } } })
    await expect(dispatch()).rejects.toThrow('Definition was removed')
    denied.mockClear()
    inspect.mockRejectedValueOnce(new Error('Original receipt unavailable'))
    await expect(dispatch()).rejects.toThrow('Original receipt unavailable')
    inspect.mockResolvedValueOnce({ persistence: 'confirmed', status: 'admitted', key, ref: { key }, control: { ref: { key } } })
    const original = { conversationId: claim.threadId, messageId: operationId, agentSessionId: sessionId, runId: run.runId }
    await expect(dispatch()).resolves.toEqual(original)
    inspect.mockClear()
    await expect(dispatch()).resolves.toEqual(original)
    expect(inspect).not.toHaveBeenCalled()
    expect(actions).not.toHaveBeenCalled()
    expect(denied).not.toHaveBeenCalled()
  })

  it('pages original Thread history over RPC and projects only its original native outcome', async () => {
    const fixture = await createScheduleRpcFixture({ now: () => 0 })
    try {
      const path = join(fixture.directory, 'threads.sqlite')
      const run = { runId: 'history-run' }, sessionId = 'history-session'
      const inspect = vi.fn(async ({ key }: { key: { submissionId: string } }) => ({
        key, ref: { key }, control: { ref: { key } }, persistence: 'confirmed', status: 'admitted',
        admission: { agentSessionId: sessionId, run,
          admission: { inputKey: key, submissionId: key.submissionId, transport: 'native', acknowledged: true, native: { outcome: 'admitted' } },
          nativeResult: { state: 'completed', run, promptSubmissionId: key.submissionId, observedAt: 900 } }
      }))
      const launch = vi.fn(async () => { throw new Error('A history read cannot launch a Thread') })
      fixture.manager.setMoteScheduleThreads(createMoteScheduleThreads({ path, launch,
        resource: async () => ({ path: target.workspacePath, executors: () => [] }),
        client: () => ({ ...epochOnlyClient(), inspectAgentInput: inspect } as unknown as ReturnType<Parameters<typeof createMoteScheduleThreads>[0]['client']>)
      }))
      const { schedule } = await fixture.rpc.call('schedule.create', { mote: { target: { spaceId: 'history-mote', zoneId: 'history-home',
        expectedResource: { hostId: 'local', workspaceId: 'workspace', workspacePath: target.workspacePath } } },
        prompt: 'Read the original work', everyMs: 60_000, operationId: 'history-pages' })
      const scheduleId = schedule.loopId
      const body = JSON.stringify({ threadId: 'thread', sessionId, run, recap: { text: 'Frozen input', truncated: false },
        accepted: { delivery: 'native-admitted', runId: run.runId } })
      const db = new DatabaseSync(path)
      try {
        db.exec('CREATE TABLE inputs (schedule TEXT, occurrence INTEGER, body TEXT, accepted INTEGER, PRIMARY KEY(schedule,occurrence))')
        db.prepare('WITH RECURSIVE times(t) AS (VALUES(1) UNION ALL SELECT t+1 FROM times WHERE t<257) INSERT INTO inputs SELECT ?,t,?,1 FROM times').run(scheduleId, body)
      } finally { db.close() }
      const query = { scheduleId, from: 1, to: 258, bucketStarts: [1, 128] }
      const reading = fixture.rpc.call('schedule.history', query)
      await expect(reading).resolves.toMatchObject({ coverage: 'recorded-inputs' })
      const first = await reading
      expect(first.buckets?.map(bucket => bucket.groups)).toEqual([
        [{ count: 126, firstAt: 2, lastAt: 127, nativeState: 'completed', delivery: 'native-admitted', originalLabel: 'Frozen input' }],
        [{ count: 130, firstAt: 128, lastAt: 257, nativeState: 'completed', delivery: 'native-admitted', originalLabel: 'Frozen input' }]
      ])
      expect(inspect).toHaveBeenCalledTimes(256)
      expect(first.nextCursor).toBeTruthy()
      const second = await fixture.rpc.call('schedule.history', { ...query, cursor: first.nextCursor! })
      expect(second).toMatchObject({ nextCursor: null, buckets: [{ groups: [{ count: 1, firstAt: 1, lastAt: 1 }] }] })
      await expect(fixture.rpc.call('schedule.history', { ...query, cursor: first.nextCursor!, bucketStarts: [1, 129] })).rejects.toThrow(/cursor/i)
      const single = { scheduleId, from: 257, to: 258 }
      const entry = { occurrenceAt: 257, runId: run.runId, delivery: 'native-admitted', operationId: moteScheduleInputOperationId(scheduleId, 257) }
      expect(await fixture.rpc.call('schedule.history', single)).toMatchObject({ entries: [{ ...entry, nativeResult: { state: 'completed', observedAt: 900 } }] })
      const current = inspect.getMockImplementation()!
      inspect.mockImplementationOnce(async query => {
        const receipt = await current(query)
        receipt.admission.nativeResult.run = { runId: 'later-run' }
        return receipt
      })
      expect(await fixture.rpc.call('schedule.history', single)).toMatchObject({ entries: [{ ...entry, nativeResult: { state: 'unknown' } }] })
      inspect.mockResolvedValueOnce(null as unknown as Awaited<ReturnType<typeof current>>)
      expect(await fixture.rpc.call('schedule.history', single)).toMatchObject({ coverage: 'unconfirmed', entries: [{ ...entry, nativeResult: { state: 'unknown' } }] })
      inspect.mockRejectedValueOnce(new Error('Core receipt temporarily unavailable'))
      expect(await fixture.rpc.call('schedule.history', single)).toMatchObject({ coverage: 'unconfirmed', entries: [{ ...entry, nativeResult: { state: 'unknown' } }] })
      expect(launch).not.toHaveBeenCalled()
    } finally { await fixture.dispose() }
  })

  it('publishes a result only for the confirmed original reporting Run and preserves it across restart', async () => {
    const knownRun = 'exact-result-run'
    const history = vi.fn<NonNullable<FutureProgressInputOwner['readHistory']>>(async (_loop, { from }) => ({
      coverage: 'recorded-inputs', nextCursor: null,
      entries: [{ occurrenceAt: from, operationId: 'original-work-input', runId: knownRun, delivery: 'native-admitted',
        nativeResult: { state: 'unknown' }, recap: null }]
    }))
    const h = await owner(undefined, undefined, undefined, undefined, undefined, history)
    const catalog = await h.manager.call('schedule.catalog', {})
    const definition = catalog.definitions[0]!.reference
    const { schedule } = await h.manager.call('schedule.subscribe', { target, definition, operationId: 'result-subscription' })
    const reference = { scheduleId: schedule.loopId, occurrenceAt: schedule.nextCheckAt, inputOperationId: 'original-work-input' }
    const request = { reference, result: { kind: 'method-candidate' as const, problem: 'The stale work index misrouted a task.',
      method: 'Open the latest confirmed source for the exact work.', scope: 'Decisions for this workface.', falsifier: 'Replay a similarly named decision from another workface.',
      sources: ['work-evidence.md#decision-3'] } }
    const reader = { principal: { kind: 'user' as const, id: 'person' } }
    const reporter = (runId: string) => ({ caller: { agentSessionId: target.agentSessionId, capability: 'fixture' },
      scheduleReporter: { agentSessionId: target.agentSessionId, hostId: target.hostId, runId } })
    const wrong = await h.manager.call('schedule.result.publish', request, reporter('replacement-run')).then(() => 'accepted', error => error.code)
    expect(wrong).toBe('SCHEDULE_INPUT_SOURCE_UNCONFIRMED')
    await expect(h.manager.call('schedule.result.publish', request, reader)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
    const savedResult = await h.manager.call('schedule.result.publish', request, reporter(knownRun))
    expect(savedResult).toMatchObject({ diskDurability: 'confirmed', record: { ...request, definition, author: { runId: knownRun } } })
    history.mockClear()
    history.mockRejectedValue(new AgentMuxError('The original input history is temporarily unavailable.', 'CONTROL_UNAVAILABLE'))
    const replay = await h.manager.call('schedule.result.publish', request, reporter(knownRun))
      .then(receipt => receipt, error => error.code)
    expect(replay).toEqual(savedResult)
    await expect(h.manager.call('schedule.result.publish', { ...request, result: { kind: 'no-candidate', reason: 'Changed result' } }, reporter(knownRun)))
      .rejects.toMatchObject({ code: 'SCHEDULE_RESULT_CONFLICT' })
    await expect(h.manager.call('schedule.result.publish', request, reporter('replacement-run')))
      .rejects.toMatchObject({ code: 'SCHEDULE_INPUT_SOURCE_UNCONFIRMED' })
    expect(history).not.toHaveBeenCalled()
    await expect(h.manager.call('schedule.result.publish', { ...request, reference: { ...reference, inputOperationId: 'unproven-input' } }, reporter(knownRun)))
      .rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
    expect(history).toHaveBeenCalledTimes(1)
    await h.manager.call('schedule.cancel', { scheduleId: schedule.loopId, expectedRevision: 1, operationId: 'cancel-result-subscription' })
    await h.manager.stop()
    const reopened = h.reopen()
    await reopened.start()
    expect(await reopened.call('schedule.result.read', reference, reader)).toEqual({ record: savedResult.record })
    expect(await reopened.call('schedule.result.read', { ...reference, inputOperationId: 'another-input' }, reader)).toEqual({ record: null })
  })


  it.each([false, true])('keeps the original input when the source is withdrawn after a pending occurrence (accepted=%s)', async accepted => {
    const catalogRoot = await mkdtemp(_hygiene_fixturePath('tmp/am-schedule-source-'))
    dirs.push(catalogRoot)
    const path = join(catalogRoot, 'schedule-plugins.json')
    const plugin = { id: 'example.withdrawn', version: '1.0.0', schedules: [{
      id: 'review', title: 'Review', description: 'Review the original work.', defaultTiming: { everyMs: 60000 }, prompt: 'Review the original work.'
    }] }
    await writeFile(path, JSON.stringify([plugin]))
    const h = await owner(undefined, undefined, undefined, undefined, () => readSchedulePlugins(catalogRoot))
    const mote = { spaceId: 'original-mote', zoneId: 'original-home', expectedResource: {
      hostId: 'local', workspaceId: 'original-workspace', workspacePath: target.workspacePath
    } }
    const person = { principal: { kind: 'user' as const, id: 'person' } }
    const threadAgent = { kind: 'agent', agentSessionId: 'original-thread-agent',
      run: { runId: 'original-run' }, workspacePath: target.workspacePath }
    let executorAvailable = accepted, receipt: unknown
    const launch = vi.fn(async () => threadAgent.agentSessionId)
    const submit = vi.fn(async ({ operationId }: { operationId: string }) => {
      const key = { kind: 'prompt', agentSessionId: threadAgent.agentSessionId, expectedRun: threadAgent.run, submissionId: operationId }
      receipt = { key, ref: { key }, control: { ref: { key } }, persistence: 'confirmed', status: 'admitted' }
      throw new Error('The original Core response was lost.')
    })
    type Client = ReturnType<Parameters<typeof createMoteScheduleThreads>[0]['client']>
    const client = {
      listHostExecutors: async () => ({ executors: executorAvailable ? [{ executorId: 'original-executor', availability: 'available' }] : [] }),
      readAgentInputEpoch: async () => undefined,
      inspectAgentCreation: async () => threadAgent,
      inspectAgentInput: async () => receipt ?? null,
      submitAgentPrompt: submit
    } as unknown as Client
    const install = (manager: typeof h.manager) => manager.setMoteScheduleThreads(createMoteScheduleThreads({
      path: join(h.dir, 'withdrawn-threads.sqlite'), client: () => client, launch,
      resource: async () => ({ path: target.workspacePath, executors: () => ['original-executor'] })
    }))
    install(h.manager)
    const definition = (await h.manager.call('schedule.catalog', {})).definitions.find(entry => entry.reference.pluginId === plugin.id)!.reference
    const { schedule } = await h.manager.call('schedule.subscribe', { mote: { target: mote }, definition, operationId: 'original-plugin-subscription' }, person)
    h.set({ now: schedule.nextCheckAt })
    await h.manager.check(schedule.nextCheckAt)
    const pending = (await h.manager.call('schedule.inspect', { scheduleId: schedule.loopId }, person)).schedule!
    expect(pending.pendingCompletion).toBeDefined()
    expect(submit).toHaveBeenCalledTimes(accepted ? 1 : 0)
    await h.manager.stop()

    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unrelated source is offline'))
    try {
      await writeFile(path, JSON.stringify([{ url: 'https://unrelated.invalid/schedules' }]))
      const restarted = h.reopen()
      install(restarted)
      executorAvailable = true
      const now = schedule.nextCheckAt + 15000
      h.set({ now })
      await restarted.start()
      await restarted.check(now)
      const current = (await restarted.call('schedule.inspect', { scheduleId: schedule.loopId }, person)).schedule!
      expect(launch).toHaveBeenCalledTimes(accepted ? 1 : 0)
      expect(submit).toHaveBeenCalledTimes(accepted ? 1 : 0)
      if (accepted) {
        expect(current.lastMotePublication).toMatchObject({
          agentSessionId: threadAgent.agentSessionId, runId: threadAgent.run.runId, occurrenceAt: schedule.nextCheckAt
        })
      } else {
        expect(current).toMatchObject({ status: 'paused', pause: { reason: 'source-changed' },
          pendingCompletion: pending.pendingCompletion })
      }
    } finally { fetch.mockRestore() }
  })


  it('advances to the latest due time only when Thread preparation never began', async () => {
    const h = await owner()
    const mote = { spaceId: 'original-mote', zoneId: 'original-home', expectedResource: {
      hostId: 'local', workspaceId: 'original-workspace', workspacePath: target.workspacePath
    } }
    let ready = false
    const session = { kind: 'agent', agentSessionId: 'original-thread-agent', run: { runId: 'original-run' }, workspacePath: target.workspacePath }
    const submit = vi.fn(async (input: { operationId: string }) => {
      const key = { kind: 'prompt', agentSessionId: session.agentSessionId, expectedRun: session.run, submissionId: input.operationId }
      return { key, ref: { key }, control: { ref: { key } }, persistence: 'confirmed', status: 'admitted' }
    })
    type Client = ReturnType<Parameters<typeof createMoteScheduleThreads>[0]['client']>
    const client = { listHostExecutors: async () => ({ executors: ready ? [{ executorId: 'executor', availability: 'available' }] : [] }),
      readAgentInputEpoch: async () => undefined, inspectAgentCreation: async () => session,
      inspectAgentInput: async () => null, submitAgentPrompt: submit } as unknown as Client
    h.manager.setMoteScheduleThreads(createMoteScheduleThreads({
      path: join(h.dir, 'unprepared-threads.sqlite'), client: () => client, launch: async () => session.agentSessionId,
      resource: async () => ({ path: target.workspacePath, executors: () => ['executor'] })
    }))
    const person = { principal: { kind: 'user' as const, id: 'person' } }
    const { schedule } = await h.manager.call('schedule.create', {
      mote: { target: mote }, operationId: 'prepare-original-thread', everyMs: 60000, prompt: 'Read the original work.'
    }, person)
    await h.manager.check(schedule.nextCheckAt)
    expect(h.manager.inspectLoop(schedule.loopId)?.pendingCompletion).toBeDefined()
    expect(submit).not.toHaveBeenCalled()
    ready = true
    const latest = schedule.nextCheckAt + 4 * 60000
    await h.manager.check(latest)
    expect(submit).toHaveBeenCalledOnce()
    expect(h.manager.inspectLoop(schedule.loopId)?.lastMotePublication?.occurrenceAt).toBe(latest)
  })

  it('retains its last confirmed definitions while original plugin configuration is unreadable', async () => {
    const directory = await mkdtemp(_hygiene_fixturePath('tmp/am-schedule-snapshot-'))
    dirs.push(directory)
    const file = join(directory, 'schedule-plugins.json')
    const plugin = { id: 'example.retained', version: '1.0.0', schedules: [{
      id: 'review', title: 'Review', description: 'Review the original work.', defaultTiming: { everyMs: 60000 }, prompt: 'Review the original work.'
    }] }
    await writeFile(file, JSON.stringify([plugin]))
    const initial = await readSchedulePlugins(directory)
    const entry = initial.registry.scheduleCatalog().find(entry => entry.reference.pluginId === plugin.id)
    expect(entry).toBeDefined()
    await writeFile(file, '{')
    const unreadable = await readSchedulePlugins(directory)
    expect(unreadable.coverage?.configConfirmed).toBe(false)
    expect(unreadable.registry.scheduleCatalog()).toContainEqual(entry)
    await writeFile(file, '[]')
    const removed = await readSchedulePlugins(directory)
    expect(removed.coverage?.configConfirmed).toBe(true)
    expect(removed.registry.scheduleCatalog()).not.toContainEqual(entry)
    expect(removed.coverage?.sources.get(plugin.id)).toBe('local:' + plugin.id)
  })

  it('only subscribes the exact offered definition snapshot and retains original retry after a plugin change', async () => {
    const definition = { id: 'review', title: 'A third-party review', description: 'Review open work.', defaultTiming: { everyMs: 60_000 }, prompt: 'Review the original work.' }
    let version = '1.0.0'
    const h = await owner(undefined, undefined, undefined, undefined, async () => ({
      registry: createDefaultAgentMuxPluginRegistry([{ id: 'example.review', version, schedules: [definition] }]), issues: []
    }))
    const catalog = await h.manager.call('schedule.catalog', {})
    expect(catalog.definitions.filter(entry => entry.source === 'official').map(({ title, reference }) => [reference.scheduleId, title])).toEqual([
      ['dreaming-rsi', 'DreamingRSI'], ['daily-work-plan', 'Daily work plan'], ['weekly-work-review', 'Weekly work review'],
      ['commitment-review', 'Commitment follow-up'], ['goal-progress-review', 'Goal progress check'],
      ['personal-trajectory', 'Personal timeline'], ['mote-heartbeat', 'Automatic care (Heartbeat)']
    ])
    const entry = catalog.definitions.find(item => item.reference.pluginId === 'example.review')!
    expect(entry).not.toHaveProperty('prompt')
    const input = { target, definition: entry.reference, operationId: 'subscribe-original' }
    const wrongDefinition = await h.manager.call('schedule.subscribe', { ...input, definition: { ...entry.reference, digest: '0'.repeat(64) } })
      .then(() => 'accepted', error => error.code)
    expect(wrongDefinition).toBe('SCHEDULE_DEFINITION_UNAVAILABLE')
    const { schedule } = await h.manager.call('schedule.subscribe', input)
    expect(schedule).toMatchObject({ ...target, everyMs: 60_000, prompt: definition.prompt, subscription: { definition: entry } })
    await expect(h.manager.call('schedule.subscribe', { ...input, timing: { everyMs: 120_000 } }))
      .rejects.toMatchObject({ code: 'SCHEDULE_OPERATION_CONFLICT' })
    expect((await h.manager.call('schedule.inspect', { operationId: input.operationId })).schedule?.loopId).toBe(schedule.loopId)
    await h.manager.stop()
    version = '2.0.0'
    const restarted = h.reopen()
    expect((await restarted.call('schedule.subscribe', input)).schedule.loopId).toBe(schedule.loopId)
    h.set({ now: schedule.nextCheckAt })
    await restarted.check(schedule.nextCheckAt)
    expect((await restarted.call('schedule.inspect', { scheduleId: schedule.loopId })).schedule).toMatchObject({
      status: 'paused', pause: { reason: 'source-changed' }, nextCheckAt: schedule.nextCheckAt, subscription: { definition: entry }
    })
  })

  it.each(['withdrawn', 'unconfirmed'] as const)('checks the %s Session subscription source at the original input port', async change => {
    const plugin = { id: 'test.review', version: '1.0.0', schedules: [{ id: 'review', title: 'Review',
      description: 'Review saved work.', defaultTiming: { everyMs: 60_000 }, prompt: 'Review the original evidence.' }] }
    let installed = true, offline = false
    const send = vi.fn()
    const h = await owner(async (_loop, _operationId, _current, _signal, dispatched, authority) => {
      installed = false
      offline = change === 'unconfirmed'
      await h.manager.call('schedule.catalog', {})
      await authority?.assertCurrent?.()
      dispatched?.()
      send()
      return 'sent'
    }, undefined, undefined, undefined, async () => ({
      registry: createDefaultAgentMuxPluginRegistry(installed ? [plugin] : []),
      issues: offline ? ['Original resource unavailable'] : []
    }))
    const catalog = await h.manager.call('schedule.catalog', {})
    const definition = catalog.definitions.find(entry => entry.reference.pluginId === plugin.id)!.reference
    const { schedule } = await h.manager.call('schedule.subscribe', { target, definition, operationId: 'subscribe-session' })
    h.set({ now: schedule.nextCheckAt })
    await h.manager.check(schedule.nextCheckAt)
    expect(send).not.toHaveBeenCalled()
    const saved = h.manager.inspectLoop(schedule.loopId)!
    expect(saved).toMatchObject({ status: offline ? 'active' : 'paused', nextCheckAt: schedule.nextCheckAt,
      lastOutcome: 'skipped', ...(offline ? {} : { pause: { reason: 'source-changed' } }) })
    expect(saved.pendingCompletion).toBeUndefined()
    expect(saved.lastInputRef).toBeUndefined()
  })

  it('manages official automatic care through its original Mote', async () => {
    const h = await owner()
    h.manager.setMoteScheduleThreads(createMoteScheduleThreads({
      path: join(h.dir, 'threads.sqlite'), client: epochOnlyClient,
      resource: async () => ({ path: target.workspacePath, executors: () => [] }),
      launch: async () => { throw new Error('Reading or rejecting a managed entry starts no Thread') }
    }))
    const entry = (await h.manager.call('schedule.catalog', {})).definitions.find(item => item.management === 'mote-heartbeat')!
    expect(entry).toMatchObject({ source: 'official', category: 'agentmux', defaultTiming: { everyMs: 1_800_000 } })
    const direct = await h.manager.call('schedule.subscribe', { target, definition: entry.reference, operationId: 'duplicate-heartbeat' })
      .then(() => 'accepted', error => error.code)
    expect(direct).toBe('SCHEDULE_MANAGED_SOURCE')
    const mote = { spaceId: 'mote', zoneId: 'mote-home', expectedResource: { hostId: target.hostId, workspacePath: target.workspacePath, workspaceId: 'workspace' } }
    await expect(h.manager.call('schedule.subscribe', { mote: { target: mote }, definition: entry.reference, operationId: 'duplicate-mote-heartbeat' }, { principal: { kind: 'user', id: 'person' } }))
      .rejects.toMatchObject({ code: 'SCHEDULE_MANAGED_SOURCE' })
    expect(h.manager.list()).toEqual([])
    expect(() => createDefaultAgentMuxPluginRegistry([{ id: 'example.spoof', version: '1', schedules: [
      { id: 'care', title: 'Care', description: 'Care', prompt: 'Work.', defaultTiming: { everyMs: 60_000 }, management: 'mote-heartbeat' }
    ] }])).toThrow('Managed schedules require the official catalog source')
  })

  it('projects only bounded raster previews and keeps the original definition identity', async () => {
    const basic = { id: 'review', title: 'Review', description: 'Review the sample.', prompt: 'Check it.', defaultTiming: { everyMs: 60_000 } }
    const read = async (preview: unknown) => {
      const directory = await mkdtemp(_hygiene_fixturePath("tmp/am-preview-")); dirs.push(directory)
      await writeFile(join(directory, 'schedule-plugins.json'), JSON.stringify([{ id: 'example.preview', version: '1', schedules: [{ ...basic, preview }] }]))
      const catalog = await readSchedulePlugins(directory)
      expect(catalog.issues).toEqual([])
      return catalog.registry.scheduleCatalog().find(item => item.reference.pluginId === 'example.preview')!
    }
    const withImage = await read({ calendar: true, image: schedulePreviewImage })
    expect(withImage.preview).toEqual({ calendar: true, image: schedulePreviewImage })
    const imageOnly = await read({ calendar: false, image: schedulePreviewImage })
    expect(imageOnly.preview).toEqual({ calendar: false, image: schedulePreviewImage })
    const unsafe = await read({ calendar: true, image: 'https://example.invalid/image.png' })
    expect(unsafe.preview).toEqual({ calendar: true })
    expect(unsafe.reference).toEqual(withImage.reference)
    expect(imageOnly.reference).toEqual(withImage.reference)
  })

  it('uses complete Goal coverage in the official progress check', () => {
    const registry = createDefaultAgentMuxPluginRegistry()
    const entry = registry.scheduleCatalog().find(item => item.reference.scheduleId === 'goal-progress-review')!
    expect(registry.scheduleDefinition(entry.reference)?.prompt).toContain('amux goal ls --all --latest-activity')
  })

  it('retains a confirmed HTTPS Schedule catalog when its replacement fails validation', async () => {
    const directory = await mkdtemp(_hygiene_fixturePath("tmp/am-schedule-resource-"))
    dirs.push(directory)
    const config = join(directory, 'schedule-plugins.json')
    const plugin = { id: 'example.remote', version: '1', schedules: [
      { id: 'sample', title: 'Sample', description: 'Review the sample.', defaultTiming: { everyMs: 60_000 }, prompt: 'Original.', category: 'general', version: '1.1.0' }
    ] }
    await writeFile(config, JSON.stringify([{ url: 'https://catalog.example.test/release' }]))
    const fetchCatalog = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify([plugin])))
      .mockResolvedValueOnce(new Response(JSON.stringify([{ ...plugin, id: 'partial' }, { ...plugin, schedules: [{}] }])))
    vi.stubGlobal('fetch', fetchCatalog)
    try {
      const first = await readSchedulePlugins(directory)
      const catalog = first.registry.scheduleCatalog()
      expect(first.issues).toEqual([])
      expect(catalog.find(entry => entry.reference.pluginId === plugin.id)).toMatchObject({ category: 'general', source: 'third-party', reference: { version: '1.1.0' } })
      const offline = await readSchedulePlugins(directory)
      expect(offline.registry.scheduleCatalog()).toEqual(catalog)
      expect(offline.issues).toEqual([expect.stringContaining('last confirmed definitions')])
      await writeFile(config, '[]')
      expect((await readSchedulePlugins(directory)).registry.scheduleCatalog().map(entry => entry.reference.pluginId)).not.toContain(plugin.id)
      expect(fetchCatalog).toHaveBeenCalledTimes(2)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it.each(['claim', 'prepared-input', 'busy-check'] as const)('retains the due schedule through storage failure at %s', async stage => {
    const dispatched = vi.fn(async () => 'sent' as const)
    const h = await owner(dispatched)
    const { schedule } = await h.manager.call('schedule.create', { target, everyMs: 60_000, prompt: 'next', operationId: 'storage-create' })
    const due = schedule.nextCheckAt
    h.set({ now: due, working: stage === 'busy-check' })
    const save = h.store.save.bind(h.store)
    const fault = vi.spyOn(h.store, 'save').mockImplementation(async loops => {
      const candidate = loops.find(loop => loop.loopId === schedule.loopId)!
      if (stage === 'prepared-input' && !candidate.pendingCompletion) return save(loops)
      throw Object.assign(new Error('Injected write failure'), { code: 'ENOSPC' })
    })
    await expect(h.manager.check(due)).rejects.toMatchObject({ code: 'ENOSPC' })
    expect(fault).toHaveBeenCalled()
    expect(dispatched).not.toHaveBeenCalled()
    const held = (await h.manager.call('schedule.inspect', { scheduleId: schedule.loopId })).schedule!
    expect(held).toMatchObject({ status: 'active', nextCheckAt: due, lastOutcome: 'skipped' })
    expect(held.pendingCompletion).toBeUndefined()
    expect(held.lastInputRef).toBeUndefined()
    fault.mockClear()
    await h.manager.check(due)
    expect(fault).not.toHaveBeenCalled()
    fault.mockRestore()
    h.set({ now: due + 1_000, working: false })
    await h.manager.check(due + 1_000)
    expect(dispatched).toHaveBeenCalledOnce()
    expect((await h.reload())[0]).toMatchObject({ loopId: schedule.loopId, status: 'active', nextCheckAt: due + 60_000 })
  })

  it('reads original schedules from a cold Host without requiring a write', async () => {
    const h = await owner()
    const { schedule } = await h.manager.call('schedule.create', { target, everyMs: 60_000, prompt: 'next', operationId: 'readable-original' })
    await h.manager.stop()
    const restored = new ContinuousProgressLoopManager(h.store, vi.fn(), () => 0, vi.fn())
    const save = vi.spyOn(h.store, 'save').mockRejectedValue(Object.assign(new Error('Injected write failure'), { code: 'ENOSPC' }))
    try {
      await expect(restored.call('schedule.inspect', { scheduleId: schedule.loopId })).resolves.toMatchObject({ schedule })
      await expect(restored.call('schedule.list', {})).resolves.toMatchObject({ schedules: [schedule] })
      expect(save).not.toHaveBeenCalled()
    } finally {
      save.mockRestore()
      await restored.stop()
    }
  })

  it('persists a human postponement without the interrupted unsubmitted preparation', async () => {
    const dispatched = vi.fn(async () => 'sent' as const)
    const h = await owner(dispatched)
    h.manager.setMaintenanceOwner({ maintain: async () => {}, qualify: async () => ({ action: 'continue' }) })
    const { schedule } = await h.manager.call('schedule.create', { target, everyMs: 60_000, prompt: 'next', operationId: 'postpone-create',
      managedSource: { sourceId: 'original-care', revision: 'original-role' } })
    h.set({ now: schedule.nextCheckAt })
    const save = h.store.save.bind(h.store), entered = deferred(), release = deferred()
    let interrupted = false
    const fault = vi.spyOn(h.store, 'save').mockImplementation(async loops => {
      await save(loops)
      if (!interrupted && loops.some(loop => loop.loopId === schedule.loopId && loop.pendingCompletion)) {
        interrupted = true
        entered.resolve()
        await release.promise
        throw Object.assign(new Error('Original directory sync unconfirmed after replacing the file'), { code: 'ENOSPC' })
      }
    })
    const checking = h.manager.check().catch(error => error)
    try {
      await entered.promise
      const stored = (await h.reload())[0]!
      expect(stored.pendingCompletion).toBeDefined()
      const [deferred] = await h.manager.deferManaged([schedule.loopId], 'Original human input postponed care.')
      expect(deferred).toMatchObject({ status: 'fulfilled' })
      const after = (await h.reload())[0]!
      expect(after).toMatchObject({ status: 'active', nextCheckAt: schedule.nextCheckAt + 60_000 })
      expect(after.pendingCompletion).toBeUndefined()
      expect(after.lastInputRef).toBeUndefined()
    } finally {
      release.resolve()
      expect(await checking).toMatchObject({ code: 'ENOSPC' })
      fault.mockRestore()
    }
    expect(dispatched).not.toHaveBeenCalled()
    expect((await h.reload())[0]?.pendingCompletion).toBeUndefined()
  })

  it.each(['occupied','working','permission','missing'] as const)('keeps the occurrence due while %s', async blocked => {
    let calls = 0
    const h = await owner(async () => { calls++; return 'sent' })
    const receipt = await h.manager.call('schedule.create', { target, calendar: rules('daily'), prompt: 'next', operationId: 'create' })
    const due = receipt.schedule.nextCheckAt
    h.set({ now: due, [blocked]: true }); await h.manager.check(due)
    expect(calls).toBe(0); expect(h.manager.list()[0]!.nextCheckAt).toBe(due); expect(h.manager.list()[0]!.pendingCompletion).toBeUndefined()
    h.set({ [blocked]: false }); await h.manager.check(due)
    expect(calls).toBe(1); expect(h.manager.list()[0]!.nextCheckAt).toBe(stamp(_hygiene_fixtureIso(24226200000, "minute")))
  })
  it('freezes and persists the original claim before send, preserving unknown on resume', async () => {
    let h!: Awaited<ReturnType<typeof owner>>, count = 0, original = ''
    h = await owner(async (loop: ContinuousProgressLoop, operationId: string) => {
      const saved = (await h.store.load())[0]!
      expect(saved.pendingCompletion!.operationId).toBe(operationId)
      expect(saved.pendingCompletion!.prompt).toBe('next')
      original ||= operationId; expect(operationId).toBe(original); count++
      return count === 1 ? 'unknown' : 'sent'
    })
    const created = await h.manager.call('schedule.create', { target, calendar: rules('daily'), prompt: 'next', operationId: 'create' })
    const due = created.schedule.nextCheckAt; h.set({ now: due }); await h.manager.check(due)
    expect(h.manager.list()[0]).toMatchObject({ status: 'paused', lastOutcome: 'unknown', nextCheckAt: due })
    await h.manager.check(due); expect(count).toBe(1)
    await h.manager.call('schedule.resume', { scheduleId: created.schedule.loopId, expectedRevision: 1, operationId: 'resume' }); await h.manager.check(due)
    expect(count).toBe(2); expect(h.manager.list()[0]!.pendingCompletion).toBeUndefined()
  })
  it('does not resurrect cancellation through a delayed resume and rejects stale revision', async () => {
    const blocked = deferred(), entered = deferred(); let delay = false
    const h = await owner(undefined, async (_loop, active) => { if (active && delay) { entered.resolve(); await blocked.promise } })
    const created = await h.manager.call('schedule.create', { target, calendar: rules('daily'), prompt: 'next', operationId: 'create' })
    const id = created.schedule.loopId
    await h.manager.call('schedule.pause', { scheduleId: id, expectedRevision: 1, operationId: 'pause' })
    delay = true
    const resumed = h.manager.call('schedule.resume', { scheduleId: id, expectedRevision: 2, operationId: 'resume' }); await entered.promise
    const cancelled = h.manager.call('schedule.cancel', { scheduleId: id, expectedRevision: 3, operationId: 'cancel' })
    blocked.resolve(); await resumed; await cancelled
    expect((await h.store.load())[0]).toMatchObject({ status: 'stopped', revision: 4, lastMutation: { operationId: 'cancel' } })
    await expect(h.manager.call('schedule.resume', { scheduleId: id, expectedRevision: 3, operationId: 'stale' })).rejects.toMatchObject({ code: 'SCHEDULE_REVISION_CONFLICT' })
  })
  it('does not acknowledge a duplicate create before original future-intent save finishes', async () => {
    const blocked = deferred(), entered = deferred()
    const h = await owner(undefined, async () => { entered.resolve(); await blocked.promise; throw new Error('future store failed') })
    const request = { target, calendar: rules('daily'), prompt: 'next', operationId: 'same-create' }
    const first = h.manager.call('schedule.create', request).then(() => 'success', () => 'failed'); await entered.promise
    let resolved = false
    const second = h.manager.call('schedule.create', request).then(() => { resolved = true; return 'success' }, () => { resolved = true; return 'failed' })
    await Promise.resolve(); expect(resolved).toBe(false); blocked.resolve()
    expect(await first).toBe('failed'); expect(await second).toBe('failed')
  })
  it('converges an original failed create before confirming and forwards the authenticated context', async () => {
    const calls: { active: boolean; context?: AgentMuxRpcCallContext }[] = []
    const context: AgentMuxRpcCallContext = { caller: { agentSessionId: 'sender', capability: 'private-test-capability' }, transport: 'unix' }
    const h = await owner(undefined, async (_loop, active, received) => {
      calls.push({ active, ...(received ? { context: received } : {}) }); if (calls.length === 1) throw new Error('Original Core save unknown')
    })
    const request = { target, calendar: rules('daily'), prompt: 'next', operationId: 'same-create' }
    await expect(h.manager.call('schedule.create', request, context)).rejects.toThrow('Core save unknown')
    const original = h.manager.list()[0]!
    const retried = await h.manager.call('schedule.create', request, context)
    expect(retried.schedule).toMatchObject({ loopId: original.loopId, revision: 1, status: 'active' })
    expect(retried.schedule.lastOutcome).toBeUndefined()
    // A failed admission is explicitly deactivated before the same operation is retried.
    expect(calls.map(call => call.active)).toEqual([true, false, true]); expect(calls.every(call => call.context === context)).toBe(true)
    await h.manager.call('schedule.pause', { scheduleId: original.loopId, expectedRevision: 1, operationId: 'pause' }, context)
    const duplicate = await h.manager.call('schedule.create', request, context)
    expect(duplicate.schedule.status).toBe('paused'); expect(calls.at(-1)!.active).toBe(false)
  })
  it('keeps a confirmed schedule eligible when a duplicate create loses its Host save', async () => {
    const dispatched = vi.fn(async () => 'sent' as const), coreIntent = vi.fn(async () => {})
    const h = await owner(dispatched, coreIntent)
    const request = { target, everyMs: 60_000, prompt: 'Retained message', operationId: 'original-create' }
    const { schedule } = await h.manager.call('schedule.create', request)
    const storeWrite = vi.spyOn(h.store, 'save').mockRejectedValueOnce(Error('Duplicate save unavailable'))
    coreIntent.mockRejectedValue(Error('Core unavailable to a duplicate'))
    await expect(h.manager.call('schedule.create', request)).rejects.toThrow('Duplicate save unavailable')
    expect(coreIntent).toHaveBeenCalledOnce()
    expect((await h.reload())[0]).toEqual(schedule)
    expect((await h.manager.call('schedule.create', request)).schedule).toEqual(schedule)
    expect(coreIntent).toHaveBeenCalledOnce()
    storeWrite.mockRestore()
    h.set({ now: schedule.nextCheckAt }); await h.manager.check(schedule.nextCheckAt)
    expect(dispatched).toHaveBeenCalledOnce()
  })
  it('continues the durable original preparation after a Host restart before Core activation', async () => {
    const coreIntent = vi.fn(async () => {}), h = await owner(undefined, coreIntent)
    const request = { target, afterMs: 90_000, prompt: 'Original message', operationId: 'original-preparation' }
    const save = h.store.save.bind(h.store)
    vi.spyOn(h.store, 'save').mockImplementationOnce(async loops => {
      await save(loops)
      throw Error('Host exited after saving the preparation')
    })
    await expect(h.manager.call('schedule.create', request)).rejects.toThrow('exited after saving')
    expect(coreIntent).not.toHaveBeenCalled()
    const [prepared] = await h.reload()
    expect(prepared).toMatchObject({ status: 'paused', pause: { reason: 'preparation' } })
    expect(prepared?.lastOutcome).toBeUndefined()
    await h.manager.stop()
    const restarted = h.reopen()
    const confirmed = await restarted.call('schedule.create', request)
    expect(confirmed.schedule).toMatchObject({ status: 'active', loopId: prepared!.loopId, nextCheckAt: prepared!.nextCheckAt })
    expect(coreIntent).toHaveBeenCalledOnce()
    expect(await h.reload()).toEqual([confirmed.schedule])
  })
  it.each([false, true])('preserves a later explicit pause and interval edit after a late creation result (unknown=%s)', async unknown => {
    const entered = deferred(), release = deferred()
    let coreActive = false
    const h = await owner(undefined, async (_loop, active) => {
      if (active) { entered.resolve(); await release.promise }
      coreActive = active
      if (active && unknown) throw Error('Original Core activation response was lost')
    })
    const request = { target, everyMs: 60_000, prompt: 'Next', operationId: 'create-before-pause' }
    const creation = h.manager.call('schedule.create', request).catch(error => error)
    try {
      await entered.promise
      const [candidate] = h.manager.list()
      const paused = await h.manager.call('schedule.pause', { scheduleId: candidate!.loopId, expectedRevision: 1, operationId: 'original-explicit-pause' })
      const latest = await h.manager.call('schedule.update', { scope: 'future', scheduleId: paused.schedule.loopId, expectedRevision: 2, everyMs: 120_000, operationId: 'original-interval-update' })
      release.resolve()
      const result = await creation
      if (unknown) expect(result).toMatchObject({ message: 'Original Core activation response was lost' })
      else expect(result).toEqual(latest)
      expect(await h.reload()).toEqual([latest.schedule])
      expect((await h.manager.call('schedule.create', request)).schedule).toEqual(latest.schedule)
      expect(coreActive).toBe(false)
    } finally { release.resolve(); await creation }
  })
  it('keeps a newer resume active when a late create has to settle an earlier pause', async () => {
    const creating = deferred(), releaseCreate = deferred(), repairing = deferred(), releaseRepair = deferred()
    let firstActivation = true, pauseWrites = 0, coreActive = false
    const h = await owner(undefined, async (_loop, active) => {
      if (active && firstActivation) { firstActivation = false; creating.resolve(); await releaseCreate.promise }
      if (!active && ++pauseWrites === 2) { repairing.resolve(); await releaseRepair.promise }
      coreActive = active
    })
    const creation = h.manager.call('schedule.create', { target, afterMs: 60_000, prompt: 'Original', operationId: 'create-before-controls' })
    try {
      await creating.promise
      const scheduleId = h.manager.list()[0]!.loopId
      await h.manager.call('schedule.pause', { scheduleId, expectedRevision: 1, operationId: 'original-pause' })
      releaseCreate.resolve(); await repairing.promise
      const resume = h.manager.call('schedule.resume', { scheduleId, expectedRevision: 2, operationId: 'original-resume' })
      releaseRepair.resolve()
      await creation
      const result = await resume
      expect(await h.reload()).toEqual([result.schedule])
      expect(result.schedule).toMatchObject({ status: 'active', revision: 3 })
      expect(coreActive).toBe(true)
    } finally { releaseCreate.resolve(); releaseRepair.resolve(); await creation.catch(() => {}) }
  })
  it('keeps a newer resume active after an earlier failed creation rolls back its intent', async () => {
    const entered = deferred(), release = deferred()
    let phase = 'create', coreActive = false
    const h = await owner(undefined, async (_loop, active) => {
      if (phase === 'create' && active) { phase = 'rollback'; throw Error('Original activation unavailable') }
      if (phase === 'rollback' && !active) { phase = 'resume'; entered.resolve(); await release.promise }
      coreActive = active
    })
    const creation = h.manager.call('schedule.create', { target, afterMs: 60_000, prompt: 'Original', operationId: 'failing-create' }).catch(error => error)
    try {
      await entered.promise
      const scheduleId = h.manager.list()[0]!.loopId
      const resume = h.manager.call('schedule.resume', { scheduleId, expectedRevision: 1, operationId: 'later-resume' })
      release.resolve()
      expect(await creation).toMatchObject({ message: 'Original activation unavailable' })
      expect((await resume).schedule).toMatchObject({ status: 'active', revision: 2 })
      expect(coreActive).toBe(true)
    } finally { release.resolve(); await creation }
  })
  it('validates the original timing request across a changed interval and JSON field order', async () => {
    const h = await owner()
    const request = { target, everyMs: 60_000, prompt: 'Original message', operationId: 'interval-create' }
    const first = await h.manager.call('schedule.create', request)
    const updated = await h.manager.call('schedule.update', { scope: 'future', scheduleId: first.schedule.loopId, expectedRevision: 1, everyMs: 120_000, operationId: 'interval-update' })
    const replay = await h.manager.call('schedule.create', request)
    expect(replay.schedule).toEqual(updated.schedule)
    expect(validateScheduleRpcResult('schedule.create', replay, request)).toEqual(replay)
    await expect(h.manager.call('schedule.create', { ...request, everyMs: 120_000 })).rejects.toMatchObject({ code: 'SCHEDULE_OPERATION_CONFLICT' })
    expect(() => validateScheduleRpcResult('schedule.create', replay, { ...request, everyMs: 120_000 })).toThrow()
    const { weekday, ...rule } = rules('weekly', { weekday: 2 })
    const calendarRequest = { target, calendar: { weekday: weekday!, ...rule }, prompt: 'Calendar message', operationId: 'unordered-calendar' }
    const calendarReceipt = await h.manager.call('schedule.create', calendarRequest)
    expect(validateScheduleRpcResult('schedule.create', calendarReceipt, calendarRequest)).toEqual(calendarReceipt)
  })
  it('keeps an in-flight occurrence eligible when saving a new interval fails', async () => {
    const entered = deferred(), release = deferred()
    const h = await owner(async () => { entered.resolve(); await release.promise; return 'sent' })
    const { schedule } = await h.manager.call('schedule.create', { target, everyMs: 60_000, prompt: 'Next', operationId: 'interval-source' })
    h.set({ now: schedule.nextCheckAt })
    const check = h.manager.check(schedule.nextCheckAt)
    try {
      await entered.promise
      const input = h.manager.inspectLoop(schedule.loopId)!.lastInputRef
      vi.spyOn(h.store, 'save').mockRejectedValueOnce(Error('Interval save unavailable'))
      await expect(h.manager.call('schedule.update', { scope: 'future', scheduleId: schedule.loopId, expectedRevision: 1, everyMs: 120_000, operationId: 'interval-edit' })).rejects.toThrow('Interval save unavailable')
      expect(h.manager.inspectLoop(schedule.loopId)).toMatchObject({ status: 'active', lastInputRef: input })
      release.resolve(); await check
      expect(h.manager.inspectLoop(schedule.loopId)).toMatchObject({ status: 'active', lastOutcome: 'sent', lastInputRef: input })
    } finally { release.resolve(); await check }
  })
  it.each(['pause', 'resume', 'cancel'] as const)('does not repeat an already confirmed %s across a Host restart', async action => {
    const coreIntent = vi.fn(async () => {}), h = await owner(undefined, coreIntent)
    const { schedule } = await h.manager.call('schedule.create', { target, afterMs: 60_000, prompt: 'Original message', operationId: 'original-create' })
    const scheduleId = schedule.loopId
    if (action === 'resume') await h.manager.call('schedule.pause', { scheduleId, expectedRevision: 1, operationId: 'original-pause' })
    const request = { scheduleId, expectedRevision: action === 'resume' ? 2 : 1, operationId: 'original-control' }
    const method = `schedule.${action}` as const
    const result = await h.manager.call(method, request)
    expect(result.schedule.lastMutation).toMatchObject({ phase: 'settled' })
    await h.manager.stop()
    const restarted = h.reopen()
    coreIntent.mockClear().mockRejectedValue(Error('No extra Core write was needed'))
    expect(await restarted.call(method, request)).toEqual(result)
    expect(coreIntent).not.toHaveBeenCalled()
  })
  it('rejects swapped identities, old interval records and counterfeit public receipts', async () => {
    const h = await owner(), params = { target, calendar: rules('daily'), prompt: 'next', operationId: 'create' }
    const receipt = await h.manager.call('schedule.create', params)
    expect(validateScheduleRpcResult('schedule.create', receipt, params)).toEqual(receipt)
    expect(() => validateScheduleRpcResult('schedule.inspect', { schedule: receipt.schedule, executionScope: 'connected-host' }, { scheduleId: 'different' })).toThrow()
    expect(() => validateScheduleRpcResult('schedule.create', { ...receipt, schedule: { ...receipt.schedule, workspacePath: _hygiene_fixturePath("another") } }, params)).toThrow()
    const { calendar: _, ...interval } = receipt.schedule
    expect(() => validateScheduleRpcResult('schedule.create', { ...receipt, schedule: interval }, params)).toThrow()
  })
  it('refuses unauthorized mutation before changing the original arrangement', async () => {
    let denied = false
    const h = await owner(undefined, undefined, async () => { if (denied) throw new Error('Original Core caller refused') })
    const context: AgentMuxRpcCallContext = { caller: { agentSessionId: 'sender', capability: 'private-test-capability' } }
    const created = await h.manager.call('schedule.create', { target, calendar: rules('daily'), prompt: 'future', operationId: 'original-create' }, context)
    denied = true
    const refused = await h.manager.call('schedule.cancel', { scheduleId: created.schedule.loopId, expectedRevision: 1, operationId: 'wrong-caller' }, context).then(() => undefined, error => error)
    expect(h.manager.list()[0]).toMatchObject({ status: 'active', revision: 1 })
    expect((await h.store.load())[0]).toMatchObject({ status: 'active', revision: 1 })
    expect(h.manager.list()[0]!.lastMutation).toBeUndefined()
    expect(refused).toMatchObject({ message: 'Original Core caller refused' })
  })
})

it('retains civil due through the old check-now entry and allows the original interval alongside calendar', async () => {
  let calls = 0
  const h = await owner(async () => { calls++; return 'sent' })
  const created = await h.manager.call('schedule.create', { target, calendar: rules('daily'), prompt: 'future', operationId: 'calendar-create' })
  await h.manager.checkNow(created.schedule.loopId)
  expect(h.manager.list()[0]!.nextCheckAt).toBe(created.schedule.nextCheckAt); expect(calls).toBe(0)
  const interval = await h.manager.create({ ...target, intervalMs: 60000, prompt: 'interval' })
  expect(interval.calendar).toBeUndefined()
  await h.manager.pauseTarget(target, 'Human input')
  expect(h.manager.list().find(loop => loop.loopId === created.schedule.loopId)!.status).toBe('active')
  expect(h.manager.list().find(loop => loop.loopId === interval.loopId)!.status).toBe('paused')
})

it.each(['pause','resume','cancel'] as const)('retries the original %s action after Core intent durability was unknown', async action => {
  let fail = false, attempts = 0
  const h = await owner(undefined, async () => { if (fail) { attempts++; if (attempts === 1) throw new Error('Core save unknown') } })
  const created = await h.manager.call('schedule.create', { target, calendar: rules('daily'), prompt: 'next', operationId: 'create' })
  let revision = 1
  if (action === 'resume') { await h.manager.call('schedule.pause', { scheduleId: created.schedule.loopId, expectedRevision: revision++, operationId: 'setup-pause' }) }
  fail = true
  const request = { scheduleId: created.schedule.loopId, expectedRevision: revision, operationId: 'original-action' }
  await expect(h.manager.call(`schedule.${action}`, request)).rejects.toThrow('Core save unknown')
  await h.manager.stop()
  const restarted = h.reopen()
  const retried = await restarted.call(`schedule.${action}`, request)
  expect(retried.schedule.lastOutcome).toBeUndefined()
  expect(attempts).toBe(2)
  expect(retried.schedule.status).toBe(action === 'resume' ? 'active' : action === 'pause' ? 'paused' : 'stopped')
  expect(retried.schedule.revision).toBe(revision + 1)
})


describe('ended schedule boundary', () => {
  it.each(['calendar', 'relative'] as const)('keeps cancelled %s terminal through public and direct controls', async kind => {
    const saves: boolean[] = []
    const h = await owner(undefined, async (_loop, active) => { saves.push(active) })
    const timing = kind === 'calendar' ? { calendar: rules('daily') } : { afterMs: 90000 }
    const created = await h.manager.call('schedule.create', { target, ...timing, prompt: 'original', operationId: 'create' })
    const cancel = { scheduleId: created.schedule.loopId, expectedRevision: 1, operationId: 'cancel' }
    const ended = await h.manager.call('schedule.cancel', cancel)
    expect(validateScheduleRpcResult('schedule.cancel', ended, cancel)).toEqual(ended)
    for (const action of ['pause', 'resume'] as const) {
      await expect(h.manager.call(`schedule.${action}`, { scheduleId: created.schedule.loopId, expectedRevision: 2, operationId: action })).rejects.toMatchObject({ code: 'SCHEDULE_CANCELLED' })
      await expect(h.manager[action](created.schedule.loopId)).rejects.toMatchObject({ code: 'SCHEDULE_CANCELLED' })
      expect(h.manager.list()).toEqual([ended.schedule])
      expect(await h.reload()).toEqual([ended.schedule])
    }
    expect(saves).toEqual([true, false])
    await expect(h.manager.call('schedule.pause', { scheduleId: created.schedule.loopId, expectedRevision: 1, operationId: 'stale' })).rejects.toMatchObject({ code: 'SCHEDULE_REVISION_CONFLICT' })
    await expect(h.manager.call('schedule.resume', cancel)).rejects.toMatchObject({ code: 'SCHEDULE_OPERATION_CONFLICT' })
    const retried = await h.manager.call('schedule.cancel', cancel)
    expect(retried).toEqual(ended); expect(saves).toEqual([true, false])
  })

  it.each(['pause', 'resume'] as const)('does not reapply an old %s operation after the exact schedule ended', async action => {
    const saves: boolean[] = []
    const h = await owner(undefined, async (_loop, active) => { saves.push(active) })
    const created = await h.manager.call('schedule.create', { target, calendar: rules('daily'), prompt: 'original', operationId: 'create' })
    const id = created.schedule.loopId
    if (action === 'resume') await h.manager.call('schedule.pause', { scheduleId: id, expectedRevision: 1, operationId: 'setup' })
    const request = { scheduleId: id, expectedRevision: action === 'resume' ? 2 : 1, operationId: 'original-' + action }
    await h.manager.call(`schedule.${action}`, request)
    await h.manager.stopLoop(id)
    const stopped = h.manager.list(), before = saves.slice()
    await expect(h.manager.call(`schedule.${action}`, request)).rejects.toMatchObject({ code: 'SCHEDULE_CANCELLED' })
    expect(h.manager.list()).toEqual(stopped); expect(await h.reload()).toEqual(stopped); expect(saves).toEqual(before)
  })

  it.each(['calendar', 'relative'] as const)('rejects the original resume after a %s one-shot completes', async kind => {
    const saves: boolean[] = []; let inputs = 0
    const h = await owner(async () => { inputs++; return 'sent' }, async (_loop, active) => { saves.push(active) })
    const timing = kind === 'calendar' ? { calendar: rules('once', { date: _hygiene_fixtureCivil(12, 31) }) } : { afterMs: 90000 }
    const created = await h.manager.call('schedule.create', { target, ...timing, prompt: 'one input', operationId: 'create' })
    const id = created.schedule.loopId
    await h.manager.call('schedule.pause', { scheduleId: id, expectedRevision: 1, operationId: 'pause' })
    const request = { scheduleId: id, expectedRevision: 2, operationId: 'original-resume' }
    await h.manager.call('schedule.resume', request)
    h.set({ now: created.schedule.nextCheckAt }); await h.manager.check()
    const ended = h.manager.list(), before = saves.slice()
    expect(ended[0]).toMatchObject({ status: 'stopped', revision: 3, lastOutcome: 'sent', lastMutation: { operationId: 'original-resume' } })
    await expect(h.manager.call('schedule.resume', request)).rejects.toMatchObject({ code: 'SCHEDULE_CANCELLED' })
    expect(h.manager.list()).toEqual(ended); expect(saves).toEqual(before)
    await h.manager.check(); expect(inputs).toBe(1)
  })

  it('keeps stopped when cancellation persistence fails, then converges the original cancel', async () => {
    const saves: boolean[] = []
    const h = await owner(undefined, async (_loop, active) => { saves.push(active) })
    const created = await h.manager.call('schedule.create', { target, calendar: rules('daily'), prompt: 'original', operationId: 'create' })
    const request = { scheduleId: created.schedule.loopId, expectedRevision: 1, operationId: 'original-cancel' }
    const save = vi.spyOn(h.store, 'save').mockRejectedValueOnce(new Error('private schedule persistence unavailable'))
    try {
      await expect(h.manager.call('schedule.cancel', request)).rejects.toThrow('persistence unavailable')
      expect(h.manager.list()[0]).toMatchObject({ status: 'stopped', revision: 2, lastMutation: { operationId: request.operationId } })
      await expect(h.manager.pause(created.schedule.loopId)).rejects.toMatchObject({ code: 'SCHEDULE_CANCELLED' })
      const retried = await h.manager.call('schedule.cancel', request)
      expect(validateScheduleRpcResult('schedule.cancel', retried, request)).toEqual(retried)
      expect(retried.schedule).toMatchObject({ status: 'stopped', revision: 2 })
      expect(await h.reload()).toEqual([retried.schedule]); expect(saves).toEqual([true, false])
    } finally { save.mockRestore() }
  })

  it('keeps cancellation terminal when an earlier claim persistence later rejects', async () => {
    let inputs = 0
    const h = await owner(async () => { inputs++; return 'sent' })
    const created = await h.manager.call('schedule.create', { target, calendar: rules('daily'), prompt: 'original', operationId: 'create' })
    const entered = deferred(), release = deferred(), originalSave = h.store.save.bind(h.store)
    let first = true
    const save = vi.spyOn(h.store, 'save').mockImplementation(async records => {
      if (first) { first = false; entered.resolve(); await release.promise; throw new Error('original claim save unavailable') }
      await originalSave(records)
    })
    try {
      h.set({ now: created.schedule.nextCheckAt })
      const checking = h.manager.check().then(() => undefined, error => error)
      await entered.promise
      await h.manager.call('schedule.cancel', { scheduleId: created.schedule.loopId, expectedRevision: 1, operationId: 'cancel-during-save' })
      release.resolve(); expect(await checking).toMatchObject({ message: 'original claim save unavailable' })
      expect(h.manager.list()[0]).toMatchObject({ status: 'stopped', revision: 2 })
      expect((await h.reload())[0]).toMatchObject({ status: 'stopped', revision: 2 })
      await h.manager.check(); expect(inputs).toBe(0)
    } finally { release.resolve(); save.mockRestore() }
  })

  it.each([false, true])('keeps stopped through a late creation save (retry=%s)', async retry => {
    const entered = deferred(), release = deferred(), saves: boolean[] = []
    let attempts = 0, inactive = false
    const h = await owner(undefined, async (_loop, active) => {
      if (active && ++attempts === 1 && retry) throw new Error('first admission unknown')
      if (active) { entered.resolve(); await release.promise }
      saves.push(active); inactive = !active
    })
    const request = { target, calendar: rules('daily'), prompt: 'original', operationId: 'original-create' }
    if (retry) await expect(h.manager.call('schedule.create', request)).rejects.toThrow('first admission unknown')
    const creating = h.manager.call('schedule.create', request)
    await entered.promise
    const original = h.manager.list()[0]!
    await h.manager.call('schedule.cancel', { scheduleId: original.loopId, expectedRevision: 1, operationId: 'cancel' })
    release.resolve()
    expect((await creating).schedule).toMatchObject({ loopId: original.loopId, status: 'stopped', revision: 2, lastMutation: { operationId: 'cancel' } })
    expect((await h.reload())[0]).toMatchObject({ status: 'stopped', revision: 2 })
    expect(saves).toEqual(retry ? [false, false, true, false] : [false, true, false]); expect(inactive).toBe(true)
  })
})

describe('one-shot relative schedule', () => {
  it.each([90000, 300000])('freezes the original %ims deadline across duplicate creation, pause and overdue resume', async afterMs => {
    let calls = 0
    const h = await owner(async () => { calls++; return 'sent' })
    const request = { target, afterMs, prompt: 'original relative work', operationId: 'relative-create' }
    const receipt = await h.manager.call('schedule.create', request), due = receipt.schedule.nextCheckAt
    expect(validateScheduleRpcResult('schedule.create', receipt, request)).toEqual(receipt)
    expect(receipt.schedule).toMatchObject({ afterMs, revision: 1, status: 'active' })
    expect(receipt.schedule.calendar).toBeUndefined()
    h.set({ now: due - 1 }); await h.manager.checkNow(receipt.schedule.loopId); expect(calls).toBe(0)
    await h.manager.call('schedule.pause', { scheduleId: receipt.schedule.loopId, expectedRevision: 1, operationId: 'relative-pause' })
    h.set({ now: due + 12345 })
    const duplicate = await h.manager.call('schedule.create', request)
    expect(duplicate.schedule).toMatchObject({ loopId: receipt.schedule.loopId, nextCheckAt: due, status: 'paused', revision: 2 })
    await expect(h.manager.call('schedule.create', { ...request, afterMs: afterMs + 1 })).rejects.toMatchObject({ code: 'SCHEDULE_OPERATION_CONFLICT' })
    const resumed = await h.manager.call('schedule.resume', { scheduleId: receipt.schedule.loopId, expectedRevision: 2, operationId: 'relative-resume' })
    expect(resumed.schedule.nextCheckAt).toBe(due)
    expect((await h.store.load())[0]).toMatchObject({ afterMs, nextCheckAt: due, status: 'active' })
    await h.manager.check(); expect(calls).toBe(1)
    expect(h.manager.list()[0]).toMatchObject({ nextCheckAt: due, status: 'stopped', lastOutcome: 'sent', lastOccurrenceAt: due })
    await h.manager.check(due + afterMs * 3); expect(calls).toBe(1)
    await expect(h.manager.call('schedule.pause', { scheduleId: receipt.schedule.loopId, expectedRevision: 3, operationId: 'cannot-rearm-pause' })).rejects.toMatchObject({ code: 'SCHEDULE_CANCELLED' })
    await expect(h.manager.call('schedule.resume', { scheduleId: receipt.schedule.loopId, expectedRevision: 3, operationId: 'cannot-repeat' })).rejects.toMatchObject({ code: 'SCHEDULE_CANCELLED' })
  })
  it.each(['occupied','working','permission','missing'] as const)('retains the original relative occurrence while %s', async blocked => {
    let calls = 0
    const h = await owner(async () => { calls++; return 'sent' })
    const receipt = await h.manager.call('schedule.create', { target, afterMs: 90000, prompt: 'relative', operationId: 'relative-blocked' })
    h.set({ now: receipt.schedule.nextCheckAt, [blocked]: true }); await h.manager.check()
    expect(calls).toBe(0); expect(h.manager.list()[0]).toMatchObject({ status: 'active', nextCheckAt: receipt.schedule.nextCheckAt })
    h.set({ [blocked]: false }); await h.manager.check()
    expect(calls).toBe(1); expect(h.manager.list()[0]!.status).toBe('stopped')
  })
  it('reconciles an unknown initial save without restarting its delay and preserves the exact saved record on reload', async () => {
    let saves = 0
    const h = await owner(undefined, async () => { if (++saves === 1) throw new Error('Original future intent unknown') })
    const request = { target, afterMs: 90000, prompt: 'relative', operationId: 'relative-unknown-create' }
    await expect(h.manager.call('schedule.create', request)).rejects.toThrow('future intent unknown')
    const original = (await h.store.load())[0]!
    h.set({ now: original.nextCheckAt + 5000 })
    const retried = await h.manager.call('schedule.create', request)
    expect(retried.schedule).toMatchObject({ loopId: original.loopId, nextCheckAt: original.nextCheckAt, revision: 1, status: 'active' })
    const reloaded = await h.reload()
    expect(reloaded).toEqual(h.manager.list())
  })
  it('isolates relative schedules from the original calendar and completion-driven interval', async () => {
    const h = await owner()
    const relative = (await h.manager.call('schedule.create', { target, afterMs: 90000, prompt: 'timer', operationId: 'relative' })).schedule
    const calendar = (await h.manager.call('schedule.create', { target, calendar: rules('daily'), prompt: 'civil', operationId: 'civil' })).schedule
    const interval = await h.manager.create({ ...target, intervalMs: 60000, prompt: 'interval' })
    expect((await h.manager.call('schedule.list', { target })).schedules.map(loop => loop.loopId)).toEqual([relative.loopId, calendar.loopId])
    expect((await h.manager.call('schedule.inspect', { scheduleId: relative.loopId })).schedule).toEqual(relative)
    const user = { principal: { kind: 'user' as const, id: 'person' } }
    const progress = await h.manager.callProgress('agent.progress.list', { target }, user)
    expect(progress.loops.map(loop => loop.loopId)).toEqual([interval.loopId])
    for (const loop of [relative, calendar, interval]) {
      const requested = loop === interval ? { ...target, agentSessionId: 'other' } : target
      await expect(h.manager.callProgress('agent.progress.action', { target: requested, loopId: loop.loopId,
        expectedLoop: loop, action: 'pause', operationId: 'wrong-' + loop.loopId }, user))
        .rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
    }
    expect(h.manager.list().every(loop => loop.status === 'active')).toBe(true)
    await h.manager.pauseTarget(target, 'Human input')
    expect(h.manager.list().map(loop => [loop.loopId, loop.status])).toEqual([[relative.loopId, 'active'], [calendar.loopId, 'active'], [interval.loopId, 'paused']])
  })
  it('rejects only invalid timing requests and unsafe computed deadlines without mutating existing arrangements', async () => {
    const h = await owner()
    const original = await h.manager.call('schedule.create', { target, afterMs: 90000, prompt: 'timer', operationId: 'valid' })
    for (const timing of [{}, { afterMs: 0 }, { afterMs: -1 }, { afterMs: 1.5 }, { afterMs: Infinity }, { afterMs: Number.MAX_SAFE_INTEGER + 1 }, { afterMs: 90000, calendar: rules('daily') }, { afterMs: 90000, checkIn: {} }]) {
      expect(() => parseScheduleRpcParams('schedule.create', { target, prompt: 'bad', operationId: 'bad', ...timing })).toThrow()
    }
    await expect(h.manager.call('schedule.create', { target, afterMs: Number.MAX_SAFE_INTEGER, prompt: 'overflow', operationId: 'overflow' })).rejects.toMatchObject({ code: 'SCHEDULE_NO_FUTURE_OCCURRENCE' })
    expect(h.manager.list()).toEqual([original.schedule])
    expect(() => parseScheduleRecord({ ...original.schedule, calendar: rules('daily') })).toThrow()
    expect(() => validateScheduleRpcResult('schedule.create', { ...original, schedule: { ...original.schedule, afterMs: 300000 } }, { target, afterMs: 90000, prompt: 'timer', operationId: 'valid' })).toThrow()
  })
})

describe('minute repeating schedule', () => {
  it('keeps the original future intent, collapses missed occurrences, and delivers repeated messages to the same target', async () => {
    const seen: ContinuousProgressLoop[] = []
    const h = await owner(async loop => { seen.push(structuredClone(loop)); return 'sent' })
    const request = { target, everyMs: 60_000, prompt: 'check the original task', operationId: 'repeat-original' }
    const created = await h.manager.call('schedule.create', request)
    const { loopId, nextCheckAt: due, futureIntentId } = created.schedule
    expect(created.schedule.everyMs).toBe(60_000)
    expect(validateScheduleRpcResult('schedule.create', created, request)).toEqual(created)
    h.set({ now: due, working: true }); await h.manager.check(due)
    expect(seen).toHaveLength(0)
    expect(h.manager.list()[0]!.nextCheckAt).toBe(due)
    h.set({ now: due + 120_000, working: false }); await h.manager.check(due + 120_000)
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ ...target, prompt: request.prompt, futureIntentId, pendingCompletion: { futureIntent: { intentId: futureIntentId, occurrenceAt: due + 120_000 } } })
    expect(h.manager.list()[0]).toMatchObject({ loopId, status: 'active', nextCheckAt: due + 180_000, lastOccurrenceAt: due + 120_000 })
    expect(await h.reload()).toEqual(h.manager.list())
    const duplicate = await h.manager.call('schedule.create', request)
    expect(duplicate.schedule.loopId).toBe(loopId)
    await expect(h.manager.call('schedule.create', { ...request, everyMs: 120_000 })).rejects.toMatchObject({ code: 'SCHEDULE_OPERATION_CONFLICT' })
    h.set({ now: due + 180_000 }); await h.manager.check(due + 180_000)
    expect(seen).toHaveLength(2)
    expect(seen[1]!.pendingCompletion!.futureIntent).toEqual({ intentId: futureIntentId, occurrenceAt: due + 180_000 })
  })
  it('retains an unknown occurrence and its original operation until explicit reconciliation', async () => {
    const operations: string[] = []
    const h = await owner(async (_loop, operation) => { operations.push(operation); return operations.length === 1 ? 'unknown' : 'sent' })
    const created = await h.manager.call('schedule.create', { target, everyMs: 60_000, prompt: 'same message', operationId: 'repeat-unknown' })
    const due = created.schedule.nextCheckAt
    h.set({ now: due }); await h.manager.check(due)
    expect(h.manager.list()[0]).toMatchObject({ status: 'paused', lastOutcome: 'unknown', pendingCompletion: { operationId: operations[0], futureIntent: { occurrenceAt: due } } })
    h.set({ now: due + 600_000 }); await h.manager.check(due + 600_000)
    expect(operations).toHaveLength(1)
    await h.manager.call('schedule.resume', { scheduleId: created.schedule.loopId, expectedRevision: 1, operationId: 'resume-repeat' })
    await h.manager.check(due + 600_000)
    expect(operations).toEqual([operations[0], operations[0]])
    expect(h.manager.list()[0]).toMatchObject({ status: 'active', nextCheckAt: due + 660_000, lastOccurrenceAt: due })
  })

  it.each(['terminal-confirmed', 'native-admitted', 'not-applied'] as const)('settles the original %s receipt after Host restart without sending it again', async delivery => {
    const dispatched = vi.fn<LoopTickHandler>().mockResolvedValueOnce('unknown').mockResolvedValue('sent')
    let foreign = true
    const read = vi.fn<NonNullable<FutureProgressInputOwner['inspectInput']>>(async loop => {
      const reference = loop.lastInputRef!
      return { reference: foreign ? { ...reference, preparedAt: reference.preparedAt + 1 } : reference, status: 'confirmed', delivery, nativeResult: { state: 'unknown' } }
    })
    const h = await owner(dispatched, undefined, undefined, read)
    const { schedule } = await h.manager.call('schedule.create', { target, everyMs: 60_000, prompt: 'original', operationId: 'receipt-create' })
    const due = schedule.nextCheckAt
    h.set({ now: due }); await h.manager.check()
    const held = h.manager.list()[0]!
    expect(held.pendingCompletion).toBeDefined()
    expect(dispatched).toHaveBeenCalledTimes(1)
    await h.manager.stop()

    const restored = h.reopen()
    await restored.start()
    await restored.check()
    expect(read).toHaveBeenCalledOnce()
    expect(restored.list()[0]).toEqual(held)
    foreign = false
    h.set({ now: due + 1_000 })
    await restored.check()
    expect(dispatched).toHaveBeenCalledTimes(1)
    const applied = delivery !== 'not-applied'
    expect(restored.list()[0]).toMatchObject({ loopId: schedule.loopId, status: 'active', nextCheckAt: due + 60_000,
      lastInputRef: held.lastInputRef, lastOutcome: applied ? 'sent' : 'skipped' })
    expect(restored.list()[0]!.pendingCompletion).toBeUndefined()
    expect(restored.list()[0]!.lastOccurrenceAt).toBe(applied ? due : undefined)
    expect(await h.reload()).toEqual(restored.list())
    h.set({ now: due + 60_000 }); await restored.check()
    expect(dispatched).toHaveBeenCalledTimes(2)
    expect(dispatched.mock.calls[1]![1]).not.toBe(dispatched.mock.calls[0]![1])
  })

  it('keeps the user pause when the original receipt arrives after the pause', async () => {
    const dispatched = vi.fn<LoopTickHandler>().mockResolvedValue('unknown')
    const entered = deferred(), release = deferred()
    const h = await owner(dispatched, undefined, undefined, async loop => {
      entered.resolve(); await release.promise
      return { reference: loop.lastInputRef!, status: 'confirmed', delivery: 'terminal-confirmed', nativeResult: { state: 'unknown' } }
    })
    const { schedule } = await h.manager.call('schedule.create', { target, everyMs: 60_000, prompt: 'original', operationId: 'late-receipt' })
    h.set({ now: schedule.nextCheckAt }); await h.manager.check()
    const checking = h.manager.check()
    try {
      await entered.promise
      await h.manager.call('schedule.pause', { scheduleId: schedule.loopId, expectedRevision: 1, operationId: 'user-pause' })
    } finally { release.resolve(); await checking }
    expect(dispatched).toHaveBeenCalledOnce()
    expect((await h.reload())[0]).toMatchObject({ status: 'paused', pause: { reason: 'manual' }, revision: 2 })
  })

  it('lets a due arrangement of the same Agent send while an old receipt read is held', async () => {
    const dispatched = vi.fn<LoopTickHandler>().mockResolvedValueOnce('unknown').mockResolvedValue('sent')
    const entered = deferred(), release = deferred()
    const h = await owner(dispatched, undefined, undefined, async () => { entered.resolve(); await release.promise; return undefined })
    const first = (await h.manager.call('schedule.create', { target, everyMs: 60_000, prompt: 'first', operationId: 'inspect-held' })).schedule
    const second = (await h.manager.call('schedule.create', { target, everyMs: 60_000, prompt: 'second', operationId: 'independent-due' })).schedule
    h.set({ now: first.nextCheckAt }); await h.manager.check(first.nextCheckAt, first.loopId)
    const checking = h.manager.check()
    try {
      await entered.promise
      await vi.waitFor(() => expect(dispatched).toHaveBeenCalledTimes(2), { timeout: 500 })
      expect(dispatched.mock.calls[1]?.[0].loopId).toBe(second.loopId)
      expect(h.manager.inspectLoop(first.loopId)?.status).toBe('paused')
    } finally { release.resolve(); await checking }
  })

  it('allows the next scheduled follow-up when the previous one was explicitly not applied', async () => {
    const dispatched = vi.fn<LoopTickHandler>().mockResolvedValueOnce('unknown').mockResolvedValue('sent')
    const h = await owner(dispatched, undefined, undefined, async loop => ({
      reference: loop.lastInputRef!, status: 'confirmed', delivery: 'not-applied', nativeResult: { state: 'unknown' },
    }))
    const { schedule } = await h.manager.call('schedule.create', { target, calendar: rules('daily'), prompt: 'check the original work', operationId: 'followup-create',
      checkIn: { silenceMs: 18 * 3_600_000, minIntervalMs: 20 * 3_600_000, dailyBudget: 1, quiet: { start: _hygiene_fixtureClock(22, 0), end: _hygiene_fixtureClock(8, 0) } } }, { principal: { kind: 'user', id: 'original-human' } })
    const due = schedule.nextCheckAt
    h.set({ now: due }); await h.manager.check()
    expect(h.manager.inspectLoop(schedule.loopId)?.checkInState?.unanswered?.claimAt).toBe(due)
    await h.manager.check()
    const settled = h.manager.inspectLoop(schedule.loopId)!
    expect(settled.checkInState).toMatchObject({ lastClaimAt: due, budgetUsed: 1 })
    expect(settled.checkInState!.unanswered).toBeUndefined()
    h.set({ now: settled.nextCheckAt }); await h.manager.check()
    expect(dispatched).toHaveBeenCalledTimes(2)
    expect(h.manager.inspectLoop(schedule.loopId)?.lastOutcome).toBe('sent')
  })

  it('retains the original one-shot occurrence when the exact receipt confirms it was not applied', async () => {
    const dispatched = vi.fn<LoopTickHandler>().mockResolvedValue('unknown')
    const read = vi.fn(async (loop: ContinuousProgressLoop): Promise<ContinuousProgressInputReading> => ({
      reference: loop.lastInputRef!, status: 'confirmed', delivery: 'not-applied', nativeResult: { state: 'unknown' },
    }))
    const h = await owner(dispatched, undefined, undefined, read)
    const { schedule } = await h.manager.call('schedule.create', { target, afterMs: 60_000, prompt: 'original', operationId: 'one-shot-receipt' })
    h.set({ now: schedule.nextCheckAt }); await h.manager.check()
    const prior = h.manager.list()[0]
    await h.manager.check()
    expect(read).toHaveBeenCalledOnce()
    expect(dispatched).toHaveBeenCalledOnce()
    expect(h.manager.list()[0]).toEqual(prior)
  })
  it('rejects ambiguous or non-minute repetition at the public request boundary', () => {
    for (const timing of [{ everyMs: 59_999 }, { everyMs: 60_001 }, { everyMs: 0 }, { everyMs: 60_000, afterMs: 60_000 }, { everyMs: 60_000, calendar: rules('daily') }, { everyMs: 60_000, checkIn: {} }]) {
      expect(() => parseScheduleRpcParams('schedule.create', { target, prompt: 'x', operationId: 'x', ...timing })).toThrow()
    }
  })
})

describe('due busy schedule pre-observation', () => {
  it('rechecks the exact busy target without repeatedly claiming or writing and delivers once it is idle', async () => {
    let sent = 0
    const h = await owner(async () => { sent++; return 'sent' })
    const created = await h.manager.call('schedule.create', { target, everyMs: 60_000, prompt: 'original', operationId: 'busy-repeat' })
    const due = created.schedule.nextCheckAt
    const observe = vi.spyOn(h.manager as unknown as { observe: (...args: any[]) => Promise<any> }, 'observe')
    const writes = vi.spyOn(h.store, 'save').mockResolvedValue(undefined)
    h.set({ working: true })
    for (let seconds = 0; seconds < 600; seconds++) {
      const now = due + seconds * 1000; h.set({ now }); await h.manager.check(now)
    }
    expect(sent).toBe(0); expect(observe).toHaveBeenCalledTimes(600)
    expect(writes.mock.calls.length).toBeLessThanOrEqual(11)
    expect(h.manager.list()[0]).toMatchObject({ loopId: created.schedule.loopId, status: 'active', lastOutcome: 'skipped', lastDecision: 'stale-working', nextCheckAt: due + 540_000 })
    expect(h.manager.list()[0]!.lastTickId).toBeUndefined()
    h.set({ now: due + 599_000, working: false }); await h.manager.check(due + 599_000)
    expect(sent).toBe(1)
    expect(h.manager.list()[0]).toMatchObject({ loopId: created.schedule.loopId, lastOccurrenceAt: due + 540_000 })
  })
  it('does not claim or deliver after an explicit pause cancels an in-flight pre-observation', async () => {
    let sent = 0
    const h = await owner(async () => { sent++; return 'sent' })
    const created = await h.manager.call('schedule.create', { target, afterMs: 60_000, prompt: 'original', operationId: 'pause-probe' })
    const entered = deferred(), release = deferred()
    const ports = h.manager as unknown as { observe: (...args: any[]) => Promise<any> }, original = ports.observe
    // Freeze the observed intent before pause; the delayed read must not share the fixture's mutable intent map.
    ports.observe = async (...args) => { const observation = structuredClone(await original(...args)); entered.resolve(); await release.promise; return observation }
    h.set({ now: created.schedule.nextCheckAt, working: true })
    const checking = h.manager.check(); await entered.promise
    await h.manager.call('schedule.pause', { scheduleId: created.schedule.loopId, expectedRevision: 1, operationId: 'pause-original' })
    release.resolve(); await checking
    expect(sent).toBe(0)
    expect(h.manager.list()[0]).toMatchObject({ loopId: created.schedule.loopId, status: 'paused', nextCheckAt: created.schedule.nextCheckAt, lastDecision: 'Explicitly paused.', pause: { reason: 'manual', episodeId: expect.any(String), pausedAt: created.schedule.nextCheckAt } })
    expect(h.manager.list()[0]!.lastTickId).toBeUndefined()
  })
  it('checks only the requested loop and does not observe or mutate an unrelated due target', async () => {
    const h = await owner()
    const a = await h.manager.call('schedule.create', { target, afterMs: 60_000, prompt: 'A', operationId: 'scoped-a' })
    const b = await h.manager.call('schedule.create', { target: { ...target, agentSessionId: 'other' }, afterMs: 60_000, prompt: 'B', operationId: 'scoped-b' })
    h.set({ now: a.schedule.nextCheckAt })
    const before = structuredClone(h.manager.list().find(loop => loop.loopId === b.schedule.loopId))
    const observe = vi.spyOn(h.manager as unknown as { observe: (...args: any[]) => Promise<any> }, 'observe')
    await h.manager.checkNow(a.schedule.loopId)
    expect(observe.mock.calls.length).toBeGreaterThan(0)
    expect(observe.mock.calls.every(call => call[0].loopId === a.schedule.loopId)).toBe(true)
    expect(h.manager.list().find(loop => loop.loopId === b.schedule.loopId)).toEqual(before)
  })
  it('rechecks input occupation after a ready pre-observation before attempting delivery', async () => {
    let sent = 0, calls = 0
    const h = await owner(async () => { sent++; return 'sent' })
    const created = await h.manager.call('schedule.create', { target, afterMs: 60_000, prompt: 'original', operationId: 'input-changed' })
    const ports = h.manager as unknown as { observe: LoopObservationProvider }, original = ports.observe
    ports.observe = async (...args) => { const result = await original(...args); if (++calls === 1) h.set({ occupied: true }); return result }
    h.set({ now: created.schedule.nextCheckAt }); await h.manager.check()
    expect(calls).toBe(2); expect(sent).toBe(0)
    expect(h.manager.list()[0]).toMatchObject({ status: 'active', nextCheckAt: created.schedule.nextCheckAt, lastDecision: 'user-input-changed' })
  })
  it('keeps the original failure and due eligibility if the pre-observation fails', async () => {
    let sent = 0
    const h = await owner(async () => { sent++; return 'sent' })
    const created = await h.manager.call('schedule.create', { target, afterMs: 60_000, prompt: 'original', operationId: 'observation-failed' })
    const ports = h.manager as unknown as { observe: LoopObservationProvider }
    ports.observe = async () => { throw new Error('original observation unavailable') }
    h.set({ now: created.schedule.nextCheckAt }); await h.manager.check()
    expect(sent).toBe(0)
    expect(h.manager.list()[0]).toMatchObject({ loopId: created.schedule.loopId, status: 'active', lastOutcome: 'skipped', nextCheckAt: created.schedule.nextCheckAt, lastDecision: 'Reading the original Session agent failed. Recheck it at Host local. The occurrence remains due. Error: original observation unavailable' })
    expect(await h.reload()).toEqual(h.manager.list())
  })
  it('restores the same due schedule after Host restart and delivers when the Agent is idle', async () => {
    let sent = 0
    const h = await owner(async () => { sent++; return 'sent' })
    const created = await h.manager.call('schedule.create', { target, afterMs: 60_000, prompt: 'original', operationId: 'busy-restart' })
    const due = created.schedule.nextCheckAt
    h.set({ now: due, working: true }); await h.manager.check(due)
    expect((await h.reload())[0]).toMatchObject({ loopId: created.schedule.loopId, status: 'active', nextCheckAt: due, lastOutcome: 'skipped' })
    await h.manager.stop()
    const ports = h.manager as unknown as { observe: LoopObservationProvider; futureInputs: FutureProgressInputOwner }
    const restarted = new ContinuousProgressLoopManager(h.store, async () => { sent++; return 'sent' }, () => due + 1000, ports.observe, ports.futureInputs)
    managers.push(restarted); await restarted.start()
    h.set({ now: due + 1000, working: false }); await restarted.check(due + 1000)
    expect(sent).toBe(1)
    expect(restarted.list()[0]).toMatchObject({ loopId: created.schedule.loopId, nextCheckAt: due, status: 'stopped', lastOccurrenceAt: due })
  })
})

describe('independent due targets', () => {
  it('delivers ready A while a later B observation remains blocked', async () => {
    const sent: string[] = [], entered = deferred(), release = deferred()
    const h = await owner(async loop => { sent.push(loop.agentSessionId); return 'sent' })
    const a = () => h.manager.call('schedule.create', { target, afterMs: 60_000, prompt: 'A', operationId: 'counter-a' })
    const b = () => h.manager.call('schedule.create', { target: { ...target, agentSessionId: 'other' }, afterMs: 60_000, prompt: 'B', operationId: 'counter-b' })
    const first = await a(); await b()
    const ports = h.manager as unknown as { observe: (...args: any[]) => Promise<any> }, original = ports.observe
    ports.observe = async (...args) => { if (args[0].agentSessionId === 'other') { entered.resolve(); await release.promise }; return await original(...args) }
    h.set({ now: first.schedule.nextCheckAt })
    const checking = h.manager.check()
    try {
      await entered.promise
      await vi.waitFor(() => expect(sent).toContain(target.agentSessionId))
    } finally { release.resolve(); await checking }
    expect(sent).toContain(target.agentSessionId)
  })
})

it('keeps a later due schedule unchanged when it is cancelled while an earlier target is delivering', async () => {
  const entered = deferred(), release = deferred(), reading = deferred(), resumeRead = deferred(), seen: string[] = []
  const h = await owner(async loop => {
    seen.push(loop.agentSessionId)
    if (loop.agentSessionId === target.agentSessionId) { entered.resolve(); await release.promise }
    return 'sent'
  })
  const a = await h.manager.call('schedule.create', { target, afterMs: 60_000, prompt: 'A', operationId: 'before-a' })
  const b = await h.manager.call('schedule.create', { target: { ...target, agentSessionId: 'other' }, everyMs: 60_000, prompt: 'B', operationId: 'cancel-b' })
  const now = a.schedule.nextCheckAt + 120_000
  const ports = h.manager as unknown as { observe: LoopObservationProvider }, observe = ports.observe
  ports.observe = async (...args) => {
    if (args[0].loopId === b.schedule.loopId) { reading.resolve(); await resumeRead.promise }
    return await observe(...args)
  }
  h.set({ now })
  const checking = h.manager.check(now)
  try {
    await Promise.all([entered.promise, reading.promise])
    const cancelled = await h.manager.call('schedule.cancel', { scheduleId: b.schedule.loopId, expectedRevision: 1, operationId: 'cancel-original-b' })
    expect(h.manager.list().find(loop => loop.loopId === b.schedule.loopId)).toEqual(cancelled.schedule)
    expect((await h.reload()).find(loop => loop.loopId === b.schedule.loopId)).toEqual(cancelled.schedule)
  } finally {
    release.resolve()
    resumeRead.resolve()
    await checking
  }
  expect(seen).toEqual([target.agentSessionId])
})

it.each(['occupied', 'permission'] as const)('preserves the original due and avoids repeated writes while %s remains confirmed', async blocked => {
  let sent = 0
  const h = await owner(async () => { sent++; return 'sent' })
  const created = await h.manager.call('schedule.create', { target, afterMs: 60_000, prompt: 'same original message', operationId: 'held-' + blocked })
  const due = created.schedule.nextCheckAt, writes = vi.spyOn(h.store, 'save').mockResolvedValue(undefined)
  h.set({ [blocked]: true })
  for (let seconds = 0; seconds < 120; seconds++) {
    const now = due + seconds * 1000; h.set({ now }); await h.manager.check(now)
  }
  expect(sent).toBe(0); expect(writes).toHaveBeenCalledTimes(1)
  expect(h.manager.list()[0]).toMatchObject({ loopId: created.schedule.loopId, status: 'active', nextCheckAt: due, lastOutcome: 'skipped', lastDecision: blocked === 'occupied' ? 'user-input-changed' : 'interaction-pending' })
  h.set({ [blocked]: false }); await h.manager.check(due + 119_000)
  expect(sent).toBe(1)
  expect(h.manager.list()[0]).toMatchObject({ loopId: created.schedule.loopId, status: 'stopped', lastOccurrenceAt: due })
})

it('does not clone unrelated large due schedules while explicitly rechecking one unchanged busy target', async () => {
  const h = await owner()
  const created = await h.manager.call('schedule.create', { target, afterMs: 60_000, prompt: 'original A', operationId: 'bounded-a' })
  const scheduler = (h.manager as unknown as { scheduler: import('@agentmux/core').ContinuousProgressScheduler }).scheduler
  const [original] = h.manager.list()
  const unrelated = Array.from({ length: 256 }, (_, i) => ({ ...original!, loopId: `unrelated-${i}`, agentSessionId: `other-${i}`, prompt: 'unrelated large body '.repeat(800) }))
  scheduler.restore([original!, ...unrelated])
  vi.spyOn(h.store, 'save').mockResolvedValue(undefined)
  h.set({ now: created.schedule.nextCheckAt, working: true })
  await h.manager.checkNow(created.schedule.loopId)
  const cloned = vi.spyOn(globalThis, 'structuredClone')
  try {
    await h.manager.checkNow(created.schedule.loopId)
    expect(cloned.mock.calls.length).toBeGreaterThan(0)
    const containsUnrelated = (value: unknown): boolean => {
      if (!value || typeof value !== 'object') return false
      if (Array.isArray(value)) return value.some(containsUnrelated)
      return typeof (value as { loopId?: unknown }).loopId === 'string' && (value as { loopId: string }).loopId.startsWith('unrelated-')
    }
    expect(cloned.mock.calls.some(([value]) => containsUnrelated(value))).toBe(false)
  } finally { cloned.mockRestore() }
  expect(scheduler.get('unrelated-255')).toEqual(unrelated[255])
})

it.each(['mote', 'space'] as const)('migrates an original direct arrangement through CLI into its %s Thread without repeating original inputs', async kind => {
  const person = { principal: { kind: 'user' as const, id: `local-user:${process.getuid?.() ?? 'current'}` } }
  const dispatchOld = vi.fn<LoopTickHandler>().mockResolvedValue('sent')
  let oldRead: NonNullable<FutureProgressInputOwner['readHistory']>
  const h = await owner(dispatchOld, undefined, undefined, undefined, undefined, (...args) => oldRead(...args))
  const mote = { spaceId: 'original-mote', zoneId: 'mote-home', expectedResource: {
    hostId: target.hostId, workspaceId: 'mote-workspace', workspacePath: target.workspacePath } }
  const { schedule } = await h.manager.call('schedule.create', { target, everyMs: 120_000, prompt: 'Original body', operationId: 'original-arrangement' }, person)
  h.set({ now: schedule.nextCheckAt })
  await h.manager.check(schedule.nextCheckAt)
  const settled = h.manager.inspectLoop(schedule.loopId)!
  const previous = settled.lastInputRef!
  expect(dispatchOld).toHaveBeenCalledTimes(1)
  oldRead = async (_loop, window) => ({ coverage: 'recorded-inputs', nextCursor: null,
    entries: previous.futureIntent.occurrenceAt < window.to && previous.futureIntent.occurrenceAt >= window.from
      ? [{ occurrenceAt: previous.futureIntent.occurrenceAt, operationId: previous.inputKey.submissionId,
          runId: previous.inputKey.expectedRun.runId, delivery: 'terminal-confirmed', nativeResult: { state: 'unsupported' }, recap: null }]
      : [] })

  const originalAgent = { kind: 'agent' as const, agentSessionId: target.agentSessionId, run: { runId: 'run' },
    executorId: 'original-executor', workspacePath: target.workspacePath }
  const receipts = new Map<string, unknown>()
  const submit = vi.fn(async (input: { operationId: string; agentSessionId: string; expectedRun: { runId: string }; prompt: string }) => {
    const key = { kind: 'prompt', agentSessionId: input.agentSessionId, expectedRun: input.expectedRun, submissionId: input.operationId }
    const receipt = { key, ref: { key }, control: { ref: { key } }, persistence: 'confirmed', status: 'admitted' }
    receipts.set(input.operationId, receipt)
    return receipt
  })
  const launch = vi.fn(async () => { throw new Error('The original Session is still eligible') })
  const setup = (manager: typeof h.manager) => manager.setMoteScheduleThreads(createMoteScheduleThreads({
    path: join(h.dir, 'migration-threads.sqlite'), launch,
    resource: async work => ({ path: (work.kind === 'workspace' ? work.space : work.mote).spaceId === mote.spaceId ? target.workspacePath : '/other-resource', executors: () => [] }),
    client: () => ({
      inspectAgentCreation: async () => originalAgent,
      ensureAgentContinuity: async () => ({ kind: 'reattachable', session: originalAgent }),
      inspectAgentInput: async ({ key }: { key: { submissionId: string } }) => receipts.get(key.submissionId) ?? null,
      submitAgentPrompt: submit
    } as unknown as ReturnType<Parameters<typeof createMoteScheduleThreads>[0]['client']>)
  }))
  setup(h.manager)
  const migration = (destination: typeof mote) => ({ scheduleId: schedule.loopId, expectedRevision: 1, operationId: 'migrate-original',
    ...(kind === 'mote' ? { mote: destination } : { space: destination }), prompt: 'Corrected future body' })
  const request = migration(mote)
  const foreign = { ...mote, spaceId: 'another-space' }
  await expect(h.manager.call('schedule.migrate', migration(foreign), person))
    .rejects.toMatchObject({ code: 'SCHEDULE_MIGRATION_TARGET_UNAVAILABLE' })
  const save = h.store.save.bind(h.store)
  const fault = vi.spyOn(h.store, 'save').mockImplementationOnce(async records => { await save(records); throw new Error('Migration ACK lost') })
  await expect(h.manager.call('schedule.migrate', request, person)).rejects.toThrow('Migration ACK lost')
  expect(h.manager.inspectLoop(schedule.loopId)?.lastDecision).toContain(request.operationId)
  await h.manager.check(settled.nextCheckAt)
  expect(dispatchOld).toHaveBeenCalledTimes(1)
  expect(submit).not.toHaveBeenCalled()
  fault.mockRestore()
  await h.manager.stop()

  // After the ACK disappears, the next real RPC owner reads the original durable row.
  const manager = h.reopen()
  setup(manager)
  const server = new AgentMuxControlServer({ socketPath: join(h.dir, 'migration.sock'), schedules: manager })
  await server.start()
  try {
    const cli = await runCompiledObjectCli(['--endpoint', 'unix:' + server.path, 'schedule', 'migrate', '--data', '-'],
      objectCliEnvironment(h.dir), JSON.stringify(request))
    expect(cli.code, cli.stderr).toBe(0)
    const changed = JSON.parse(cli.stdout).result.schedule
    expect(changed).toMatchObject({ loopId: schedule.loopId, revision: 2, nextCheckAt: settled.nextCheckAt, everyMs: 120_000,
      lastInputRef: previous, prompt: 'Original body', threadMigration: { operationId: request.operationId, prompt: request.prompt } })
    h.set({ now: settled.nextCheckAt })
    await manager.check(settled.nextCheckAt)
    expect(launch).not.toHaveBeenCalled()
    expect(dispatchOld).toHaveBeenCalledTimes(1)
    expect(submit).toHaveBeenCalledTimes(1)
    expect(submit.mock.calls[0]?.[0]).toMatchObject({ agentSessionId: target.agentSessionId, expectedRun: originalAgent.run, prompt: request.prompt })
    const window = { scheduleId: schedule.loopId, from: schedule.nextCheckAt, to: settled.nextCheckAt + 1 }
    const newer = await manager.call('schedule.history', window, person)
    expect(newer.entries).toMatchObject([{ occurrenceAt: settled.nextCheckAt, agentSessionId: target.agentSessionId }])
    const older = await manager.call('schedule.history', { ...window, cursor: newer.nextCursor! }, person)
    expect(older.entries).toMatchObject([{ occurrenceAt: schedule.nextCheckAt, operationId: previous.inputKey.submissionId }])
    expect(older.nextCursor).toBeNull()
  } finally { await server.stop() }
})
