import { afterEach, expect, it, vi } from 'vitest'
import { createTakeoverOwnerFixture } from './helpers/source-takeover-owner.js'
import { getAmuxProtocolTemplate } from '../src/amux-protocol.js'
import {
  parseAgentTakeoverDeliveryResult,
  type AgentTakeoverDelivery,
  type TakeoverAutomationReceipt,
  type TakeoverAutomationIdentity
} from '../src/agent-takeover.js'

const cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
  vi.restoreAllMocks()
})

async function fixture() {
  const state = { advances: 0, fail: false, transfer: null as TakeoverAutomationReceipt | null }
  const f = await createTakeoverOwnerFixture(cleanup, {
    postLaunch: true,
    motePorts() {
      return {
        schedules: {
          async takeoverAutomation(input: TakeoverAutomationIdentity, advance?: { assertCurrent(): Promise<void> }) {
            if (!advance || state.transfer) return state.transfer
            await advance.assertCurrent()
            state.advances++
            if (state.fail) throw new Error('Original owner refused')
            return (state.transfer = {
              ...input,
              sourceAgentId: 'source-identity',
              recipientAgentId: 'recipient-identity',
              arrangementIds: ['same-arrangement']
            })
          }
        } as never
      }
    }
  })
  const existing = (await f.client.readAgentSession('neighbor'))!
  const common = { hostId: 'local', expectedRuntimeId: f.owner.runtimeId }
  const request: AgentTakeoverDelivery = {
    operationId: 'deliver-existing',
    source: { ...common, agentSessionId: f.source.agentSessionId, expectedRun: f.source.run, organization: null },
    recipient: { ...common, agentSessionId: existing.agentSessionId, expectedRun: existing.run }
  }
  const inspect = () => f.rpc.call('agent.takeover.deliver.inspect', request)
  const completed = async () => {
    await vi.waitFor(async () => expect(await inspect()).toMatchObject({ handoff: 'confirmed' }), { timeout: 8000, interval: 60 })
    return await inspect()
  }
  return { f, request, existing, inspect, completed, state }
}

it('delivers the exact original context into an existing conversation without creating or moving it', async () => {
  const { f, request, existing, completed } = await fixture()
  const submit = vi.spyOn(f.client, 'submitAgentPrompt')
  const before = await f.spatial.read()
  expect(await f.rpc.call('agent.takeover.deliver.inspect', request)).toMatchObject({ handoff: 'not-found' })
  expect(submit).not.toHaveBeenCalled()
  const pending = await f.rpc.call('agent.takeover.deliver', request)
  expect(pending.inputKey).toBeTruthy()
  const delivery = await completed()
  expect(delivery).toMatchObject({
    handoff: 'confirmed',
    issues: [],
    inputKey: { submissionId: request.operationId, agentSessionId: existing.agentSessionId, expectedRun: existing.run }
  })
  expect(submit).toHaveBeenCalledOnce()
  expect(submit.mock.calls[0]![0]).toMatchObject({
    agentSessionId: 'neighbor',
    admissionIntent: { kind: 'session-conversation' },
    execution: 'immediate',
    prompt: expect.stringContaining(getAmuxProtocolTemplate('agent-source', 'takeover'))
  })
  expect(submit.mock.calls[0]![0].prompt).toContain('read-via="agent context --help"')
  expect(await f.rpc.call('agent.takeover.deliver.inspect', request)).toEqual(delivery)
  expect(await f.rpc.call('agent.takeover.deliver', request)).toEqual(delivery)
  expect(submit).toHaveBeenCalledOnce()
  expect((await f.client.readAgentSession('neighbor'))?.creation).toEqual(existing.creation)
  expect(await f.spatial.read()).toEqual(before)
  expect(f.started).toHaveLength(0)
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('requires an explicit continuation after a pending input, transfers before closing and reopens both original receipts', async () => {
  const { f, request, completed, state, inspect } = await fixture()
  Object.assign(request.source, { automationOperationId: 'original-transfer', closeOperationId: 'original-stop' })
  const stop = vi.spyOn(f.client, 'stopAgent')
  const submit = vi.spyOn(f.client, 'submitAgentPrompt')
  state.fail = true
  const delivery = await f.rpc.call('agent.takeover.deliver', request)
  expect(delivery).toMatchObject({ handoff: 'unconfirmed', inputStatus: 'waiting' })
  expect(delivery.sourceStop).toBeUndefined()
  await completed()
  expect(state.advances).toBe(0)
  expect(stop).not.toHaveBeenCalled()
  const refused = await f.rpc.call('agent.takeover.deliver', request)
  expect(refused).toMatchObject({ handoff: 'confirmed', issues: [expect.stringContaining('Original owner refused')] })
  expect(state.advances).toBe(1)
  expect(stop).not.toHaveBeenCalled()
  state.fail = false
  const final = await f.rpc.call('agent.takeover.deliver', request)
  expect(final).toMatchObject({
    issues: [],
    handoff: 'confirmed',
    automationTransfer: { operationId: 'original-transfer', arrangementIds: ['same-arrangement'] },
    sourceStop: { operationId: 'original-stop', agentSessionId: 'source', expectedRun: f.source.run }
  })
  expect(await inspect()).toMatchObject({
    handoff: 'confirmed',
    sourceStop: { operationId: 'original-stop', admission: 'retained' },
    automationTransfer: final.automationTransfer
  })
  expect(stop).toHaveBeenCalledOnce()
  expect(submit).toHaveBeenCalledOnce()
})

it('refuses replacement Runs, missing authority, aliases of the original and late source actions without losing either Session', async () => {
  const { f, request, completed } = await fixture()
  const submit = vi.spyOn(f.client, 'submitAgentPrompt')
  const stop = vi.spyOn(f.client, 'stopAgent')
  await expect(f.rpc.call('agent.takeover.deliver', request, { credentials: f.credentials })).rejects.toMatchObject({
    code: 'CONTROL_PERMISSION_DENIED'
  })
  for (const recipient of [
    { ...request.recipient, agentSessionId: 'source' },
    { ...request.recipient, expectedRuntimeId: 'another-runtime' },
    { ...request.recipient, expectedRun: { runId: 'replacement' } },
    { ...request.recipient, inputEpoch: 'stale-epoch' }
  ])
    await expect(f.rpc.call('agent.takeover.deliver', { ...request, recipient })).rejects.toThrow()
  await expect(
    f.rpc.call('agent.takeover.deliver', { ...request, source: { ...request.source, expectedRun: { runId: 'replaced-source' } } })
  ).rejects.toThrow()
  expect(submit).not.toHaveBeenCalled()
  await f.rpc.call('agent.takeover.deliver', request)
  const receipt = await completed()
  for (const method of ['agent.takeover.deliver', 'agent.takeover.deliver.inspect'] as const) {
    await expect(f.rpc.call(method, { ...request, source: { ...request.source, closeOperationId: 'late-stop' } })).rejects.toMatchObject({
      code: 'AGENT_PROMPT_OPERATION_CONFLICT'
    })
    await expect(f.rpc.call(method, { ...request, recipient: { ...request.recipient, hostId: 'other-host' } })).rejects.toMatchObject({
      code: 'AGENT_PROMPT_OPERATION_CONFLICT'
    })
  }
  expect(() => parseAgentTakeoverDeliveryResult({ ...receipt, inputKey: { ...receipt.inputKey, submissionId: 'wrong' } }, request)).toThrow()
  expect(() =>
    parseAgentTakeoverDeliveryResult({ ...receipt, recipient: { ...request.recipient, expectedRun: { runId: 'other' } } }, request)
  ).toThrow()
  expect(submit).toHaveBeenCalledOnce()
  expect(stop).not.toHaveBeenCalled()
  expect(await f.client.readAgentSession('source')).toEqual(f.source)
})

it('finds one retained receipt by operation without loading unrelated handoffs, copying input bodies or growing the journal', async () => {
  const { f, request, completed } = await fixture()
  const { DatabaseSync } = await import('node:sqlite')
  const { DurableAgentMuxMessageQueue } = await import('../src/agent-global-message-queue.js')
  const { connectAgentMuxRpc } = await import('../src/public-rpc-client.js')
  const file = f.client.agentMessageQueuePath(),
    journal = new DurableAgentMuxMessageQueue(file)
  await f.rpc.call('agent.takeover.deliver', request)
  const original = await completed()
  const record = (await journal.takeoverDeliveryRoute(request.operationId))!
  expect(record.route).toMatchObject({
    operationId: request.operationId,
    sourceRuntimeId: f.owner.runtimeId,
    recipientRuntimeId: f.owner.runtimeId
  })
  const bytes = Buffer.byteLength(JSON.stringify(record.route))
  expect(bytes).toBeLessThan(512)
  for (let i = 0; i < 32; i++) {
    const operationId = 'other-operation-' + i
    await journal.takeoverDeliveryRoute(operationId, { ...record.route, operationId })
  }
  const fresh = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.endpointPath } })
  cleanup.push(() => fresh.dispose())
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const size = () => db.prepare('SELECT count(*) AS rows, sum(length(json)) AS bytes FROM records').get()
    const before = size()
    const prepare = DatabaseSync.prototype.prepare,
      queries: string[] = []
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: InstanceType<typeof DatabaseSync>, sql: string) {
      if (sql.includes('FROM takeover_delivery_routes')) queries.push(sql)
      return prepare.call(this, sql)
    })
    expect(await fresh.call('agent.takeover.deliver.inspect', request)).toEqual(original)
    spy.mockRestore()
    expect(size()).toEqual(before)
    expect(queries).toHaveLength(1)
    const plan = db
      .prepare('EXPLAIN QUERY PLAN ' + queries[0])
      .all(request.operationId)
      .map(row => row.detail)
    expect(plan).toEqual([expect.stringMatching(/^SEARCH t USING INDEX/), expect.stringMatching(/^SEARCH r USING INTEGER PRIMARY KEY/)])
  } finally {
    db.close()
  }
})
