import { expect, it, vi } from 'vitest'
import { AgentMuxRpcService } from '../src/public-rpc-service.js'
import { callPublicGoalControl, parseRpcControlResult, rpcControlRequest, rpcControlResult } from '../src/rpc-business-codec.js'
import { renderAmuxProtocol } from '../src/amux-protocol.js'
import { parseGoalDelegationResult, parseGoalDelegationRpcResult } from '../src/goal-delegation.js'
import type { AgentMuxDemand } from '../src/control.js'
import { ObjectCliProbe } from './helpers/object-cli-rpc.js'

const goalId = 'original-goal', decisionId = 'question-op', operationId = 'answer-op'
const by = { kind: 'device' as const, id: 'private-device' }
const askedBy = { hostId: 'local', agentSessionId: 'supervisor', runtimeId: 'original-runtime' }
const question = { basis: 'scope-at-ask', question: 'Which data should the export include?',
  context: 'The archive includes draft changes.', recommendedId: 'published',
  options: [{ id: 'published', label: 'Published', consequence: 'Recipients see reviewed records.' },
    { id: 'all', label: 'Everything', consequence: 'Recipients also see unreviewed drafts.' }] }
const ask = { goalId, operationId: decisionId, action: { kind: 'ask' as const, ...question } }
const answer = { goalId, operationId, action: { kind: 'answer' as const, decisionId, optionId: 'published' } }
const withdraw = { goalId, operationId: 'withdraw-op', action: { kind: 'withdraw' as const, decisionId } }
const pending = { ...question, id: decisionId, askedAt: 2, askedBy }
const resolved = { ...pending, resolution: { kind: 'answer' as const, operationId, optionId: 'published', at: 3, by } }
const notice = { purpose: 'decision' as const, operationId, supervisorAgentSessionId: askedBy.agentSessionId,
  recipientHostId: askedBy.hostId, context: JSON.stringify({ goalId, decisionId, optionId: 'published', operationId }),
  requestedBy: by, requestedAt: 3,
  expectedScope: 'scope', executions: [], attempts: [] }
const goal: AgentMuxDemand = { id: goalId, title: 'Export', description: 'Prepare an export', status: 'backlog',
  priority: 'normal', projectId: null, projectName: null, sessionIds: ['supervisor'], assigneeSessionIds: ['supervisor'],
  supervisorSessionId: 'supervisor', participations: [], createdAt: 1, updatedAt: 3, source: 'default-topic',
  closureBasis: question.basis, decisionRequests: [resolved], patrols: [notice] }
const receipt = { goalId, operationId, decisionId }
const outcome = { goal, receipt }

it('round trips original decisions through RPC and the public client without changing the actor or receipt ID', async () => {
  const request = rpcControlRequest('goal.decision', answer)
  expect(request).toMatchObject({ operation: 'demand.decision', demandId: goalId, requestId: operationId, action: answer.action })
  const result = await callPublicGoalControl(request, async (method, input) => {
    expect(method).toBe('goal.decision')
    expect(input).toEqual(answer)
    return outcome
  })
  const response = rpcControlResult('goal.decision', result)
  expect(response.receipt).toEqual(receipt)
  expect(parseRpcControlResult('goal.decision', response, answer)).toMatchObject(outcome)
  expect(parseRpcControlResult('goal.inspect', { goal, goalContinuations: [] }, { goalId })).toMatchObject({ goal: { decisionRequests: [resolved] } })
  expect(parseRpcControlResult('goal.ls', { goals: [goal] })).toMatchObject({ goals: [{ decisionRequests: [resolved] }] })
})

it('replays the original question after resolution and rejects changes to its content or resolution', () => {
  const askReceipt = { ...receipt, operationId: decisionId }
  const replay = { goal, receipt: askReceipt }
  expect(parseRpcControlResult('goal.decision', replay, ask)).toMatchObject(replay)
  for (const changes of [{ basis: 'new-scope' }, { question: 'Different question?' }, { context: 'Different facts' },
    { recommendedId: 'all' }, { options: [...question.options].reverse() }]) {
    expect(() => parseRpcControlResult('goal.decision', replay, { ...ask, action: { ...ask.action, ...changes } })).toThrow()
  }
  const withdrawn = { ...pending, resolution: { kind: 'withdraw', operationId: withdraw.operationId, at: 3 } }
  const withdrawnResult = { goal: { ...goal, decisionRequests: [withdrawn], patrols: [] },
    receipt: { ...receipt, operationId: withdraw.operationId } }
  expect(parseRpcControlResult('goal.decision', withdrawnResult, withdraw)).toMatchObject(withdrawnResult)
  expect(() => parseRpcControlResult('goal.decision', withdrawnResult, { ...answer, operationId: withdraw.operationId })).toThrow()
})

it('rejects swapped options, operations, decisions, goals and invented delivery receipts', () => {
  for (const changed of [{ ...answer.action, optionId: 'all' }, { ...answer.action, decisionId: 'another' }])
    expect(() => parseRpcControlResult('goal.decision', outcome, { ...answer, action: changed })).toThrow()
  for (const changed of [{ ...receipt, goalId: 'another' }, { ...receipt, operationId: 'another' },
    { ...receipt, demandId: goalId }, { ...receipt, requestId: operationId },
    { ...receipt, decisionId: 'another' }, { ...receipt, delivered: true },
    { ...receipt, operationId: decisionId }]) {
    expect(() => parseRpcControlResult('goal.decision', { goal, receipt: changed }, answer)).toThrow()
  }
  for (const changed of [{ ...goal, id: 'another' }, { ...goal, decisionRequests: [] },
    { ...goal, decisionRequests: [pending] }, { ...goal, patrols: [] },
    { ...goal, patrols: [{ ...notice, supervisorAgentSessionId: 'other' }] },
    { ...goal, decisionRequests: [{ ...resolved, resolution: { ...resolved.resolution, optionId: 'all' } }] },
    { ...goal, decisionRequests: [{ ...resolved, resolution: { ...resolved.resolution, by: { kind: 'agent', id: 'a' } } }] }]) {
    expect(() => parseRpcControlResult('goal.decision', { goal: changed, receipt }, answer)).toThrow()
  }
})

it('rejects implicit operation IDs, forged principals, missing alternatives and unoffered recommendations', () => {
  for (const value of [{ goalId, action: ask.action }, { ...answer, principal: by }, { ...ask, action: { ...ask.action, askedBy } },
    { ...ask, action: { ...ask.action, recommendedId: 'unknown' } }, { ...ask, action: { ...ask.action, options: question.options.slice(1) } },
    { ...answer, action: { ...answer.action, by } }, { ...answer, action: { ...answer.action, finish: true } }]) {
    expect(() => rpcControlRequest('goal.decision', value)).toThrow()
  }
})

it('requires a trusted person or device to answer and a Supervisor to ask or withdraw before forwarding', async () => {
  const forwardControl = vi.fn(), execute = vi.fn()
  const service = new AgentMuxRpcService({ forwardControl, execute, coreClients: () => [] })
  for (const context of [{}, { principal: { ...by, id: '  ' } }, { principal: by, caller: { agentSessionId: 'managed', capability: 'token' } }])
    await expect(service.call('goal.decision', answer, context)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  for (const input of [ask, withdraw])
    await expect(service.call('goal.decision', input, { principal: by })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  await expect(service.call('goal.decision', { ...answer, action: { ...answer.action, optionId: '' } },
    { principal: by })).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  expect(forwardControl).not.toHaveBeenCalled()
  expect(execute).not.toHaveBeenCalled()
  forwardControl.mockResolvedValue(outcome)
  await service.call('goal.decision', answer, { principal: by })
  expect(forwardControl).toHaveBeenCalledTimes(1)
  forwardControl.mockResolvedValue({ goal, receipt: { ...receipt, requestId: operationId } })
  await expect(service.call('goal.decision', answer, { principal: by })).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
})

it('exposes the choice through the compiled CLI and points the Supervisor back to the exact saved answer', async () => {
  const probe = new ObjectCliProbe(() => outcome)
  await probe.start()
  try {
    const help = await probe.run(['--help', 'goal', 'decision'])
    expect(help.code, help.stderr).toBe(0)
    for (const field of ['recommendedId', 'closureBasis', 'decisionId', 'optionId']) expect(help.stdout).toContain(field)
    const args = ['goal', 'decision', '--goal', goalId, '--operation-id', operationId, '--input', '-']
    const forged = await probe.run(args, JSON.stringify({ ...answer.action, by }))
    expect(forged.code).not.toBe(0)
    expect(probe.requests).toHaveLength(0)
    const result = await probe.run(args, JSON.stringify(answer.action))
    expect(result.code, result.stderr).toBe(0)
    expect(probe.requests).toEqual([expect.objectContaining({ method: 'goal.decision', params: answer })])
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, result: outcome })
  } finally { await probe.stop() }
  const note = renderAmuxProtocol('goal-task', 'decision', { goalId, decisionId, operationId })
  for (const identity of [goalId, decisionId, operationId, 'goal inspect', 'decisionRequests']) expect(note).toContain(identity)
})

it.each(['awaiting-decision', 'verify-scope'])('keeps %s in management without making completed work claimable', resultState => {
  const summary = { goalId, title: goal.title, goalUpdatedAt: 3, projectId: null, projectName: null,
    done: 2, total: 2, resultState, nodes: [] }
  const result = { owner: { namespace: 'original', runtimeId: 'runtime' }, view: 'manage', goals: [summary] }
  expect(parseGoalDelegationRpcResult('goal.plan.active', result, { view: 'manage' })).toEqual(result)
  expect(() => parseGoalDelegationRpcResult('goal.plan.active', { ...result, view: 'claimable' }, { view: 'claimable' })).toThrow()
})

it('distinguishes an absent decision observation from an explicit empty one and accepts only the latest entry', () => {
  const goalState = { status: 'in_progress', supervisorSessionId: askedBy.agentSessionId }
  const observed = (state: unknown) => parseGoalDelegationResult({ goalId, goalUpdatedAt: 3,
    diskDurability: 'confirmed', delegations: [], goalState: state }, { goalId }).goalState
  expect(observed(goalState)).not.toHaveProperty('decisionRequests')
  for (const decisionRequests of [[], [pending], [resolved]]) {
    const current = { ...goalState, decisionRequests }
    expect(observed(current)).toEqual(current)
  }
  for (const decisionRequests of [null, [resolved, { ...pending, id: 'new-question', askedAt: 4 }],
    [{ ...pending, recommendedId: 'missing' }], [{ ...pending, askedBy: { ...askedBy, runtimeId: '' } }]]) {
    expect(() => observed({ ...goalState, decisionRequests })).toThrow(expect.objectContaining({ code: 'CONTROL_PROTOCOL_ERROR' }))
  }
})
