import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxControlServer, connectAgentMuxRpc, type ContinuousProgressLoop, type ContinuousProgressObservation } from '@agentmux/core'
import { scheduleDefinitionPrompt } from '@agentmux/core/schedule-rpc'
import { objectCliEnvironment } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { runSourceObjectCli } from '../../../packages/core/test/helpers/source-object-cli.js'
import { ContinuousProgressLoopManager, type FutureProgressInputOwner } from '../src/continuous-progress-loop-manager.js'
import { ContinuousProgressLoopStore } from '../src/continuous-progress-loop-store.js'

const cleanup: (() => Promise<unknown>)[] = []
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'amux-direct-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  let now = 1000
  const target = { agentSessionId: 'original-session', hostId: 'local', providerId: 'provider', workspacePath: root }
  let run = { runId: 'original-run' }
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
    const prompt = scheduleDefinitionPrompt(loop)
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
  const request = { scheduleId: f.scheduleId, expectedRevision: 1, operationId: 'edit-after-input', prompt: 'later text' }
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
  const { schedule } = await f.rpc.call('schedule.update', { scheduleId: f.scheduleId, expectedRevision: 2, operationId: 'later-interval', everyMs: 180_000 })
  expect(f.intents[schedule.futureIntentId!]!.active).toBe(false)
  await f.rpc.call('schedule.resume', { scheduleId: f.scheduleId, expectedRevision: 3, operationId: 'explicit-resume' })
  const { schedule: settled } = await f.rpc.call('schedule.update', request)
  expect(settled).toMatchObject({ revision: 4, everyMs: 180_000, nextCheckAt: f.due, guidanceAdoptions: [{ state: 'adopted' }] })
  expect(f.intents[settled.futureIntentId!]!.active).toBe(true)
  expect(f.dispatch).not.toHaveBeenCalled()
})
