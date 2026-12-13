import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import { DeliveryJournal } from '@agentmux/message-engine'
import { DurableAgentMuxMessageQueue as Queue } from '../src/agent-global-message-queue.js'
import { inputKeys } from '../src/agent-input-engine.js'
import { initializeInputDeliveryIndex } from '../src/agent-message-journal.js'
import { agentInputDeliveryKey, agentInputJournalKey, type AgentInputJournalEntry } from '../src/agent-input-wait.js'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

const expectedRun = { runId: 'run' }
function save(queue: Queue, submissionId: string) {
  return queue.savePromptInput({
    key: { kind: 'prompt', agentSessionId: 'recipient', expectedRun, submissionId },
    execution: 'immediate', admissionIntent: { kind: 'manual-actor', expectedRun },
    environment: { providerId: 'fixture', executorId: 'local' },
    source: { kind: 'prompt', prompt: 'original', authorHuman: true, recoveryAuthorization: 'local-human' }
  })
}

function database<T>(path: string, operation: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path)
  try { return operation(db) } finally { db.close() }
}

// A previous release still writes real control and stop records, waiting
// positions and delivery bindings. It knows nothing about retry reservations.
function previousWriter(path: string, original: AgentInputJournalEntry) {
  const key = original.intent.key, owner = agentInputJournalKey(key)
  let id = 0
  return new DeliveryJournal(inputKeys, {
    now: Date.now, newId: () => 'legacy-' + ++id,
    async transaction(body) {
      const db = new DatabaseSync(path)
      const append = (record: object) => {
        const sequence = Number(db.prepare('SELECT MAX(sequence)+1 n FROM records').get()!.n)
        db.prepare('INSERT INTO records VALUES (?, ?)').run(sequence, JSON.stringify({ ...record, sequence }))
        return sequence
      }
      try {
        db.exec('BEGIN IMMEDIATE')
        const result = await body({
          read() {
            const row = db.prepare('SELECT json FROM input_intents JOIN records ON sequence=control_sequence WHERE input_id=?').get(owner)!
            return { control: JSON.parse(String(row.json)).control }
          },
          occupied: k => !!db.prepare('SELECT 1 FROM input_intents WHERE input_id=? UNION ALL SELECT 1 FROM input_delivery_bindings WHERE delivery_id=?')
            .get(agentInputJournalKey(k), agentInputJournalKey(k)),
          appendControl(control) {
            const seq = append({ kind: 'input-control', control })
            if (control.deliveryKey) db.prepare('INSERT INTO input_delivery_bindings VALUES (?, ?)').run(agentInputJournalKey(control.deliveryKey), owner)
            db.prepare('UPDATE input_intents SET control_sequence=? WHERE input_id=?').run(seq, owner)
            if (control.state === 'enabled') db.prepare('INSERT OR IGNORE INTO input_waiting VALUES (?, ?, ?)').run(owner, key.agentSessionId, original.sequence)
            else db.prepare('DELETE FROM input_waiting WHERE input_id=?').run(owner)
          },
          readStop: () => undefined,
          appendStop(receipt) {
            const seq = append({ kind: 'input-stop', receipt })
            db.prepare('INSERT INTO input_stops VALUES (?, ?, ?, ?)').run(owner, receipt.ref.waitGeneration, receipt.cancelOperationId, seq)
          }
        })
        db.exec('COMMIT')
        return result
      } finally { db.close() }
    }
  })
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'retry-rollback-'))
  roots.push(root)
  const path = join(root, 'journal.sqlite'), queue = new Queue(path)
  const original = (await save(queue, 'original'))!, { ref } = original.control
  const gate = (await queue.authorizeInputDispatch(ref))!
  const pending = async () => (await new Queue(path).inspectInput({ key: ref.key }))!.control
  const authorize = async () => {
    const control = await pending(), key = agentInputDeliveryKey(control)
    const link = await new Queue(path).authorizeInputDispatch(control.ref, undefined, {
      key, claimsAbsent: async () => true, assertTarget: async () => {}
    })
    expect(link).toMatchObject({ ref: control.ref, deliveryKey: key })
    expect(await new Queue(path).resolveInputOwnerKey(key)).toEqual(ref.key)
  }
  return { path, queue, ref, gate, pending, authorize, original, old: previousWriter(path, original) }
}

it.each(['intact', 'paused', 'lost trigger', 'lost changes'])('protects a retry created after rollback (%s)', async mode => {
  const h = await fixture()
  if (mode === 'lost trigger') database(h.path, db => db.exec('DROP TRIGGER IF EXISTS input_retry_changed'))
  expect((await h.old.retry(h.ref, async (_, id) => id === h.gate.gateId)).kind).toBe('updated')
  if (mode === 'lost changes') database(h.path, db => db.exec('DROP TABLE IF EXISTS input_retry_changes'))
  const current = await h.pending()
  if (mode === 'paused') await h.old.stop(current.ref, 'pause', { claimed: false, settled: false })
  // A rejected intake rolls back the projection repair too. The next
  // process must still see the pending owner before its own intake check.
  for (let reopen = 0; reopen < 2; reopen++) {
    await expect(save(new Queue(h.path), current.retry!.attemptId)).rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
  }
  if (mode === 'paused') await new Queue(h.path).reenableInputWaiting(current.ref)
  await h.authorize()
})

it('uses the new generation after an old writer stops and resumes a reserved retry', async () => {
  const h = await fixture()
  const retry = (await h.queue.retryInputWaiting(h.ref, async (_, id) => id === h.gate.gateId))!
  await h.old.stop(retry, 'stop', { claimed: false, settled: false })
  expect((await h.old.resume(retry, 'author-reenable')).kind).toBe('updated')
  expect((await h.pending()).ref.waitGeneration).toBe(retry.waitGeneration + 1)
  await h.authorize()
})

it('keeps the older binding and protects the next retry created by the old writer', async () => {
  const h = await fixture()
  const retry = (await h.queue.retryInputWaiting(h.ref, async (_, id) => id === h.gate.gateId))!
  const prior = agentInputDeliveryKey(await h.pending())
  const gate = await h.old.dispatch(retry, { prepare: async () => ({}) })
  if (gate.kind !== 'authorized') throw Error('Expected the old writer to dispatch its retry')
  await h.old.retry(retry, async (_, id) => id === gate.link.gateId)
  const next = await h.pending()
  await expect(save(new Queue(h.path), next.retry!.attemptId)).rejects.toMatchObject({ code: 'AGENT_PROMPT_OPERATION_CONFLICT' })
  await h.authorize()
  expect(await new Queue(h.path).resolveInputOwnerKey(prior)).toEqual(h.ref.key)
  expect(database(h.path, db => db.prepare('SELECT * FROM input_retry_slots').all())).toEqual([])
})

it('removes the pending reservation when an older writer has already committed its binding', async () => {
  const h = await fixture()
  const retry = (await h.queue.retryInputWaiting(h.ref, async (_, id) => id === h.gate.gateId))!
  const prior = agentInputDeliveryKey(await h.pending())
  expect((await h.old.dispatch(retry, { prepare: async () => ({}) })).kind).toBe('authorized')
  await save(new Queue(h.path), 'unrelated')
  expect(await new Queue(h.path).resolveInputOwnerKey(prior)).toEqual(h.ref.key)
  expect(database(h.path, db => db.prepare('SELECT * FROM input_retry_slots').all())).toEqual([])
})

// Count JSON actually evaluated by SQLite, including records discarded in WHERE.
function refreshReads(path: string) {
  return database(path, db => {
    let visits = 0
    db.function('examined', json => { visits++; return json })
    db.exec('CREATE TEMP VIEW records AS SELECT sequence, examined(json) AS json FROM main.records')
    db.exec('BEGIN IMMEDIATE')
    initializeInputDeliveryIndex(db)
    db.exec('COMMIT')
    return visits
  })
}

it.each([64, 1024])('refreshes one changed owner among %i unrelated gates and rebuilds only once after tracker loss', async count => {
  const h = await fixture()
  database(h.path, db => {
    // Bulk seed unrelated original intakes with distinct current controls.
    db.exec('BEGIN IMMEDIATE')
    const append = db.prepare('INSERT INTO records VALUES (?, ?)')
    const index = db.prepare('INSERT INTO input_intents VALUES (?, ?, ?, ?)')
    let seq = Number(db.prepare('SELECT MAX(sequence) n FROM records').get()!.n)
    for (let i = 0; i < count; i++) {
      const key = { ...h.ref.key, submissionId: 'other-' + i }
      const intent = { ...h.original.intent, key }
      const control = { ref: { key, waitGeneration: 1 }, state: 'dispatch-authorized', gateId: 'gate-' + i, at: 2 }
      append.run(++seq, JSON.stringify({ kind: 'input-intent', sequence: seq, intent, at: 1 }))
      append.run(++seq, JSON.stringify({ kind: 'input-control', sequence: seq, control }))
      index.run(agentInputJournalKey(key), key.agentSessionId, seq - 1, seq)
    }
    db.exec('COMMIT')
  })
  await h.old.retry(h.ref, async (_, id) => id === h.gate.gateId)
  const visits = refreshReads(h.path)
  expect(visits).toBeGreaterThan(0)
  expect(visits).toBeLessThanOrEqual(8)
  expect(refreshReads(h.path)).toBe(0)

  const pending = await h.pending()
  database(h.path, db => db.exec('DROP TRIGGER input_retry_changed'))
  await h.old.stop(pending.ref, 'pause', { claimed: false, settled: false })
  await h.old.resume(pending.ref, 'author-reenable')
  expect(refreshReads(h.path)).toBeGreaterThanOrEqual(count)
  expect(refreshReads(h.path)).toBe(0)
  await h.authorize()
})
