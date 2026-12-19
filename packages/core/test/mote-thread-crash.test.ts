import { once } from 'node:events'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { agentLifecycleOperationIdentity } from '../src/agent-session-identity.js'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { moteThreadLaunchReceipt } from '../src/mote/dialogue.js'
import type { AgentMuxStoredAgentSession } from '../src/types.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { headlessFixture, until } from './helpers/headless-runtime-fixture.js'

const closes: Array<() => Promise<unknown>> = []
afterEach(async () => {
  const errors = []
  for (const close of closes.splice(0).reverse()) try { await close() } catch (error) { errors.push(error) }
  vi.unstubAllEnvs()
  if (errors.length) throw new AggregateError(errors)
})

async function lines(path: string) {
  const value = await readFile(path, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error })
  return value.split('\n').filter(Boolean).map(line => JSON.parse(line))
}

async function crash(phase: 'route' | 'live-route' | 'admission' | 'saved' | 'gate' | 'effect' | 'start') {
  vi.stubEnv('MOTE_THREAD_CRASH', phase)
  const host = await headlessFixture({ ownerEntry: join(import.meta.dirname, 'fixtures/mote-thread-crash-owner.mjs'),
    ownerNodeArgs: ['--loader', join(import.meta.dirname, 'fixtures/a2a-resumed-inbox/source-loader.mjs')] })
  closes.push(host.cleanup)
  const state = host.env.AGENTMUX_STATE_DIRECTORY!, terminal = join(state, 'terminal')
  const session: Pick<AgentMuxStoredAgentSession, 'agentSessionId' | 'run'> = JSON.parse(await readFile(join(state, 'original.json'), 'utf8'))
  const target = { spaceId: 'mote-original', zoneId: 'home-original',
    expectedResource: { hostId: 'local', workspaceId: '__scratch__', workspacePath: state } }
  const thread = { operationId: 'original-thread-question', prompt: 'Keep this question 原问' }
  const key = { kind: 'prompt' as const, agentSessionId: session.agentSessionId, expectedRun: session.run, submissionId: thread.operationId }
  const carried = { target, expectedRoleRevision: 'primary', recovery: { operationId: 'original-main-recovery' },
    input: { ...thread, agentSessionId: key.agentSessionId, expectedRun: key.expectedRun,
      admissionIntent: { kind: 'manual-actor' as const }, execution: 'immediate' as const } }
  const question = { target, thread }
  const request = phase === 'start' ? carried : question
  const connect = async () => {
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: host.socketPath } })
    closes.push(() => rpc.dispose())
    return rpc
  }
  const first = await connect(), originalOwner = host.owner, child = host.ownerProcess
  const killOwner = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return
    const exit = once(child, 'exit')
    expect(child.kill('SIGKILL')).toBe(true)
    expect((await exit)[1]).toBe('SIGKILL')
  }
  closes.push(killOwner)
  const inspect = (rpc: typeof first) => rpc.call('space.mote.dialogue.input.inspect', { target, operationId: thread.operationId, thread: true })
  const inputs = () => lines(terminal), starts = () => lines(terminal + '.starts'), effects = () => lines(join(state, 'effects.jsonl'))
  const ready = () => until(() => lines(terminal + '.ready'), rows => rows.length === 1, 'original Main PTY')
  if (phase !== 'route' && phase !== 'admission' && phase !== 'start') await ready()
  let failure: unknown
  const pending = first.call('space.mote.dialogue.input.submit', request).catch(error => { failure = error })
  const [barrier] = await until(async () => {
    if (failure) throw failure
    return await lines(join(state, 'barrier.json'))
  }, rows => rows.length === 1, phase + ' after original Main intake')
  expect(barrier).toMatchObject({ point: phase, pid: child.pid })
  if (phase === 'effect') await until(inputs, rows => rows.length === 1, 'original applied input')
  if (phase === 'start') await until(starts, rows => rows.length === 1, 'original started process')
  const before = await inspect(first)
  expect(before.route).toMatchObject({ key, roleRevision: 'primary', reference: { sessionId: key.agentSessionId } })
  if (phase === 'route' || phase === 'saved' || phase === 'gate') expect(await effects()).toEqual([])
  await killOwner()
  expect(child.signalCode).toBe('SIGKILL')
  await pending
  if (phase === 'route' || phase === 'saved' || phase === 'start') expect(failure).toBeDefined()
  delete host.env.MOTE_THREAD_CRASH
  await host.restart()
  expect(host.ownerProcess.pid).not.toBe(child.pid)
  expect(host.owner.runtimeId).toBe(originalOwner.runtimeId)
  expect(host.owner.ownerInstanceId).not.toBe(originalOwner.ownerInstanceId)
  expect(host.owner.ctxmux).toEqual(originalOwner.ctxmux)
  const rpc = await connect()
  const read = () => inspect(rpc)
  const reopened = await read()
  expect(reopened.route).toEqual(before.route)
  const checkMailbox = async () => {
    const page = await rpc.call('agent.input.ls', { hostId: 'local', agentSessionId: key.agentSessionId })
    expect(page.nextCursor).toBeNull()
    expect(page.items).toMatchObject([{ kind: 'item', item: { kind: 'controlled',
      intent: { key, source: { kind: 'prompt', prompt: thread.prompt } } } }])
  }
  const replayAfterSwitch = async () => {
    await writeFile(join(state, 'switched'), 'replacement')
    expect((await rpc.call('space.mote.dialogue.read', { target })).main.current?.sessionId).toBe('replacement')
    expect((await read()).route).toEqual(before.route)
    expect((await rpc.call('space.mote.dialogue.input.submit', request)).route).toEqual(before.route)
    await expect(rpc.call('space.mote.dialogue.input.submit', { target, thread: { ...thread, prompt: 'Changed question' } }))
      .rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
  }
  return { rpc, read, ready, checkMailbox, replayAfterSwitch, question, carried, thread, key, before, reopened, barrier, inputs, starts, effects,
    storePath: host.env.AGENTMUX_AGENT_SESSION_STORE! }
}

it.each(['saved', 'gate', 'effect'] as const)('retains an original Thread through an owner crash after %s', async phase => {
  const original = await crash(phase)
  const { before, reopened, key, rpc, inputs, effects, thread } = original
  if (phase === 'saved') {
    expect(before.input).toMatchObject({ key, ref: original.barrier.result, status: 'waiting', persistence: 'confirmed' })
  } else {
    expect(before.input).toMatchObject({ key, status: 'unknown', control: { state: 'dispatch-authorized', gateId: expect.any(String) } })
    expect(reopened.input?.control).toEqual(before.input!.control)
  }
  if (phase !== 'effect') {
    expect(before.input?.admission).toBeNull()
    await until(original.read, value => value.input?.status === 'terminal-confirmed', 'cold first input on the original wait')
  } else {
    expect(before.input?.admission?.admission?.acknowledged).toBe(false)
    expect(reopened.input?.admission).toEqual(before.input?.admission)
    expect(reopened.input?.continuation).toBeUndefined()
  }
  await original.replayAfterSwitch()
  await rpc.call('agent.input.rejoin', { ref: before.input!.ref, scope: 'wake-only' })
  const final = await original.read()
  expect(final.input?.ref).toEqual(before.input!.ref)
  if (phase === 'effect') expect(final.input?.status).toBe('unknown')
  await original.checkMailbox()
  const claim = final.input?.admission?.admission
  expect(claim?.intent?.message?.userContent).toBe(thread.prompt)
  expect(await until(inputs, rows => rows.length === 1, 'one original PTY line')).toEqual([{ text: claim?.intent?.prompt }])
  expect(await effects()).toEqual([{ kind: 'input', run: key.expectedRun.runId, operationId: claim?.operationId }])
})

it('recovers a live Thread after a crash between route and intake only on explicit continuation', async () => {
  const original = await crash('live-route')
  const { key, question, rpc, read, inputs, effects, reopened, thread } = original
  expect(reopened).toMatchObject({ retryRecovery: true, route: { key }, input: null, record: null })
  expect(reopened.route?.recoveryOperationId).toBeUndefined()
  expect((await rpc.call('space.mote.dialogue.input.submit', question)).input).toBeNull()
  expect(await read()).toEqual(reopened)
  expect(await effects()).toEqual([])
  const retry = { ...question, retryRecovery: true as const }
  const results = await Promise.all([retry, retry].map(request => rpc.call('space.mote.dialogue.input.submit', request)))
  for (const result of results) expect(result.input).toMatchObject({ key, persistence: 'confirmed' })
  const final = await until(read, value => value.input?.status === 'terminal-confirmed', 'live Main Thread')
  expect(final.record?.admission?.intent?.message?.userContent).toBe(thread.prompt)
  await original.replayAfterSwitch()
  await original.checkMailbox()
  expect(await until(inputs, rows => rows.length === 1, 'original live PTY')).toEqual([{ text: final.record?.admission?.intent?.prompt }])
  expect(await effects()).toEqual([{ kind: 'input', run: key.expectedRun.runId, operationId: final.record?.admission?.operationId }])
})

it('carries the unclaimed question once on explicit retry after a route crash with the original Main still exited', async () => {
  const original = await crash('route')
  const { rpc, key, question, thread, reopened, read, effects } = original
  const route = original.before.route!, recoveryId = route.recoveryOperationId!
  expect(original.barrier.result).toEqual(route)
  expect(recoveryId).toBeTruthy()
  const lifecycle = agentLifecycleOperationIdentity('resume', key.agentSessionId, recoveryId)
  const store = new AgentMuxFileAgentSessionStore(original.storePath)
  const { status } = await rpc.call('agent.inspect', { target: { kind: 'agent-session', agentSessionId: key.agentSessionId } })
  expect(status?.run).toMatchObject({ ...key.expectedRun, state: 'exited' })
  expect((await store.readMetadata(key.agentSessionId))?.nativeCreationKeys?.coverage).toBe('complete')
  expect(await store.agentCreationKeyRole(lifecycle, key.agentSessionId)).toBe('unclaimed')
  expect(reopened).toMatchObject({ route, retryRecovery: true, recovery: null, input: null, record: null })
  expect(await rpc.call('space.mote.dialogue.input.submit', question)).toMatchObject({ route, recovery: null, input: null, record: null })
  expect(await read()).toEqual(reopened)
  expect(await store.readLifecycleReservation(key.agentSessionId)).toBeNull()
  expect(await store.agentCreationKeyRole(lifecycle, key.agentSessionId)).toBe('unclaimed')
  expect(await effects()).toEqual([])
  const retry = { ...question, retryRecovery: true as const }
  const resumed = await rpc.call('space.mote.dialogue.input.submit', retry)
  expect(resumed.route).toEqual(route)
  expect(resumed.retryRecovery).toBeUndefined()
  const launch = moteThreadLaunchReceipt(resumed, thread.operationId, thread.prompt)
  expect(launch).toMatchObject({ state: 'launch-carried', lifecycleOperationId: lifecycle, receipt: { operationId: lifecycle } })
  expect(await store.agentCreationKeyRole(lifecycle, key.agentSessionId)).toBe('agent')
  expect(await rpc.call('space.mote.dialogue.input.submit', retry)).toEqual(resumed)
  await original.replayAfterSwitch()
  expect(await read()).toEqual(resumed)
  const [ready] = await original.ready()
  expect(await original.starts()).toEqual([{ pid: ready.pid, native: 'original-native', prompts: [launch!.prompt] }])
  expect(await effects()).toEqual([{ kind: 'start', operationKey: lifecycle }])
  expect(await original.inputs()).toEqual([])
})

it.each(['route', 'admission'] as const)('delivers the original question once when a separate Main recovery wins after a %s crash', async phase => {
  const original = await crash(phase)
  const { rpc, key, question, thread, read, effects, inputs } = original
  const route = original.before.route!
  if (phase === 'route') expect(original.barrier.result).toEqual(route)
  else {
    expect(original.barrier.result).toBe(agentLifecycleOperationIdentity('resume', key.agentSessionId, route.recoveryOperationId!))
    expect(original.reopened.recovery).toMatchObject({ kind: 'pending', reason: 'input-before-start', launchInput: { state: 'prepared' } })
    expect(original.reopened.retryRecovery).toBe(true)
  }
  expect(original.reopened).toMatchObject({ route, input: null, record: null })
  expect(await effects()).toEqual([])
  const { operation } = await rpc.call('space.mote.dialogue.recovery.ensure', { target: question.target,
    expectedRoleRevision: route.roleRevision, reference: route.reference, expectedRun: key.expectedRun, operationId: 'open-original-main' })
  expect(operation).toMatchObject({ kind: 'resumed', agentSessionId: key.agentSessionId, previousRun: key.expectedRun })
  const [ready] = await original.ready()
  expect(await read()).toMatchObject({ route, retryRecovery: true, input: null, record: null })
  expect(await rpc.call('space.mote.dialogue.input.submit', question)).toMatchObject({ route, input: null, record: null })
  expect(await inputs()).toEqual([])
  const retry = { ...question, retryRecovery: true as const }
  await expect(rpc.call('space.mote.dialogue.input.submit', { ...retry, thread: { ...thread, prompt: 'Changed question' } }))
    .rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
  const recovered = await rpc.call('space.mote.dialogue.input.submit', retry)
  expect(recovered.route).toEqual(route)
  expect(recovered.input).toMatchObject({ key, persistence: 'confirmed' })
  const final = await until(read, value => value.input?.status === 'terminal-confirmed', 'original Thread on resumed Main')
  expect(final.record?.run).toEqual(operation!.newRun)
  expect(final.record?.admission?.intent?.message?.userContent).toBe(thread.prompt)
  expect((await rpc.call('space.mote.dialogue.input.submit', retry)).input?.ref).toEqual(recovered.input!.ref)
  await original.replayAfterSwitch()
  await original.checkMailbox()
  expect(await original.starts()).toEqual([{ pid: ready.pid, native: 'original-native', prompts: [] }])
  expect(await until(inputs, rows => rows.length === 1, 'original question on resumed PTY')).toEqual([{ text: final.record?.admission?.intent?.prompt }])
  expect(await effects()).toEqual([expect.objectContaining({ kind: 'start' }),
    { kind: 'input', run: operation!.newRun!.runId, operationId: final.record?.admission?.operationId }])
})

it('reconciles a carried Main launch after losing the real Start ACK without starting twice', async () => {
  const original = await crash('start')
  const { carried, barrier, rpc, thread, key } = original
  expect(original.reopened.recovery?.launchInput?.input).toMatchObject({ submissionId: key.submissionId, prompt: thread.prompt })
  const recovered = await rpc.call('space.mote.dialogue.input.submit', { ...carried, recovery: { ...carried.recovery, reconcile: true } })
  expect(recovered.record?.launch).toMatchObject({ input: { submissionId: key.submissionId, prompt: thread.prompt },
    state: 'launch-carried', receipt: { operationId: barrier.result.operationKey, run: { runId: barrier.result.runId } } })
  await original.replayAfterSwitch()
  expect((await original.read()).record).toEqual(recovered.record)
  expect(recovered.record?.launch?.prompt).toContain(thread.prompt)
  expect(await original.starts()).toEqual([{ pid: barrier.result.pid, native: 'original-native', prompts: [recovered.record!.launch!.prompt] }])
  expect(await original.effects()).toEqual([{ kind: 'start', operationKey: barrier.result.operationKey }])
  expect(await original.inputs()).toEqual([])
})
