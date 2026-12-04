import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished, vi } from 'vitest'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { normalizeAgentContinuityPolicy } from '../src/agent-session-recovery/continuity-contract.js'
import type { AgentMuxInteractionOperationReceipt } from '../src/types.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'
import { rewriteStoreRow } from './helpers/session-store-rows.js'

const agentSessionId = 'worker', goalId = 'first-goal'

function response(operationId: string, goal: string, optionId: string, sessionId = agentSessionId): AgentMuxInteractionOperationReceipt {
  const run = { runId: 'run-' + sessionId }
  const expectedRequest = { kind: 'permission' as const, id: 'request-' + operationId, agentSessionId: sessionId, title: 'Read result',
    options: [{ id: 'yes', kind: 'allow-once' as const, label: 'Allow once' }, { id: 'no', kind: 'reject-once' as const, label: 'Reject' }],
    evidence: { source: 'acp' as const, acpAdapterId: 'adapter', acpSessionId: 'private', run, observedAt: 2 } }
  return { operationId, agentSessionId: sessionId, run, expectedRequest,
    response: { kind: 'permission', requestId: expectedRequest.id, decision: { outcome: 'selected', optionId } },
    goalApproval: { goalId: goal, dispatchOperationId: 'start', kind: 'explicit-goal-selection', actor: { kind: 'user', id: 'author' }, at: 3,
      inputKey: { kind: 'prompt', agentSessionId: sessionId, expectedRun: run, submissionId: 'start' } },
    authorHuman: true, delivery: 'acp-acknowledged', nativeAdoption: 'unknown' }
}

async function fixture() {
  const f = await rpcOwnerFixture([agentSessionId])
  onTestFinished(() => f.close())
  f.inner.kernel.prepareStop = async (runId: string, operationKey: string) => ({ daemonInstance: 'fixture-runtime', operationKey, runId })
  f.inner.kernel.remove = async () => {}
  const current = (await f.store.readMetadata(agentSessionId))!
  await f.store.compareAndSwap(current, { ...current, interactionOperations: {
    accepted: response('accepted', goalId, 'yes'), declined: response('declined', goalId, 'no'), other: response('other', 'second-goal', 'yes')
  } })
  return { ...f, read: () => f.client.listAgentGoalApprovals(agentSessionId, goalId) }
}

it('reads original Goal approvals without returning unrelated recovery history from SQLite', async () => {
  const f = await fixture()
  const policy = normalizeAgentContinuityPolicy(undefined)
  const measure = async (count: number) => {
    const session = (await f.store.readMetadata(agentSessionId))!
    const history = Array.from({ length: count }, (_, i) => ({ operationId: 'prior-' + i, agentSessionId, previousRun: session.run,
      trigger: 'startup', kind: 'reattachable', reason: 'reattachable', policy, admittedAt: 1, observedAt: 1, rechecks: 0,
      evidence: { kind: 'run-running', observedAt: 1 } } as const))
    await f.store.compareAndSwap(session, { ...session, continuity: history[0]!,
      continuityOperations: Object.fromEntries(history.map(op => [op.operationId, op])),
      continuityExecutors: Object.fromEntries(history.map(op => [op.operationId, { args: [op.operationId] }])) })
    const bytes: number[] = []
    const prepare = DatabaseSync.prototype.prepare
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql: string) {
      const stmt = prepare.call(this, sql)
      if (/FROM sessions WHERE id=\?/i.test(sql)) {
        const get = stmt.get.bind(stmt)
        stmt.get = (...parameters: unknown[]) => {
          const row = Reflect.apply(get, undefined, parameters)
          if (typeof row?.json === 'string') bytes.push(Buffer.byteLength(row.json))
          return row
        }
      }
      return stmt
    })
    try {
      expect((await f.read()).map(r => [r.operationId, r.decision, r.delivery])).toEqual([
        ['accepted', 'approved', 'acp-acknowledged'], ['declined', 'denied', 'acp-acknowledged']
      ])
    } finally { spy.mockRestore() }
    const reopened = (await new AgentMuxFileAgentSessionStore(f.store.path).readMetadata(agentSessionId))!
    expect(Object.values(reopened.continuityOperations!)).toEqual(history)
    expect(bytes).toHaveLength(1)
    expect(bytes[0]).toBeGreaterThan(0)
    return bytes[0]
  }
  const small = await measure(4)
  expect(await measure(512)).toEqual(small)
})

it('keeps Goal approvals on Stop and withdraws them only after explicit record deletion', async () => {
  const f = await fixture()
  const live = await f.read()
  expect(live).toHaveLength(2)
  await f.client.stopAgent(agentSessionId, { runId: 'run-' + agentSessionId }, { operationId: 'close-worker' })
  expect(await f.read()).toEqual(live)
  const retired = (await f.store.readRetiredAgentSession(agentSessionId))!
  await f.store.deleteRecord(retired, 'delete-worker')
  expect(await f.read()).toEqual([])
  await expect(f.client.listAgentGoalApprovals('unknown', goalId)).rejects.toMatchObject({ code: 'UNKNOWN_AGENT_SESSION' })
})

it.each(['sessions', 'retired_sessions'] as const)('does not borrow a peer approval from a misplaced %s row', async table => {
  const f = await fixture()
  if (table === 'retired_sessions') await f.client.stopAgent(agentSessionId, { runId: 'run-' + agentSessionId }, { operationId: 'close-worker' })
  rewriteStoreRow(f.store.path, table, agentSessionId, row => {
    row.agentSessionId = 'peer'
    row.interactionOperations = { answer: response('answer', goalId, 'yes', 'peer') }
  })
  await expect(f.read()).rejects.toMatchObject({
    code: table === 'sessions' ? 'AGENT_SESSION_STORE_READ_UNCONFIRMED' : 'INVALID_AGENT_SESSION_STORE'
  })
})

it('checks the original identity when an external store returns a retired row', async () => {
  const f = await fixture()
  await f.client.stopAgent(agentSessionId, { runId: 'run-' + agentSessionId }, { operationId: 'close-worker' })
  const retired = (await f.store.readRetiredAgentSession(agentSessionId))!
  vi.spyOn(f.store, 'readRetiredAgentSession').mockResolvedValueOnce({ ...retired,
    agentSessionId: 'peer', interactionOperations: { answer: response('answer', goalId, 'yes', 'peer') }
  })
  await expect(f.read()).rejects.toMatchObject({ code: 'AGENT_SESSION_STORE_READ_UNCONFIRMED' })
})
