import { readFile, writeFile } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { crossHostOwner, type CrossHostCleanup } from './helpers/goal-cross-host-fixture.js'
import { sessionSemanticResumeSourceRuns, type AgentMuxAgentSession } from '@agentmux/core'
import { DemandStore } from '@agentmux/demand'
import type { DemandDelegationIntent } from '@agentmux/demand/delegations'
import { nativeInputCorrelationKey } from '../../../packages/core/src/native-input-correlation.js'
import { messagePacketDigest } from '../../../packages/core/src/agent-message-federation.js'
import { GoalDelegationAttentionOwner } from '../src/goal-delegation-attention.js'
import { GoalDelegationOwner } from '../src/goal-delegation-owner.js'

const cleanup: CrossHostCleanup = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks(); vi.unstubAllEnvs() })
type Owner = Awaited<ReturnType<typeof crossHostOwner>>
const currentCapabilities = new WeakMap<Owner, Map<string, string>>()
async function semanticOwner(name: string, ids: string[]) {
  const h = await crossHostOwner(cleanup, name, ids), capabilities = new Map<string, string>()
  currentCapabilities.set(h, capabilities)
  const cli = h.cli
  h.cli = (who, args, input, capability) => cli(who, args, input, capability ?? (who ? capabilities.get(who) : undefined) ?? h.original.capability)
  h.call = async (who, args, input) => {
    const receipt = await h.cli(who, args, input)
    expect(receipt.code, receipt.stderr || receipt.stdout).toBe(0)
    const data = JSON.parse(receipt.stdout); expect(data.ok).toBe(true); return data.result
  }
  const config = JSON.parse(await readFile(h.configurationPath, 'utf8'))
  config.executors.claude = { providerId: 'claude', label: 'Private test Agent', command: 'claude', args: [], env: {}, injectAgentMuxGuide: false }
  await writeFile(h.configurationPath, JSON.stringify(config))
  return h
}
async function pin(source: Owner, target: Owner) {
  const a = await source.client().agentMessageAuthority(), b = await target.client().agentMessageAuthority()
  await target.client().trustMessageSource({ sourceRuntimeId: a.runtimeId, publicKey: a.publicKey,
    targetRuntimeId: b.runtimeId, targetKeyFingerprint: b.fingerprint }, { kind: 'user', id: 'test-person' })
}
/** Real Core semantic lifecycle; only process/PTY and native Hook I/O are private deterministic ports. */
async function resume(h: Owner, id = 'same-session', loseStartAck = false, expectedRetiredAt?: number) {
  const client = h.client(), inner = client as any
  const retirement = expectedRetiredAt === undefined ? undefined : await h.original.store.readRetiredAgentSession(id)
  const old = retirement ? { run: retirement.run, nativeHandle: retirement.history?.nativeHandle } : await h.original.store.readMetadata(id)
  if (!old?.nativeHandle) throw Error('The original private native context is required')
  const currentRun = 'resumed-' + old.run.runId
  const originalStatus = inner.kernel.status
  let started = false
  const run = (runId: string) => ({ ...h.original.run(runId), pid: 1234,
    state: runId === old.run.runId ? { type: 'exited' as const, code: 0, signal: null } : { type: 'running' as const } })
  inner.kernel.status = vi.fn(async (runId: string) => {
    if (runId === currentRun && !started) throw new Error('The successor has not started')
    return runId === old.run.runId || runId === currentRun ? run(runId) : originalStatus(runId)
  })
  inner.kernel.start = vi.fn(async (launch: { env: Record<string, string> }) => {
    expect(launch.env.AGENTMUX_AGENT_CAPABILITY).toBeTruthy()
    currentCapabilities.get(h)!.set(id, launch.env.AGENTMUX_AGENT_CAPABILITY!)
    started = true
    if (loseStartAck) throw new Error('Lost the original Start acknowledgement')
    return run(currentRun)
  }); inner.kernel.startPrepared = inner.kernel.start
  inner.kernel.creationRuntimeIdentity = () => ({ runtimeId: 'private-runtime-' + h.identity.runtimeId, instanceId: 'private-instance', buildIdentity: 'private-build', protocolVersion: 1 })
  inner.kernel.list = async () => started ? [run(currentRun)] : []
  inner.hookServer.isRunning = () => true
  inner.hookServer.createBinding = (_sessionId: string, _providerId: string, bindingId: string) => ({ bindingId, endpoint: { url: 'http://127.0.0.1:0', token: 't'.repeat(43) }, bindRun: async () => {}, close: async () => {} })
  inner.ensureManagedHooks = async () => {}; inner.ensureTerminalHandshakeOrDegrade = async (session: AgentMuxAgentSession) => session
  const builtin = client.providers.get('claude'), { discoverNativeSession: _discover, observeSessionStatus: _observe, ...provider } = builtin
  client.providers.replace(provider)
  vi.spyOn(inner, 'probePreparedAgent').mockResolvedValue({ providerId: 'claude', executable: 'claude', installed: true, capabilities: builtin.catalog.capabilities })
  if (expectedRetiredAt !== undefined) return client.reopenAgent({ agentSessionId: id, operationId: 'continue-worker', expectedRetiredAt })
  const result = await client.resumeAgent({ agentSessionId: id, operationId: 'resume-' + currentRun, prompt: 'Continue the original private test context.' })
  expect(result.continuity).toMatchObject({ kind: 'resumed', previousRun: old.run, newRun: result.run, nativeTarget: old.nativeHandle })
  expect(result.run.runId).toBe(currentRun)
  expect(sessionSemanticResumeSourceRuns(result)).toContain(old.run.runId)
  return result
}
async function goal(h: Owner, worker = 'same-session', workerHostId = 'worker-host') {
  const goalId = (await h.call('same-session', ['goal', 'create', '--title', 'Continue the original work', '--session', 'same-session',
    '--assignees', JSON.stringify([...new Set(['same-session', worker])]), '--supervisor', 'same-session', '--risk', 'low', '--confirm', 'user', '--operation-id', 'create-semantic-goal'])).goal.id
  const aligned = await h.call(null, ['goal', 'update', '--goal', goalId, '--alignment', JSON.stringify({ summary: 'Original scope', criteria: [{ id: 'criterion', text: 'Deliver original evidence' }], openQuestions: [] })])
  return { goalId, ...delegation(worker, workerHostId, aligned.goal.alignment.revision) }
}

function delegation(worker: string, workerHostId: string, alignmentRevision: number) {
  const intent = { operationId: 'delegation', sourceMessageId: 'source', hostId: 'local', workerHostId, ownerAgentSessionId: 'same-session', workerAgentSessionId: worker,
    ownerRunId: 'run-same-session', workerRunId: 'run-' + worker, threadId: 'thread', text: 'Deliver original evidence', alignmentRevision, criterionIds: ['criterion'] }
  const report = { operationId: 'report', replyMessageId: 'reply', authorAgentSessionId: worker, grounding: { alignmentRevision: intent.alignmentRevision, summary: 'Evidence delivered', checks: [{ criterionId: 'criterion', outcome: 'met', evidence: ['checks/result.log'], note: '' }] } }
  return { intent, report }
}

async function delegatedTicket(name: string) {
  const host = await semanticOwner(name, ['same-session', 'worker'])
  const supervisor = { credentials: host.original.credentials }
  const goalId = (await host.rpc.call('goal.create', { title: 'Continue the original work', status: 'in_progress',
    assigneeSessionIds: ['same-session', 'worker'], supervisorSessionId: 'same-session', risk: 'low', confirmation: 'user',
    operationId: 'create-semantic-goal' }, supervisor)).goal.id
  await host.rpc.call('goal.update', { goalId, patch: { alignment: {
    summary: 'Original scope', criteria: [{ id: 'criterion', text: 'Deliver original evidence' }], openQuestions: [] } } })
  const { intent, report } = delegation('worker', 'local', 1)
  await host.rpc.call('goal.confirm', { goalId, expectedRevision: 1, operationId: 'confirm' })
  const published = await host.rpc.call('goal.plan.revise', { goalId, revision: {
    operationId: 'publish', expectedRevision: 0, alignmentRevision: 1,
    nodes: [{ id: 'original', title: 'Original task', outcome: 'Deliver original evidence', dependsOn: [],
      criterionIds: ['criterion'], check: 'cat checks/result.log', executor: { hostId: 'local', agentSessionId: 'worker' } }]
  } }, supervisor)
  const nodeId = published.plan!.nodes[0]!.id
  const bind = async (work: DemandDelegationIntent) => {
    await host.rpc.call('agent.send', { target: { kind: 'agent-session', agentSessionId: work.workerAgentSessionId },
      operationId: work.operationId, messageId: work.sourceMessageId, threadId: work.threadId, text: work.text,
      execution: 'immediate', expectedRun: { runId: work.workerRunId } }, supervisor)
    await vi.waitFor(async () => {
      const original = await host.rpc.call('message.read', { hostId: 'local', messageId: work.sourceMessageId }, supervisor)
      expect(original.message?.delivery.state).toBe('delivered')
    }, { timeout: 5000 })
    await host.rpc.call('goal.delegation.bind', { goalId, intent: work }, supervisor)
  }
  await bind({ ...intent, planNodeId: nodeId })
  const recheck = (kind: 'execution-ended' | 'takeover') => ({ goalId, revision: {
    operationId: kind, expectedRevision: 1, alignmentRevision: 1, explanation: { reason: 'Check original execution', evidence: ['checks/run.log'] },
    recheck: { nodeId, kind, delegationOperationId: intent.operationId, workerRunId: intent.workerRunId }
  } })
  return { host, goalId, intent, report, supervisor, recheck, bind }
}

it.each(['reserved', 'start-ack', 'signing', 'writer', 'timeout'] as const)('retains the exact retired Ticket during explicit reopen (%s)', async stage => {
  const { host, goalId, intent, supervisor, recheck } = await delegatedTicket('retired-' + stage)
  const client = host.client(), store = host.original.store
  const { kernel, registry } = client as unknown as { kernel: typeof host.original.inner.kernel
    registry: import('../../../packages/core/src/agent-session-registry.js').AgentMuxAgentSessionRegistry }
  kernel.status = async (runId: string) => runId === intent.workerRunId
    ? { ...host.original.run(runId), state: { type: 'exited', code: 0, signal: null } } : host.original.run(runId)
  const previous = (await store.readMetadata('worker'))!
  await store.compareAndSwapMetadata(previous, { ...previous, launchOptions: { mode: 'standard' }, creation: {
    createOperationId: 'create-worker', createdRun: previous.run, initialPrompt: 'not-requested' } })
  await registry.load('local')
  const stop = await registry.reserveExisting('stop', 'worker', previous.run, 'stop-worker', {
    daemonInstance: 'private-instance', operationKey: 'stop-worker', runId: previous.run.runId })
  await registry.commitLifecycle(stop, null)
  const retired = registry.retiredAgentSession('worker', previous.run)!
  expect(await client.inspectAgentCreation('worker')).toMatchObject({ kind: 'retired-agent', run: previous.run })
  expect(await host.reader.inspectAgentCreation('worker')).toMatchObject({ kind: 'retired-agent', originalLaunchOptions: { mode: 'standard' } })
  const reserve = () => registry.reserveReopen('worker', retired.observedAt, 'reserved-worker', 'continue-worker')
  let held: Awaited<ReturnType<typeof reserve>> | undefined
  if (stage === 'writer') {
    // Acquire silently after signing and writer acquisition, before accepting the mutation.
    const writer = DemandStore.prototype as unknown as { readConfirmedSnapshot(): Promise<unknown> }
    const read = writer.readConfirmedSnapshot, prepare = client.prepareGoalTicketSigner.bind(client)
    vi.spyOn(client, 'prepareGoalTicketSigner').mockImplementationOnce(async owner => {
      const signer = await prepare(owner)
      vi.spyOn(writer, 'readConfirmedSnapshot').mockImplementationOnce(async function (this: typeof writer) {
        const snapshot = await read.call(this)
        held = await reserve()
        return snapshot
      })
      return signer
    })
  } else if (stage === 'timeout') {
    vi.spyOn(client, 'confirmGoalWorkerBinding').mockImplementationOnce(() => new Promise(() => {}))
  } else if (stage === 'signing') {
    const prepare = client.prepareGoalTicketSigner.bind(client)
    vi.spyOn(client, 'prepareGoalTicketSigner').mockImplementationOnce(async owner => {
      held = await reserve()
      return prepare(owner)
    })
  } else if (stage === 'reserved') held = await reserve()
  else {
    await expect(resume(host, 'worker', true, retired.observedAt)).rejects.toMatchObject({ code: 'AGENT_REOPEN_UNCONFIRMED' })
    expect((await client.runtimeSubject({ kind: 'terminal-run', runId: 'resumed-' + intent.workerRunId })).run.state).toBe('running')
  }
  await expect(host.rpc.call('goal.plan.revise', recheck('execution-ended'), supervisor)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  if (stage !== 'timeout') expect(await store.readLifecycleReservation('worker')).toMatchObject({ kind: 'reopen' })
  expect((await host.rpc.call('goal.plan', { goalId }, supervisor)).planState).toMatchObject({
    revision: 1, nodes: [{ state: 'working', attempt: { delegationOperationId: intent.operationId } }] })
  if (held || stage === 'timeout') {
    if (held) await registry.releaseLifecycle(held)
    const saved = await host.rpc.call('goal.plan.revise', recheck('execution-ended'), supervisor)
    expect(saved.planState).toMatchObject({ revision: 2, nodes: [{ state: 'ready', attempt: null }] })
    const late = await reserve()
    expect((await host.rpc.call('goal.plan.revise', recheck('execution-ended'), supervisor)).plan).toEqual(saved.plan)
    await registry.releaseLifecycle(late)
  } else {
    expect((await host.rpc.call('goal.plan.revise', recheck('takeover'))).plan!.revision).toBe(2)
    expect(await store.readLifecycleReservation('worker')).toMatchObject({ kind: 'reopen' })
  }
  expect(host.native.stop).not.toHaveBeenCalled()
})

async function workerActivity(host: Owner) {
  const previous = (await host.original.store.readMetadata('worker'))!, observedAt = Date.now()
  await host.original.store.compareAndSwapMetadata(previous, { ...previous, updatedAt: observedAt, semanticStatus: {
    state: 'working', source: 'native-hook', observedAt, stateEnteredAt: observedAt, currentActivityRevision: 7 } })
}

it('does not attribute the same resumed activity to two open executions and releases ambiguity after the original report', async () => {
  const { host, goalId, intent, report, supervisor, bind } = await delegatedTicket('resume-shared')
  const resumed = await resume(host, 'worker')
  await bind({ ...intent, operationId: 'second', sourceMessageId: 'second-source', threadId: 'second-thread',
    text: 'Check the second artifact', workerRunId: resumed.run.runId })
  await workerActivity(host)
  const observe = async () => (await host.rpc.call('goal.delegations', { goalId }, supervisor)).responsibility!.executions
  const rows = await observe()
  expect(rows).toMatchObject([
    { execution: { runId: intent.workerRunId }, resumedRunId: resumed.run.runId, binding: 'ambiguous', phase: 'unknown' },
    { execution: { runId: resumed.run.runId }, binding: 'ambiguous', phase: 'unknown' }
  ])
  expect(rows[1]).not.toHaveProperty('resumedRunId')
  await host.call('worker', ['goal', 'report', '--input', '-'], { goalId, operationId: intent.operationId, report })
  expect(await observe()).toMatchObject([
    { execution: { runId: intent.workerRunId }, phase: 'report-review' },
    { execution: { runId: resumed.run.runId }, phase: 'executing', binding: 'confirmed' }
  ])
  expect(host.native.input).toHaveBeenCalledTimes(2)
})

it('keeps the original Ticket while a semantically resumed worker reports and the Supervisor tries to reopen it', async () => {
  const { host, goalId, intent, report, supervisor, recheck } = await delegatedTicket('resume-race')
  const resumed = await resume(host, 'worker')
  await workerActivity(host)
  const observed = await host.call('same-session', ['goal', 'delegations', '--goal', goalId])
  expect(observed.observations[0].workerRun).toEqual({ runId: intent.workerRunId, state: 'exited' })
  expect(observed.responsibility.executions[0]).toMatchObject({ execution: { runId: intent.workerRunId }, phase: 'executing',
    resumedRunId: resumed.run.runId, observation: { process: 'running', semantic: 'active' }, nextOwner: { kind: 'worker' } })
  const reply = host.client().replyToMessage.bind(host.client())
  const competing = vi.spyOn(host.client(), 'replyToMessage').mockImplementationOnce(async (...args) => {
    await expect(host.rpc.call('goal.plan.revise', recheck('execution-ended'), supervisor)).rejects.toThrow(/resumed/)
    const receipt = await reply(...args)
    await expect(host.rpc.call('goal.plan.revise', recheck('takeover'))).rejects.toThrow(/already replied/)
    return receipt
  })
  const sent = await host.call('worker', ['goal', 'report', '--input', '-'], { goalId, operationId: intent.operationId, report })
  expect(competing).toHaveBeenCalledOnce()
  expect(sent.delegations).toHaveLength(1)
  expect(sent.planState.nodes[0]).toMatchObject({ attempts: 1, attempt: { delegationOperationId: intent.operationId, reported: true } })
  const reported = await host.rpc.call('goal.delegations', { goalId }, supervisor)
  expect(reported.responsibility!.executions[0]).toMatchObject({ phase: 'report-review', nextOwner: { kind: 'manager' } })
  await expect(host.rpc.call('goal.plan.revise', recheck('takeover'))).rejects.toThrow(/delivery changed/)
  const collected = await host.rpc.call('goal.collect', { goalId, operationId: intent.operationId,
    collection: { operationId: 'collect', replyMessageId: report.replyMessageId } }, supervisor)
  expect(collected.plan!.revision).toBe(1)
  expect(collected.delegations[0]).toMatchObject({ workerRunId: intent.workerRunId, report, collection: { replyMessageId: report.replyMessageId } })
  expect(host.native.input).toHaveBeenCalledOnce()
  expect(host.native.stop).not.toHaveBeenCalled()
})

it('retains an unproven successor for inspection and permits only explicit human takeover', async () => {
  const { host, goalId, intent, supervisor, recheck } = await delegatedTicket('resume-unknown')
  await resume(host, 'worker')
  const previous = (await host.original.store.readMetadata('worker'))!
  const { continuity: _receipt, continuityOperations: _operations, ...unproven } = previous
  await host.original.store.compareAndSwapMetadata(previous, unproven)
  const read = await host.rpc.call('goal.delegations', { goalId }, supervisor)
  expect(read.responsibility!.executions[0]).toMatchObject({ phase: 'unknown', alert: 'unknown', execution: { runId: intent.workerRunId } })
  await expect(host.rpc.call('goal.plan.revise', recheck('execution-ended'), supervisor)).rejects.toThrow(/unconfirmed/)
  await expect(host.rpc.call('goal.plan.revise', recheck('takeover'), supervisor)).rejects.toThrow(/person/)
  const transferred = await host.rpc.call('goal.plan.revise', recheck('takeover'))
  expect(transferred.plan!.history.at(-1)!.recheck).toEqual({ target: recheck('takeover').revision.recheck,
    affected: [{ nodeId: transferred.plan!.nodes[0]!.id, delegationOperationId: intent.operationId }] })
  expect(transferred.planState!.nodes[0]).toMatchObject({ attempts: 1, attempt: null })
  expect(transferred.delegations[0]!.workerRunId).toBe(intent.workerRunId)
  expect(host.native.stop).not.toHaveBeenCalled()
})

it('does not reopen when another semantic resume wins during the successor Run check', async () => {
  const { host, goalId, intent, supervisor, recheck } = await delegatedTicket('resume-during-check')
  const previous = await resume(host, 'worker')
  const { kernel } = host.client() as unknown as typeof host.original.inner
  kernel.status = async (runId: string) => runId === intent.workerRunId || runId === previous.run.runId
    ? { ...host.original.run(runId), state: { type: 'exited', code: 0, signal: null } } : host.original.run(runId)
  const read = host.client().runtimeSubject.bind(host.client())
  let successor: AgentMuxAgentSession | undefined
  const during = vi.spyOn(host.client(), 'runtimeSubject').mockImplementation(async (target, knownRun) => {
    const receipt = await read(target, knownRun)
    if (target.kind === 'terminal-run' && target.runId === previous.run.runId) {
      during.mockRestore()
      successor = await resume(host, 'worker')
      await workerActivity(host)
    }
    return receipt
  })
  await expect(host.rpc.call('goal.plan.revise', recheck('execution-ended'), supervisor)).rejects.toThrow(/unconfirmed/)
  const retained = await host.rpc.call('goal.delegations', { goalId }, supervisor)
  expect(successor).toBeDefined()
  expect(retained.responsibility!.executions[0]).toMatchObject({ execution: { runId: intent.workerRunId },
    resumedRunId: successor!.run.runId, phase: 'executing' })
  expect(retained.plan!.revision).toBe(1)
  expect(host.native.input).toHaveBeenCalledOnce()
})

it.each(['committed', 'start-ack', 'committing'] as const)('keeps the original Ticket if the worker resumes during Ticket signer preparation (%s)', async stage => {
  const { host, goalId, intent, supervisor, recheck } = await delegatedTicket('resume-during-signing')
  const client = host.client(), { kernel } = client as unknown as typeof host.original.inner
  kernel.status = async (runId: string) => runId === intent.workerRunId
    ? { ...host.original.run(runId), state: { type: 'exited', code: 0, signal: null } } : host.original.run(runId)
  const prepare = client.prepareGoalTicketSigner.bind(client)
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  let pending: Promise<AgentMuxAgentSession> | undefined
  const signer = vi.spyOn(client, 'prepareGoalTicketSigner').mockImplementationOnce(async owner => {
    if (stage === 'committing') {
      let enter!: () => void
      const entered = new Promise<void>(resolve => { enter = resolve })
      const store = host.original.store, commit = store.commitLifecycle.bind(store)
      vi.spyOn(store, 'commitLifecycle').mockImplementationOnce(async (...args) => {
        enter()
        await held
        return commit(...args)
      })
      pending = resume(host, 'worker')
      await Promise.race([entered, pending])
      expect(await store.readLifecycleReservation('worker')).toMatchObject({ kind: 'resume', expectedRun: { runId: intent.workerRunId } })
    } else if (stage === 'start-ack') {
      await expect(resume(host, 'worker', true)).rejects.toMatchObject({ code: 'AGENT_RESUME_UNCONFIRMED' })
      expect((await client.statusAgent('worker')).runReplacement).toBe('pending')
    } else {
      const resumed = await resume(host, 'worker')
      expect((await host.original.store.readMetadata('worker'))?.run).toEqual(resumed.run)
    }
    return prepare(owner)
  })
  try {
    await expect(host.rpc.call('goal.plan.revise', recheck('execution-ended'), supervisor)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  } finally { release(); await pending }
  expect(signer).toHaveBeenCalledOnce()
  expect((await client.runtimeSubject({ kind: 'terminal-run', runId: 'resumed-' + intent.workerRunId })).run.state).toBe('running')
  const saved = await host.rpc.call('goal.plan', { goalId }, supervisor)
  expect(saved.planState).toMatchObject({ revision: 1, nodes: [{ state: 'working', attempt: { delegationOperationId: intent.operationId } }] })
  expect(host.native.stop).not.toHaveBeenCalled()
})

it.each(['start-ack', 'commit'] as const)('keeps the original Ticket when direct resume loses its %s', async failure => {
  const { host, goalId, intent, supervisor, recheck } = await delegatedTicket('resume-' + failure)
  const store = host.original.store
  if (failure === 'start-ack') {
    await expect(resume(host, 'worker', true)).rejects.toMatchObject({ code: 'AGENT_RESUME_UNCONFIRMED' })
  } else {
    const commit = vi.spyOn(store, 'commitLifecycle').mockRejectedValueOnce(new Error('The original commit was not applied'))
    const started = await resume(host, 'worker')
    expect(started.continuity).toMatchObject({ reason: 'operation-unconfirmed', newRun: started.run })
    commit.mockRestore()
  }
  const original = { runId: intent.workerRunId }
  expect(await store.readLifecycleReservation('worker')).toMatchObject({ kind: 'resume', expectedRun: original,
    preparedSession: { continuity: { previousRun: original, kind: 'starting' } } })
  expect((await store.readMetadata('worker'))?.run).toEqual(original)
  const client = host.client()
  expect((await client.runtimeSubject({ kind: 'terminal-run', runId: 'resumed-' + original.runId })).run.state).toBe('running')
  if (failure === 'start-ack') {
    const inspected = await host.call(null, ['agent', 'inspect', '--session', 'worker'])
    expect.soft(inspected.status).toMatchObject({ run: { ...original, state: 'exited' }, runReplacement: 'pending' })
  }
  const observed = await host.call('same-session', ['goal', 'delegations', '--goal', goalId])
  expect.soft(observed.responsibility.executions[0]).toMatchObject({ execution: original, phase: 'unknown' })
  const revised = await host.cli('same-session', ['goal', 'plan', 'revise', '--input', '-'], recheck('execution-ended'))
  expect.soft(revised.code).toBe(1)
  expect.soft(revised.stderr).toContain('CONTROL_UNAVAILABLE')
  const saved = await host.rpc.call('goal.plan', { goalId }, supervisor)
  expect(saved.planState).toMatchObject({ revision: 1, nodes: [{ state: 'working', attempt: { delegationOperationId: intent.operationId } }] })
  expect((await store.readLifecycleReservation('worker'))?.kind).toBe('resume')
  expect(host.native.input).toHaveBeenCalledOnce()
  expect(host.native.stop).not.toHaveBeenCalled()
})

it('allows a confirmed exit after startup policy paused without a resume attempt', async () => {
  const { host, goalId, intent, supervisor, recheck } = await delegatedTicket('policy-paused')
  const client = host.client(), { kernel } = client as unknown as typeof host.original.inner
  kernel.status = async (runId: string) => runId === intent.workerRunId
    ? { ...host.original.run(runId), state: { type: 'exited', code: 0, signal: null } } : host.original.run(runId)
  const expectedRun = { runId: intent.workerRunId }
  const paused = await client.ensureAgentContinuity({ agentSessionId: 'worker', expectedRun, operationId: 'worker-startup',
    trigger: 'startup', policy: { resumeAfterExit: false } })
  expect(paused).toMatchObject({ kind: 'pending', reason: 'resume-disabled', evidence: { kind: 'run-ended' },
    continuity: { previousRun: expectedRun, supervision: { phase: 'paused', attemptCount: 0 } } })
  expect(await host.original.store.readLifecycleReservation('worker')).toBeNull()
  const read = host.original.store.readRunBinding.bind(host.original.store)
  const unavailable = vi.spyOn(host.original.store, 'readRunBinding').mockImplementation(async id => {
    if (id === 'worker') throw new Error('The reservation is unreadable')
    return read(id)
  })
  await expect(host.rpc.call('goal.plan.revise', recheck('execution-ended'), supervisor)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect(unavailable).toHaveBeenCalledWith('worker')
  unavailable.mockRestore()
  const observed = await host.rpc.call('goal.delegations', { goalId }, supervisor)
  expect(observed.responsibility!.executions[0]).toMatchObject({ phase: 'ended', alert: 'ended' })
  const revised = await host.call('same-session', ['goal', 'plan', 'revise', '--input', '-'], recheck('execution-ended'))
  expect(revised.planState).toMatchObject({ revision: 2, nodes: [{ state: 'ready', attempt: null }] })
  expect(revised.delegations).toHaveLength(1)
  expect((await host.rpc.call('goal.plan.revise', recheck('execution-ended'), supervisor)).plan).toEqual(revised.plan)
  expect(host.native.input).toHaveBeenCalledOnce()
  expect(host.native.stop).not.toHaveBeenCalled()
})

it.each([false, true])('reopens a genuinely ended original Run once and retains the exact historical receipt (resumed=%s)', async continued => {
  const { host, goalId, intent, supervisor, recheck } = await delegatedTicket('ended-run')
  const currentRunId = continued ? (await resume(host, 'worker')).run.runId : intent.workerRunId
  const { kernel } = host.client() as unknown as typeof host.original.inner
  kernel.status = async (runId: string) => runId === intent.workerRunId || runId === currentRunId
    ? { ...host.original.run(runId), state: { type: 'exited', code: 0, signal: null } } : host.original.run(runId)
  const observed = await host.rpc.call('goal.delegations', { goalId }, supervisor)
  expect(observed.responsibility!.executions[0]).toMatchObject({ phase: 'ended', alert: 'ended' })
  expect(observed.responsibility!.executions[0]!.resumedRunId).toBe(continued ? currentRunId : undefined)
  const request = recheck('execution-ended')
  const revised = await host.rpc.call('goal.plan.revise', request, supervisor)
  expect(revised.plan!.history.at(-1)!.recheck).toMatchObject({ target: request.revision.recheck, ended: 'exited' })
  expect(revised.planState!.nodes[0]).toMatchObject({ attempts: 1, attempt: null })
  expect(revised.delegations[0]!.workerRunId).toBe(intent.workerRunId)
  expect((await host.rpc.call('goal.plan.revise', request, supervisor)).plan!.history).toEqual(revised.plan!.history)
})

async function idleNotifications(h: Owner) {
  const client = h.client(), original = (await h.original.store.readMetadata('same-session'))!
  const { semanticStatus: _status, ...idle } = original
  await h.original.store.compareAndSwapMetadata(original, idle); await (client as any).registry.load('local')
  const native = vi.fn(async (_wire: string, plan: any) => {
    const key = nativeInputCorrelationKey(plan.clientCorrelation)
    if (key?.kind !== 'prompt') throw Error('The private native notice requires its original prompt key')
    expect(key.expectedRun.runId).toBe(original.run.runId)
    return { outcome: 'admitted' as const, queuedSubmissionId: 'private-notice-' + key.submissionId }
  })
  const provider = client.providers.get('claude')
  client.providers.replace({ ...provider, catalog: { ...provider.catalog, capabilities: { ...provider.catalog.capabilities, nativeConversationInput: { ...provider.catalog.capabilities.nativeConversationInput, managedRuns: true, idleQueue: true } } },
    readPromptExecutionEvidence: async () => ({ state: 'idle', sourceId: 'private-native-source', id: 'idle-' + original.run.runId }),
    async prepareNativeInput(_context, target) { return {
      plan: { kind: 'native-rpc', protocolId: 'private-notice-protocol', sourceId: JSON.stringify([target.providerId, target.nativeSessionId]), threadId: target.nativeSessionId, actorId: 'private-writer', operation: target.idleOnly ? 'queue-idle' : 'start-or-steer' },
      assertCurrent: async () => {}, send: native, dispose: async () => {}
    } }
  })
  return native
}

async function settleNotifications(h: Owner) {
  const notices = Reflect.get(h.client(), 'messageNotifications')
  await Reflect.get(notices, 'observation')?.ready
  const drains = Reflect.get(notices, 'drains') as Map<string, { pending: Promise<void> }>
  while (drains.size) await Promise.all([...drains.values()].map(item => item.pending))
}

it('the public CLI carries a resumed worker report and Dispatch fact through the original signed thread and collection after both owners restart', async () => {
  const a = await semanticOwner('semantic-owner', ['same-session']), b = await semanticOwner('semantic-worker', ['same-session'])
  await pin(a, b); await pin(b, a)
  const g = await goal(a)
  a.routes([{ hostId: 'worker-host', client: b.reader }]); b.routes([])
  await a.call('same-session', ['goal', 'delegate', '--input', '-'], { goalId: g.goalId, intent: g.intent })
  await a.call('same-session', ['goal', 'delegate', '--input', '-'], { goalId: g.goalId,
    intent: { ...g.intent, operationId: 'unrelated-delegation', sourceMessageId: 'unrelated-source', threadId: 'unrelated-thread' } })
  const original = (await b.call('same-session', ['message', 'read', '--host', 'local', '--message-id', 'source'])).message
  await resume(b); const worker = await resume(b), owner = await resume(a)
  const nativeNotices = await idleNotifications(a)
  const submitted = await b.call('same-session', ['goal', 'report', '--input', '-'], { goalId: g.goalId, operationId: 'delegation', sourceMessageId: 'source', report: g.report })
  expect(submitted.submission.envelope).toMatchObject({ senderRunId: worker.run.runId, recipientRunId: 'run-same-session', replyTo: 'source', threadId: 'thread' })
  expect(submitted.submission.provenance.source).toMatchObject({ runtimeId: b.identity.runtimeId, agentSessionId: 'same-session', runId: worker.run.runId })
  await b.call('same-session', ['message', 'dispatch', 'report', '--source-message', 'source', '--reply-message', 'reply', '--kind', 'worker_done'])
  await a.call('same-session', ['message', 'dispatch', 'sync', '--source-message', 'source', '--host', 'worker-host'])
  await settleNotifications(a)
  expect(nativeNotices).toHaveBeenCalledTimes(1)
  const observations = vi.spyOn(GoalDelegationOwner.prototype, 'observeDelegation')
  const collected = await a.call('same-session', ['goal', 'collect', '--input', '-'], { goalId: g.goalId, operationId: 'delegation', collection: { operationId: 'collect', replyMessageId: 'reply' } })
  expect(collected.delegations.find((entry: { operationId: string }) => entry.operationId === 'delegation')).toMatchObject({ report: g.report, collection: { replyMessageId: 'reply' } })
  expect(collected.notificationSettlement).toMatchObject({ messageId: 'reply', operationId: 'collect', state: 'confirmed' })
  expect(collected).not.toHaveProperty('observations')
  // Background supervision may read other dispatches when the saved Goal changes.
  expect(observations.mock.calls.filter(([, , , authority]) => authority?.actor.kind === 'agent')).toEqual([])
  await settleNotifications(a)
  expect(nativeNotices).toHaveBeenCalledTimes(1)
  const observed = await a.call('same-session', ['goal', 'delegations', '--goal', g.goalId])
  expect(observed.observations.find((entry: { operationId: string }) => entry.operationId === 'delegation').communication.dispatch.events[0]).toMatchObject({ kind: 'worker_done', authority: { provenance: { source: { runId: worker.run.runId } } } })
  expect(observed.observations).toContainEqual(expect.objectContaining({ operationId: 'unrelated-delegation' }))
  await settleNotifications(a); expect(nativeNotices).toHaveBeenCalledTimes(1)
  const queue = Reflect.get(a.client(), 'messageQueue')
  expect(await queue.pendingNotificationPosition('same-session', sessionSemanticResumeSourceRuns(owner))).toBe(0)
  expect((await queue.readByMessageId('reply')).notification.state).toBe('submitted')
  const authorityA = a.identity.runtimeId, authorityB = b.identity.runtimeId
  await a.stop(); await b.stop(); await b.start(); await a.start(); a.routes([{ hostId: 'worker-host', client: b.reader }]); b.routes([])
  expect(a.identity.runtimeId).toBe(authorityA); expect(b.identity.runtimeId).toBe(authorityB)
  const restored = await a.call('same-session', ['goal', 'delegations', '--goal', g.goalId])
  expect(restored.delegations.find((entry: { operationId: string }) => entry.operationId === 'delegation')).toMatchObject({ report: g.report, collection: { replyMessageId: 'reply' } })
  const restoredSource = restored.observations.find((entry: { operationId: string }) => entry.operationId === 'delegation').communication
  expect(restoredSource.source.provenance).toEqual(original.provenance)
  expect(restoredSource.replies[0].envelope.senderRunId).toBe(worker.run.runId)
  expect(a.native.stop).not.toHaveBeenCalled(); expect(b.native.stop).not.toHaveBeenCalled()
})

it('the signing Core refuses old-thread replies and Dispatch facts from new context, missing, ambiguous and retired-only recovery while preserving healthy new messages', async () => {
  const a = await semanticOwner('negative-owner', ['same-session']), b = await semanticOwner('negative-worker', ['same-session'])
  await pin(a, b); await pin(b, a); a.routes([{ hostId: 'worker-host', client: b.reader }]); b.routes([])
  await a.call('same-session', ['agent', 'send', '--input', '-'], { target: { kind: 'agent-session', agentSessionId: 'same-session', hostId: 'worker-host' }, operationId: 'source-op', messageId: 'source', threadId: 'thread', text: 'Original task' })
  const resumed = await resume(b)
  await b.call('same-session', ['agent', 'send', '--input', '-'], { target: { kind: 'reply', sourceMessageId: 'source' }, operationId: 'allowed-op', messageId: 'allowed', text: 'Original evidence' })
  const retained = (await b.original.store.readMetadata('same-session'))!
  const variants = ['missing-binding', 'missing', 'ambiguous', 'retired-only', 'native-changed']
  for (const variant of variants) {
    const changed = structuredClone(retained)
    if (variant === 'missing-binding') delete changed.nativeBinding
    if (variant === 'missing' || variant === 'retired-only') { delete changed.continuity; delete changed.continuityOperations }
    if (variant === 'retired-only') changed.retiredRuns = [{ runId: 'run-same-session' }]
    if (variant === 'ambiguous') changed.continuityOperations = { ...changed.continuityOperations, conflict: { ...changed.continuity!, operationId: 'conflict', previousRun: { runId: 'unrelated-run' } } }
    if (variant === 'native-changed') {
      if (changed.nativeHandle?.kind !== 'provider') throw Error('The private provider identity is required')
      changed.nativeHandle = { ...changed.nativeHandle, sessionId: 'another-native' }
      delete changed.nativeConfirmation; delete changed.nativeConfirmationHistory
    }
    const before = await b.original.store.readMetadata('same-session')
    await b.original.store.compareAndSwapMetadata(before, changed); await (b.client() as any).registry.load('local')
    const refused = await b.cli('same-session', ['agent', 'send', '--input', '-'], { target: { kind: 'reply', sourceMessageId: 'source' }, operationId: 'op-' + variant, messageId: variant, text: 'Must not impersonate old context' })
    expect(refused.code, variant + refused.stderr).toBe(1); expect(refused.stderr).toContain('MESSAGE_PARTICIPANT_MISMATCH')
    const fact = await b.cli('same-session', ['message', 'dispatch', 'report', '--source-message', 'source', '--reply-message', 'allowed', '--kind', 'question'])
    expect(fact.code, variant + fact.stderr).toBe(1); expect(fact.stderr).toContain('AGENT_CAPABILITY_STALE_RUN')
    const fresh = await b.client().prepareFederatedMessage({ caller: { agentSessionId: 'same-session', capability: currentCapabilities.get(b)!.get('same-session')! }, target: { runtimeId: a.identity.runtimeId, agentSessionId: 'same-session', runId: 'run-same-session' }, targetKeyFingerprint: (await a.client().agentMessageAuthority()).fingerprint, operationId: 'fresh-op-' + variant, messageId: 'fresh-' + variant, text: 'Independent new message' })
    expect(fresh.packet.envelope.senderRunId).toBe(resumed.run.runId)
    expect((await b.call('same-session', ['message', 'read', '--host', 'local', '--message-id', variant])).message).toBeNull()
  }
  expect(b.native.stop).not.toHaveBeenCalled()
})

it('the same-Core CLI saves an original-source reply and resumes its thread without resaving the original effect', async () => {
  const a = await semanticOwner('local-source-reply', ['same-session', 'worker', 'unrelated'])
  await a.call('same-session', ['agent', 'send', '--to-session', 'worker', '--text', 'Original task', '--thread', 'original-thread',
    '--operation-id', 'source-operation', '--message-id', 'source'])
  await a.call('same-session', ['message', 'dispatch', 'open', '--source-message', 'source'])
  const word = ['agent', 'send', '--reply-source', 'source', '--text', 'Original response', '--operation-id', 'response-operation', '--message-id', 'response']
  const forbidden = await a.cli('unrelated', word)
  expect(forbidden.code).toBe(1); expect(forbidden.stderr).toContain('MESSAGE_PARTICIPANT_MISMATCH')
  const first = await a.call('worker', word)
  expect(first).toMatchObject({ deliveryMode: 'reference', envelope: {
    senderSessionId: 'worker', senderRunId: 'run-worker', recipientSessionId: 'same-session', recipientRunId: 'run-same-session',
    threadId: 'original-thread', correlationId: 'source', replyTo: 'source', body: 'Original response' } })
  expect(first).not.toHaveProperty('provenance')
  await a.call('worker', ['message', 'dispatch', 'report', '--source-message', 'source', '--reply-message', 'response', '--kind', 'worker_done'])

  const worker = await resume(a, 'worker'), owner = await resume(a)
  const replay = await a.call('worker', word)
  expect(replay).toMatchObject({ sequence: first.sequence, receiptId: first.receiptId, envelope: first.envelope })
  const alternateOperation = await a.call('worker', word.map(value => value === 'response-operation' ? 'reconcile-response' : value))
  expect(alternateOperation).toMatchObject({ sequence: first.sequence, receiptId: first.receiptId, envelope: first.envelope })
  const later = await a.call('worker', ['agent', 'send', '--reply-source', 'source', '--text', 'Follow-up evidence', '--operation-id', 'later-operation', '--message-id', 'later'])
  expect(later.envelope).toMatchObject({ senderRunId: worker.run.runId, recipientRunId: owner.run.runId, threadId: 'original-thread' })
  const view = await a.call('same-session', ['message', 'dispatch', 'read', '--source-message', 'source'])
  expect(view.replies.map((reply: { envelope: { messageId: string } }) => reply.envelope.messageId)).toEqual(['response', 'later'])
  expect(view.dispatch).toMatchObject({ originAwaits: false, events: [{ kind: 'worker_done', replyMessageId: 'response' }] })

  const current = (await a.original.store.readMetadata('worker'))!
  const { continuity: _continuity, continuityOperations: _operations, ...unproven } = current
  await a.original.store.compareAndSwapMetadata(current, unproven)
  const stale = await a.cli('worker', ['agent', 'send', '--reply-source', 'source', '--text', 'Unproven context', '--operation-id', 'stale-operation', '--message-id', 'stale'])
  expect(stale.code).toBe(1); expect(stale.stderr).toContain('MESSAGE_PARTICIPANT_MISMATCH')
  expect((await a.call('worker', ['message', 'read', '--message-id', 'stale'])).message).toBeNull()
})

it('the local Goal owner validates both original Core recovery chains before a resumed unsigned report and collection', async () => {
  const a = await semanticOwner('local-semantic', ['same-session', 'worker'])
  const g = await goal(a, 'worker', 'local')
  await a.call('same-session', ['goal', 'delegate', '--input', '-'], { goalId: g.goalId, intent: g.intent })
  const worker = await resume(a, 'worker'), owner = await resume(a)
  const sendReply = vi.spyOn(a.client(), 'replyToMessage')
  const reported = await a.call('worker', ['goal', 'report', '--input', '-'], { goalId: g.goalId, operationId: 'delegation', sourceMessageId: 'source', report: g.report })
  expect(sendReply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ replySourceMessageId: 'source', messageId: g.report.replyMessageId }), expect.anything())
  expect(reported.delegations[0].report).toMatchObject(g.report)
  expect(reported).not.toHaveProperty('observations')
  const observed = await a.call('same-session', ['goal', 'delegations', '--goal', g.goalId])
  const reply = observed.observations[0].communication.replies[0]
  expect(reply.provenance).toBeUndefined()
  expect(reply.envelope).toMatchObject({ senderRunId: worker.run.runId, recipientRunId: owner.run.runId, threadId: 'thread', replyTo: 'source' })
  const savedWorker = (await a.original.store.readMetadata('worker'))!
  const { continuity: _continuity, continuityOperations: _operations, ...unproven } = savedWorker
  await a.original.store.compareAndSwapMetadata(savedWorker, unproven); await (a.client() as any).registry.load('local')
  const refused = await a.cli('worker', ['goal', 'report', '--input', '-'], { goalId: g.goalId, operationId: 'delegation', report: g.report })
  expect(refused.code).toBe(1); expect(refused.stderr).toContain('CONTROL_PERMISSION_DENIED')
  const collection = { goalId: g.goalId, operationId: 'delegation', collection: { operationId: 'local-collect', replyMessageId: 'reply' } }
  const forgedCollect = await a.cli('same-session', ['goal', 'collect', '--input', '-'], collection)
  expect(forgedCollect.code).toBe(1); expect(forgedCollect.stderr).toContain('actual worker reply')
  await a.original.store.compareAndSwapMetadata(unproven, savedWorker); await (a.client() as any).registry.load('local')
  const collected = await a.call('same-session', ['goal', 'collect', '--input', '-'], collection)
  expect(collected.delegations[0].collection.replyMessageId).toBe('reply')
  expect(a.native.stop).not.toHaveBeenCalled()
})

it('the same-Core CLI replies directly to a signed local Inbox-only original', async () => {
  const a = await semanticOwner('signed-local-source-reply', ['same-session', 'worker'])
  const sent = await a.call('same-session', ['agent', 'send', '--to-session', 'worker', '--text', 'Original task',
    '--operation-id', 'task-operation', '--message-id', 'task'])
  const client = a.client(), authority = await client.agentMessageAuthority()
  const payload = { envelope: { ...sent.envelope, messageId: 'original', operationId: 'inbox-only-operation',
    senderRuntimeId: authority.runtimeId, recipientRuntimeId: authority.runtimeId },
    execution: 'default' as const, sourceChannel: 'api' as const }
  const signer = Reflect.get(client, 'requireCreationAuthority').call(client)
  const provenance = await signer.attestMessage({ agentSessionId: 'same-session', runId: 'run-same-session' },
    { runtimeId: authority.runtimeId, agentSessionId: 'worker', runId: 'run-worker' }, messagePacketDigest(payload), authority.fingerprint)
  await Reflect.get(client, 'messageQueue').append({ ...payload.envelope, execution: payload.execution, sourceChannel: payload.sourceChannel },
    { deliveryMode: 'reference', inboxOnly: true, provenance })
  const reply = await a.call('worker', ['agent', 'send', '--reply-source', 'original', '--text', 'Original response',
    '--operation-id', 'reply-operation', '--message-id', 'reply'])
  expect(reply).not.toHaveProperty('transport')
  expect(reply.envelope).toMatchObject({ recipientSessionId: 'same-session', recipientRunId: 'run-same-session',
    replyTo: 'original', threadId: sent.envelope.threadId })
  expect((await a.call('same-session', ['message', 'read', '--message-id', 'reply'])).message.envelope).toEqual(reply.envelope)
})

it('retains a signed reply addressed to history without notifying an unrelated new context, and keeps the exact original receipt', async () => {
  const a = await semanticOwner('retained-owner', ['same-session']), b = await semanticOwner('retained-worker', ['same-session'])
  await pin(a, b); await pin(b, a); a.routes([{ hostId: 'worker-host', client: b.reader }])
  await a.call('same-session', ['agent', 'send', '--input', '-'], { target: { kind: 'agent-session', agentSessionId: 'same-session', hostId: 'worker-host' }, operationId: 'source-op', messageId: 'source', text: 'Original task' })
  await resume(a); const changed = structuredClone((await a.original.store.readMetadata('same-session'))!)
  delete changed.continuity; delete changed.continuityOperations
  await a.original.store.compareAndSwapMetadata(await a.original.store.readMetadata('same-session'), changed); await (a.client() as any).registry.load('local')
  const submission = await b.call('same-session', ['agent', 'send', '--input', '-'], { target: { kind: 'reply', sourceMessageId: 'source' }, operationId: 'reply-op', messageId: 'reply', text: 'Original report remains readable' })
  const outbox = (await b.call('same-session', ['message', 'read', '--host', 'local', '--message-id', 'reply'])).message
  const queue = Reflect.get(a.client(), 'messageQueue')
  const events: Array<{ type: string; code?: string }> = []; a.client().onEvent(event => events.push(event))
  const intake = await a.client().intakeFederatedMessage({ envelope: outbox.envelope, execution: 'default', sourceChannel: outbox.sourceChannel, provenance: outbox.provenance })
  await settleNotifications(a)
  expect(await queue.pendingNotificationPosition('same-session', sessionSemanticResumeSourceRuns(changed))).toBe(0)
  expect(await queue.excludedNotificationPosition('same-session', sessionSemanticResumeSourceRuns(changed))).toBeGreaterThan(0)
  expect((await a.call('same-session', ['message', 'read', '--host', 'local', '--message-id', 'reply'])).message.envelope).toEqual(submission.envelope)
  expect(events.filter(event => event.type === 'agent-error' && event.code === 'A2A_NOTIFICATION_UNCONFIRMED')).toHaveLength(1)
  expect(await a.client().intakeFederatedMessage({ envelope: outbox.envelope, execution: 'default', sourceChannel: outbox.sourceChannel, provenance: outbox.provenance })).toEqual(intake)
  expect(events.filter(event => event.type === 'agent-error' && event.code === 'A2A_NOTIFICATION_UNCONFIRMED')).toHaveLength(1)
  expect(a.native.stop).not.toHaveBeenCalled()
})

async function remoteHostedTicket() {
  // The plan lives here, but both participants use the remote journal. Its immediate delivery
  // is the actual input receipt. A local outbox with a signed peer Inbox receipt remains queued.
  const host = await semanticOwner('plan-owner', ['local-agent'])
  const remote = await semanticOwner('executor', ['supervisor', 'worker'])
  const hostId = 'worker-host', supervisor = { credentials: remote.original.credentials }
  const reconnect = () => host.routes([{ hostId, client: remote.reader }])
  reconnect()
  const { goal: created } = await host.rpc.call('goal.create', { title: 'Check the original remote execution', status: 'in_progress',
    assigneeSessionIds: ['supervisor', 'worker'], supervisorSessionId: 'supervisor', risk: 'low', confirmation: 'user',
    operationId: 'create-original' })
  const goalId = created.id
  await host.rpc.call('goal.update', { goalId, patch: { alignment: {
    summary: 'Original scope', criteria: [{ id: 'criterion', text: 'Deliver original evidence' }], openQuestions: []
  } } })
  await host.rpc.call('goal.confirm', { goalId, expectedRevision: 1, operationId: 'confirm' })
  const published = await host.rpc.call('goal.plan.revise', { goalId, revision: {
    operationId: 'publish', expectedRevision: 0, alignmentRevision: 1,
    nodes: [{ id: 'original', title: 'Original task', outcome: 'Deliver original evidence', dependsOn: [],
      criterionIds: ['criterion'], check: 'cat checks/result.log', executor: { hostId, agentSessionId: 'worker' } }]
  } }, supervisor)
  const nodeId = published.plan!.nodes[0]!.id
  const intent = { operationId: 'delegation', sourceMessageId: 'original-source', hostId, ownerAgentSessionId: 'supervisor',
    workerAgentSessionId: 'worker', ownerRunId: 'run-supervisor', workerRunId: 'run-worker', threadId: 'original-thread',
    text: 'Deliver original evidence', alignmentRevision: 1, criterionIds: ['criterion'], planNodeId: nodeId }
  await remote.rpc.call('agent.send', { target: { kind: 'agent-session', agentSessionId: intent.workerAgentSessionId },
    operationId: intent.operationId, messageId: intent.sourceMessageId, threadId: intent.threadId, text: intent.text,
    execution: 'immediate', expectedRun: { runId: intent.workerRunId } }, supervisor)
  await vi.waitFor(async () => {
    const source = await remote.rpc.call('message.read', { hostId: 'local', messageId: intent.sourceMessageId }, supervisor)
    expect(source.message?.delivery.state).toBe('delivered')
  }, { timeout: 5000 })
  await host.rpc.call('goal.delegation.bind', { goalId, intent }, supervisor)
  const { kernel } = remote.client() as unknown as typeof remote.original.inner
  kernel.status = async (runId: string) => runId === intent.workerRunId
    ? { ...remote.original.run(runId), state: { type: 'exited', code: 0, signal: null } } : remote.original.run(runId)
  const observed = await host.rpc.call('goal.delegations', { goalId }, supervisor)
  expect(observed.observations![0]).toMatchObject({ workerRun: { runId: intent.workerRunId, state: 'exited' },
    communication: { source: { delivery: { state: 'delivered' } } } })
  expect(observed.responsibility!.executions[0]).toMatchObject({ phase: 'ended', execution: { hostId, runId: intent.workerRunId } })
  const request = { goalId, revision: {
    operationId: 'reopen', expectedRevision: 1, alignmentRevision: 1, explanation: { reason: 'Check original execution', evidence: ['checks/run.log'] },
    recheck: { nodeId, kind: 'execution-ended' as const, delegationOperationId: intent.operationId, workerRunId: intent.workerRunId }
  } }
  return { host, remote, hostId, intent, goalId, request, reconnect, observed }
}

it.each(['removed', 'replaced', 'disconnected', 'silent reservation'] as const)('retains the remote Hosted worker attempt during signer preparation (%s)', async fault => {
  const { host, remote, hostId, intent, goalId, request, reconnect, observed } = await remoteHostedTicket()
  const reservation = { kind: 'resume' as const, agentSessionId: intent.workerAgentSessionId, expectedRun: { runId: intent.workerRunId },
    reservationId: 'original-reservation', operationId: 'original-resume', ownerId: 'remote-owner', ownerPid: process.pid, expiresAt: Date.now() + 60_000 }
  const client = host.client(), prepare = client.prepareGoalTicketSigner.bind(client)
  const signer = vi.spyOn(client, 'prepareGoalTicketSigner').mockImplementationOnce(async owner => {
    if (fault === 'removed') host.routes([])
    else if (fault === 'replaced') {
      const { connectHostedAgentMux } = await import('@agentmux/core')
      const replacement = await connectHostedAgentMux({ rpc: remote.rpc, expectedRuntimeId: remote.identity.runtimeId })
      cleanup.push(() => replacement.dispose())
      expect(replacement.runtimeOwnerIdentity()).toEqual(remote.reader.runtimeOwnerIdentity())
      host.routes([{ hostId, client: replacement }])
    } else if (fault === 'disconnected') {
      remote.reader.disconnect()
      expect(remote.reader.sessionObservation().state).toBe('unconfirmed')
      await remote.reader.connect()
      expect(remote.reader.sessionObservation().state).toBe('ready')
    } else {
      // A durable reservation precedes its event. No Hosted event has supplied this change.
      await remote.original.store.reserveLifecycle(reservation)
    }
    return prepare(owner)
  })
  // A local person retains authority even when the remote Supervisor becomes unreachable.
  await expect(host.rpc.call('goal.plan.revise', request)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect(signer).toHaveBeenCalledOnce()
  const saved = await host.rpc.call('goal.plan', { goalId })
  expect(saved.planState).toMatchObject({ revision: 1, nodes: [{ state: 'working', attempts: 1, attempt: { delegationOperationId: intent.operationId } }] })
  expect(saved.plan).toEqual(observed.plan)
  expect(saved.delegations).toEqual(observed.delegations)
  if (fault === 'silent reservation') {
    expect(await remote.original.store.readLifecycleReservation(intent.workerAgentSessionId)).toMatchObject(reservation)
    await remote.original.store.releaseLifecycle(reservation)
  }
  reconnect()
  const retried = await host.rpc.call('goal.plan.revise', request)
  expect(retried.planState).toMatchObject({ revision: 2, nodes: [{ state: 'ready', attempts: 1, attempt: null }] })
  expect(retried.plan!.history.at(-1)!.recheck).toMatchObject({ target: request.revision.recheck, ended: 'exited' })
  expect(retried.delegations).toEqual(saved.delegations)
  expect((await host.rpc.call('goal.plan.revise', request)).plan).toEqual(retried.plan)
  expect(host.native.input).not.toHaveBeenCalled()
  expect(remote.native.input).toHaveBeenCalledOnce()
  expect(remote.native.stop).not.toHaveBeenCalled()
})

it('reopens an ended remote Hosted worker by exact reads after an independent owner probe times out', async () => {
  const { host, remote, intent, request } = await remoteHostedTicket()
  const identity = vi.spyOn(remote.rpc, 'call').mockRejectedValueOnce(new Error('Owner discovery timed out'))
  try {
    await expect(remote.reader.connectRuntime()).rejects.toThrow('Owner discovery timed out')
    expect(identity.mock.calls[0]?.[0]).toBe('runtime.owner.identity')
  } finally { identity.mockRestore() }
  expect(remote.reader.runtimeOwnerIdentity()).toMatchObject({ runtimeId: remote.identity.runtimeId,
    ownerInstanceId: remote.identity.ownerInstanceId, availability: 'unverified' })
  const status = await remote.reader.statusAgent(intent.workerAgentSessionId)
  expect(status).toMatchObject({ run: { runId: intent.workerRunId, state: 'exited' }, runReplacement: 'none' })
  const revised = await host.rpc.call('goal.plan.revise', request)
  expect(revised.planState).toMatchObject({ revision: 2, nodes: [{ state: 'ready', attempts: 1, attempt: null }] })
  expect(revised.plan!.history.at(-1)!.recheck).toMatchObject({ target: request.revision.recheck, ended: 'exited' })
  expect(remote.native.input).toHaveBeenCalledOnce()
  expect(remote.native.stop).not.toHaveBeenCalled()
})

it.each(['confirmGoalWorkerBinding', 'readGoalDispatchEvidence'] as const)('cancels a stalled remote Hosted worker check and retries the same operation (%s)', async method => {
  const { host, remote, request, goalId } = await remoteHostedTicket()
  // The original owner may still finish an admitted read. The waiting
  // consumer must release its own exact RPC reader before that reply.
  const rpc = vi.spyOn(remote.rpc, 'call')
  const readers = (remote.rpc as unknown as { readers: Set<unknown> }).readers
  const initial = new Set(readers)
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const client = remote.client()
  const check = method === 'confirmGoalWorkerBinding'
    ? vi.spyOn(client, method).mockImplementationOnce(async () => { await held; return true })
    : vi.spyOn(client, method).mockImplementationOnce(async () => { await held; throw new Error('late read') })
  try {
    await expect(host.rpc.call('goal.plan.revise', request)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
    expect(check).toHaveBeenCalledOnce()
    const invocation = rpc.mock.calls.find(([rpcMethod, params]) => rpcMethod === 'runtime.invoke' &&
      'invocation' in params && (params.invocation as { method: string }).method === method)
    expect(invocation?.[2]?.signal?.aborted).toBe(true)
    expect(readers).toEqual(initial)
    expect((await host.rpc.call('goal.plan', { goalId })).plan!.revision).toBe(1)
  } finally { release() }
  expect((await host.rpc.call('goal.plan.revise', request)).plan!.revision).toBe(2)
  expect(check).toHaveBeenCalledTimes(2)
  expect(remote.native.input).toHaveBeenCalledOnce()
})

it.each(['signing', 'inspection'])('reads a concurrent original receipt after the remote Hosted worker disconnects during %s', async stage => {
  const { host, remote, request } = await remoteHostedTicket()
  const client = host.client(), prepare = client.prepareGoalTicketSigner.bind(client)
  let committed: unknown
  const commit = async () => {
    committed = (await host.rpc.call('goal.plan.revise', request)).plan
    host.routes([])
  }
  if (stage === 'inspection') {
    vi.spyOn(remote.reader, 'inspectAgentCreation').mockImplementationOnce(async () => {
      await commit()
      throw new Error('original route disconnected')
    })
  } else vi.spyOn(client, 'prepareGoalTicketSigner').mockImplementationOnce(async owner => {
    await commit()
    return prepare(owner)
  })
  const saved = await host.rpc.call('goal.plan.revise', request)
  expect(saved.plan!.revision).toBe(2)
  expect(saved.plan).toEqual(committed)
  expect(remote.native.input).toHaveBeenCalledOnce()
})

it('rejects a changed control connection during original Run observation', async () => {
  const { host, remote, request, goalId, intent } = await remoteHostedTicket()
  const subject = remote.reader.runtimeSubject.bind(remote.reader)
  let changed = false
  vi.spyOn(remote.reader, 'runtimeSubject').mockImplementation(async target => {
    const value = await subject(target)
    if (!changed && target.kind === 'terminal-run' && target.runId === intent.workerRunId) {
      changed = true
      remote.reader.disconnect()
      await remote.reader.connect()
    }
    return value
  })
  await expect(host.rpc.call('goal.plan.revise', request)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  expect(changed).toBe(true)
  expect((await host.rpc.call('goal.plan', { goalId })).plan!.revision).toBe(1)
  expect((await host.rpc.call('goal.plan.revise', request)).plan!.revision).toBe(2)
  expect(remote.native.input).toHaveBeenCalledOnce()
})

it('keeps an ended execution actionable when only attention fails', async () => {
  const { host, request, goalId } = await remoteHostedTicket()
  vi.spyOn(GoalDelegationAttentionOwner.prototype, 'observe').mockRejectedValue(new Error('attention unavailable'))
  const before = await host.rpc.call('goal.delegations', { goalId })
  expect(before.observations![0]!.unknown).toContain('attention unavailable')
  expect((await host.rpc.call('goal.plan.revise', request)).plan!.revision).toBe(2)
})

it('retains a worker report arriving during Ticket signing', async () => {
  const { host, goalId, intent, report, supervisor, recheck } = await delegatedTicket('report-signing')
  const client = host.client(), reply = client.replyToMessage.bind(client)
  const { kernel } = client as unknown as typeof host.original.inner
  const competing = vi.spyOn(client, 'replyToMessage').mockImplementationOnce(async (...args) => {
    kernel.status = async (runId: string) => runId === intent.workerRunId
      ? { ...host.original.run(runId), state: { type: 'exited', code: 0, signal: null } } : host.original.run(runId)
    let delivered: Awaited<ReturnType<typeof reply>> | undefined
    const prepare = client.prepareGoalTicketSigner.bind(client)
    vi.spyOn(client, 'prepareGoalTicketSigner').mockImplementationOnce(async owner => {
      delivered = await reply(...args)
      return prepare(owner)
    })
    await expect(host.rpc.call('goal.plan.revise', recheck('execution-ended'), supervisor)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
    expect(delivered).toBeDefined()
    return delivered!
  })
  const saved = await host.call('worker', ['goal', 'report', '--input', '-'], { goalId, operationId: intent.operationId, report })
  expect(competing).toHaveBeenCalledOnce()
  expect(saved.plan!.revision).toBe(1)
  expect(saved.planState.nodes[0].attempt.reported).toBe(true)
})

it('keeps a late successful journal read from authorizing a write before the timer can fire', async () => {
  const { host, remote, request, goalId } = await remoteHostedTicket()
  const now = performance.now.bind(performance), clock = vi.spyOn(performance, 'now')
  const read = remote.reader.readGoalDispatchEvidence.bind(remote.reader)
  vi.spyOn(remote.reader, 'readGoalDispatchEvidence').mockImplementationOnce(async (...args) => {
    const snapshot = await read(...args)
    clock.mockImplementation(() => now() + 501)
    return snapshot
  })
  try {
    await expect(host.rpc.call('goal.plan.revise', request)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  } finally { clock.mockRestore() }
  expect((await host.rpc.call('goal.plan', { goalId })).plan!.revision).toBe(1)
  expect((await host.rpc.call('goal.plan.revise', request)).plan!.revision).toBe(2)
})

it('uses the original journal without participant diagnostics at the writer', async () => {
  const { host, remote, intent, request } = await remoteHostedTicket()
  const client = host.client(), prepare = client.prepareGoalTicketSigner.bind(client)
  const evidence = vi.spyOn(remote.client(), 'readGoalDispatchEvidence')
  vi.spyOn(client, 'prepareGoalTicketSigner').mockImplementationOnce(async owner => {
    vi.spyOn(remote.client(), 'readDispatch').mockRejectedValue(new Error('participant diagnostics unavailable'))
    return prepare(owner)
  })
  expect((await host.rpc.call('goal.plan.revise', request)).plan!.revision).toBe(2)
  expect(evidence).toHaveBeenCalledOnce()
  expect(evidence.mock.calls[0]![0]).toBe(intent.sourceMessageId)
  expect(remote.native.input).toHaveBeenCalledOnce()
})
