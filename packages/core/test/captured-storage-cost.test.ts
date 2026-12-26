import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { retainedFileBytes } from '../../../test/helpers/retained-file-bytes.mjs'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { readCapturedProcessHistory } from '../src/captured-history.js'
import { CapturedOrderTree, capturedOrderTreeSchema, type CapturedOrderMember } from '../src/captured-order-tree.js'
import { capturedOrderReference, expandCapturedOrderReferences, type CapturedOrderMode } from '../src/captured-order-reference.js'
import { conversationRevision } from '../src/conversation-stream.js'
import { AgentMuxStorageRecovery, type RecoveryManifest } from '../src/storage-recovery.js'
import { sessionRecoverySource } from '../src/storage-recovery-sources.js'
import type { AgentTimelineItem } from '../src/types.js'
import { capturedStorageRecords, capturedStorageSession, mixedToolOutput } from './helpers/captured-history-fixture.js'
import { messageJournalIo } from './helpers/message-journal-io.js'

const count = 12
const samples = ['repeated', 'mixed', 'shortMixed', 'dense', 'small'] as const

// Printable, distinct bytes. The record clears the size threshold but would
// save too little to pay for an extra index row.
function denseOutput(seed: string) {
  const alphabet = Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i)).filter(c => c !== '"' && c !== '\\')
  return Array.from({ length: 56 }, (_, i) =>
    Array.from(createHash('sha256').update(seed + '/' + i).digest(), byte => alphabet[byte % alphabet.length]).join('')).join('')
}

function records(sample: typeof samples[number]) {
  return capturedStorageRecords(count).filter(item => item.kind === 'tool_call').map(item => {
    // Same number of commits and records per page. Mixed rows have stable fields and unique values.
    const body = sample === 'small' ? '' : sample === 'repeated' ? 'result 中🙂\n'.repeat(6144)
      : sample === 'dense' ? denseOutput(item.id)
      : mixedToolOutput(item.id, sample === 'shortMixed' ? 60 : 1024)
    return { ...item, toolOutput: item.toolOutput! + body }
  })
}

// A retained object can share extents with the original. Count logical object
// bytes separately from SQLite pages and VFS traffic. Re-capture must add none.
async function capture(root: string, store: AgentMuxFileAgentSessionStore) {
  const directory = join(root, 'recovery')
  const owner = new AgentMuxStorageRecovery(directory, 'test-runtime', [sessionRecoverySource(store)])
  try {
    const generation = await owner.capture()
    expect(generation.gaps).toEqual([])
    const manifest: RecoveryManifest = JSON.parse(await readFile(join(directory, 'generations', generation.generationId + '.json'), 'utf8'))
    const database = manifest.sources[0]!.members.find(member => member.id === 'database')!
    const objects = join(directory, 'objects')
    const names = await readdir(objects)
    expect((await owner.capture()).gaps).toEqual([])
    expect((await readdir(objects)).sort()).toEqual(names.sort())
    return { file: join(objects, database.sha256), bytes: database.bytes }
  } finally { await owner.dispose() }
}

function storage(path: string) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const pages = db.prepare('SELECT page_size * (page_count - freelist_count) AS used FROM pragma_page_size, pragma_page_count, pragma_freelist_count').get()!
    const versions = db.prepare(`SELECT COUNT(*) AS total, SUM(octet_length(item_json)) AS stored,
      SUM(typeof(item_json)='text') AS texts FROM captured_record_versions`).get()!
    return { used: Number(pages.used), versions: Number(versions.total), stored: Number(versions.stored), texts: Number(versions.texts) }
  } finally { db.close() }
}

function orderStorage(path: string) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const nodes = db.prepare(`WITH RECURSIVE reachable(node_id) AS (
      SELECT root_id FROM captured_order_roots
      UNION SELECT left_id FROM captured_order_tree_nodes JOIN reachable USING(node_id)
      UNION SELECT right_id FROM captured_order_tree_nodes JOIN reachable USING(node_id)
    ) SELECT count(*) AS total, count(reachable.node_id) AS reached, sum(octet_length(n.record_id)) AS keys,
      sum(abs(coalesce(l.height,0)-coalesce(r.height,0))>1 OR
        n.height<>1+max(coalesce(l.height,0),coalesce(r.height,0))) AS invalid
      FROM captured_order_tree_nodes n LEFT JOIN reachable USING(node_id)
      LEFT JOIN captured_order_tree_nodes l ON l.node_id=n.left_id
      LEFT JOIN captured_order_tree_nodes r ON r.node_id=n.right_id`).get()!
    expect(nodes.reached, 'nodes reachable from historical roots').toBe(nodes.total)
    expect(nodes.invalid, 'stored AVL heights and balance').toBe(0)
    const tree = db.prepare(`SELECT sum(pgsize) AS bytes FROM dbstat
      WHERE name IN ('captured_order_tree_nodes','captured_order_tree_session')`).get()!
    const payload = db.prepare(`SELECT name,sum(payload) AS bytes FROM dbstat
      WHERE name IN ('captured_order_tree_session','captured_record_version','captured_exact_version') GROUP BY name`).all()
    const indexBytes = Object.fromEntries(payload.map(row => [String(row.name), Number(row.bytes)]))
    return { nodes: Number(nodes.total), recordIdBytes: Number(nodes.keys), treeBytes: Number(tree.bytes),
      orderIndexBytes: indexBytes.captured_order_tree_session!, versionIndexBytes: indexBytes.captured_record_version!,
      exactIndexBytes: indexBytes.captured_exact_version! }
  } finally { db.close() }
}

it.for(['forward', 'backfill', 'reference-backfill'])('shares a rotated subtree only when every historical fact matches (%s)', (mode, { onTestFinished }) => {
  const db = new DatabaseSync(':memory:')
  onTestFinished(() => db.close())
  db.exec("CREATE TABLE captured_streams(session_id TEXT PRIMARY KEY); INSERT INTO captured_streams VALUES ('session')")
  db.exec(capturedOrderTreeSchema)
  const reference = mode === 'reference-backfill'
  const tree = new CapturedOrderTree(db, 'session', 'epoch', reference ? 'reference-v1' : 'inline')
  const backfill = mode !== 'forward', lane = backfill ? 'journal' : ''
  const members = [1, 2, 3, 4, 5].map(first => {
    const position = backfill ? 6 - first : first
    return { lane, position, first_sequence: first, record_id: String(position).repeat(reference ? 80 : 1), recorded_at: position }
  })
  const original = members.slice(0, 3)
  // Inserting in reverse order writes the left child last. A rebuild would
  // always write the right child last, even with reversed input.
  const initial = backfill ? original.reduce<number | null>((root, item) => tree.insert(root, item), null) : tree.rebuild(original)
  const later = tree.insert(initial, members[3]!)
  const counts = db.prepare('SELECT count(*) AS total FROM captured_order_tree_nodes')
  const countNodes = () => Number(counts.get()!.total)
  const before = countNodes()
  const shared = tree.insert(later, members[4]!)
  const ordered = [...members].sort((a, b) => b.position - a.position)
  expect([...tree.tail(shared, lane)]).toEqual(ordered)
  expect(countNodes() - before, 'fifth insertion needs only a new leaf and root').toBe(2)

  const revised = { ...members[1]!, recorded_at: 20 }
  const current = tree.insert(tree.insert(later, revised), members[4]!)
  expect([...tree.tail(current, lane)]).toEqual(ordered.map(item => item === members[1] ? revised : item))
  expect([...tree.tail(initial, lane)]).toEqual([...original].sort((a, b) => b.position - a.position))

  // The fourth root no longer refers to this parent. Corruption of the
  // candidate must not prevent a healthy branch from that fourth root.
  const damage = reference
    ? "UPDATE captured_order_tree_nodes SET record_id=CAST(record_id||'x' AS BLOB) WHERE node_id=? AND typeof(record_id)='blob'"
    : 'UPDATE captured_order_tree_nodes SET position=9223372036854775807 WHERE node_id=?'
  expect(db.prepare(damage).run(initial).changes).toBe(1)
  const branch = tree.insert(later, members[4]!)
  expect([...tree.tail(branch, lane)]).toEqual(ordered)
})

function orderDatabase(path = ':memory:') {
  const db = new DatabaseSync(path)
  db.exec(`CREATE TABLE captured_streams(session_id TEXT PRIMARY KEY);
    INSERT INTO captured_streams VALUES ('session'), ('other');
    CREATE TABLE captured_order_roots(through_sequence INTEGER PRIMARY KEY, root_id INTEGER);
    ${capturedOrderTreeSchema}`)
  return db
}

function longMember(first: number): CapturedOrderMember {
  return { lane: '', position: first, first_sequence: first, record_id: 'tool_' + String(first).padStart(159, 'x'), recorded_at: first }
}

it('mixes inline and one-hop IDs across moves and restores every original cut in bounded batches', ({ onTestFinished }) => {
  const db = orderDatabase()
  onTestFinished(() => db.close())
  const nodes = () => db.prepare('SELECT * FROM captured_order_tree_nodes ORDER BY node_id').all()
  const members = new Map<number, CapturedOrderMember>()
  const cuts: { root: number; expected: CapturedOrderMember[] }[] = []
  function append(item: CapturedOrderMember, mode?: CapturedOrderMode, move = false) {
    const tree = new CapturedOrderTree(db, 'session', 'epoch', mode)
    const root = tree.insert(cuts.at(-1)?.root ?? null, item, move ? members.get(item.first_sequence) : undefined)
    members.set(item.first_sequence, item)
    cuts.push({ root, expected: [...members.values()].sort((a, b) =>
      a.lane.localeCompare(b.lane) || b.position - a.position || b.first_sequence - a.first_sequence) })
  }
  const verify = () => {
    const reader = new CapturedOrderTree(db, 'session', 'epoch')
    for (const { root, expected } of cuts)
      expect(reader.lanes(root).flatMap(lane => [...reader.tail(root, lane)])).toEqual(expected)
  }
  append({ ...longMember(1), record_id: '1:12:abcd' })
  for (let i = 2; i <= 8; i++) append(longMember(i))
  const original = nodes()
  expect(original.every(row => typeof row.record_id === 'string')).toBe(true)
  for (let i = 9; i <= 24; i++) append(longMember(i), 'reference-v1')
  append({ ...longMember(6), recorded_at: null }, 'reference-v1')
  append({ ...longMember(8), lane: 'journal', position: 3 }, 'reference-v1', true)
  const mixed = nodes()
  expect(mixed.slice(0, original.length)).toEqual(original)
  expect(mixed.some(row => row.record_id instanceof Uint8Array)).toBe(true)
  append(longMember(25))
  expect(nodes().slice(mixed.length).every(row => typeof row.record_id === 'string')).toBe(true)
  verify()

  expect(() => expandCapturedOrderReferences(db, null, 1)).toThrow(/transaction/)
  const before = nodes()
  db.exec('BEGIN IMMEDIATE')
  const first = expandCapturedOrderReferences(db, null, before.length - mixed.length)
  expect(first).toEqual({ throughNodeId: before[mixed.length]!.node_id, expanded: 0, done: false })
  db.exec('COMMIT')
  const second = mixed.filter(row => row.record_id instanceof Uint8Array).at(-2)!
  for (const [when, action] of [['BEFORE', 'SELECT RAISE(IGNORE)'],
    ['AFTER', "UPDATE captured_order_tree_nodes SET record_id='wrong' WHERE node_id=OLD.node_id"]]) {
    db.exec(`CREATE TRIGGER hold_reference ${when} UPDATE ON captured_order_tree_nodes
      WHEN OLD.node_id=${second.node_id} AND typeof(OLD.record_id)='blob' BEGIN ${action}; END; BEGIN IMMEDIATE`)
    expect(() => expandCapturedOrderReferences(db, first.throughNodeId, mixed.length)).toThrow(/unconfirmed/)
    db.exec('ROLLBACK; DROP TRIGGER hold_reference')
    expect(nodes()).toEqual(before)
  }
  verify()
  let cursor = first.throughNodeId!, expanded = 0
  for (;;) {
    db.exec('BEGIN IMMEDIATE')
    const batch = expandCapturedOrderReferences(db, cursor, 9)
    db.exec('COMMIT')
    expect(cursor - batch.throughNodeId!).toBeLessThanOrEqual(9)
    expanded += batch.expanded
    if (batch.done) break
    expect(batch.throughNodeId).toBeLessThan(cursor)
    cursor = batch.throughNodeId!
  }
  expect(expanded).toBe(before.filter(row => row.record_id instanceof Uint8Array).length)
  expect(nodes()).toEqual(before.map(row => ({ ...row, record_id: members.get(Number(row.first_sequence))!.record_id })))
  verify()
})

it('refuses mismatched, malformed, chained or missing IDs on read and expansion', ({ onTestFinished }) => {
  const db = orderDatabase()
  onTestFinished(() => db.close())
  const tree = new CapturedOrderTree(db, 'session', 'epoch', 'reference-v1')
  let root: number | null = null
  for (let i = 1; i <= 24; i++) root = tree.insert(root, longMember(i))
  const copy = db.prepare(`SELECT node_id, CAST(substr(record_id,3) AS INTEGER) AS target
    FROM captured_order_tree_nodes WHERE typeof(record_id)='blob' ORDER BY node_id DESC LIMIT 1`).get()!
  const id = Number(copy.node_id), target = Number(copy.target)
  const read = () => [...new CapturedOrderTree(db, 'session', 'epoch').tail(id, '')]
  const original = read()
  const faults = [
    ...["session_id='other'", "epoch='other'", 'first_sequence=first_sequence+1', "lane='other'",
      'position=position+1', 'recorded_at=NULL', "record_id='other'", "record_id=x'3132'"]
      .map(field => `UPDATE captured_order_tree_nodes SET ${field} WHERE node_id=${target}`),
    `DELETE FROM captured_order_tree_nodes WHERE node_id=${target}`,
    `UPDATE captured_order_tree_nodes SET record_id=x'' WHERE node_id=${id}`,
    `UPDATE captured_order_tree_nodes SET record_id=CAST(record_id||'0' AS BLOB) WHERE node_id=${id}`,
    `UPDATE captured_order_tree_nodes SET record_id=CAST('1:0'||substr(record_id,3) AS BLOB) WHERE node_id=${id}`
  ]
  for (const fault of faults) {
    db.exec('BEGIN IMMEDIATE; ' + fault)
    expect(read, fault).toThrow(/reference/)
    expect(() => expandCapturedOrderReferences(db, id + 1, 1), fault).toThrow(/reference/)
    db.exec('ROLLBACK')
  }
  // Even an exact original in a newer branch cannot be the source of a copy.
  db.exec('BEGIN IMMEDIATE')
  const anchor = db.prepare('SELECT record_id FROM captured_order_tree_nodes WHERE node_id=?').get(target)!
  const clone = db.prepare(`INSERT INTO captured_order_tree_nodes SELECT NULL,session_id,epoch,lane,position,
    first_sequence,record_id,recorded_at,left_id,right_id,height FROM captured_order_tree_nodes WHERE node_id=?`).run(target)
  db.prepare('UPDATE captured_order_tree_nodes SET record_id=? WHERE node_id=?')
    .run(capturedOrderReference(Number(clone.lastInsertRowid), String(anchor.record_id)), id)
  expect(read).toThrow(/reference/)
  db.exec('ROLLBACK')
  expect(read()).toEqual(original)
})

it('keeps member references private when a reader changes an item for a new batch', ({ onTestFinished }) => {
  const db = orderDatabase()
  onTestFinished(() => db.close())
  const tree = new CapturedOrderTree(db, 'session', 'epoch', 'reference-v1')
  const items = [1, 2, 3].map(longMember)
  const initial = tree.rebuild(items)
  const member = [...tree.tail(initial, '')][1]!
  member.recorded_at = null
  const edited = tree.insertBatch(initial, [{ member }, { member: longMember(4) }])
  expect([...tree.tail(edited, '')]).toEqual([longMember(4), items[2], member, items[0]])
  expect([...tree.tail(initial, '')]).toEqual([...items].reverse())
})

it('checks newer references before an earlier batch could conceal a chain', ({ onTestFinished }) => {
  const db = orderDatabase()
  onTestFinished(() => db.close())
  const member = longMember(1)
  const insert = db.prepare(`INSERT INTO captured_order_tree_nodes (session_id,epoch,lane,position,first_sequence,record_id,height)
    VALUES ('session','epoch','',1,1,?,1)`)
  const source = Number(insert.run(member.record_id).lastInsertRowid)
  const copy = Number(insert.run(capturedOrderReference(source, member.record_id)).lastInsertRowid)
  insert.run(capturedOrderReference(copy, member.record_id))
  db.exec('BEGIN IMMEDIATE')
  expect(() => expandCapturedOrderReferences(db, null, 1)).toThrow(/reference/)
  db.exec('ROLLBACK')
  db.exec('BEGIN IMMEDIATE')
  expect(expandCapturedOrderReferences(db, source, 1)).toEqual({ throughNodeId: source, expanded: 0, done: true })
  db.exec('ROLLBACK')
})

it('keeps oversized UTF-8 IDs and IDs shorter than their reference inline', ({ onTestFinished }) => {
  const db = orderDatabase()
  onTestFinished(() => db.close())
  const tree = new CapturedOrderTree(db, 'session', 'epoch', 'reference-v1')
  const prefix = '中'.repeat(1365)
  const items = Array.from({ length: 16 }, (_, i) => longMember(i + 1))
  items[1]!.record_id = prefix + 'a'
  items[3]!.record_id = prefix + 'bc'
  items[5]!.record_id = 'tiny'
  const root = items.reduce<number | null>((ref, item) => tree.insert(ref, item), null)
  const byRecord = db.prepare(`SELECT count(*) copies, sum(typeof(record_id)='blob') refs
    FROM captured_order_tree_nodes WHERE first_sequence=?`)
  expect(byRecord.get(2)?.refs).toBeGreaterThan(0)
  for (const first of [4, 6]) {
    expect(byRecord.get(first)?.copies).toBeGreaterThan(1)
    expect(byRecord.get(first)?.refs).toBe(0)
  }
  expect([...tree.tail(root, '')]).toEqual([...items].reverse())
})

it('reduces repeated order IDs without rewriting old roots or charging replay', async ({ task, onTestFinished }) => {
  const probe = await messageJournalIo()
  onTestFinished(() => probe.close())
  const items = Array.from({ length: 128 }, (_, i) => longMember(i + 1))
  async function measure(mode: CapturedOrderMode) {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'amux-order-id-')))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const path = join(dir, 'history.sqlite'), db = orderDatabase(path)
    probe.target(path)
    let write, replay, initialBytes, retainedBytes, types
    try {
      initialBytes = await retainedFileBytes(dir)
      const publish = db.prepare('INSERT INTO captured_order_roots VALUES (?,?)')
      let root: number | null = null
      probe.reset()
      for (const item of items) {
        db.exec('BEGIN IMMEDIATE')
        root = new CapturedOrderTree(db, 'session', 'epoch', mode).insert(root, item)
        publish.run(item.first_sequence, root)
        db.exec('COMMIT')
      }
      write = probe.stats()
      retainedBytes = await retainedFileBytes(dir)
      probe.reset()
      expect(new CapturedOrderTree(db, 'session', 'epoch', mode).insert(root, items.at(-1)!)).toBe(root)
      replay = probe.stats()
      types = db.prepare("SELECT sum(typeof(record_id)='text') AS full FROM captured_order_tree_nodes").get()!
    } finally { db.close() }
    expect(await retainedFileBytes(dir)).toBe(retainedBytes)
    const { nodes, recordIdBytes, treeBytes } = orderStorage(path)
    const reopened = new DatabaseSync(path, { readOnly: true })
    try {
      probe.reset()
      const roots = reopened.prepare('SELECT through_sequence,root_id FROM captured_order_roots ORDER BY through_sequence').all()
      expect(roots.length).toBe(items.length)
      const reader = new CapturedOrderTree(reopened, 'session', 'epoch')
      for (const [i, row] of roots.entries()) {
        expect(row.through_sequence).toBe(i + 1)
        expect([...reader.tail(Number(row.root_id), '')]).toEqual(items.slice(0, i + 1).reverse())
      }
      const read = probe.stats()
      expect(write.failures + read.failures).toBe(0)
      expect(write.writeBytes).toBeGreaterThan(0)
      expect(read.readBytes).toBeGreaterThan(0)
      expect(replay).toMatchObject({ failures: 0, writeBytes: 0, syncs: 0 })
      return { nodes, full: Number(types.full), recordIdBytes, treeBytes, initialBytes, retainedBytes,
        writeBytes: write.writeBytes, appendReadBytes: write.readBytes, replayWriteBytes: replay.writeBytes,
        historyReadBytes: read.readBytes, syncs: write.syncs }
    } finally { reopened.close() }
  }
  const inline = await measure('inline'), compact = await measure('reference-v1')
  Object.assign(task.meta, { inline, compact })
  expect(inline.full).toBe(inline.nodes)
  expect(compact.nodes).toBe(inline.nodes)
  expect(compact.full).toBe(items.length)
  expect(compact.recordIdBytes).toBeLessThan(inline.recordIdBytes / 3)
  expect(compact.treeBytes).toBeLessThan(inline.treeBytes * 0.65)
  expect(compact.retainedBytes).toBeLessThan(inline.retainedBytes)
  expect(compact.writeBytes).toBeLessThanOrEqual(inline.writeBytes)
  expect(compact.syncs).toBe(inline.syncs)
})

it('keeps the original commit but withholds the new root when a sibling disappeared', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'amux-order-damage-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'sessions.sqlite'), store = new AgentMuxFileAgentSessionStore(path)
  const session = capturedStorageSession(root), id = session.agentSessionId
  await store.compareAndSwap(null, session)
  const tools = capturedStorageRecords(9).filter(item => item.kind === 'tool_call')
  const append = (item: AgentTimelineItem) => store.applyTimelineMutation({ type: 'append', agentSessionId: id, item })
  for (const item of tools.slice(0, 8)) await append(item)
  const db = new DatabaseSync(path)
  onTestFinished(() => db.close())
  const missing = db.prepare(`DELETE FROM captured_order_tree_nodes WHERE node_id=(
    SELECT n.left_id FROM captured_order_roots r JOIN captured_order_tree_nodes n ON n.node_id=r.root_id
    WHERE r.session_id=? AND r.through_sequence=8)`).run(id)
  expect(missing.changes).toBe(1)
  const warn = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
  onTestFinished(() => { warn.mockRestore() })
  const last = tools[8]!
  const commit = await append(last)
  expect(commit.position.sequence).toBe(9)
  expect(db.prepare('SELECT root_id FROM captured_order_roots WHERE through_sequence=9').get()).toBeUndefined()
  expect(warn).toHaveBeenCalledWith(expect.any(String), { code: 'AGENT_CONVERSATION_CAPTURE_ORDER_UNAVAILABLE' })
  const reader = new AgentMuxFileAgentSessionStore(path)
  expect((await reader.readCapturedHistory(id, { recordId: last.id })).records[0]?.item).toEqual(last)
})

it('bounds sequential order growth and reopens every root after reverse journal inserts', async ({ task, onTestFinished }) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amux-order-cost-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'sessions.sqlite'), store = new AgentMuxFileAgentSessionStore(path)
  const session = capturedStorageSession(root), id = session.agentSessionId
  await store.compareAndSwap(null, session)
  const sequential = 128, mixed = 8
  const fixtures = capturedStorageRecords(sequential + mixed)
  const tools = fixtures.filter(item => item.kind === 'tool_call').map(item => ({
    ...item, id: `${item.id}/${createHash('sha512').update(item.id).digest('hex')}`
  }))
  const inputs = fixtures.filter(item => item.kind === 'user_message').slice(sequential).reverse()
  const append = (item: AgentTimelineItem) => store.applyTimelineMutation({ type: 'append', agentSessionId: id, item })
  const items = tools.slice(0, sequential)
  const probe = await messageJournalIo()
  onTestFinished(() => probe.close())
  const initial = storage(path)
  const initialBytes = await retainedFileBytes(root)
  probe.target(path)
  probe.reset()
  for (const item of items) expect((await append(item)).changed).toBe(true)
  const written = probe.stats()
  const growth = orderStorage(path), usedPageBytes = storage(path).used - initial.used
  const retainedBytes = await retainedFileBytes(root)
  probe.reset()
  const replay = await append(items.at(-1)!)
  const replayed = probe.stats()
  expect(replay.changed).toBe(false)
  expect(replayed).toMatchObject({ failures: 0, writeBytes: 0, syncs: 0 })
  expect(await retainedFileBytes(root)).toBe(retainedBytes)
  expect(retainedBytes - initialBytes).toBeLessThanOrEqual(usedPageBytes)
  expect(orderStorage(path)).toEqual(growth)
  for (const [index, input] of inputs.entries()) {
    items.push({ ...input, inputOrigin: { queueId: 'original', incarnation: 'journal', sequence: mixed - index },
      inputRef: { kind: 'prompt', agentSessionId: id, expectedRun: session.run, submissionId: input.id },
      inputSubmission: { status: 'waiting', observation: 'owned' } }, tools[sequential + index]!)
  }
  for (const item of items.slice(sequential)) expect((await append(item)).changed).toBe(true)
  expect(orderStorage(path).nodes).toBeGreaterThan(growth.nodes)
  const reader = new AgentMuxFileAgentSessionStore(path)
  const expected = items.map((item, index) => ({
    item, sequence: index + 1, firstSequence: index + 1, revision: conversationRevision(item)
  }))
  probe.reset()
  for (let through = 1; through <= items.length; through++) {
    const page = await reader.readCapturedHistory(id, { epoch: replay.stream.epoch, throughSequence: through,
      order: { through, before: [] }, limit: items.length })
    expect(page.stream.sequence).toBe(through)
    expect(page.more).toBe(false)
    expect(page.records).toEqual(expected.slice(0, through).sort((left, right) => right.item.createdAt - left.item.createdAt))
  }
  const read = probe.stats()
  expect(written.failures + read.failures).toBe(0)
  expect(written.writeBytes).toBeGreaterThan(0)
  expect(read.readBytes).toBeGreaterThan(0)
  Object.assign(task.meta, { orderCost: { ...growth, usedPageBytes, initialBytes, retainedBytes, appendReadBytes: written.readBytes,
    writeBytes: written.writeBytes, syncs: written.syncs, replayWriteBytes: replayed.writeBytes, historyReadBytes: read.readBytes } })
  // Index payload avoids page rounding. At this scale Session + rowid needs at
  // most five extra bytes (header and rowid). Version keys also have a sequence,
  // long record ID and, for exact reads, the 64-byte revision.
  const keys = tools.slice(0, sequential).reduce((sum, item) => sum + Buffer.byteLength(id) + Buffer.byteLength(item.id), 0)
  expect(growth.orderIndexBytes, 'one node ID per ordering index entry').toBeLessThanOrEqual(growth.nodes * (Buffer.byteLength(id) + 5))
  expect(growth.versionIndexBytes, 'version index payload').toBeLessThanOrEqual(keys + sequential * 12)
  expect(growth.exactIndexBytes, 'exact index payload').toBeLessThanOrEqual(keys + sequential * (64 + 12))
  expect(growth.nodes, 'path copies for sequential appends').toBeLessThanOrEqual(sequential * 5)
  expect(growth.treeBytes).toBeLessThanOrEqual(168 * 1024)
  expect(written.writeBytes).toBeLessThan(25 * 1024 * 1024)
  expect(written.readBytes).toBeLessThan(32 * 1024 * 1024)
  expect(read.readBytes).toBeLessThan(48 * 1024 * 1024)
})

it.for(['forward', 'backfill', 'backfill-only'])('shares historical order nodes across journaled inputs and tools (%s)', async (mode, { task, onTestFinished }) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amux-order-journal-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'sessions.sqlite'), store = new AgentMuxFileAgentSessionStore(path)
  const session = capturedStorageSession(root), id = session.agentSessionId
  await store.compareAndSwap(null, session)
  const items: AgentTimelineItem[] = []
  const backfill = mode !== 'forward'
  const fixtures = capturedStorageRecords(mode === 'backfill-only' ? 128 : backfill ? 64 : 32)
  const inputs = fixtures.filter(item => item.kind === 'user_message')
  const tools = fixtures.filter(item => item.kind === 'tool_call')
  for (let i = 0; i < inputs.length; i++) {
    const sequence = backfill ? inputs.length - i : i + 1
    const item = inputs[sequence - 1]!
    const recordId = backfill ? `${item.id}/${createHash('sha512').update(item.id).digest('hex')}` : item.id
    items.push({ ...item, id: recordId, inputOrigin: { queueId: 'original', incarnation: 'journal', sequence },
      inputRef: { kind: 'prompt', agentSessionId: id, expectedRun: session.run, submissionId: recordId },
      inputSubmission: { status: 'waiting', observation: 'owned' } })
    if (!backfill || (mode === 'backfill' && i % 8 === 0)) items.push(tools[i]!)
  }
  const append = (item: AgentTimelineItem) => store.applyTimelineMutation({ type: 'append', agentSessionId: id, item })
  const probe = await messageJournalIo()
  onTestFinished(() => probe.close())
  const initialBytes = await retainedFileBytes(root)
  probe.target(path)
  probe.reset()
  for (const item of items) expect((await append(item)).changed).toBe(true)
  const write = probe.stats()
  const growth = orderStorage(path)
  const retainedBytes = await retainedFileBytes(root)
  probe.reset()
  const replay = await append(items.at(-1)!)
  expect(replay.changed).toBe(false)
  const replayed = probe.stats()
  expect(replayed).toMatchObject({ failures: 0, writeBytes: 0, syncs: 0 })
  expect(await retainedFileBytes(root)).toBe(retainedBytes)
  const reader = new AgentMuxFileAgentSessionStore(path)
  probe.reset()
  for (let through = 1; through <= items.length; through++) {
    const page = await reader.readCapturedHistory(id, { epoch: replay.stream.epoch, throughSequence: through,
      order: { through, before: [] }, limit: items.length })
    expect(page.stream.sequence).toBe(through)
    expect(page.more).toBe(false)
    // The fixture's clocks follow each source's original order, independent of delivery.
    expect(page.records.map(record => record.item)).toEqual(items.slice(0, through).sort((a, b) => b.createdAt - a.createdAt))
  }
  const read = probe.stats()
  Object.assign(task.meta, { growth, write, read, initialBytes, retainedBytes, replayWriteBytes: replayed.writeBytes })
  expect(write.failures + read.failures).toBe(0)
  expect(write.writeBytes).toBeGreaterThan(0)
  expect(read.readBytes).toBeGreaterThan(0)
  // Use the same path-copy and I/O budgets for 128 reverse inputs as for
  // 128 forward tools. Count the repeated UTF-8 keys without page rounding.
  expect(growth.nodes).toBeLessThanOrEqual(items.length * (backfill ? 5 : 4.5))
  if (mode === 'backfill-only') {
    const keys = items.reduce((sum, item) => sum + Buffer.byteLength(item.id), 0)
    expect(growth.recordIdBytes).toBeLessThanOrEqual(keys * 5)
    expect(write.writeBytes).toBeLessThan(25 * 1024 * 1024)
    expect(write.readBytes).toBeLessThan(32 * 1024 * 1024)
    expect(read.readBytes).toBeLessThan(48 * 1024 * 1024)
  }
})

it('measures committed tool results and reads the complete original page through a fresh FileStore', async ({ task }) => {
  const benchmark: Record<string, Record<string, number>> = {}
  const probe = await messageJournalIo()
  try {
    for (const sample of samples) {
      const root = await realpath(await mkdtemp(join(tmpdir(), 'amux-captured-cost-')))
      try {
        const path = join(root, 'sessions.sqlite'), store = new AgentMuxFileAgentSessionStore(path)
        const session = capturedStorageSession(root), id = session.agentSessionId
        await store.compareAndSwap(null, session)
        const items = records(sample)
        expect(items).toHaveLength(count)
        const outputBytes = items.reduce((sum, item) => sum + Buffer.byteLength(item.toolOutput), 0)
        const inputBytes = items.reduce((sum, item) => sum + Buffer.byteLength(JSON.stringify(item)), 0)
        const append = (item: typeof items[number]) => store.applyTimelineMutation({ type: 'append', agentSessionId: id, item })
        const before = storage(path)
        const initialBytes = await retainedFileBytes(root)
        probe.target(path)
        probe.reset()
        const start = performance.now()
        const commits = []
        for (const item of items) commits.push(await append(item))
        const writeMs = performance.now() - start, written = probe.stats()
        expect(commits.every(commit => commit.changed)).toBe(true)
        expect(written.failures).toBe(0)
        expect(written.writeBytes).toBeGreaterThan(0)
        expect(written.syncs).toBeGreaterThan(0)
        const last = commits.at(-1)!
        const after = storage(path)
        expect(after.versions).toBe(count)
        // Isolated database growth includes schema, indexes and projections. VFS counts
        // include journal requests. Only storedBytes measures the encoded bodies alone.
        const usedPageBytes = after.used - before.used
        expect(usedPageBytes).toBeGreaterThan(0)
        const retainedBytes = await retainedFileBytes(root)
        expect(retainedBytes).toBeGreaterThanOrEqual(after.used)
        expect(retainedBytes - initialBytes).toBeLessThanOrEqual(usedPageBytes)
        if (sample === 'small' || sample === 'dense') {
          if (sample === 'dense') expect(inputBytes).toBeGreaterThan(count * 2048)
          expect(after.texts).toBe(count)
          expect(after.stored).toBe(inputBytes)
        } else {
          expect(after.stored / inputBytes, sample + ' stored body ratio').toBeLessThan(sample === 'repeated' ? 0.05 : 0.7)
          if (sample !== 'shortMixed')
            expect(usedPageBytes / inputBytes, sample + ' occupied page ratio').toBeLessThan(sample === 'repeated' ? 0.35 : 0.85)
          expect(after.texts).toBe(0)
        }
        probe.reset()
        const reading = performance.now()
        const reader = new AgentMuxFileAgentSessionStore(path)
        const page = await reader.readCapturedHistory(id, { limit: count })
        const readMs = performance.now() - reading, read = probe.stats()
        expect(read.failures).toBe(0)
        expect(read.readBytes).toBeGreaterThan(0)
        expect(page.agentSessionId).toBe(id)
        expect(page.stream).toEqual(last.stream)
        expect(page.more).toBe(false)
        expect(page.records).toEqual(commits.map(({ position: { firstSequence, sequence, revision } }, index) =>
          ({ item: items[index], firstSequence, sequence, revision })).reverse())
        probe.reset()
        const previewing = performance.now()
        const preview = await new AgentMuxFileAgentSessionStore(path)[readCapturedProcessHistory](id, { limit: count })
        const previewMs = performance.now() - previewing, summary = probe.stats()
        expect(summary.failures).toBe(0)
        expect(summary.readBytes).toBeGreaterThan(0)
        expect(preview.records.map(record => 'processHeader' in record && record.recordId)).toEqual(items.map(item => item.id).reverse())
        expect(await reader.readMetadata(id)).toEqual(session)
        const usage = await reader.readCapturedUsage(id, { limit: count })
        expect(usage).toMatchObject({ status: 'measured', complete: true, records: count, logicalBytes: inputBytes })
        if (usage.status !== 'measured') throw Error('Expected the original committed stream')
        const original = items.at(-1)!
        const exact = { recordId: original.id, recordRevision: last.position.revision }
        probe.reset()
        const selected = await new AgentMuxFileAgentSessionStore(path).readCapturedHistory(id, exact)
        const lookup = probe.stats()
        expect(lookup.failures).toBe(0)
        expect(lookup.readBytes).toBeGreaterThan(0)
        expect(selected.records).toEqual([page.records[0]])
        probe.reset()
        expect(await append(original)).toMatchObject({ changed: false, stream: last.stream, position: last.position })
        const replay = probe.stats()
        expect(replay).toMatchObject({ failures: 0, writeBytes: 0, syncs: 0 })
        expect(storage(path).versions).toBe(count)
        expect(await retainedFileBytes(root)).toBe(retainedBytes)
        const saved = await capture(root, store)
        const restored = new AgentMuxFileAgentSessionStore(saved.file)
        expect(await restored.readCapturedHistory(id, { limit: count })).toEqual(page)
        expect(await restored.readMetadata(id)).toEqual(session)
        const changed = { ...original, toolOutput: original.toolOutput + 'tail' }
        probe.reset()
        const update = await store.applyTimelineMutation({ type: 'upsert', agentSessionId: id, item: changed })
        const replaced = probe.stats()
        expect(replaced.failures).toBe(0)
        expect(update.position.sequence).toBe(last.position.sequence + 1)
        expect((await reader.readCapturedHistory(id, { recordId: original.id })).records[0]!.item).toEqual(changed)
        expect((await restored.readCapturedHistory(id, exact)).records[0]!.item).toEqual(original)
        benchmark[sample] = { records: count, outputBytes, inputBytes, initialBytes, retainedBytes, logicalBytes: usage.logicalBytes, storedBytes: after.stored,
          previewMs, previewReadBytes: summary.readBytes,
          appendReadBytes: written.readBytes, replayReadBytes: replay.readBytes, replaceReadBytes: replaced.readBytes, exactReadBytes: lookup.readBytes,
          replayWriteBytes: replay.writeBytes, replaceWriteBytes: replaced.writeBytes, replaceRatio: replaced.writeBytes / Buffer.byteLength(JSON.stringify(changed)),
          backupObjectBytes: saved.bytes, backupRatio: saved.bytes / inputBytes,
          serializedRatio: inputBytes / outputBytes, storedRatio: after.stored / inputBytes,
          pageRatio: usedPageBytes / inputBytes, writeRatio: written.writeBytes / inputBytes, readRatio: read.readBytes / inputBytes,
          usedPageBytes, syncs: written.syncs, writeBytes: written.writeBytes, readBytes: read.readBytes,
          writeMs, readMs, writeBytesPerSecond: inputBytes * 1000 / writeMs, readBytesPerSecond: inputBytes * 1000 / readMs }
      } finally { await rm(root, { recursive: true, force: true }) }
    }
  } finally { await probe.close() }
  // The same twelve commits have a fixed schema and journal cost. Bound it
  // independently so a regression in the control cannot mask extra body IO.
  const small = benchmark.small!
  // Two durable transactions per append (original and both projections),
  // plus stream setup. Instrumented at the existing SQLite VFS boundary.
  for (const sample of samples) expect(benchmark[sample]!.syncs, sample).toBeLessThanOrEqual(3 * (2 * count + 2))
  expect(small.appendReadBytes).toBeLessThan(3 * 1024 * 1024)
  expect(small.writeBytes).toBeLessThan(2 * 1024 * 1024)
  expect(small.readBytes).toBeLessThan(128 * 1024)
  expect(small.previewReadBytes).toBeLessThan(128 * 1024)
  expect(benchmark.mixed!.previewReadBytes!).toBeLessThan(small.previewReadBytes! + 32 * 1024)
  expect(benchmark.shortMixed!.writeRatio).toBeLessThan(37)
  expect(benchmark.shortMixed!.readRatio).toBeLessThan(2)
  for (const name of ['repeated', 'mixed']) {
    const sample = benchmark[name]!
    const fraction = name === 'repeated' ? 0.3 : 0.8
    expect(sample.replaceRatio!, name + ' replacement').toBeLessThan(name === 'repeated' ? 1.6 : 3)
    expect(sample.writeBytes! - small.writeBytes!, name + ' incremental writes').toBeLessThan(sample.inputBytes! * fraction)
    expect(sample.backupObjectBytes! - small.backupObjectBytes!, name + ' backup growth').toBeLessThan(sample.inputBytes! * fraction)
    expect(sample.readBytes!, name + ' page reads').toBeLessThan(sample.inputBytes! * fraction)
  }
  Object.assign(task.meta, { benchmark })
})

it('keeps small results inline even when their concatenation would compress', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amux-captured-split-'))
  try {
    const session = capturedStorageSession(root), id = session.agentSessionId
    const parts = records('small').map(item => ({ ...item, toolOutput: 'x'.repeat(1024) }))
    const output = parts.map(item => item.toolOutput).join('')
    for (const items of [parts, [{ ...parts[0]!, toolOutput: output }]]) {
      const store = new AgentMuxFileAgentSessionStore(join(root, items.length + '.sqlite'))
      await store.compareAndSwap(null, session)
      for (const item of items) await store.applyTimelineMutation({ type: 'append', agentSessionId: id, item })
      const page = await new AgentMuxFileAgentSessionStore(store.path).readCapturedHistory(id, { limit: count })
      expect(page.records.map(row => row.item)).toEqual([...items].reverse())
      const { texts, stored } = storage(store.path)
      if (items.length === 1) {
        expect(texts).toBe(0)
        expect(stored).toBeLessThan(output.length)
      } else {
        expect(texts).toBe(count)
        expect(stored).toBeGreaterThan(output.length)
      }
    }
  } finally { await rm(root, { recursive: true, force: true }) }
})
