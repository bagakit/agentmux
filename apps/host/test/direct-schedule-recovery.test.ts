import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxControlServer, connectAgentMuxRpc, type ContinuousProgressLoop, type ContinuousProgressObservation } from '@agentmux/core'
import { moteScheduleInputOperationId, scheduleIntentPrompt } from '@agentmux/core/schedule-rpc'
import { createMoteScheduleThreads } from '../src/mote-schedule-threads.js'
import { preparedFixtureRun } from '../../../packages/core/test/helpers/prepared-fixture-run.js'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { objectCliEnvironment } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { runSourceObjectCli } from '../../../packages/core/test/helpers/source-object-cli.js'
import { ContinuousProgressLoopManager, type FutureProgressInputOwner } from '../src/continuous-progress-loop-manager.js'
import { ContinuousProgressLoopStore } from '../src/continuous-progress-loop-store.js'

const cleanup: (() => Promise<unknown>)[] = []
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})
async function fixture(ownerRoot?: string) {
  const root = ownerRoot ?? await mkdtemp(join(tmpdir(), 'amux-direct-'))
  if (!ownerRoot) cleanup.push(() => rm(root, { recursive: true, force: true }))
  let now = 1000
  const target = { agentSessionId: 'original-session', hostId: 'local', providerId: ownerRoot ? 'grok' : 'provider', workspacePath: root }
  let run = { runId: ownerRoot ? 'run-original-session' : 'original-run' }
  let state: 'exited' | 'missing' | 'unknown' | 'idle' = 'idle'
  const intents: NonNullable<ContinuousProgressObservation['session']['futurePromptIntents']> = {}
  let observedReceipt: 'unknown' | 'confirmed' = 'unknown'
  let ack: 'sent' | 'unknown' = 'sent'
  let failActivation: 'before' | 'after' | undefined
  const observe = vi.fn<ConstructorParameters<typeof ContinuousProgressLoopManager>[3]>(async (_loop, tickId, observedAt) => {
    if (state === 'missing') throw new Error('Original execution owner disconnected')
    const process = state === 'exited' ? 'exited' : 'running'
    const semantic = state === 'idle' ? 'idle' : 'unknown'
    return {
      session: { ...target, run, futurePromptIntents: intents,
        ...(state === 'idle' ? { semanticStatus: { state: 'done', source: 'native-hook', observedAt, nativeTurnId: 'complete', currentActivityRevision: 1, evidenceRevision: 1 } } as const : {}) },
      observation: { process, semantic, readiness: state === 'idle' ? 'ready' : 'unknown', source: 'run-process', observedAt, stale: false },
      tickId, now: observedAt, inputByte: state === 'exited' ? null : 24
    }
  })
  const dispatch = vi.fn(async (_loop: ContinuousProgressLoop, _operation: string, _isCurrent: () => boolean, _signal: AbortSignal, onDispatch?: () => void) => { onDispatch?.(); return ack })
  const saveFutureIntent: FutureProgressInputOwner['saveFutureIntent'] = async (loop, active) => {
    const prompt = scheduleIntentPrompt(loop)
    const intentId = loop.futureIntentId!
    const operationId = loop.currentDefinition?.operationId ?? loop.creationOperationId!
    if (active && failActivation === 'before') { failActivation = undefined; throw new Error('Core activation unavailable') }
    intents[intentId] = { operationId, prompt, active, message: { userContent: prompt, systemContext: 'exact platform context' } }
    if (active && failActivation === 'after') { failActivation = undefined; throw new Error('Lost activation acknowledgement') }
  }
  const inputs: FutureProgressInputOwner = { saveFutureIntent, inspectFutureIntent: async loop => intents[loop.futureIntentId!]!,
    inspectInput: async loop => observedReceipt === 'unknown'
      ? { status: 'unconfirmed', reference: loop.lastInputRef!, delivery: 'unconfirmed', nativeResult: { state: 'unknown' } }
      : { status: 'confirmed', reference: loop.lastInputRef!, delivery: 'terminal-confirmed', nativeResult: { state: 'unsupported' } },
    supersededInputWasUnclaimed: async () => false }
  const store = new ContinuousProgressLoopStore(join(root, 'arrangements.json'))
  const open = async () => {
    const manager = new ContinuousProgressLoopManager(store, dispatch, () => now, observe, inputs)
    await manager.start()
    const server = new AgentMuxControlServer({ socketPath: join(root, 'control.sock'), schedules: manager })
    await server.start()
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    let closed = false
    const close = async () => {
      if (closed) return
      closed = true
      await rpc.dispose(); await server.stop(); await manager.stop()
    }
    cleanup.push(close)
    return { manager, server, rpc, close }
  }
  const owner = await open()
  const { schedule } = await owner.rpc.call('schedule.create', { target, everyMs: 120_000, operationId: 'create-original', prompt: 'old exact text' })
  const scheduleId = schedule.loopId, due = schedule.nextCheckAt
  const read = () => owner.rpc.call('schedule.inspect', { scheduleId }).then(receipt => receipt.schedule!)
  function check(at: number, manager = owner.manager) { now = at; return manager.check(at, scheduleId) }
  return { ...owner, root, schedule, scheduleId, due, observe, intents, check, read, dispatch, open, store,
    setState: (next: typeof state) => { state = next }, changeRun: () => { run = { runId: 'recovered-run' } },
    loseActivation: (phase: 'before' | 'after' = 'after') => { failActivation = phase }, loseInput: () => { ack = 'unknown' }, confirmInput: () => { observedReceipt = 'confirmed' } }
}

it('retains a due occurrence through confirmed exit, owner disconnect and a live unknown; sends only after current idle', async () => {
  const f = await fixture()
  f.setState('exited')
  await f.check(f.due)
  expect(await f.read()).toMatchObject({
    status: 'active', nextCheckAt: f.due, lastOutcome: 'skipped',
    lastDecision: 'Original Run original-run is exited. Resume Session original-session to continue its due schedule.'
  })
  expect((await f.read()).lastTickId).toBeUndefined()
  const writes = vi.spyOn(f.store, 'save')
  await f.check(f.due + 1)
  expect(f.observe).toHaveBeenCalledTimes(2)
  expect(writes).not.toHaveBeenCalled()
  f.setState('missing')
  await f.check(f.due + 1000)
  expect((await f.read()).lastDecision).toContain('Original execution owner disconnected')
  f.setState('unknown')
  f.changeRun()
  await f.check(f.due + 3000)
  expect((await f.read()).lastDecision).toContain('Input readiness for running Run recovered-run is unconfirmed')
  expect(f.dispatch).not.toHaveBeenCalled()
  f.setState('idle')
  await f.check(f.due + 7000)
  expect(f.dispatch).toHaveBeenCalledTimes(1)
  expect(f.dispatch.mock.calls[0]?.[0].pendingCompletion).toMatchObject({ condition: { expectedRun: { runId: 'recovered-run' } } })
  expect(await f.read()).toMatchObject({ lastOccurrenceAt: f.due, nextCheckAt: f.due + 120_000, lastOutcome: 'sent' })
})

it('retries the same public prompt update after lost activation and a Host owner reopen', async () => {
  const f = await fixture()
  const request = { scheduleId: f.scheduleId, expectedRevision: 1, operationId: 'edit-original', prompt: 'new text\nexact second line' }
  f.loseActivation()
  await expect(f.rpc.call('schedule.update', request)).rejects.toMatchObject({ code: 'SCHEDULE_PROMPT_UPDATE_UNCONFIRMED' })
  const before = await f.rpc.call('schedule.inspect', { operationId: request.operationId })
  expect(before.schedule?.guidanceAdoptions).toMatchObject([{ state: 'unconfirmed' }])
  const intent = before.schedule!.futureIntentId!
  await f.close()
  const reopened = await f.open()
  const cliArgs = ['--endpoint', 'unix:' + reopened.server.path, 'schedule', 'update', '--data', '-']
  const cli = await runSourceObjectCli(cliArgs, objectCliEnvironment(f.root), JSON.stringify(request))
  expect(cli.code, cli.stderr).toBe(0)
  const updated = JSON.parse(cli.stdout).result.schedule
  expect(updated).toMatchObject({ loopId: f.scheduleId, revision: 2, nextCheckAt: f.due, everyMs: 120_000, futureIntentId: intent,
    prompt: 'old exact text', guidanceAdoptions: [{ state: 'adopted', prompt: request.prompt }] })
  expect(Object.keys(f.intents)).toHaveLength(2)
  await expect(reopened.rpc.call('schedule.pause', { scheduleId: f.scheduleId, expectedRevision: 2, operationId: request.operationId }))
    .rejects.toMatchObject({ code: 'SCHEDULE_OPERATION_CONFLICT' })
  await expect(reopened.rpc.call('schedule.update', { ...request, prompt: 'changed original request' }))
    .rejects.toMatchObject({ code: 'SCHEDULE_OPERATION_CONFLICT' })
  await f.check(f.due, reopened.manager)
  expect(f.dispatch).toHaveBeenCalledTimes(1)
  expect(f.dispatch.mock.calls[0]?.[0].pendingCompletion).toMatchObject({ prompt: request.prompt, futureIntent: { intentId: intent, occurrenceAt: f.due } })
})

it('a pending unknown stays on its original Run and definition while a prompt update waits', async () => {
  const f = await fixture()
  f.loseInput()
  await f.check(f.due)
  const held = await f.read()
  expect(held).toMatchObject({ status: 'paused', lastOutcome: 'unknown', pendingCompletion: { prompt: 'old exact text' } })
  f.changeRun()
  const request = { scheduleId: f.scheduleId, expectedRevision: 1, operationId: 'edit-after-input', scope: 'future' as const, prompt: 'later text' }
  await expect(f.rpc.call('schedule.update', request)).rejects.toMatchObject({ code: 'SCHEDULE_PROMPT_UPDATE_UNCONFIRMED' })
  await f.check(f.due)
  expect(await f.read()).toMatchObject({ status: 'paused', futureIntentId: held.futureIntentId,
    pendingCompletion: held.pendingCompletion, lastInputRef: held.lastInputRef, guidanceAdoptions: [{ state: 'prepared' }] })
  expect(f.dispatch).toHaveBeenCalledTimes(1)
  f.confirmInput()
  await f.check(f.due + 1000)
  const { schedule } = await f.rpc.call('schedule.update', request)
  expect(schedule).toMatchObject({ status: 'active', lastOutcome: 'sent', lastInputRef: held.lastInputRef,
    nextCheckAt: f.due + 120_000, guidanceAdoptions: [{ state: 'adopted' }] })
  expect(f.intents[held.futureIntentId!]?.prompt).toBe('old exact text')
  expect(f.dispatch).toHaveBeenCalledTimes(1)
})

it('an explicit resume confirms a missing activation after a later interval edit', async () => {
  const f = await fixture()
  const request = { scheduleId: f.scheduleId, expectedRevision: 1, operationId: 'edit-before-core', prompt: 'revised work' }
  f.loseActivation('before')
  await expect(f.rpc.call('schedule.update', request)).rejects.toMatchObject({ code: 'SCHEDULE_PROMPT_UPDATE_UNCONFIRMED' })
  const { schedule } = await f.rpc.call('schedule.update', { scope: 'future', scheduleId: f.scheduleId, expectedRevision: 2, operationId: 'later-interval', everyMs: 180_000 })
  expect(f.intents[schedule.futureIntentId!]!.active).toBe(false)
  await f.rpc.call('schedule.resume', { scheduleId: f.scheduleId, expectedRevision: 3, operationId: 'explicit-resume' })
  const { schedule: settled } = await f.rpc.call('schedule.update', request)
  expect(settled).toMatchObject({ revision: 4, everyMs: 180_000, nextCheckAt: f.due, guidanceAdoptions: [{ state: 'adopted' }] })
  expect(f.intents[settled.futureIntentId!]!.active).toBe(true)
  expect(f.dispatch).not.toHaveBeenCalled()
})

it('keeps a default single edit through a move, a later CLI series edit and a scheduler reopen', async () => {
  const f = await fixture()
  const scheduleId = f.scheduleId, originalAt = f.due, moved = originalAt + 5000
  const cli = (flags: string[], value: object) => runSourceObjectCli(
    ['--endpoint', 'unix:' + f.server.path, 'schedule', 'update', ...flags, '--data', '-'],
    objectCliEnvironment(f.root), JSON.stringify(value))
  const one = { scheduleId, expectedRevision: 1, operationId: 'only-next', prompt: 'Just this time' }
  const result = await cli([], one)
  expect(result.code, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout).result.schedule.guidanceAdoptions[0].selection).toEqual({ scope: 'single', originalAt })
  await f.rpc.call('schedule.occurrence.edit', { scheduleId, expectedRevision: 2, operationId: 'move-selected',
    originalAt, change: { kind: 'move', at: moved } })
  const series = { scheduleId, expectedRevision: 3, operationId: 'series', prompt: 'Later occurrences' }
  const all = await cli(['--scope=all'], series)
  expect(all.code, all.stderr).toBe(0)
  expect((await cli(['--scope','single'], { ...series, scope: 'all' })).code).not.toBe(0)
  await expect(f.rpc.call('schedule.update', { ...series, scope: 'future' })).rejects.toMatchObject({ code: 'SCHEDULE_OPERATION_CONFLICT' })
  await f.close()
  const reopened = await f.open()
  await f.check(moved, reopened.manager)
  await f.check(originalAt + 120_000, reopened.manager)
  expect(f.dispatch.mock.calls.map(([loop]) => loop.pendingCompletion?.prompt)).toEqual([one.prompt, series.prompt])
  const frozen = await reopened.rpc.call('schedule.inspect', { scheduleId })
  await expect(reopened.rpc.call('schedule.update', { ...one, originalAt, operationId: 'rewrite', expectedRevision: 4 }))
    .rejects.toMatchObject({ code: 'SCHEDULE_OCCURRENCE_UNAVAILABLE' })
  expect(await reopened.rpc.call('schedule.inspect', { scheduleId })).toEqual(frozen)
}, 30_000)

it('freezes an overdue unclaimed input and resolves a future day without expanding the intervening interval', async () => {
  const f = await fixture()
  const scheduleId = f.scheduleId
  f.setState('unknown')
  await f.check(f.due)
  const one = { scheduleId, expectedRevision: 1, operationId: 'expired', prompt: 'wrong' }
  await expect(f.rpc.call('schedule.update', one)).rejects.toMatchObject({ code: 'SCHEDULE_OCCURRENCE_UNAVAILABLE' })
  const nextDay = f.due + 86_400_000
  await f.rpc.call('schedule.update', { ...one, operationId: 'rest', scope: 'all', prompt: 'This day' })
  await f.rpc.call('schedule.update', { ...one, expectedRevision: 2, operationId: 'from-next-day',
    scope: 'future', originalAt: nextDay, prompt: 'Following day' })
  f.setState('idle')
  for (const at of [f.due, f.due + 120_000, nextDay]) await f.check(at)
  expect(f.dispatch.mock.calls.map(([loop]) => loop.pendingCompletion?.prompt)).toEqual(['old exact text', 'This day', 'Following day'])
  expect((await f.read()).guidanceAdoptions).toHaveLength(2)
})

it('resumes the single message and the original series after editing while paused', async () => {
  const f = await fixture(), scheduleId = f.scheduleId
  await f.rpc.call('schedule.pause', { scheduleId, expectedRevision: 1, operationId: 'pause' })
  await f.rpc.call('schedule.update', { scheduleId, expectedRevision: 2, operationId: 'single', prompt: 'Once' })
  await f.rpc.call('schedule.resume', { scheduleId, expectedRevision: 3, operationId: 'resume' })
  await f.check(f.due)
  await f.check(f.due + 120_000)
  expect(f.dispatch.mock.calls.map(([loop]) => loop.pendingCompletion?.prompt)).toEqual(['Once', 'old exact text'])
})

it('refuses invalid or implicit series writes before changing any definition', async () => {
  const f = await fixture()
  const before = await f.read()
  const request = { scheduleId: f.scheduleId, expectedRevision: 1, operationId: 'unqualified' }
  for (const fields of [{ everyMs: 60_000 }, { scope: 'single', everyMs: 60_000 }, { scope: 'all', originalAt: f.due, prompt: 'x' },
    { scope: 'typo', prompt: 'x' }]) {
    await expect(f.rpc.call('schedule.update', { ...request, ...fields } as never)).rejects.toThrow()
  }
  await expect(f.manager.call('schedule.update', { ...request, prompt: 'x' })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(await f.read()).toEqual(before)
  expect(Object.keys(f.intents)).toHaveLength(1)
})

it('preserves an explicitly edited slot even when an interval edit would remove it', async () => {
  const f = await fixture(), scheduleId = f.scheduleId, single = f.due + 120_000
  await f.rpc.call('schedule.update', { scheduleId, originalAt: single, expectedRevision: 1, operationId: 'second', prompt: 'Keep this one' })
  await f.rpc.call('schedule.update', { scheduleId, scope: 'future', expectedRevision: 2, operationId: 'new cadence', everyMs: 240_000 })
  for (const at of [f.due, single, f.due + 240_000]) await f.check(at)
  expect(f.dispatch.mock.calls.map(([loop]) => loop.pendingCompletion?.prompt)).toEqual(['old exact text', 'Keep this one', 'old exact text'])
})

it('does not invent a past occurrence when shortening an overdue interval', async () => {
  const f = await fixture()
  const now = f.due + 90_000
  f.setState('unknown')
  await f.check(now)
  await f.rpc.call('schedule.update', { scheduleId: f.scheduleId, expectedRevision: 1,
    operationId: 'shorter', scope: 'future', everyMs: 60_000 })
  f.setState('idle')
  await f.check(now)
  expect(await f.read()).toMatchObject({ lastOccurrenceAt: f.due, nextCheckAt: f.due + 120_000 })
})

it('restores the latest single intent even if its time was skipped during resume', async () => {
  const f = await fixture(), scheduleId = f.scheduleId, originalAt = f.due
  await f.rpc.call('schedule.pause', { scheduleId, expectedRevision: 1, operationId: 'pause' })
  await f.rpc.call('schedule.update', { scheduleId, expectedRevision: 2, operationId: 'old', prompt: 'Replaced' })
  const { schedule } = await f.rpc.call('schedule.update', { scheduleId, expectedRevision: 3, operationId: 'new', prompt: 'Restored' })
  const [old, latest] = schedule.guidanceAdoptions!
  await f.rpc.call('schedule.occurrence.edit', { scheduleId, originalAt, expectedRevision: 4, operationId: 'skip', change: { kind: 'skip' } })
  await f.rpc.call('schedule.resume', { scheduleId, expectedRevision: 5, operationId: 'resume' })
  await f.rpc.call('schedule.occurrence.edit', { scheduleId, originalAt, expectedRevision: 6, operationId: 'restore', change: { kind: 'restore' } })
  await f.check(originalAt)
  expect(f.intents[old!.newDefinition.intentId]?.active).toBe(false)
  expect(f.intents[latest!.newDefinition.intentId]?.active).toBe(true)
  expect(f.dispatch.mock.calls.map(([loop]) => loop.pendingCompletion?.prompt)).toEqual(['Restored'])
})

it('does not redirect an implicit single when an earlier mutation holds the queue across its deadline', async () => {
  const f = await fixture(), scheduleId = f.scheduleId
  const person = { principal: { kind: 'user' as const, id: 'local-person' } }
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const read = vi.spyOn(f.store, 'readOccurrenceEdit').mockImplementationOnce(async () => { await held; return null })
  const blocker = f.manager.call('schedule.occurrence.edit', { scheduleId, expectedRevision: 99,
    originalAt: f.due, operationId: 'held-edit', change: { kind: 'skip' } }, person)
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce())
  const queued = f.manager.call('schedule.update', { scheduleId, expectedRevision: 1,
    operationId: 'queued-edit', prompt: 'Only the first' }, person)
  try { await f.check(f.due) } finally { release() }
  await expect(blocker).rejects.toMatchObject({ code: 'SCHEDULE_REVISION_CONFLICT' })
  await expect(queued).rejects.toMatchObject({ code: 'SCHEDULE_OCCURRENCE_UNAVAILABLE' })
  await f.check(f.due + 120_000)
  expect(f.dispatch.mock.calls.map(([loop]) => loop.pendingCompletion?.prompt)).toEqual(['old exact text', 'old exact text'])
  expect((await f.read()).revision).toBe(1)
})

it.each(['migration', 'cancellation'])('recognizes a confirmed direct edit after %s without a second write', async change => {
  const f = await fixture(), scheduleId = f.scheduleId
  const request = { scheduleId, expectedRevision: 1, operationId: 'direct-original', prompt: 'Once' }
  const { schedule } = await f.rpc.call('schedule.update', request)
  const next = { scheduleId, expectedRevision: 2, operationId: 'change-owner' }
  if (change === 'migration') {
    f.manager.setMoteScheduleThreads(createMoteScheduleThreads({
      path: join(f.root, 'threads.sqlite'), resource: async () => ({ path: f.root, executors: () => [] }),
      client: () => { throw Error('A receipt read cannot launch work') },
      launch: async () => { throw Error('An edit cannot start a new Session') }
    }))
    await f.rpc.call('schedule.migrate', { ...next, space: { spaceId: 'space', zoneId: 'zone',
      expectedResource: { hostId: 'local', workspaceId: 'workspace', workspacePath: f.root } } })
  } else await f.rpc.call('schedule.cancel', next)
  const writes = vi.spyOn(f.store, 'save')
  const retry = await f.rpc.call('schedule.update', request)
  expect(retry.schedule).toMatchObject({ revision: 3, guidanceAdoptions: schedule.guidanceAdoptions })
  await expect(f.rpc.call('schedule.update', { ...request, expectedRevision: 3, scope: 'all' }))
    .rejects.toMatchObject({ code: 'SCHEDULE_OPERATION_CONFLICT' })
  expect(writes).not.toHaveBeenCalled()
  expect(f.dispatch).not.toHaveBeenCalled()
})

it('keeps a confirmed direct receipt off the pending Thread operation across migration and reopen', async () => {
  const f = await fixture()
  await f.check(f.due)
  f.confirmInput()
  const original = await f.rpc.call('schedule.inspect', { scheduleId: f.scheduleId })
  expect(original.input).toMatchObject({ status: 'confirmed', delivery: 'terminal-confirmed' })
  const operationId = original.input!.reference.inputKey.submissionId
  f.manager.setMoteScheduleThreads(createMoteScheduleThreads({
    path: join(f.root, 'threads.sqlite'), resource: async () => ({ path: f.root, executors: () => [] }),
    client: () => { throw Error('Original input owner unavailable') },
    launch: async () => { throw Error('No replacement allowed') }
  }))
  const { schedule } = await f.rpc.call('schedule.migrate', { scheduleId: f.scheduleId, expectedRevision: 1,
    operationId: 'move-to-thread', space: { spaceId: 'space', zoneId: 'zone',
      expectedResource: { hostId: 'local', workspaceId: 'workspace', workspacePath: f.root } } })
  await f.check(schedule.nextCheckAt)
  const pending = `scheduled/${f.scheduleId}/${schedule.nextCheckAt}`
  expect(await f.read()).toMatchObject({ lastOutcome: 'unknown', pendingCompletion: { operationId: pending } })
  await f.close()
  const reopened = await f.open()
  const cli = await runSourceObjectCli(['--endpoint', 'unix:' + reopened.server.path, 'schedule', 'inspect', '--data', '-'],
    objectCliEnvironment(f.root), JSON.stringify({ operationId: pending }))
  expect(cli.code, cli.stderr).toBe(0)
  const observed = JSON.parse(cli.stdout).result
  expect(observed.schedule).toMatchObject({ pendingCompletion: { operationId: pending }, lastInputRef: original.input!.reference })
  expect(observed.input).toBeUndefined()
  expect((await reopened.rpc.call('schedule.inspect', { scheduleId: f.scheduleId })).input).toBeUndefined()
  expect((await reopened.rpc.call('schedule.inspect', { operationId })).input).toEqual(original.input)
  expect(f.dispatch).toHaveBeenCalledOnce()
})

it('resumes an exited migrated Thread on its original native Session for only the latest independent occurrence', async () => {
  const agentSessionId = 'original-session', providerId = 'grok'
  const nativeHandle = { kind: 'provider' as const, providerId, sessionId: 'saved-native' }
  const h = await rpcOwnerFixture([agentSessionId], undefined, () => ({ providerId, executorId: providerId, nativeHandle }))
  cleanup.push(h.close)
  const f = await fixture(h.root)
  await f.check(f.due)
  f.confirmInput()
  const direct = (await f.rpc.call('schedule.inspect', { scheduleId: f.scheduleId })).input!
  expect(direct.delivery).toBe('terminal-confirmed')
  const core = h.client, provider = core.providers.get(providerId)
  const plan = vi.spyOn(provider, 'planPromptInput').mockImplementation(body => ({ kind: 'single-phase', data: body + '\r' }))
  const initialization = vi.spyOn(provider, 'readInputInitialization').mockResolvedValue({
    state: 'pending', reason: 'directory-trust', source: 'native-protocol', scope: 'prerequisite' })
  cleanup.push(async () => { plan.mockRestore(); initialization.mockRestore() })
  const launch = vi.fn(async () => { throw Error('Must resume the original native conversation') })
  const threads = () => createMoteScheduleThreads({ path: join(h.root, 'threads.sqlite'), client: () => core,
    resource: async () => ({ path: h.root, executors: () => [providerId] }), launch })
  f.manager.setMoteScheduleThreads(threads())
  const scheduleId = f.scheduleId
  const { schedule } = await f.rpc.call('schedule.migrate', { scheduleId, expectedRevision: 1, operationId: 'to-home',
    mote: { spaceId: 'home', zoneId: 'zone', expectedResource: { hostId: 'local', workspaceId: 'work', workspacePath: f.root } } })
  const due = schedule.nextCheckAt, latest = due + 96 * 120_000
  const submit = vi.spyOn(core, 'submitAgentPrompt')
  const write = vi.mocked(h.inner.kernel.input as (id: string, input: { operationId: string; data: string; expectedByte: number }) => Promise<unknown>)
  const accept = write.getMockImplementation()!
  write.mockImplementationOnce(async (id, input) => { await accept(id, input); throw Error('Lost the original ACK') })
  await f.check(due)
  const old = (await h.store.readMetadata(agentSessionId))!
  const key = { kind: 'prompt' as const, agentSessionId, expectedRun: old.run, submissionId: moteScheduleInputOperationId(scheduleId, due) }
  await vi.waitFor(async () => {
    const receipt = await core.inspectAgentInput({ key })
    expect(receipt, (await f.read()).lastDecision).toMatchObject({ status: 'unknown', observation: 'closed' })
    expect(core.isObservingAgentInput(receipt!.ref)).toBe(false)
    expect(write).toHaveBeenCalledOnce()
  }, { timeout: 4_000 })
  await f.check(due + 5_000)
  const pending = await f.rpc.call('schedule.inspect', { operationId: `scheduled/${scheduleId}/${due}` })
  expect(pending.schedule).toMatchObject({ lastOutcome: 'unknown', lastInputRef: direct.reference,
    lastDecision: expect.stringContaining('dispatch-authorized') })
  expect(pending.input).toBeUndefined()
  await f.close()
  const prior = (await h.store.readMetadata(agentSessionId))!
  const { promptCompletionAdmission: _, terminalPromptSubmission: __, terminalPromptDelivery: ___, ...session } = prior
  const exited = { runId: 'exited-after-first-resume' }
  await h.store.compareAndSwap(prior, { ...session, run: exited, retiredRuns: [prior.run], updatedAt: prior.updatedAt + 1,
    nativeBinding: { source: 'native-hook', run: exited, observedAt: prior.updatedAt + 1 } })
  await h.inner.registry.load('local')

  // Exercise real Core continuity with the deterministic Runtime and Hook ports.
  const inner = core as unknown as { kernel: Record<string, unknown>; hookServer: Record<string, unknown>
    publishSession(session: typeof old): void; probePreparedAgent: unknown; ensureTerminalHandshakeOrDegrade: unknown; ensureManagedHooks: unknown }
  let resumed: ReturnType<typeof h.run> | undefined
  const start = vi.fn(async (request: { program: string; args: string[] }, operationKey: string) =>
    resumed = { ...h.run('resumed-again'), program: request.program, args: request.args, lifecycleOperationId: operationKey })
  Object.assign(inner.kernel, {
    status: async (id: string) => id === resumed?.runId ? resumed : { ...h.run(id), state: { type: 'exited', exitCode: 0, signal: null } },
    launchIdentity: ({ program, args }: { program: string; args: string[] }) => ({ program,
      argsDigest: createHash('sha256').update(JSON.stringify(args)).digest('base64url') }),
    creationRuntimeIdentity: () => ({ runtimeId: 'fixture-runtime', instanceId: 'fixture-runtime', buildIdentity: 'fixture', protocolVersion: 1 }),
    prepareStart: ({ program, args, cwd, env }: any) => preparedFixtureRun(program, { args, cwd, env, initialSize: { cols: 80, rows: 24 } }),
    startPrepared: start, inspectPreparedStart: async () => null, readRunEnvironment: async () => ({})
  })
  inner.hookServer.isRunning = () => true
  inner.hookServer.createBinding = (_agent: string, _provider: string, bindingId: string) => ({ bindingId,
    endpoint: { url: 'http://127.0.0.1:0', token: 't'.repeat(43) }, bindRun: async () => {}, close: async () => {} })
  inner.probePreparedAgent = async () => ({ providerId, executable: provider.executable, installed: true, capabilities: provider.catalog.capabilities })
  inner.ensureManagedHooks = async () => {}
  inner.ensureTerminalHandshakeOrDegrade = async (saved: unknown) => saved
  const reopened = await f.open()
  reopened.manager.setMoteScheduleThreads(threads())
  const read = async () => (await reopened.rpc.call('schedule.inspect', { scheduleId })).schedule!
  await f.check(latest, reopened.manager)
  const current = await read()
  expect(start, current.lastDecision).toHaveBeenCalledOnce()
  expect(core.agentSession(agentSessionId)).toMatchObject({ nativeHandle, run: { runId: 'resumed-again' }, retiredRuns: [old.run, exited] })
  expect(submit.mock.calls.map(([input]) => input.operationId), current.lastDecision)
    .toEqual([key.submissionId, moteScheduleInputOperationId(scheduleId, latest)])
  const latestKey = { ...key, expectedRun: { runId: 'resumed-again' }, submissionId: moteScheduleInputOperationId(scheduleId, latest) }
  await vi.waitFor(async () => expect((await core.inspectAgentInput({ key: latestKey }))?.control.waiting)
    .toMatchObject({ initialization: { reason: 'directory-trust' } }), { timeout: 4_000 })
  await f.check(latest + 5_000, reopened.manager)
  expect(await read()).toMatchObject({ lastOutcome: 'unknown', nextCheckAt: latest,
    lastDecision: expect.stringContaining('directory-trust'), pendingCompletion: { operationId: `scheduled/${scheduleId}/${latest}` } })
  expect(write).toHaveBeenCalledOnce()
  // Only a current native binding can release the existing Core wait.
  const currentSession = (await h.store.readMetadata(agentSessionId))!
  const observedAt = currentSession.updatedAt + 1
  await h.store.compareAndSwapMetadata(currentSession, { ...currentSession, updatedAt: observedAt,
    nativeBinding: { source: 'native-hook', run: currentSession.run, observedAt } })
  const bound = await h.inner.registry.refresh(agentSessionId, currentSession.run)
  inner.publishSession(bound)
  await vi.waitFor(async () => expect(await core.inspectAgentInput({ key: latestKey }))
    .toMatchObject({ status: 'terminal-confirmed' }), { timeout: 4_000 })
  await f.check(latest + 10_000, reopened.manager)
  await f.check(latest + 15_000, reopened.manager)
  expect(await read()).toMatchObject({ lastOccurrenceAt: latest, lastOutcome: 'sent', nextCheckAt: latest + 120_000 })
  expect(write.mock.calls.map(([id]) => id)).toEqual([old.run.runId, 'resumed-again'])
  expect(submit).toHaveBeenCalledTimes(2)
  expect(f.dispatch).toHaveBeenCalledOnce()
  expect(launch).not.toHaveBeenCalled()
  const history = await reopened.rpc.call('schedule.history', { scheduleId, from: due, to: latest + 1 })
  expect(history.entries).toMatchObject([{ occurrenceAt: latest, delivery: 'terminal-confirmed' },
    { occurrenceAt: due, delivery: 'unconfirmed', operationId: key.submissionId }])
}, 30_000)
