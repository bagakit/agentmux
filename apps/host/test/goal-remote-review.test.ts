import { afterEach, expect, it, vi } from 'vitest'
import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { GoalDelegationParamsMap } from '@agentmux/core/goal-delegation'
import { crossHostOwner, type CrossHostCleanup } from './helpers/goal-cross-host-fixture.js'

type Host = Awaited<ReturnType<typeof crossHostOwner>>
type Request = GoalDelegationParamsMap['goal.plan.review-request']
const transport = (host: Host) => host.reader as Required<Pick<Host['reader'], 'forwardRpc'>>
const cleanup: CrossHostCleanup = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

function as(host: Host, agentSessionId: string) {
  return { credentials: { agentSessionId, capability: host.original.capability } }
}

async function ready(host: Host) {
  const reviewer = (await host.original.store.readMetadata('reviewer'))!, observedAt = Date.now()
  await host.original.store.compareAndSwapMetadata(reviewer, { ...reviewer, updatedAt: observedAt, semanticStatus: {
    state: 'done', source: 'native-hook', observedAt, stateEnteredAt: observedAt, nativeTurnId: 'reviewer-ready'
  } })
  const core = host.client()
  await (core as unknown as { registry: { load(host: string): Promise<void> } }).registry.load('local')
  vi.spyOn((core as unknown as { screenEvidence: { wait(): Promise<number> } }).screenEvidence, 'wait').mockResolvedValue(0)
}

async function deliver() {
  const host = await crossHostOwner(cleanup, 'owner', ['supervisor', 'worker', 'reviewer'])
  const remote = await crossHostOwner(cleanup, 'review', ['reviewer', 'other'])
  const connect = () => {
    host.routes([{ hostId: 'editor', client: remote.reader }])
    remote.routes([{ hostId: 'tasks', client: host.reader }])
  }
  connect()
  await ready(remote)
  const config = JSON.parse(await readFile(host.configurationPath, 'utf8'))
  await writeFile(host.configurationPath, JSON.stringify({ ...config, goals: { workflow: {
    template: 'execution-review', reviewerHostId: 'editor', reviewerSessionId: 'reviewer', reviewerRuntimeId: remote.identity.runtimeId
  } } }))
  const supervisor = as(host, 'supervisor')
  const { goal } = await host.rpc.call('goal.create', { title: 'Verify delivered artifact', status: 'in_progress',
    assigneeSessionIds: ['supervisor', 'worker'], supervisorSessionId: 'supervisor', risk: 'low', confirmation: 'user',
    operationId: 'create-workflow-goal' })
  const goalId = goal.id
  await host.rpc.call('goal.update', { goalId, patch: { alignment: {
    summary: 'Check the artifact', criteria: [{ id: 'artifact', text: 'The artifact has the required bytes' }], openQuestions: []
  } } })
  const published = await host.rpc.call('goal.plan.revise', { goalId, revision: {
    operationId: 'publish', expectedRevision: 0, alignmentRevision: 1,
    nodes: [{ id: 'delivery', title: 'Delivery', outcome: 'Complete artifact', dependsOn: [],
      check: 'cat artifact.txt', criterionIds: ['artifact'], executor: { hostId: 'local', agentSessionId: 'worker' } }]
  } }, supervisor)
  const nodeId = published.plan!.nodes[0]!.id, delegationOperationId = 'delegate-delivery'
  await host.rpc.call('goal.delegate', { goalId, intent: {
    operationId: delegationOperationId, sourceMessageId: 'workflow-source', threadId: 'workflow-thread', hostId: 'local',
    ownerAgentSessionId: 'supervisor', ownerRunId: 'run-supervisor', workerAgentSessionId: 'worker', workerRunId: 'run-worker',
    text: 'Private dispatch body', alignmentRevision: 1, criterionIds: ['artifact'], planNodeId: nodeId
  } }, supervisor)
  await writeFile(join(host.original.root, 'artifact.txt'), 'original artifact\n')
  await host.rpc.call('goal.report', { goalId, operationId: delegationOperationId, report: {
    operationId: 'report', replyMessageId: 'reply', authorAgentSessionId: 'worker',
    grounding: { alignmentRevision: 1, summary: 'Original artifact', checks: [{ criterionId: 'artifact', outcome: 'met', note: '', evidence: ['artifact.txt:1'] }] }
  } }, as(host, 'worker'))
  const collected = await host.rpc.call('goal.collect', { goalId, operationId: delegationOperationId,
    collection: { operationId: 'collect', replyMessageId: 'reply' } }, supervisor)
  const request = collected.delegations[0]!.collection!.workflowReview!
  expect(request.reviewer).toEqual({ hostId: 'editor', agentSessionId: 'reviewer', runtimeId: remote.identity.runtimeId })
  await vi.waitFor(async () => {
    const read = await host.rpc.call('goal.delegations', { goalId })
    const observation = read.observations?.[0]?.workflowReview
    expect(observation?.state, observation?.reason).toBe('confirmed')
  }, { timeout: 7000, interval: 250 })
  const received = await remote.client().inspectAgentPromptSubmission({ kind: 'prompt', agentSessionId: 'reviewer',
    expectedRun: { runId: 'run-reviewer' }, submissionId: request.operationId })
  const [instructions, record] = received!.admission!.intent!.message!.systemContext!.split('\n\n')
  expect(instructions).toContain('amux goal plan review-request')
  const note = JSON.parse(record!)
  expect(note).not.toHaveProperty('next')
  const input: Request = note.reviewRequest
  expect(input).toEqual({ goalId, nodeId, delegationOperationId, deliveryHash: request.deliveryHash, operationId: request.operationId,
    expectedOwner: { runtimeId: host.identity.runtimeId, namespace: expect.any(String) } })
  return { host, remote, connect, input }
}

it('checks the assigned delivery, signs one verdict at its original Host and reads it back after restart', async () => {
  const { host, remote, input, connect } = await deliver()
  const { goalId, nodeId, deliveryHash, delegationOperationId, operationId } = input
  const reviewer = as(remote, 'reviewer')
  const discovery = await remote.rpc.call('goal.plan.discover', { view: 'claimable' }, reviewer)
  expect(discovery.sources).toContainEqual({ hostId: 'tasks', result: { view: 'claimable', owner: input.expectedOwner, goals: [] } })
  const args = ['goal', 'plan', 'review-request', '--host', 'tasks', '--input', '-']
  const help = await remote.cli('reviewer', ['goal', 'plan', 'review-request', '--help'])
  expect(help.code).toBe(0)
  expect(help.stdout).toContain('reviewRequest.expectedOwner')
  expect((await remote.cli('reviewer', ['goal', '--skill'])).stdout).toContain('goal plan review-request')
  const read = await remote.call('reviewer', args, input)
  expect(read).toMatchObject({ ...input, check: 'cat artifact.txt', report: { authorAgentSessionId: 'worker',
    grounding: { summary: 'Original artifact', checks: [{ evidence: ['artifact.txt:1'] }] } } })
  expect(read.review).toBeUndefined()
  expect(read.plan).toBeUndefined()
  expect(read.delegations).toBeUndefined()
  expect(JSON.stringify(read)).not.toContain('Private dispatch body')
  const checked = await promisify(execFile)('cat', ['artifact.txt'], { cwd: host.original.root })
  expect(checked.stdout).toBe('original artifact\n')
  const review = { verdict: 'pass' as const, check: { command: read.check, result: checked.stdout, evidence: ['artifact.txt:1'] }, note: '' }
  const written = await remote.call('reviewer', args, { ...input, review })
  expect(written.review).toMatchObject({ ...review, nodeId, deliveryHash, delegationOperationId, operationId: operationId + '-verdict',
    reviewer: { kind: 'agent', id: 'reviewer', runtimeId: remote.identity.runtimeId, hostId: 'editor' }, completion: { hash: expect.any(String) } })
  // Malformed, foreign and incorrectly signed receipts cannot confirm a verdict.
  for (const corrupt of [
    { ...written, deliveryHash: '0'.repeat(64) },
    { ...written, reviewer: { ...written.reviewer, runId: 'replacement' } },
    { ...written, plan: { nodes: [] } },
    { ...written, review: { ...written.review, completion: { ...written.review.completion, signature: 'A'.repeat(86) } } }
  ]) {
    const swapped = vi.spyOn(transport(host), 'forwardRpc').mockResolvedValueOnce(corrupt)
    try {
      await expect(remote.rpc.call('goal.plan.review-request', { ...input, hostId: 'tasks' }, reviewer))
        .rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
    } finally { swapped.mockRestore() }
  }
  const active = await host.rpc.call('goal.plan.active', { view: 'manage' })
  expect(active.goals).toMatchObject([{ goalId, resultState: expect.stringMatching(/^awaiting-(evidence|acceptance)$/u) }])
  expect((await host.rpc.call('goal.plan.active', { view: 'claimable' }, as(host, 'worker'))).goals).toEqual([])
  await host.stop()
  await host.start()
  connect()
  expect(await remote.call('reviewer', args, input)).toEqual(written)
  const saved = await host.rpc.call('goal.plan', { goalId })
  expect(saved.plan?.reviews).toEqual([written.review])
  expect(saved.planState?.nodes[0]?.state).toBe('done')
  expect(host.native.stop).not.toHaveBeenCalled()
  expect(remote.native.stop).not.toHaveBeenCalled()
})

it('refuses a different reviewer, Run, operation or delivery and keeps an unacknowledged changes verdict', async () => {
  const { host, remote, input, connect } = await deliver()
  const { goalId, nodeId, delegationOperationId, deliveryHash } = input
  const target = { ...input, hostId: 'tasks' }
  const reviewer = as(remote, 'reviewer')
  const original = () => host.rpc.call('goal.plan', { goalId })
  const check = { command: 'cat artifact.txt', result: (await promisify(execFile)('cat', ['artifact.txt'], { cwd: host.original.root })).stdout,
    evidence: ['artifact.txt:1'] }
  const review = { verdict: 'changes' as const, check, note: 'Add the missing second line.' }
  const write = { ...target, review }
  const reviewAt = (patch: Partial<Request> = {}) => remote.rpc.call('goal.plan.review-request', { ...write, ...patch }, reviewer)
  const denied = { code: 'CONTROL_PERMISSION_DENIED' }
  await expect(remote.rpc.call('goal.plan.review-request', write)).rejects.toMatchObject(denied)
  await expect(remote.rpc.call('goal.plan.review-request', target, as(remote, 'other'))).rejects.toMatchObject(denied)
  await expect(remote.rpc.call('goal.plan.review-request', write, as(remote, 'other'))).rejects.toMatchObject(denied)
  await expect(host.rpc.call('goal.plan.review-request', input, as(host, 'reviewer'))).rejects.toMatchObject(denied)
  await expect(remote.rpc.call('goal.plan', { goalId, hostId: target.hostId, expectedOwner: target.expectedOwner }, reviewer)).rejects.toMatchObject(denied)
  const reserved = { goalId, review: { ...review, nodeId, delegationOperationId, deliveryHash, operationId: input.operationId + '-verdict' } }
  await expect(host.rpc.call('goal.plan.review', reserved, as(host, 'worker'))).rejects.toThrow(/cannot review its own work/u)
  await expect(host.rpc.call('goal.plan.review', reserved, as(host, 'reviewer'))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  for (const patch of [{ goalId: 'other' }, { delegationOperationId: 'other' }, { nodeId: 'other' }, { operationId: 'other' },
    { deliveryHash: 'f'.repeat(64) }]) await expect(reviewAt(patch)).rejects.toMatchObject(denied)
  for (const patch of [{ namespace: 'another-store' }, { runtimeId: 'another-runtime' }])
    await expect(reviewAt({ expectedOwner: { ...target.expectedOwner, ...patch } })).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  await expect(reviewAt({ review: { ...review, check: { ...check, evidence: [] } } })).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  host.routes([])
  await expect(reviewAt()).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  connect()
  const core = remote.client()
  const authorize = core.authorizeRetainedAgentCaller.bind(core)
  const changedRun = vi.spyOn(core, 'authorizeRetainedAgentCaller').mockImplementation(async (...args) => ({
    ...await authorize(...args), run: { runId: 'replacement-run' },
  }))
  try {
    await expect(remote.rpc.call('goal.plan.review-request', target, reviewer)).rejects.toMatchObject(denied)
    await expect(reviewAt()).rejects.toMatchObject(denied)
  } finally { changedRun.mockRestore() }
  // A rejected request must not even transfer the delivery to a different Core.
  const deniedCalls = host.forwarded.filter(call => call.method === 'goal.plan.peer')
  expect(deniedCalls.length).toBeGreaterThan(0)
  expect(deniedCalls.every(call => call.result === undefined)).toBe(true)
  const initial = await original()
  expect(initial.plan?.reviews).toEqual([])
  expect(initial.planState?.nodes[0]?.state).toBe('review')
  // The chosen reviewer remains fixed even when an alias is found first or preferences change.
  host.routes([{ hostId: 'alias', client: remote.reader }, { hostId: 'editor', client: remote.reader }])
  const settings = JSON.parse(await readFile(host.configurationPath, 'utf8'))
  settings.goals.workflow.reviewerSessionId = 'other'
  await writeFile(host.configurationPath, JSON.stringify(settings))
  const incoming = vi.spyOn(host.rpc, 'call')
  const forward = transport(host).forwardRpc.bind(host.reader)
  const lost = vi.spyOn(transport(host), 'forwardRpc').mockImplementationOnce(async (...args) => {
    await forward(...args)
    throw new Error('Lost response after saving the original review')
  })
  try { await expect(reviewAt()).rejects.toThrow(/Lost response/u) } finally { lost.mockRestore() }
  const read = await remote.rpc.call('goal.plan.review-request', target, reviewer)
  expect(read.review).toMatchObject({ ...review, reviewer: { hostId: 'editor', runtimeId: remote.identity.runtimeId, id: 'reviewer' } })
  expect(read.review?.completion).toBeUndefined()
  expect(await reviewAt()).toEqual(read)
  await expect(reviewAt({ review: { ...review, note: 'Different verdict' } })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  await expect(remote.rpc.call('goal.plan.review-request', target, as(remote, 'other'))).rejects.toMatchObject(denied)
  const accepted = await original()
  expect(accepted.plan?.reviews).toEqual([read.review])
  expect(accepted.planState?.nodes[0]?.state).toBe('changes')
  const peers = incoming.mock.calls.filter(([method]) => method === 'goal.plan.peer')
  expect(peers.length).toBeGreaterThanOrEqual(4)
  for (const [, params, options] of peers) {
    expect(params).toMatchObject({ request: { method: 'goal.plan.review-request' }, proof: { source: { runtimeId: remote.identity.runtimeId } } })
    expect(options?.credentials).toBeUndefined()
  }
  expect(JSON.stringify(peers)).not.toContain(remote.original.capability)
  expect(host.native.stop).not.toHaveBeenCalled()
  expect(remote.native.stop).not.toHaveBeenCalled()
})

it('retains a superseded report without authorizing a stale review', async () => {
  const { host, remote, input } = await deliver()
  const { goalId } = input
  const target = { ...input, hostId: 'tasks' }, reviewer = as(remote, 'reviewer')
  const read = await remote.rpc.call('goal.plan.review-request', target, reviewer)
  expect(read.report.operationId).toBe('report')
  await host.rpc.call('goal.update', { goalId, patch: { alignment: {
    summary: 'Updated requirements', criteria: [{ id: 'artifact', text: 'Now the file needs different bytes' }], openQuestions: []
  } } })
  const review = { verdict: 'pass' as const, note: '', check: { command: read.check, result: 'old bytes', evidence: ['artifact.txt:1'] } }
  await expect(remote.rpc.call('goal.plan.review-request', { ...target, review }, reviewer)).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  const saved = await host.rpc.call('goal.plan', { goalId })
  expect(saved.plan?.reviews).toEqual([])
  expect(saved.delegations[0]?.report?.delivery?.hash).toBe(input.deliveryHash)
  expect(saved.planState?.nodes[0]?.state).toBe('unknown')
})
