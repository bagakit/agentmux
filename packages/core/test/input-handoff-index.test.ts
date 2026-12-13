import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import { DurableAgentMuxMessageQueue as Queue } from '../src/agent-global-message-queue.js'
import { bindAgentInputClaimStore, withAgentInputClaimLease } from '../src/agent-input-claim-lease.js'
import type { AgentInputJournalCut } from '../src/agent-input-conversation.js'
import type { AgentInputCarrier } from '../src/agent-input-handoff.js'
import { agentInputJournalKey, type AgentInputWaitRef } from '../src/agent-input-wait.js'
import { AgentMuxMemoryAgentSessionStore } from '../src/agent-session-store.js'
import { messageJournalIo } from './helpers/message-journal-io.js'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

const pty: AgentInputCarrier = { kind: 'pty', plan: { kind: 'single-phase', data: 'original\r' } }
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'handoff-index-'))
  roots.push(root)
  const path = join(root, 'journal.sqlite'), store = new AgentMuxMemoryAgentSessionStore()
  const open = () => {
    const queue = new Queue(path)
    bindAgentInputClaimStore(queue, store)
    return queue
  }
  const writer = open()
  const save = async (submissionId: string, agentSessionId = 'recipient', local = true) => {
    const expectedRun = { runId: 'run-' + agentSessionId }
    return (await writer.savePromptInput({
      key: { kind: 'prompt', agentSessionId, expectedRun, submissionId },
      execution: 'immediate', admissionIntent: { kind: 'manual-actor', expectedRun },
      environment: { providerId: 'fixture', executorId: 'local' },
      source: { kind: 'prompt', prompt: 'original', authorHuman: true,
        ...(local ? { recoveryAuthorization: 'local-human' as const } : {}) }
    }))!
  }
  const authorize = (queue: Queue, ref: AgentInputWaitRef, carrier = pty, gateId?: string, through?: AgentInputJournalCut) =>
    withAgentInputClaimLease(store, queue.queueId, ref.key, lease => queue.authorizeInputDispatch(ref, undefined,
      { key: ref.key, claimsAbsent: async () => true, assertTarget: async () => {} },
      { lease, carrier, ...(gateId ? { continueOriginalGate: gateId } : {}), ...(through ? { handoffThrough: through } : {}) }))
  const database = (run: (db: DatabaseSync) => void) => {
    const db = new DatabaseSync(path)
    try { run(db) } finally { db.close() }
  }
  return { path, open, writer, save, authorize, database }
}

it('merges waiting and newly recoverable gates in original order without authorizing historical gates', async () => {
  const h = await fixture()
  const legacy = await h.save('legacy')
  await h.authorize(h.writer, legacy.control.ref)
  h.database(db => db.exec(`DROP TRIGGER input_pending_superseded; DROP TRIGGER input_pending_stopped;
    DROP TABLE input_pending_handoffs; DROP INDEX input_stops_by_position`))
  expect((await h.open().inspectInputForHandoff(legacy.intent.key))!.entry.control.handoff).toBeDefined()
  h.database(db => expect(db.prepare("SELECT name FROM sqlite_master WHERE name='input_pending_handoffs'").get()).toBeUndefined())
  const first = await h.save('first'), other = await h.save('other', 'other'), last = await h.save('last')
  const gate = await h.authorize(h.writer, first.control.ref)
  await h.authorize(h.writer, (await h.save('foreign', 'recipient', false)).control.ref)
  await h.authorize(h.writer, (await h.save('launch')).control.ref,
    { kind: 'launch', lifecycleOperationId: 'operation', reservationId: 'reservation' })
  const reader = h.open()
  expect(await reader.readRestorablePromptInputs()).toEqual([other, last])
  const page = await reader.readRestorablePromptInputs(0, 2, undefined, true)
  expect(page.map(item => item.sequence)).toEqual([first.sequence, other.sequence])
  expect(page[0]!.handoffFrom).toEqual(page[0]!.controlPosition)
  expect(page[0]!.control.gateId).toEqual(gate!.gateId)
  expect(await reader.readRestorablePromptInputs(other.sequence, 2, undefined, true)).toEqual([last])
  expect(await reader.readRestorablePromptInputs(0, 2, 'recipient', true)).toEqual([page[0], last])
  expect((await reader.inspectInputForHandoff(legacy.intent.key))!.entry.control.handoff).toBeDefined()
})

it.each(['input_id', 'recipient_id', 'generation', 'gate_id'] as const)(
  'skips a stale handoff %s without losing the next original on a one-item page', async column => {
    const h = await fixture(), saved = await h.save('original')
    const gate = (await h.authorize(h.writer, saved.control.ref))!
    const next = await h.save('later')
    h.database(db => db.prepare(`UPDATE input_pending_handoffs SET ${column}=? WHERE gate_id=?`)
      .run(column === 'generation' ? gate.ref.waitGeneration + 1 : 'different', gate.gateId))
    const reader = h.open()
    expect(await reader.readRestorablePromptInputs(0, 1, undefined, true)).toEqual([next])
    expect(await reader.readRestorablePromptInputs(0, 1, 'different', true)).toEqual([])
    expect((await reader.inspectInputForHandoff(gate.ref.key))!.entry.control.gateId).toBe(gate.gateId)
  })

it('does not let a stale Stop guessed before a future generation revoke its later gate', async () => {
  const h = await fixture(), { control: { ref } } = await h.save('guessed')
  const future = { ...ref, waitGeneration: ref.waitGeneration + 1 }
  const guess = () => h.writer.stopInputWaiting(future, 'guessed', false)
  expect((await guess()).outcome).toBe('stale-generation')
  await h.writer.stopInputWaiting(ref, 'pause', false)
  expect(await h.writer.reenableInputWaiting(ref)).toEqual(future)
  const gate = (await h.authorize(h.writer, future))!
  const peer = h.open()
  expect((await guess()).outcome).toBe('stale-generation')
  const [saved] = await peer.readRestorablePromptInputs(0, 1, undefined, true)
  expect(saved!.handoffFrom).toBeDefined()
  expect(await h.authorize(peer, future, pty, gate.gateId, saved!.handoffFrom)).toEqual(gate)
})

it('fences a peer Stop between discovery and claim, preserving only a later explicit observation', async () => {
  const h = await fixture(), { control: { ref } } = await h.save('gate')
  const link = (await h.authorize(h.writer, ref))!
  const peer = h.open()
  const discover = () => peer.readRestorablePromptInputs(0, 1, undefined, true)
  const since = (await discover())[0]!.handoffFrom!
  const confirm = (cut: AgentInputJournalCut) => h.authorize(peer, ref, pty, link.gateId, cut)
  for (const bad of [{ ...since, queueId: 'other' }, { ...since, incarnation: 'other' },
    { ...since, sequence: since.sequence - 1 }, { ...since, sequence: since.sequence + 1 }]) {
    expect(await peer.inspectInputForHandoff(ref.key, bad)).toBeUndefined()
    expect(await confirm(bad)).toBeNull()
  }
  await h.writer.stopInputWaiting({ ...ref, waitGeneration: ref.waitGeneration + 1 }, 'future', false)
  expect(await confirm(since)).toEqual(link)
  const stop = () => h.writer.stopInputWaiting(ref, 'stop', false)
  expect((await stop()).outcome).toBe('observation-stopped')
  expect(await discover()).toEqual([])
  expect(await peer.inspectInputForHandoff(ref.key, since)).toBeUndefined()
  expect(await confirm(since)).toBeNull()
  const rejoin = (await peer.inspectInputForHandoff(ref.key))!
  await stop()
  expect(await confirm(rejoin.through)).toEqual(link)
  await h.writer.stopInputWaiting(ref, 'later', false)
  expect(await confirm(rejoin.through)).toBeNull()
})

it('skips a full stale candidate page and retires only the exact claimed gate without appending a control', async () => {
  const h = await fixture(), first = await h.save('first'), second = await h.save('second')
  const old = (await h.authorize(h.writer, first.control.ref))!
  const link = (await h.authorize(h.writer, second.control.ref))!
  const original = (await h.writer.inspectInput({ key: first.intent.key }))!
  await h.writer.stopInputWaiting(old.ref, 'stop', false)
  // Simulate a stale projection left by a writer unaware of handoff discovery.
  h.database(db => db.prepare('INSERT INTO input_pending_handoffs VALUES (?, ?, ?, ?, ?, ?)')
    .run(agentInputJournalKey(old.ref.key), 'recipient', first.sequence, old.ref.waitGeneration, original.controlPosition!.sequence, old.gateId))
  const reader = h.open(), discover = () => reader.readRestorablePromptInputs(0, 1, undefined, true)
  const before = await reader.readJournal()
  reader.retireInputHandoff(link.ref, old.gateId)
  expect((await discover())[0]!.control.gateId).toBe(link.gateId)
  reader.retireInputHandoff(link.ref, link.gateId)
  expect(await discover()).toEqual([])
  expect(await h.open().readJournal()).toEqual(before)
  expect((await reader.inspectInputForHandoff(link.ref.key))!.entry.control.gateId).toBe(link.gateId)
})

it('seeks past a held handoff prefix and batches retirements without a separate sync per hint', async () => {
  const h = await fixture(), seed = await h.save('seed')
  const gate = (await h.authorize(h.writer, seed.control.ref))!
  h.database(db => {
    db.exec('BEGIN')
    const add = db.prepare('INSERT INTO input_pending_handoffs VALUES (?, ?, ?, ?, ?, ?)')
    const record = db.prepare('INSERT INTO records VALUES (?, ?)')
    for (let i = 1; i <= 4096; i++) {
      const n = 2 + i
      record.run(n, JSON.stringify({ kind: 'input-intent', sequence: n, intent: seed.intent, at: seed.recordedAt }))
      add.run('held-' + i, 'recipient', n, 1, n, 'gate-' + i)
    }
    db.exec('COMMIT')
  })
  const frontier = await h.writer['holdRestoredInputs']('restore', 'a'.repeat(64), 'b'.repeat(64))
  const fresh = await h.save('fresh')
  const current = (await h.authorize(h.writer, fresh.control.ref))!
  const io = await messageJournalIo()
  try {
    io.target(await realpath(h.path))
    for (const recipient of [undefined, 'recipient']) {
      const read = (cut: number) => h.writer.readRestorablePromptInputs(cut, 1, recipient, true)
      io.reset()
      expect((await read(frontier))[0]!.sequence).toBe(fresh.sequence)
      const direct = io.stats()
      io.reset()
      expect((await read(0))[0]!.sequence).toBe(fresh.sequence)
      expect(io.stats().readBytes).toBeLessThanOrEqual(direct.readBytes + 16_384)
      expect(io.stats().writes).toBe(0)
    }
    io.reset()
    for (let i = 0; i < 100; i++) h.writer.retireInputHandoff(gate.ref, gate.gateId)
    h.writer.retireInputHandoff(current.ref, current.gateId)
    const through = (await h.writer.inspectInputForHandoff(current.ref.key))!.through
    expect(await h.writer.inspectInputForHandoff(current.ref.key, through)).toBeDefined()
    expect(io.stats()).toMatchObject({ writes: 0, syncs: 0 })
    expect(await h.writer.readRestorablePromptInputs(0, 1, undefined, true)).toEqual([])
  } finally { await io.close() }
})
