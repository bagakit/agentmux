import type { DatabaseSync } from 'node:sqlite'
import type { BatchApply, BatchReceipt } from '@agentmux/automation'
import type { Selection } from '@agentmux/automation/runtime'
import { AgentMuxError, continuousProgressRequestDigest as digest, type ContinuousProgressLoop } from '@agentmux/core'
import type { ContinuousProgressLoopStore } from './continuous-progress-loop-store.js'

export type BatchMutation = {
  check(loop: ContinuousProgressLoop): void
  confirm(loop: ContinuousProgressLoop, db: DatabaseSync): void
  committed(): Promise<boolean>
}
type ReceiptItem = BatchReceipt['items'][number]
type Outcome = Pick<ReceiptItem, 'status' | 'reasonCode'>
type Selected = Selection['items'][number]
type Commit = (db: DatabaseSync) => void

// No prompt, result body, user path or duplicate copy of the schedule. Item
// identity survives later revisions overwriting the owner's lastMutation.
const schema = `
  CREATE TABLE IF NOT EXISTS automation_batches (
    id TEXT PRIMARY KEY, actor TEXT NOT NULL, request TEXT NOT NULL, action TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS automation_items (
    batch TEXT NOT NULL, item TEXT NOT NULL, operation TEXT UNIQUE NOT NULL,
    basis TEXT NOT NULL, ref TEXT NOT NULL, status TEXT NOT NULL, reason TEXT,
    PRIMARY KEY (batch, item)
  );`

function conflict(): never {
  throw new AgentMuxError('Inspect the original Automation batch. Its selection or operation changed.', 'CONTROL_REQUEST_CONFLICT')
}

function lookup(db: DatabaseSync, actor: string, batchId: string, request?: string) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='automation_batches'").get()) return false
  const batch = db.prepare('SELECT actor, request FROM automation_batches WHERE id=?').get(batchId)
  if (!batch) return false
  if (batch.actor !== actor) throw new AgentMuxError('Only the original user can inspect this batch.', 'CONTROL_PERMISSION_DENIED')
  if (request && request !== batch.request) conflict()
  return true
}

function advance(db: DatabaseSync, batchId: string, item: Selected, from: string, outcome: Outcome) {
  return db.prepare('UPDATE automation_items SET status=?, reason=? WHERE batch=? AND item=? AND operation=? AND status=?')
    .run(outcome.status, outcome.reasonCode ?? null, batchId, item.itemId, item.operationId, from).changes === 1
}

export class AutomationBatches {
  private readonly active = new Set<string>()
  constructor(private readonly store: ContinuousProgressLoopStore) {}

  inspect(actor: string, batchId: string, request?: string): Promise<BatchReceipt | null> {
    return this.store.readReceipt(db => {
      if (!lookup(db, actor, batchId, request)) return null
      const rows = db.prepare('SELECT item, operation, status, reason FROM automation_items WHERE batch=? ORDER BY rowid').all(batchId)
      const active = this.active.has(batchId)
      const items = rows.map(({ item, operation, status, reason }): ReceiptItem => {
        // An accepted item waiting its turn is still pending. Only when this
        // owner stops can its durable boundary distinguish untouched work
        // from a dispatched operation whose terminal reply is unconfirmed.
        const state = active && status === 'unsubmitted' ? 'pending'
          : !active && status === 'pending' ? 'unknown' : status as ReceiptItem['status']
        return { itemId: String(item), operationId: String(operation), status: state,
          ...(reason && { reasonCode: String(reason) }) }
      })
      return { hostId: 'local', batchId, items }
    })
  }

  async apply(actor: string, input: BatchApply, select: () => Selection | undefined, authorize: () => Promise<void>,
    dispatch: (selection: Selection, item: Selected, commit: Commit) => Promise<Outcome>): Promise<BatchReceipt> {
    const { batchId } = input
    const request = digest(input)
    const prior = await this.inspect(actor, batchId, request)
    if (prior) return prior
    if (!select()) conflict()
    await authorize()
    let accepted: Selection | undefined
    try {
      await this.store.writeBatch(db => {
        if (lookup(db, actor, batchId, request)) return
        const selection = select()
        if (!selection) conflict()
        db.exec(schema)
        db.prepare('INSERT INTO automation_batches VALUES (?,?,?,?)').run(batchId, actor, request, selection.action)
        const add = db.prepare("INSERT INTO automation_items VALUES (?,?,?,?,?,'unsubmitted',NULL) ON CONFLICT(operation) DO NOTHING")
        for (const { itemId, operationId, basis, ref } of selection.items)
          if (!add.run(batchId, itemId, operationId, basis, JSON.stringify(ref)).changes) conflict()
        accepted = selection
        this.active.add(batchId)
      })
      if (accepted) {
        for (const item of accepted.items) {
          await authorize()
          await this.store.writeBatch(db => {
            if (!advance(db, batchId, item, 'unsubmitted', { status: 'pending' })) conflict()
          })
          const outcome = await dispatch(accepted, item, db => {
            if (!advance(db, batchId, item, 'pending', { status: 'confirmed' })) conflict()
          })
          // The owner alone can confirm, in the same transaction as the
          // settled mutation. A lost reply must not downgrade its evidence.
          if (outcome.status !== 'confirmed')
            await this.store.writeBatch(db => { advance(db, batchId, item, 'pending', outcome) })
        }
      }
    } finally {
      // A duplicate must never clear the original dispatcher's active mark.
      if (accepted) this.active.delete(batchId)
    }
    return await this.inspect(actor, batchId, request) ?? conflict()
  }
}
