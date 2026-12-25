import { hash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { AgentMuxError, type UserContextParamsMap } from '@agentmux/core'

type Receipt = UserContextParamsMap['context.commit-scan']
type Position = Pick<Receipt, 'subscriptionId' | 'stream'>
type Page = Pick<Receipt, 'after' | 'deliveryRevision'> & Position

export function scanPosition(db: DatabaseSync, { subscriptionId, stream }: Position) {
  const row = db.prepare('SELECT through,version FROM context_scans WHERE subscription=? AND stream=?')
    .get(subscriptionId, stream)
  return { through: Number(row?.through ?? 0), version: row?.version }
}

/** The digest compares a bounded page and the original Main generation. Authorization
 * is checked separately, under the original role and the Context transaction. */
export function scanReceipt({ subscriptionId, stream, after, deliveryRevision }: Page,
  events: readonly { sequence: number }[], role: string): Receipt | null {
  if (!events.length) return null
  const version = hash('sha256', JSON.stringify([role,subscriptionId,stream,deliveryRevision,after,events.map(e => e.sequence)]))
  return { subscriptionId, stream, after, deliveryRevision, through: events.at(-1)!.sequence, count: events.length, version }
}

export function advanceScan(db: DatabaseSync, request: Receipt, role: string, currentPage: () => Receipt | null) {
  const { subscriptionId, stream, after, through, version } = request
  const current = scanPosition(db,request)
  const confirmed = { subscriptionId,stream,through }
  // Keep only a digest of the last acknowledgement. A retry must belong to
  // this Main generation and echo the entire original receipt, even after edits.
  const acknowledgement = hash('sha256', JSON.stringify([role,after,through,request.count,request.deliveryRevision,version]))
  if (current.through === through && current.version === acknowledgement) return confirmed
  const page = current.through === after && currentPage()
  if (!page || page.through !== through || page.version !== version || page.count !== request.count)
    throw new AgentMuxError('The scanned page or its checkpoint changed. Read from the current checkpoint again.', 'INVALID_CONTROL_REQUEST')
  db.prepare(`INSERT INTO context_scans(subscription,stream,through,version) VALUES (?,?,?,?)
    ON CONFLICT(subscription,stream) DO UPDATE SET through=excluded.through,version=excluded.version`)
    .run(subscriptionId,stream,through,acknowledgement)
  return confirmed
}
