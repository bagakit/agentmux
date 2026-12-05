import { afterEach, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DurableAgentMuxMessageQueue } from '../src/agent-global-message-queue.js'
import type { AgentTakeoverQuery } from '../src/agent-takeover.js'
import { parseAgentTakeoverDeliveryPage, type AgentTakeoverRoute } from '../src/agent-takeover-route.js'
import { listAgentTakeoverDeliveries } from '../src/public-rpc-takeover-delivery.js'
import { createTakeoverOwnerFixture } from './helpers/source-takeover-owner.js'

const cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
  vi.unstubAllEnvs()
})
const owner = { runtimeId: 'origin', ownerInstanceId: 'instance' }
function query(direction: AgentTakeoverQuery['direction'] = 'outgoing'): AgentTakeoverQuery {
  return { expectedRuntimeId: owner.runtimeId, direction,
    subject: { runtimeId: direction === 'outgoing' ? 'origin' : 'target', agentSessionId: 'same-id' } }
}
const payload = 'sensitive original message'.repeat(128)
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
function route(operationId: string, id = 'same-id') {
  return { operationId, sourceRuntimeId: 'origin', recipientRuntimeId: 'target', requestDigest: hash(operationId), promptDigest: hash(payload),
    source: { hostId: 'local', agentSessionId: id, runId: 'from', closeOperationId: 'close-source', automationOperationId: 'transfer' },
    recipient: { hostId: 'remote', agentSessionId: id, runId: 'to', inputEpoch: 'original-epoch', terminalEligible: true } }
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'handoff-index-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'queue')
  const journal = new DurableAgentMuxMessageQueue(file)
  const append = (row: AgentTakeoverRoute) => journal.takeoverDeliveryRoute(row.operationId, row, payload)
  return { file, journal, append }
}

it('rebuilds both directed indexes solely from typed operation positions and retains legacy coverage and native-only sources', async () => {
  const { file, journal, append } = await fixture()
  const { source, recipient, ...legacy } = route('older')
  await append(legacy)
  await Promise.all([append(route('one')), append(route('one'))])
  await append({ ...route('native'), source: { hostId: 'local', agentSessionId: null, runId: null } })
  const outgoing = await journal.readTakeoverDeliveryRoutes(query())
  const incoming = await journal.readTakeoverDeliveryRoutes(query('incoming'))
  expect(outgoing.unindexed).toBe(true)
  expect(incoming.unindexed).toBe(true)
  expect(outgoing.routes.map(item => item.route)).toEqual([route('one')])
  expect(incoming.routes.map(item => item.route.operationId)).toEqual(['one', 'native'])
  const db = new DatabaseSync(file)
  try {
    const snapshot = () => db.prepare('SELECT sequence,json FROM records ORDER BY sequence').all()
    const before = snapshot()
    expect(before).toHaveLength(3)
    expect(JSON.stringify(before)).not.toContain(payload)
    db.exec('DROP TABLE takeover_delivery_participants')
    const reopened = new DurableAgentMuxMessageQueue(file)
    const prepare = DatabaseSync.prototype.prepare
    const rebuild: string[] = []
    vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql: string) {
      if (sql.includes('INSERT INTO takeover_delivery_participants')) rebuild.push(sql.slice(sql.indexOf('SELECT t.sequence')))
      return prepare.call(this, sql)
    })
    expect(await reopened.readTakeoverDeliveryRoutes(query('incoming'))).toEqual(incoming)
    expect(await reopened.readTakeoverDeliveryRoutes(query())).toEqual(outgoing)
    expect(rebuild).toHaveLength(1)
    const plan = db.prepare('EXPLAIN QUERY PLAN ' + rebuild[0]).all(0).map(row => row.detail)
    expect(plan).toEqual([expect.stringMatching(/^SEARCH t USING COVERING INDEX/), expect.stringMatching(/^SEARCH r USING INTEGER PRIMARY KEY/)])
    db.exec('DROP INDEX takeover_delivery_outgoing')
    expect(await reopened.readTakeoverDeliveryRoutes(query())).toEqual(outgoing)
    db.exec("UPDATE takeover_delivery_participants SET source_id='misdirected' WHERE source_id='same-id'")
    expect(await reopened.readTakeoverDeliveryRoutes(query())).toEqual(outgoing)
    db.exec("DELETE FROM takeover_delivery_participants WHERE source_id='same-id'")
    expect(await reopened.readTakeoverDeliveryRoutes(query())).toEqual(outgoing)
    expect(await reopened.takeoverDeliveryRoute(legacy.operationId)).toEqual({ route: legacy, restored: false })
    expect(await reopened.pendingTakeoverPrompt(legacy)).toEqual(payload)
    expect(snapshot()).toEqual(before)
  } finally { db.close() }
})

it('reads an indexed page per participant with no pending payload or unrelated recipient observations', async () => {
  const { file, journal, append } = await fixture()
  await append(route('first'))
  for (let i = 0; i < 24; ++i) await append(route('other-' + i, 'other-' + i))
  await append(route('second'))
  const endpoint = vi.fn(async () => { throw new Error(payload) })
  const ports = { assertCurrent: async () => {}, journal, endpoint, inspect: vi.fn() }
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const sqls: string[] = []
    const prepare = DatabaseSync.prototype.prepare
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql: string) {
      sqls.push(sql)
      return prepare.call(this, sql)
    })
    for (const direction of ['incoming', 'outgoing'] as const) {
      const selected = { ...query(direction), limit: 1 }
      const page = parseAgentTakeoverDeliveryPage(await listAgentTakeoverDeliveries(selected, owner, ports), selected)
      expect(page.records.map(r => r.operationId)).toEqual(['first'])
      expect(page.records[0]).toMatchObject({ handoff: 'unconfirmed', source: { run: { runId: 'from' }, closeOperationId: 'close-source' },
        inputKey: { submissionId: 'first', expectedRun: { runId: 'to' } } })
      expect(page.nextCursor).toBeTruthy()
      const response = JSON.stringify(page)
      for (const secret of [payload, hash(payload), 'original-epoch']) expect(response).not.toContain(secret)
    }
    spy.mockRestore()
    expect(endpoint).toHaveBeenCalledTimes(2)
    expect(ports.inspect).not.toHaveBeenCalled()
    expect(sqls.filter(sql => sql.includes('takeover_delivery_pending'))).toEqual([])
    const reads = sqls.filter(sql => sql.includes('FROM takeover_delivery_participants i'))
    expect(reads).toHaveLength(2)
    for (const [index, sql] of reads.entries()) {
      const plan = db.prepare('EXPLAIN QUERY PLAN ' + sql).all(index ? 'origin' : 'target', 'same-id', 0, 26, 2).map(row => row.detail)
      expect(plan).toEqual([expect.stringMatching(index ? /^SEARCH i USING COVERING INDEX takeover_delivery_outgoing/ :
        /^SEARCH i USING COVERING INDEX takeover_delivery_incoming/), expect.stringMatching(/^SEARCH t USING INDEX/),
        expect.stringMatching(/^SEARCH r USING INTEGER PRIMARY KEY/)])
    }
  } finally { db.close() }
})

it('holds a page boundary across later writes, rejects another direction and validates the exact input receipt', async () => {
  const { journal, append } = await fixture()
  await append(route('a'))
  await append(route('b'))
  const ports = { assertCurrent: async () => {}, journal, endpoint: async () => { throw Error('offline') }, inspect: vi.fn() }
  const input = { ...query(), limit: 1 }
  const page = await listAgentTakeoverDeliveries(input, owner, ports)
  const cursor = page.nextCursor!
  const row = page.records[0]!
  expect(row.operationId).toBe('a')
  await append(route('c'))
  const next = { ...input, cursor }
  const response = await listAgentTakeoverDeliveries(next, owner, ports)
  expect(response.nextCursor).toBeNull()
  const second = parseAgentTakeoverDeliveryPage(response, next)
  expect(second.records.map(r => r.operationId)).toEqual(['b'])
  expect((await journal.readTakeoverDeliveryRoutes(query())).routes).toHaveLength(3)
  for (const change of [query('incoming'), { ...input, subject: { ...input.subject, runtimeId: 'elsewhere' } }]) {
    await expect(journal.readTakeoverDeliveryRoutes({ ...change, cursor })).rejects.toThrow()
  }
  for (const change of [{ inputKey: { ...row.inputKey, submissionId: 'b' } }, { handoff: 'confirmed', issue: null },
    { inputStatus: 'waiting', handoff: 'confirmed', issue: null }, { source: { ...row.source, runtimeId: 'target' } }, { body: 'private' }]) {
    expect(() => parseAgentTakeoverDeliveryPage({ ...page, records: [{ ...row, ...change }] }, input)).toThrow()
  }
  expect(() => parseAgentTakeoverDeliveryPage(page, next)).toThrow()
  expect(() => parseAgentTakeoverDeliveryPage({ ...page, nextCursor: cursor + 'bad' }, input)).toThrow()
})

it('requires the original input content and recipient Runtime without hiding the other successful handoff', async () => {
  const f = await createTakeoverOwnerFixture(cleanup, { postLaunch: true })
  const recipient = (await f.client.readAgentSession('neighbor'))!
  const common = { hostId: 'local', expectedRuntimeId: f.owner.runtimeId }
  const request = { source: { ...common, agentSessionId: f.source.agentSessionId, expectedRun: f.source.run, organization: null },
    recipient: { ...common, agentSessionId: recipient.agentSessionId, expectedRun: recipient.run } }
  const journal = new DurableAgentMuxMessageQueue(f.client.agentMessageQueuePath())
  const selected: AgentTakeoverQuery = { direction: 'incoming', expectedRuntimeId: f.owner.runtimeId,
    subject: { runtimeId: f.owner.runtimeId, agentSessionId: recipient.agentSessionId } }
  const operation = { operationId: 'receipt-one', ...request }
  await f.rpc.call('agent.takeover.deliver', operation)
  await vi.waitFor(async () => expect(await f.rpc.call('agent.takeover.deliver.inspect', operation)).toMatchObject({ handoff: 'confirmed' }),
    { timeout: 10000 })
  const { route: saved } = (await journal.takeoverDeliveryRoute(operation.operationId))!
  const receipt = await f.client.inspectAgentInput({ key: { kind: 'prompt', agentSessionId: recipient.agentSessionId,
    expectedRun: recipient.run, submissionId: operation.operationId } })
  expect(receipt?.admission?.admission?.intent?.message?.userContent).toBeTruthy()
  await journal.takeoverDeliveryRoute('receipt-two', { ...saved, operationId: 'receipt-two' })
  const ports = { journal, assertCurrent: async () => {}, endpoint: async () => ({ hostId: 'local', client: f.client }),
    inspect: vi.fn(async () => ({ input: receipt, record: receipt?.admission ?? null })) }
  const original = await listAgentTakeoverDeliveries(selected, f.owner, ports)
  expect(original.records.map(item => item.handoff)).toEqual(['confirmed', 'unconfirmed'])
  const wrong = structuredClone(receipt)!
  wrong.admission!.admission!.intent!.message!.userContent = 'another handoff'
  ports.inspect.mockResolvedValueOnce({ input: wrong, record: wrong.admission })
  expect((await listAgentTakeoverDeliveries(selected, f.owner, ports)).records[0]!.handoff).toBe('unconfirmed')
  ports.inspect.mockClear()
  vi.spyOn(f.client, 'semanticRuntimeAddress').mockReturnValue('another-runtime')
  expect((await listAgentTakeoverDeliveries(selected, f.owner, ports)).records.every(item => item.handoff === 'unconfirmed')).toBe(true)
  expect(ports.inspect).not.toHaveBeenCalled()
})

it('preserves ordinary handoffs during index failure and catches up from the original sequence after repair', async () => {
  const { journal, append, file } = await fixture()
  await append(route('one'))
  expect((await journal.readTakeoverDeliveryRoutes(query())).routes).toHaveLength(1)
  const db = new DatabaseSync(file)
  try {
    db.exec("CREATE TRIGGER broken_projection BEFORE INSERT ON takeover_delivery_participants BEGIN SELECT RAISE(ABORT, 'broken'); END")
    await append(route('two'))
    await expect(journal.readTakeoverDeliveryRoutes(query())).rejects.toThrow()
    expect((await journal.takeoverDeliveryRoute('two'))?.route).toEqual(route('two'))
    expect(await journal.pendingTakeoverPrompt(route('two'))).toBe(payload)
    db.exec('DROP TRIGGER broken_projection')
    const next = await journal.readTakeoverDeliveryRoutes(query())
    expect(next.routes.map(item => item.route.operationId)).toEqual(['one', 'two'])
  } finally { db.close() }
})
