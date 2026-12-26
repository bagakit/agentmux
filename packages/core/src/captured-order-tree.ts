import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { capturedOrderReference, matchesOrderReference, maxReferencedOrderIdBytes, orderNodeSource, orderRecordId, orderReferenceFields,
  type CapturedOrderMode, type OrderReferenceRow } from './captured-order-reference.js'

// node_id aliases the rowid already stored in every entry of the Session index.
export const capturedOrderTreeSchema = `
 CREATE TABLE IF NOT EXISTS captured_order_tree_nodes (
  node_id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, epoch TEXT NOT NULL,
  lane TEXT NOT NULL, position INTEGER NOT NULL, first_sequence INTEGER NOT NULL,
  record_id TEXT NOT NULL, recorded_at REAL, left_id INTEGER, right_id INTEGER, height INTEGER NOT NULL,
  FOREIGN KEY(session_id) REFERENCES captured_streams(session_id) ON DELETE CASCADE);
 CREATE INDEX IF NOT EXISTS captured_order_tree_session ON captured_order_tree_nodes(session_id);`

export type CapturedOrderRoot = number | null
export type CapturedOrderMember = {
  lane: string
  position: number
  first_sequence: number
  record_id: string
  recorded_at: number | null
}
type OrderKey = Pick<CapturedOrderMember, 'lane' | 'position' | 'first_sequence'>
export type CapturedOrderInsertion = { member: CapturedOrderMember; replace?: OrderKey | undefined }
type Floor = readonly [position: number, firstSequence: number]
type Ref = CapturedOrderRoot | Draft
type Draft = { member: CapturedOrderMember; left: Ref; right: Ref; height: number }
type Stored = CapturedOrderMember & OrderReferenceRow & { left_id: CapturedOrderRoot; right_id: CapturedOrderRoot; height: number }

function compareLanes(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function compareKeys(left: OrderKey, right: OrderKey): number {
  return compareLanes(left.lane, right.lane) || left.position - right.position || left.first_sequence - right.first_sequence
}

/** An immutable AVL. Publish returned roots in the caller's projection transaction. */
export class CapturedOrderTree {
  private readonly db: DatabaseSync
  readonly checkpoints: boolean
  private readonly id: string
  private readonly epoch: string
  private readonly read
  private readonly anchors?: WeakMap<CapturedOrderMember, number>
  private write?: StatementSync
  private match?: StatementSync

  constructor(db: DatabaseSync, id: string, epoch: string, mode: CapturedOrderMode = 'inline') {
    this.db = db
    this.id = id
    this.epoch = epoch
    this.checkpoints = mode === 'checkpoints-v1'
    if (mode !== 'inline') this.anchors = new WeakMap()
    this.read = db.prepare(`SELECT n.lane,n.position,n.first_sequence,${orderRecordId} AS record_id,n.recorded_at,
      n.left_id,n.right_id,n.height,${orderReferenceFields}
      FROM ${orderNodeSource} WHERE n.node_id=? AND n.session_id=? AND n.epoch=?`)
  }

  /** Seed a root with one node per member. Published roots are retained by the caller. */
  rebuild(members: Iterable<CapturedOrderMember>): CapturedOrderRoot {
    const sorted = [...members].sort(compareKeys)
    for (let i = 1; i < sorted.length; i++) {
      if (compareKeys(sorted[i - 1]!, sorted[i]!) === 0) throw new Error('Duplicate original captured sort key.')
    }
    const build = (start: number, end: number): { id: CapturedOrderRoot; height: number } => {
      if (start === end) return { id: null, height: 0 }
      const middle = Math.floor((start + end) / 2)
      const left = build(start, middle)
      const right = build(middle + 1, end)
      const height = 1 + Math.max(left.height, right.height)
      return { id: this.store(sorted[middle]!, left.id, right.id, height), height }
    }
    return build(0, sorted.length).id
  }

  insert(root: CapturedOrderRoot, member: CapturedOrderMember, replace?: OrderKey): number {
    return this.persist(this.insertDraft(root, { member, replace }))!
  }

  insertBatch(root: CapturedOrderRoot, changes: readonly CapturedOrderInsertion[]): CapturedOrderRoot {
    return this.persist(this.preview(root, changes))
  }

  preview(root: CapturedOrderRoot, changes: readonly CapturedOrderInsertion[]): Ref {
    let draft: Ref = root
    for (const change of changes) draft = this.insertDraft(draft, change)
    return draft
  }

  // Only for offline expansion. Include the Session index, overflow and
  // page splits, plus the rollback journal and copy-on-write cost. Count
  // the actual draft path, including ancestors with large legacy keys.
  planInline(root: CapturedOrderRoot, changes: readonly CapturedOrderInsertion[], page: number) {
    const draft = this.preview(root, changes)
    const fixed = Buffer.byteLength(this.id) * 2 + Buffer.byteLength(this.epoch) + page * 6
    function cost(ref: Ref): number {
      if (ref === null || typeof ref === 'number') return 0
      return fixed + Buffer.byteLength(ref.member.lane) + Buffer.byteLength(ref.member.record_id) +
        cost(ref.left) + cost(ref.right)
    }
    return { reserve: BigInt(2 * (cost(draft) + 4 * page)), write: () => this.persist(draft) }
  }

  private insertDraft(root: Ref, { member, replace }: CapturedOrderInsertion): Ref {
    // Crossing lanes can also turn left on a normal forward append. Mirror the
    // existing rotation only if we precede every visited key in our own lane.
    let prepend = !replace
    const insertAt = (ref: Ref): Ref => {
      if (ref === null) return { member, left: null, right: null, height: 1 }
      const node = this.node(ref)
      const order = compareKeys(member, node.member)
      const sameLane = member.lane === node.member.lane
      if (sameLane && order >= 0) prepend = false
      if (order === 0) {
        if (member.record_id !== node.member.record_id) throw new Error('Duplicate original captured sort key.')
        return member.recorded_at === node.member.recorded_at ? ref : { ...node, member }
      }
      const append = !replace && order > 0
      if ((append || prepend && sameLane) && node.height === 1 && node.left === null && node.right === null)
        return order > 0 ? { member, left: ref, right: null, height: 2 } : { member, left: null, right: ref, height: 2 }
      const left = order < 0 ? insertAt(node.left) : node.left
      const right = order > 0 ? insertAt(node.right) : node.right
      return left === node.left && right === node.right ? ref : this.balance(node.member, left, right,
        append ? 'right' : prepend && sameLane ? 'left' : undefined)
    }
    const remaining = replace ? this.remove(root, replace) : root
    if (replace && remaining === root) throw new Error('The original captured sort key to replace is unavailable.')
    return insertAt(remaining)
  }

  private remove(root: Ref, key: OrderKey): Ref {
    const removeMinimum = (node: Draft): { member: CapturedOrderMember; rest: Ref } => {
      if (node.left === null) return { member: node.member, rest: node.right }
      const { member, rest } = removeMinimum(this.node(node.left))
      return { member, rest: this.balance(node.member, rest, node.right) }
    }
    const remove = (ref: Ref): Ref => {
      if (ref === null) return null
      const node = this.node(ref)
      const order = compareKeys(key, node.member)
      if (order === 0) {
        if (node.left === null || node.right === null) return node.left ?? node.right
        const { member, rest } = removeMinimum(this.node(node.right))
        return this.balance(member, node.left, rest)
      }
      const left = order < 0 ? remove(node.left) : node.left
      const right = order > 0 ? remove(node.right) : node.right
      return left === node.left && right === node.right ? ref : this.balance(node.member, left, right)
    }
    return remove(root)
  }

  lanes(root: Ref): string[] {
    const lanes: string[] = []
    for (;;) {
      let candidate: string | undefined
      const after = lanes.at(-1)
      let ref: Ref = root
      while (ref !== null) {
        const node = this.node(ref)
        if (after === undefined || compareLanes(node.member.lane, after) > 0) {
          candidate = node.member.lane
          ref = node.left
        } else ref = node.right
      }
      if (candidate === undefined) return lanes
      lanes.push(candidate)
    }
  }

  /** Iterate in descending original order below this lane's exclusive floor. */
  *tail(root: Ref, lane: string, before?: Floor): IterableIterator<CapturedOrderMember> {
    const path: Draft[] = []
    let ref: Ref = root
    while (ref !== null || path.length > 0) {
      while (ref !== null) {
        const node = this.node(ref)
        const order = compareLanes(node.member.lane, lane)
        const belowFloor = before === undefined || (node.member.position - before[0] || node.member.first_sequence - before[1]) < 0
        if (order < 0) ref = node.right
        else if (order > 0 || !belowFloor) ref = node.left
        else {
          path.push(node)
          ref = node.right
        }
      }
      const next = path.pop()
      if (next === undefined) return
      // A caller may edit a returned member and insert it again.
      this.anchors?.delete(next.member)
      yield next.member
      ref = next.left
    }
  }

  private node(ref: Exclude<Ref, null>): Draft {
    if (typeof ref !== 'number') return ref
    const row = this.read.get(ref, this.id, this.epoch) as Stored | undefined
    if (!row) throw new Error('An original captured ordering node is unavailable.')
    if (!matchesOrderReference(row, row.record_id)) throw new Error('An original captured ordering reference is invalid.')
    const { left_id, right_id, height, target, reference: _reference, ...member } = row
    // Only unchanged members from this tree can share an older full ID.
    // Rotations carry the same object. New and revised members start inline.
    this.anchors?.set(member, target ?? ref)
    const child = (id: number | null) => id === null || (Number.isSafeInteger(id) && id > 0 && id < ref)
    if (!child(left_id) || !child(right_id) || !Number.isSafeInteger(height) || height < 1)
      throw new Error('An original captured ordering node has invalid links.')
    return { member, left: left_id, right: right_id, height }
  }

  private height(ref: Ref): number {
    return ref === null ? 0 : this.node(ref).height
  }

  private draft(member: CapturedOrderMember, left: Ref, right: Ref): Draft {
    return { member, left, right, height: 1 + Math.max(this.height(left), this.height(right)) }
  }

  private rotateLeft(member: CapturedOrderMember, left: Ref, right: Draft): Draft {
    return this.draft(right.member, this.draft(member, left, right.left), right.right)
  }

  private rotateRight(member: CapturedOrderMember, left: Draft, right: Ref): Draft {
    return this.draft(left.member, left.left, this.draft(member, left.right, right))
  }

  private balance(member: CapturedOrderMember, left: Ref, right: Ref, insertion?: 'left' | 'right'): Draft {
    const leftHeight = this.height(left)
    const rightHeight = this.height(right)
    const difference = leftHeight - rightHeight
    if (insertion === 'right' && difference === -1 && right !== null && typeof right !== 'number' &&
        typeof right.right !== 'number' && right.right?.height === leftHeight) {
      const newLeft = { member, left, right: right.left, height: rightHeight }
      return { member: right.member, left: newLeft, right: right.right, height: rightHeight + 1 }
    }
    if (insertion === 'left' && difference === 1 && left !== null && typeof left !== 'number' &&
        typeof left.left !== 'number' && left.left?.height === rightHeight) {
      const newRight = { member, left: left.right, right, height: leftHeight }
      return { member: left.member, left: left.left, right: newRight, height: leftHeight + 1 }
    }
    if (difference > 1) {
      let child = this.node(left!)
      if (this.height(child.right) > this.height(child.left)) child = this.rotateLeft(child.member, child.left, this.node(child.right!))
      return this.rotateRight(member, child, right)
    }
    if (difference < -1) {
      let child = this.node(right!)
      if (this.height(child.left) > this.height(child.right)) child = this.rotateRight(child.member, this.node(child.left!), child.right)
      return this.rotateLeft(member, left, child)
    }
    return { member, left, right, height: 1 + Math.max(leftHeight, rightHeight) }
  }

  private store(member: CapturedOrderMember, left: CapturedOrderRoot, right: CapturedOrderRoot, height: number): number {
    this.write ??= this.db.prepare(`INSERT INTO captured_order_tree_nodes
      (session_id,epoch,lane,position,first_sequence,record_id,recorded_at,left_id,right_id,height)
      VALUES (?,?,?,?,?,?,?,?,?,?)`)
    const target = this.anchors?.get(member)
    const bytes = target === undefined ? 0 : Buffer.byteLength(member.record_id)
    const reference = target !== undefined && bytes <= maxReferencedOrderIdBytes ? capturedOrderReference(target, member.record_id) : undefined
    const key = reference && reference.length < bytes ? reference : member.record_id
    const result = this.write.run(this.id, this.epoch, member.lane, member.position, member.first_sequence,
      key, member.recorded_at, left, right, height)
    const id = Number(result.lastInsertRowid)
    if (Number(result.changes) !== 1 || !Number.isSafeInteger(id) || id < 1)
      throw new Error('The original captured ordering node write is unconfirmed.')
    return id
  }

  private persist(ref: Ref): CapturedOrderRoot {
    if (ref === null || typeof ref === 'number') return ref
    // Either rotation can recreate an older subtree. A parent may follow
    // its newer child in postorder, including the left child on backfill.
    // Adjacency is only a hint. Match the entire node before reusing it.
    const { left, right, member, height } = ref
    if (typeof left === 'number' && typeof right === 'number' && left !== right) {
      const candidate = Math.max(left, right) + 1
      // Compare inside SQLite so a nonmatching historical integer outside
      // JavaScript's safe range cannot prevent publishing a healthy root.
      this.match ??= this.db.prepare(`SELECT ${orderReferenceFields} FROM ${orderNodeSource}
        WHERE n.node_id=? AND n.session_id=? AND n.epoch=? AND n.left_id=? AND n.right_id=? AND n.height=?
          AND n.lane=? AND n.position=? AND n.first_sequence=? AND ${orderRecordId}=? AND n.recorded_at IS ?`)
      const prior = Number.isSafeInteger(candidate) && this.match.get(candidate, this.id, this.epoch, left, right, height,
        member.lane, member.position, member.first_sequence, member.record_id, member.recorded_at) as OrderReferenceRow | undefined
      if (prior && matchesOrderReference(prior, member.record_id)) return candidate
    }
    return this.store(member, this.persist(left), this.persist(right), height)
  }
}
