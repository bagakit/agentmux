import { readFile, writeFile } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { crossHostOwner, type CrossHostCleanup } from './helpers/goal-cross-host-fixture.js'
import { sessionSemanticResumeSourceRuns, type AgentMuxAgentSession } from '@agentmux/core'
import type { DemandDelegationIntent } from '@agentmux/demand/delegations'
import { nativeInputCorrelationKey } from '../../../packages/core/src/native-input-correlation.js'
import { messagePacketDigest } from '../../../packages/core/src/agent-message-federation.js'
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
async function resume(h: Owner, id = 'same-session') {
  const client = h.client(), inner = client as any
  const old = await h.original.store.readMetadata(id)
  if (!old?.nativeHandle) throw Error('The original private native context is required')
  const currentRun = 'resumed-' + old.run.runId
  const originalStatus = inner.kernel.status
  const run = (runId: string) => ({ ...h.original.run(runId), pid: 1234,
    state: runId === old.run.runId ? { type: 'exited' as const, code: 0, signal: null } : { type: 'running' as const } })
  inner.kernel.status = vi.fn(async (runId: string) => runId === old.run.runId || runId === currentRun ? run(runId) : originalStatus(runId))
  inner.kernel.start = vi.fn(async (launch: { env: Record<string, string> }) => {
    expect(launch.env.AGENTMUX_AGENT_CAPABILITY).toBeTruthy()
    currentCapabilities.get(h)!.set(id, launch.env.AGENTMUX_AGENT_CAPABILITY!)
    return run(currentRun)
  }); inner.kernel.startPrepared = inner.kernel.start
  inner.kernel.creationRuntimeIdentity = () => ({ runtimeId: 'private-runtime-' + h.identity.runtimeId, instanceId: 'private-instance', buildIdentity: 'private-build', protocolVersion: 1 })
  inner.kernel.list = async () => [run(currentRun)]
  inner.hookServer.isRunning = () => true
  inner.hookServer.createBinding = (_sessionId: string, _providerId: string, bindingId: string) => ({ bindingId, endpoint: { url: 'http://127.0.0.1:0', token: 't'.repeat(43) }, bindRun: async () => {}, close: async () => {} })
  inner.ensureManagedHooks = async () => {}; inner.ensureTerminalHandshakeOrDegrade = async (session: AgentMuxAgentSession) => session
  const builtin = client.providers.get('claude'), { discoverNativeSession: _discover, observeSessionStatus: _observe, ...provider } = builtin
  client.providers.replace(provider)
  vi.spyOn(inner, 'probePreparedAgent').mockResolvedValue({ providerId: 'claude', executable: 'claude', installed: true, capabilities: builtin.catalog.capabilities })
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
  const intent = { operationId: 'delegation', sourceMessageId: 'source', hostId: 'local', workerHostId, ownerAgentSessionId: 'same-session', workerAgentSessionId: worker,
    ownerRunId: 'run-same-session', workerRunId: 'run-' + worker, threadId: 'thread', text: 'Deliver original evidence', alignmentRevision: aligned.goal.alignment.revision, criterionIds: ['criterion'] }
  const report = { operationId: 'report', replyMessageId: 'reply', authorAgentSessionId: worker, grounding: { alignmentRevision: intent.alignmentRevision, summary: 'Evidence delivered', checks: [{ criterionId: 'criterion', outcome: 'met', evidence: ['checks/result.log'], note: '' }] } }
  return { goalId, intent, report }
}

async function delegatedTicket(name: string) {
  const host = await semanticOwner(name, ['same-session', 'worker'])
  const { goalId, intent, report } = await goal(host, 'worker', 'local')
  const supervisor = { credentials: host.original.credentials }
  await host.call(null, ['goal', 'confirm', '--goal', goalId, '--revision', '1'])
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
