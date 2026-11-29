import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DurableAgentMuxMessageQueue, type AgentMuxMessageAppendInput } from '../src/agent-global-message-queue.js'
import { parseRpcNativeResult } from '../src/rpc-native-codec.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'

const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const close of cleanup.splice(0).reverse()) await close()
  vi.unstubAllEnvs()
})
const reader = { consumerId: 'recipient', readerRun: { runId: 'run-recipient' } }
const condition = { expectedRun: reader.readerRun, afterSubmissionId: null }
const idle = { completionId: 'first-idle', inputByte: 0 }
const prepare = (notificationId: string) => ({ notificationId, condition, agentSessionId: reader.consumerId, idle })
async function fixture() {
  const h = await rpcOwnerFixture(['recipient', 'sender', 'other'])
  cleanup.push(h.close)
  const queue = new DurableAgentMuxMessageQueue(h.client.agentMessageQueuePath())
  const auth = { capability: h.capability, callerAgentSessionId: 'recipient' }
  const append = (id: string, extra: Partial<AgentMuxMessageAppendInput> = {}, reference = true) => queue.append({
    messageId: id, operationId: 'send-' + id, createdAt: Date.now(),
    sender: { kind: 'agent-session', agentSessionId: 'sender' }, senderSessionId: 'sender', senderRunId: 'run-sender',
    recipient: { kind: 'agent-session', agentSessionId: 'recipient' }, recipientSessionId: 'recipient', recipientRunId: reader.readerRun.runId,
    threadId: 'thread', correlationId: id, replyTo: null, workspaceId: null, body: 'Original ' + id, ...extra
  }, reference ? { deliveryMode: 'reference' } : undefined)
  const mark = (messageIds: string[], operationId = 'handled') => h.client.markInboxHandled({ ...auth, operationId, messageIds })
  const inspect = (operationId = 'handled') => h.client.inspectInboxHandled({ ...auth, operationId })
  return { ...h, queue, append, auth, mark, inspect }
}

describe('recipient handled originals', () => {
  it('keeps mere reads and batch ACK independent, settles only exact selections and reopens an immutable receipt', async () => {
    const f = await fixture()
    await f.append('A'); await f.append('B'); await f.append('C', { replyTo: 'source' })
    const batch = await f.client.checkDeliveries({ ...f.auth, limit: 3 })
    await f.client.ackDeliveryBatch({ ...f.auth, generation: batch.generation, readerRun: batch.readerRun })
    expect((await f.client.readMessage({ messageId: 'A' }))?.envelope.body).toBe('Original A')
    for (const mid of ['A', 'B', 'C']) expect((await f.queue.readByMessageId(mid))?.notification?.state).toBe('pending')
    const receipt = await f.mark(['C', 'A', 'C'])
    expect(receipt).toMatchObject({ ...reader, items: ['A', 'C'].map(messageId => ({ messageId, alreadyHandled: false, reminder: 'stopped' })) })
    const reopened = new DurableAgentMuxMessageQueue(f.queue.path)
    expect(await reopened.inspectInboxHandled('recipient', 'handled')).toEqual(receipt)
    expect(await reopened.inspectInboxHandled('sender', 'handled')).toBeNull()
    expect(await f.mark(['A', 'C'])).toEqual(receipt)
    await expect(f.mark(['B'])).rejects.toMatchObject({ code: 'A2A_NOTIFICATION_CONFLICT' })
    expect((await f.mark(['A'], 'later')).items[0]).toMatchObject({ handledAt: receipt.at, alreadyHandled: true })
    expect(await f.queue.readMessageReminderCoverage({ agentSessionId: 'recipient', runId: reader.readerRun.runId, sourceMessageId: 'source', messageId: 'C' },
      { sourceRuns: [reader.readerRun.runId], automatic: 'idle-queue' })).toBe('independent')
    await f.append('D')
    expect((await reopened.prepareNotification(prepare('fresh')))?.messageIds).toEqual(['B', 'D'])
    expect((await f.client.checkDeliveries({ ...f.auth, limit: 5 })).messages.map(m => m.envelope.messageId)).toEqual(['D'])
    expect(await reopened.readByMessageId('A')).toMatchObject({ envelope: { body: 'Original A' }, notification: { handledAt: receipt.at } })
    const params = { operationId: 'handled', messageIds: ['A', 'C'] }
    for (const patch of [{ consumerId: 'sender' }, { operationId: 'wrong' }, { items: [] }, { items: receipt.items.slice(1) },
      { items: [...receipt.items, receipt.items[0]] }, { readerRun: {} }])
      expect(() => parseRpcNativeResult('message.inbox.handled', { ...receipt, ...patch }, params, f.credentials)).toThrow()
  })

  it('rejects an entire mixed selection, stale readers, foreign recipients, business and non-reference originals', async () => {
    const f = await fixture()
    await f.append('A')
    await f.append('foreign', { recipient: { kind: 'agent-session', agentSessionId: 'other' }, recipientSessionId: 'other', recipientRunId: 'run-other' })
    await f.append('business', { application: { schema: 'review.v1', data: { key: 'value' } } })
    await f.append('direct', {}, false)
    await f.append('unrelated-run', { recipientRunId: 'not-resumed' })
    await f.append('old-epoch', { recipientInputEpoch: 'old' })
    const before = await f.queue.readJournal()
    for (const list of [[], Array(101).fill('A'), ...['missing', 'foreign', 'business', 'direct', 'unrelated-run', 'old-epoch'].map(id => ['A', id])])
      await expect(f.mark(list)).rejects.toThrow()
    for (const change of [{ readerRun: { runId: 'old' } }, { capability: 'forged' }, { callerAgentSessionId: 'sender' }])
      await expect(f.client.markInboxHandled({ ...f.auth, operationId: 'handled', messageIds: ['A'], ...change })).rejects.toThrow()
    expect(await f.inspect()).toBeNull()
    expect(await f.queue.readJournal()).toEqual(before)
    expect((await f.queue.readByMessageId('A'))?.notification?.state).toBe('pending')
    expect((await f.mark(['A'])).items[0]?.reminder).toBe('stopped')
  })

  it('releases frozen mixed batches before claim, fences a late claimant and preserves explicit notification', async () => {
    const f = await fixture()
    await f.append('A'); await f.append('B')
    const frozen = (await f.queue.prepareNotification(prepare('frozen')))!
    expect(frozen.messageIds).toEqual(['A', 'B'])
    expect((await f.mark(['A'])).items[0]).toMatchObject({ reminder: 'stopped', notificationId: 'frozen' })
    const claim = vi.fn(async () => true)
    await expect(f.queue.withUncontrolledInputClaim(frozen.key, claim, undefined, 'frozen')).rejects.toMatchObject({ code: 'A2A_NOTIFICATION_CONFLICT' })
    expect(claim).not.toHaveBeenCalled()
    expect((await f.queue.readNotification('frozen'))?.state).toBe('not-applied')
    expect((await f.queue.readByMessageId('B'))?.notification).toEqual({ state: 'pending' })
    expect((await f.queue.prepareNotification(prepare('new')))?.messageIds).toEqual(['B'])
    expect(await f.queue.prepareNotification({ agentSessionId: 'recipient', notificationId: 'manual', condition, messageIds: ['A'] })).toMatchObject({ mode: 'steer' })
    await f.queue.recordNotificationResult('manual', 'submitted')
    expect((await f.queue.readByMessageId('A'))?.notification).toMatchObject({ state: 'submitted', notificationId: 'manual', handledAt: expect.any(Number) })
    expect((await f.mark(['A'], 'again')).items[0]).toMatchObject({ reminder: 'submitted', alreadyHandled: true })
  })

  it.each(['submitted', 'unconfirmed'] as const)('orders a concurrent manual %s notice independently from the automatic batch', async state => {
    const f = await fixture()
    await f.append('A'); await f.append('B')
    const frozen = (await f.queue.prepareNotification(prepare('automatic')))!
    await f.queue.prepareNotification({ agentSessionId: 'recipient', notificationId: 'manual', condition, messageIds: ['A'] })
    const manual = await f.queue.recordNotificationResult('manual', state)
    const receipt = await f.mark(['A'])
    const reopened = new DurableAgentMuxMessageQueue(f.queue.path)
    const claim = vi.fn(async () => true)
    await expect(reopened.withUncontrolledInputClaim(frozen.key, claim, undefined, 'automatic')).rejects.toMatchObject({ code: 'A2A_NOTIFICATION_CONFLICT' })
    expect(claim).not.toHaveBeenCalled()
    expect(await reopened.readNotification('manual')).toEqual(manual)
    expect(receipt.items[0]).toMatchObject({ notificationId: 'manual', reminder: state === 'submitted' ? 'submitted' : 'in-flight' })
    expect((await reopened.prepareNotification(prepare('replacement')))?.messageIds).toEqual(['B'])
    if (state === 'unconfirmed') await reopened.recordNotificationResult('manual', 'not-applied')
    await reopened.recordNotificationResult('replacement', 'submitted')
    expect(await reopened.hasPendingNotification('recipient')).toBe(false)
  })

  it('looks up only live ownership by MID and the exact released notice as unrelated history grows', async () => {
    const f = await fixture()
    const samples = []
    for (const n of [0, 24]) {
      for (let i = 0; i < n; ++i) {
        const mid = 'prior-' + i
        await f.append(mid)
        await f.queue.prepareNotification(prepare('old-' + i))
        await f.queue.recordNotificationResult('old-' + i, 'submitted')
      }
      const mid = 'selected-' + n, notice = 'auto-' + n
      await f.append(mid)
      await f.queue.prepareNotification(prepare(notice))
      await f.queue.prepareNotification({ agentSessionId: 'recipient', notificationId: 'manual-' + n, condition, messageIds: [mid] })
      await f.queue.recordNotificationResult('manual-' + n, 'submitted')
      const prepared = vi.spyOn(DatabaseSync.prototype, 'prepare')
      const receipt = await f.mark([mid], 'settle-' + n)
      const reopened = new DurableAgentMuxMessageQueue(f.queue.path)
      expect(await reopened.releasedForReselection(notice)).toBe(true)
      const statements = prepared.mock.calls.map(([sql]) => sql)
      prepared.mockRestore()
      const live = statements.filter(sql => sql.includes('FROM a2a_unresolved_notification_references refs') && sql.includes('n.active=1'))
      const release = statements.filter(sql => sql.includes('$.reselected'))
      expect(live).toHaveLength(1)
      expect(release).toHaveLength(1)
      const db = new DatabaseSync(f.queue.path, { readOnly: true })
      try {
        for (const [sql, key] of [[live[0]!, mid], [release[0]!, notice]] as const) {
          const plan = db.prepare('EXPLAIN QUERY PLAN ' + sql).all(key).map(row => String(row.detail))
          expect(plan.filter(op => op.startsWith('SEARCH '))).toHaveLength(2)
          expect(plan.some(op => op.startsWith('SCAN '))).toBe(false)
        }
        expect(db.prepare('SELECT COUNT(*) AS n FROM a2a_unresolved_notification_references WHERE message_id=?').get(mid)?.n).toBe(0)
        expect((await reopened.readByMessageId(mid))?.notification).toMatchObject({ handledAt: receipt.at, state: 'submitted' })
        samples.push(statements.length)
      } finally { db.close() }
    }
    expect(samples[1]).toBeLessThanOrEqual(samples[0]!)
  }, 30_000)

  it('keeps an earlier automatic claim visible when another manual action has submitted', async () => {
    const f = await fixture()
    await f.append('A'); await f.append('B')
    const frozen = (await f.queue.prepareNotification(prepare('claimed')))!
    await f.queue.withUncontrolledInputClaim(frozen.key, async () => true, undefined, 'claimed')
    await f.queue.prepareNotification({ agentSessionId: 'recipient', notificationId: 'manual', condition, messageIds: ['A'] })
    await f.queue.recordNotificationResult('manual', 'submitted')
    const result = await f.queue.markInboxHandled({ ...reader, messageIds: ['A'], operationId: 'op' },
      async () => ({ sourceRuns: [reader.readerRun.runId] }), async key => key.kind === 'prompt' && key.submissionId === 'claimed')
    expect(result.items[0]).toMatchObject({ reminder: 'in-flight', notificationId: 'claimed' })
    expect(await f.queue.readNotification('claimed')).toEqual(frozen)
    await f.queue.recordNotificationResult('claimed', 'not-applied')
    expect((await f.queue.prepareNotification(prepare('replacement')))?.messageIds).toEqual(['B'])
  })

  it('retains an original claim, its unknown outcome and only reselects siblings after whole-input refusal', async () => {
    const f = await fixture()
    await f.append('A'); await f.append('B'); await f.append('C')
    const frozen = (await f.queue.prepareNotification(prepare('frozen')))!
    let claimed = false
    await f.queue.withUncontrolledInputClaim(frozen.key, async () => { claimed = true }, undefined, 'frozen')
    const inspect = vi.fn(async () => claimed)
    const result = await f.queue.markInboxHandled({ ...reader, messageIds: ['A', 'C'], operationId: 'op' },
      async () => ({ sourceRuns: [reader.readerRun.runId] }), inspect)
    expect(inspect).toHaveBeenCalledTimes(1)
    expect(result.items.map(item => item.reminder)).toEqual(['in-flight', 'in-flight'])
    await f.queue.recordNotificationResult('frozen', 'unconfirmed')
    expect((await f.queue.prepareNotification(prepare('next')))?.key).toEqual(frozen.key)
    await f.queue.recordNotificationResult('frozen', 'not-applied')
    expect((await f.queue.prepareNotification(prepare('next')))?.messageIds).toEqual(['B'])
  })

  it.each([true, false])('orders turn-end callback handoff with confirmation (handled first %s)', async first => {
    const f = await fixture()
    await f.append('A'); await f.append('B')
    await f.queue.prepareNotification({ agentSessionId: 'recipient', notificationId: 'stop', condition,
      turnEnd: { nativeTurnId: 'turn', hookReceiptId: 'hook' } })
    const start = vi.fn()
    if (first) await f.mark(['A'])
    expect(await f.queue.startTurnEndNotification('stop', start)).toBe(!first)
    expect(start).toHaveBeenCalledTimes(first ? 0 : 1)
    if (!first) {
      expect((await f.mark(['A'])).items[0]?.reminder).toBe('in-flight')
      await f.queue.recordNotificationResult('stop', 'submitted')
    }
    expect((await f.queue.prepareNotification(prepare('next')))?.messageIds ?? []).toEqual(first ? ['B'] : [])
  })
})

it('rolls back every handled item on storage failure and leaves the original action retryable', async () => {
  const f = await fixture()
  await f.append('A'); await f.append('B')
  const db = new DatabaseSync(f.queue.path)
  try {
    db.exec("CREATE TRIGGER decline_handled BEFORE INSERT ON a2a_handled_operations BEGIN SELECT RAISE(ABORT,'fault before receipt'); END")
    await expect(f.mark(['A', 'B'])).rejects.toThrow()
    expect(await f.inspect()).toBeNull()
    for (const mid of ['A', 'B']) expect((await f.queue.readByMessageId(mid))?.notification?.state).toBe('pending')
    db.exec('DROP TRIGGER decline_handled')
    expect((await f.mark(['A', 'B'])).items.map(i => i.alreadyHandled)).toEqual([false, false])
  } finally { db.close() }
})

it.each([1, 41])('bounds handled journal work for %i selected MIDs as other Sessions, settled history and body sizes grow', async count => {
  const f = await fixture()
  await f.queue.pendingNotificationRecipients()
  const db = new DatabaseSync(f.queue.path, { readOnly: true })
  try {
    const metrics = () => {
      const row = db.prepare('SELECT MAX(sequence) AS through, SUM(length(CAST(json AS BLOB))) AS bytes FROM records').get()!
      return { through: Number(row.through), bytes: Number(row.bytes) }
    }
    const costs = []
    for (const large of [false, true]) {
      if (large) {
        for (let i = 0; i < 24; ++i) {
          const other = 'other-' + i
          await f.append(other, { recipient: { kind: 'agent-session', agentSessionId: other }, recipientSessionId: other, recipientRunId: 'run-' + other })
          await f.append('previous-' + i)
        }
        await f.mark(Array.from({ length: 24 }, (_, i) => 'previous-' + i), 'previous')
      }
      const prefix = large ? 'b' : 'a'
      const ids = Array.from({ length: count }, (_, i) => prefix + '-' + i)
      const body = 'x'.repeat(large ? 32_768 : 1)
      for (const id of ids) await f.append(id, { body })
      const before = metrics()
      const prepared = vi.spyOn(DatabaseSync.prototype, 'prepare')
      const result = await f.mark(ids, prefix)
      const reads = prepared.mock.calls.map(([sql]) => sql).filter(sql => sql.includes('FROM messages m') && sql.includes('WHERE m.message_id=?'))
      prepared.mockRestore()
      expect(reads.length).toBeGreaterThanOrEqual(count)
      expect(reads.length).toBeLessThanOrEqual(count * 2)
      for (const sql of new Set(reads)) {
        const plan = db.prepare('EXPLAIN QUERY PLAN ' + sql).all(ids[0]!).map(row => String(row.detail))
        expect(plan.some(op => op.startsWith('SCAN '))).toBe(false)
        const row = db.prepare(sql).get(ids[0]!)!
        expect(Buffer.byteLength(JSON.stringify(row))).toBeLessThan(512)
      }
      const after = metrics()
      expect(result.items).toHaveLength(count)
      expect(after.through - before.through).toBe(count + 1)
      expect(after.bytes - before.bytes).toBeLessThan(600 * count + 512)
      const sequenceBytes = db.prepare('SELECT SUM(length(sequence)) AS n FROM records WHERE sequence>?').get(before.through)!.n
      costs.push({ reads: reads.length, payloadBytes: after.bytes - before.bytes - Number(sequenceBytes) })
      expect(await f.mark([...ids].reverse(), prefix)).toEqual(result)
      const reopened = new DurableAgentMuxMessageQueue(f.queue.path)
      expect(await reopened.inspectInboxHandled('recipient', prefix)).toEqual(result)
      expect(await reopened.prepareNotification(prepare('empty-' + prefix))).toBeNull()
      expect(await reopened.hasPendingNotification('recipient')).toBe(false)
      expect(db.prepare('SELECT COUNT(*) AS n FROM a2a_message_notifications WHERE recipient_id=? AND submitted=0').get('recipient')!.n).toBe(0)
      expect((await reopened.readByMessageId(ids[0]!))?.envelope.body).toBe(body)
      expect(metrics()).toEqual(after)
    }
    expect(costs[0]).toEqual(costs[1])
    await f.append('later')
    expect((await f.queue.prepareNotification(prepare('only-new')))?.messageIds).toEqual(['later'])
  } finally { db.close() }
}, 45_000)

it('offers timely batch guidance in the compiled message skill and read help before an automatic reminder', async () => {
  const f = await fixture()
  const env = objectCliEnvironment(f.root)
  const read = async (...args: string[]) => {
    const output = await runCompiledObjectCli(args, env)
    expect(output.code, output.stderr).toBe(0)
    return output.stdout.replace(/\s+/gu, ' ')
  }
  const guide = await read('message', '--skill')
  const example = 'amux message inbox handled --message-id A --message-id C'
  expect(guide).toContain(example)
  expect(guide).toContain('before yielding the turn')
  expect(guide).toContain('A submitted manual notice (`mode: steer`) can overlap a pending automatic reminder')
  expect(guide).toContain('Leave previews, partial reads and unresolved items alone')
  expect(guide).toContain('This leaves B and later arrivals pending')
  expect(guide).toContain('Check the latest receipt before asking again')
  expect(guide).toContain('combine the result, evidence and cleanup in one handoff')
  expect(guide).toContain('Report blockers, time-sensitive corrections')
  expect(await read('message', 'read', '--help')).toContain(example)
  expect(await read('message', 'ls', '--help')).toContain('message inbox handled')
  expect(await read('message', 'inbox', 'handled', '--help')).toContain('message inbox handled inspect')
  expect(await read('agent', 'send', '--help')).toContain('Combine routine updates')
}, 30_000)
