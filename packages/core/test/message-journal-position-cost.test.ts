import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { DurableAgentMuxMessageQueue } from '../src/agent-global-message-queue.js'
import { moteDialogueInputScope, type MoteDialogueInputRoute } from '../src/mote/dialogue-contract.js'

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'journal-position-'))
  roots.push(root)
  return new DurableAgentMuxMessageQueue(join(root, 'messages.sqlite'))
}

function append(q: DurableAgentMuxMessageQueue, id: string, run = 'run', epoch?: string, recipient = 'recipient') {
  return q.append({ messageId: id, operationId: 'send-' + id, createdAt: 1,
    sender: { kind: 'agent-session', agentSessionId: 'sender' }, senderSessionId: 'sender', senderRunId: 'run-sender',
    recipient: { kind: 'agent-session', agentSessionId: recipient }, recipientSessionId: recipient, recipientRunId: run,
    ...(epoch === undefined ? {} : { recipientInputEpoch: epoch }),
    threadId: 'thread', correlationId: id, replyTo: null, workspaceId: null, body: 'x'.repeat(32768)
  }, { deliveryMode: 'reference' })
}

const identity = { hostId: 'local', moteId: 'owner' }
function route(operationId: string, roleRevision = 'main', mote = identity): MoteDialogueInputRoute {
  return { identity: mote, operationId, roleRevision, reference: { hostId: 'local', sessionId: 'a', displayWorkspaceId: 'w',
    groupId: 'g', tabId: 't', regionId: 'r' }, runtimeId: null, intentDigest: 'a'.repeat(64), admittedAt: 1,
    key: { kind: 'prompt', agentSessionId: 'a', expectedRun: { runId: 'a-1' }, submissionId: operationId } }
}

const automatic = (notificationId: string, inputEpoch?: string) => ({
  agentSessionId: 'recipient', notificationId, sourceRuns: ['run', 'retired'],
  condition: { expectedRun: { runId: 'run' }, afterSubmissionId: null, ...(inputEpoch ? { inputEpoch } : {}) }
})

/**
 * Run the actual queue statement and replay its bound SELECT against the same
 * committed cut. A temporary view counts evaluated JSON values, including ones
 * discarded by WHERE. Preparing the selected batch still validates its originals.
 */
async function measure<T>(q: DurableAgentMuxMessageQueue, operation: () => Promise<T>) {
  const db = new DatabaseSync(q.path, { readOnly: true })
  const readBytes: number[] = []
  db.function('meter', value => { readBytes.push(Buffer.byteLength(String(value))); return value })
  db.exec('CREATE TEMP VIEW records AS SELECT sequence, meter(json) AS json FROM main.records')
  const prepare = DatabaseSync.prototype.prepare
  const plans: string[][] = []
  const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql) {
    const statement = prepare.call(this, sql)
    if (!/^(SELECT|WITH)/u.test(sql) || !/FROM (a2a_unresolved_notification_references refs|mote_\w*main_input)/u.test(sql)) return statement
    for (const method of ['get', 'all'] as const) {
      const execute = statement[method].bind(statement)
      vi.spyOn(statement, method).mockImplementation(((...args: SQLInputValue[]) => {
        const actual = execute(...args)
        const plan = prepare.call(this, 'EXPLAIN QUERY PLAN ' + sql).all(...args).map(row => String(row.detail))
        plans.push(plan)
        const replay = prepare.call(db, sql)[method](...args)
        expect(replay).toEqual(actual)
        return actual
      }) as typeof statement[typeof method])
    }
    return statement
  })
  try {
    const result = await operation()
    expect(plans).toHaveLength(1)
    return { result, readBytes, plan: plans[0]! }
  } finally { spy.mockRestore(); db.close() }
}

it('skips complete eligible Run and epoch ranges in the no-gap diagnostic without reading message bodies', async () => {
  const q = await fixture()
  let n = 0
  for (const size of [3, 32]) {
    while (n < size) await append(q, 'id-' + n++, 'run', 'current')
    const check = await measure(q, () => q.excludedNotificationPosition('recipient', ['run'], 'current'))
    expect(check.result).toBe(0)
    expect(check.readBytes).toEqual([])
    expect(check.plan).toContainEqual(expect.stringMatching(/recipient_id=\? AND run_id=\? AND input_epoch>\?/u))
    expect(check.plan).toContainEqual(expect.stringMatching(/recipient_id=\? AND run_id>\?/u))
  }
})

it('seeks past unrelated epochs for the newest position and oldest bounded batch without decoding rejected bodies', async () => {
  const q = await fixture()
  await append(q, 'first', 'retired')
  for (let n = 0; n < 32; n++) await append(q, 'other-' + n, n % 2 ? 'run' : 'retired', 'other-epoch')
  const pending = await measure(q, () => q.pendingNotificationPosition('recipient', ['run', 'retired']))
  expect(pending.result).toBe(1)
  expect(pending.readBytes).toEqual([])
  await append(q, 'last')
  const batch = await measure(q, () => q.prepareNotification(automatic('notice')))
  expect(batch.result?.messageIds).toEqual(['first', 'last'])
  expect(batch.readBytes).toEqual([])
  for (const check of [pending, batch]) {
    expect(check.plan).toContainEqual(expect.stringMatching(/recipient_id=\? AND run_id=\? AND input_epoch=\? AND message_sequence>\?/u))
  }
})

it('loads only the latest exact Mote route on hit and none on miss across a growing role history', async () => {
  const q = await fixture()
  const original = route('original')
  await q.claimMoteMainInputRoute(original)
  let n = 0
  for (const size of [3, 32]) {
    while (n < size) await q.claimMoteMainInputRoute(route('route-' + n++, 'other'))
    const current = new DurableAgentMuxMessageQueue(q.path)
    for (const role of ['main', 'missing']) {
      const check = await measure(current, () => current.latestMoteMainInputRoute(identity, role))
      expect(check.result).toEqual(role === 'main' ? original : null)
      expect(check.readBytes).toHaveLength(role === 'main' ? 1 : 0)
      expect(check.plan).toContainEqual(expect.stringMatching(/PRIMARY KEY \(scope=\? AND role_revision=\?\)/u))
      expect(check.plan.some(detail => /SCAN |TEMP B-TREE/u.test(detail))).toBe(false)
    }
  }
})

it('upgrades existing positions once and accepts previous-version writes after rollback and reopen', async () => {
  const q = await fixture()
  await append(q, 'before', 'run', 'one')
  await append(q, 'no-epoch')
  for (const input of [route('z'), route('a'), route('b', 'next'), route('c', 'main', { ...identity, moteId: 'other' })]) {
    await q.claimMoteMainInputRoute(input)
  }
  const originals = await q.readJournal()
  const old = new DatabaseSync(q.path)
  try {
    old.exec(`DROP TRIGGER a2a_notification_epoch_record; DROP TRIGGER a2a_notification_epoch_relink;
      DROP INDEX a2a_notifications_by_epoch; ALTER TABLE a2a_message_notifications DROP COLUMN input_epoch;
      DROP TRIGGER mote_latest_main_record; DROP TABLE mote_latest_main_input;`)
  } finally { old.close() }
  const upgraded = new DurableAgentMuxMessageQueue(q.path)
  expect(await upgraded.pendingNotificationPosition('recipient', ['run'], 'one')).toBe(1)
  expect(await upgraded.excludedNotificationPosition('recipient', ['run'], 'one')).toBe(2)
  expect(await upgraded.latestMoteMainInputRoute(identity, 'main')).toEqual(route('a'))
  expect(await upgraded.latestMoteMainInputRoute(identity, 'next')).toEqual(route('b', 'next'))
  expect(await upgraded.readJournal()).toEqual(originals)

  // The earlier binary writes positional VALUES for routes and omits epoch in reference positions.
  const writer = new DatabaseSync(q.path)
  const first = originals[0]!
  if (first.kind !== 'message') throw new Error('Expected the original reference')
  try {
    writer.exec('BEGIN IMMEDIATE')
    const sequence = originals.length + 1
    const envelope = { ...first.envelope, messageId: 'rollback', operationId: 'send-rollback', recipientInputEpoch: 'two' }
    writer.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?, NULL, NULL)').run('rollback', 'send-rollback', sequence, 'recipient', 3)
    writer.prepare('INSERT INTO a2a_message_notifications(message_id,recipient_id,run_id,message_sequence) VALUES (?,?,?,?)')
      .run('rollback', 'recipient', 'run', sequence)
    const record = writer.prepare('INSERT INTO records VALUES (?, ?)')
    record.run(sequence, JSON.stringify({ ...first, sequence, envelope }))
    writer.prepare('INSERT INTO mote_main_input_routes VALUES (?, ?, ?)').run(moteDialogueInputScope(identity), 'rollback-route', sequence + 1)
    record.run(sequence + 1, JSON.stringify({ kind: 'mote-main-input-route', sequence: sequence + 1, route: route('rollback-route') }))
    writer.exec('COMMIT')
  } finally { writer.close() }
  const current = new DurableAgentMuxMessageQueue(q.path)
  expect(await current.pendingNotificationPosition('recipient', ['run'], 'two')).toBe(originals.length + 1)
  expect(await current.pendingNotificationPosition('recipient', ['run'])).toBe(2)
  expect((await current.prepareNotification(automatic('current', 'two')))?.messageIds).toEqual(['rollback'])
  expect(await current.latestMoteMainInputRoute(identity, 'main')).toEqual(route('rollback-route'))
  expect(await current.readMoteMainInputRoute(identity, 'z')).toEqual(route('z'))
})

it('retains restore holds, unresolved references and recipient isolation while combining different source Runs in order', async () => {
  const original = await fixture()
  await append(original, 'held', 'run', 'epoch')
  await append(original, 'held-gap', 'retired', 'old')
  const root = roots[0]!
  const cut = await original.storageRecoverySource().capture(join(root, 'cut'))
  expect(cut.gaps).toEqual([])
  const held = await original.prepareRecoveryRestore({ sourcePath: cut.members.find(m => m.id === 'journal')!.file,
    sourceMutexPath: cut.members.find(m => m.id === 'mutex')!.file, stagingPath: join(root, 'stage'),
    operationId: 'restore', expectedIncarnation: JSON.parse(cut.revision)[0] })
  const q = new DurableAgentMuxMessageQueue(held.file)
  const runs = ['run', 'retired']
  expect(await q.pendingNotificationPosition('recipient', runs, 'epoch')).toBe(0)
  expect(await q.excludedNotificationPosition('recipient', runs, 'epoch')).toBe(0)
  await append(q, 'fresh-1', 'retired', 'epoch')
  await append(q, 'fresh-2', 'run', 'epoch')
  await append(q, 'wrong-run', 'unrelated', 'epoch')
  await append(q, 'wrong-epoch', 'run', 'old')
  await append(q, 'other-recipient', 'run', 'epoch', 'other')
  expect(await q.pendingNotificationPosition('recipient', runs, 'epoch')).toBe(5)
  expect(await q.excludedNotificationPosition('recipient', runs, 'epoch')).toBe(7)
  expect((await q.prepareNotification(automatic('current', 'epoch')))?.messageIds).toEqual(['fresh-1', 'fresh-2'])
  await q.recordNotificationResult('current', 'unconfirmed', 'unknown')
  const reopened = new DurableAgentMuxMessageQueue(q.path)
  expect(await reopened.pendingNotificationPosition('recipient', runs, 'epoch')).toBe(0)
  expect(await reopened.excludedNotificationPosition('recipient', runs, 'epoch')).toBe(7)
  expect(await reopened.pendingNotificationPosition('recipient', ['unrelated'], 'epoch')).toBe(6)
})

it('never grants delivery or role authority from a position pointing at an unrelated original', async () => {
  const q = await fixture()
  await append(q, 'old-reference', 'run', 'prior')
  await q.claimMoteMainInputRoute(route('original'))
  await q.claimMoteMainInputRoute(route('unrelated', 'other'))
  const db = new DatabaseSync(q.path)
  try {
    db.exec(`UPDATE a2a_message_notifications SET input_epoch='current';
      UPDATE mote_latest_main_input SET sequence=3 WHERE role_revision='main';`)
  } finally { db.close() }
  const reopened = new DurableAgentMuxMessageQueue(q.path)
  await expect(reopened.prepareNotification(automatic('stale', 'current'))).rejects.toMatchObject({ code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' })
  expect(await reopened.readNotification('stale')).toBeNull()
  await expect(reopened.latestMoteMainInputRoute(identity, 'main')).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
  expect(await reopened.readMoteMainInputRoute(identity, 'original')).toEqual(route('original'))
  expect(await reopened.latestMoteMainInputRoute(identity, 'other')).toEqual(route('unrelated', 'other'))
  expect((await reopened.readByMessageId('old-reference'))?.envelope.recipientInputEpoch).toBe('prior')
})
