import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { RecipientScheduler } from '@agentmux/message-engine'
import { verifyScheduler } from '@agentmux/message-engine/conformance'

// The application owns the live objects. SQLite binds each (recipient, order)
// to an instance, so replacing an order also retires the old object.
function orders(t, scan = false) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec('CREATE TABLE live (token INTEGER PRIMARY KEY, recipient TEXT, code TEXT, UNIQUE(recipient, code))')
  const insert = db.prepare('INSERT OR REPLACE INTO live VALUES (?, ?, ?)')
  const list = db.prepare('SELECT token FROM live WHERE recipient = ? ORDER BY token')
  const cost = { rows: 0, enumerated: 0, snapshots: 0 }
  // Count candidate rows inside SQLite, before filtering by the application key.
  // NOT INDEXED is the negative control for the very same query and data.
  db.function('examined', token => { cost.rows++; return 1 })
  const lookup = db.prepare(`SELECT token FROM live ${scan ? 'NOT INDEXED' : ''}
    WHERE examined(token) AND recipient = ? AND code = ?`)
  const objects = [], seen = [], reports = []
  function register(code, sequence, fields = {}, recipient = 'r') {
    const job = { code, sequence, requested: true, active: false, backgroundOrder: 'ordinary', ...fields }
    insert.run(objects.length, recipient, code)
    objects.push(job)
    return job
  }
  const host = {
    jobs(id) {
      cost.snapshots++
      const rows = list.all(id)
      cost.enumerated += rows.length
      return rows.map(row => objects[row.token])
    },
    incremental: { has(id, job) {
      const row = lookup.get(id, job.code)
      return row !== undefined && objects[row.token] === job
    } },
    blocked: job => !!job.blocked, cancelled: job => !!job.cancelled,
    advance: async job => { seen.push(job) },
    failed: async (_, error) => { throw error },
    report: (_, error) => { reports.push(error) }
  }
  return { db, host, register, cost, seen, reports }
}

test('SQLite membership cost follows targeted wakes, with a table scan as negative control', async t => {
  for (const sleepers of [128, 512, 2048]) {
    for (const scan of [false, true]) {
      const { host, register, cost, seen, reports } = orders(t, scan)
      // Each sleeping order was registered before the first targeted wake.
      for (let i = 0; i < sleepers; i++) register('idle-' + i, i + 10, { requested: false })
      const scheduler = new RecipientScheduler(host)
      await scheduler.schedule('r')
      assert.equal(cost.enumerated, sleepers)
      cost.rows = cost.enumerated = cost.snapshots = 0
      const fence = register('fence', 2, { requested: false, blocked: true })
      await scheduler.schedule('r', fence)
      const replaced = register('later', 3)
      const current = register('later', 3, { backgroundOrder: 'priority' })
      const foreign = register('later', 3, {}, 'other')
      for (const job of [current, replaced, foreign]) await scheduler.schedule('r', job)
      const prior = register('prior', 1)
      await scheduler.schedule('r', prior)
      assert.deepEqual(seen, [prior])
      fence.blocked = false
      await scheduler.schedule('r', fence)
      await scheduler.schedule('r', current)
      assert.deepEqual(seen, [prior, current])
      assert.equal(seen[1], current)
      assert.ok(replaced.requested && foreign.requested)
      assert.deepEqual(reports, [])
      t.diagnostic(JSON.stringify({ sleepers, scan, ...cost }))
      assert.equal(cost.enumerated, 0)
      assert.equal(cost.snapshots, 0)
      if (scan) assert.ok(cost.rows >= sleepers)
      else assert.ok(cost.rows > 0 && cost.rows <= 32)
    }
  }
})

test('the public scheduler contract rejects the scanning SQLite adapter', async t => {
  for (const scan of [false, true]) {
    const { host, register, cost, seen } = orders(t, scan)
    register('idle', 3, { requested: false })
    const first = register('first', 1), replaced = register('second', 2)
    const second = register('second', 2), foreign = register('second', 2, {}, 'other')
    host.advance = async job => { seen.push(job); if (job === first) throw Error('offline') }
    host.failed = async job => { job.cancelled = true }
    const check = verifyScheduler(host, 'r', { otherRecipient: 'other', foreign, replaced, visits: () => cost.rows })
    if (scan) await assert.rejects(check, /member visits/)
    else await check
    assert.deepEqual(seen, scan ? [] : [first, second])
  }
})

test('SQLite read failures rebuild the parked queue without passing the fence or repeating work', async t => {
  const { db, host, register, cost, seen, reports } = orders(t)
  const first = register('first', 1)
  const fence = register('fence', 2, { blocked: true, requested: false, continueGate: true })
  const later = register('later', 3)
  const scheduler = new RecipientScheduler(host)
  await scheduler.schedule('r')
  assert.deepEqual(seen, [first])

  // Invalidate both prepared statements. The first wake loses its point lookup,
  // the next one fails the required recovery snapshot.
  db.exec('ALTER TABLE live RENAME TO offline')
  for (let i = 0; i < 2; i++) {
    await assert.rejects(scheduler.schedule('r', later), { code: 'ERR_SQLITE_ERROR' })
    assert.equal(reports.length, i + 1)
    assert.equal(cost.snapshots, i + 1)
    assert.equal(later.requested, true)
    assert.deepEqual(seen, [first])
  }
  db.exec('ALTER TABLE offline RENAME TO live')
  const priority = register('priority', 4, { backgroundOrder: 'priority' })
  cost.enumerated = 0
  await scheduler.schedule('r', priority)
  assert.equal(cost.enumerated, 4)
  assert.deepEqual(seen, [first])
  fence.blocked = false
  fence.requested = true
  await scheduler.schedule('r', fence)
  await scheduler.schedule('r', later)
  await scheduler.waitForIdle()
  assert.deepEqual(seen, [first, fence, priority, later])
  assert.equal(reports.length, 2)
  assert.equal(cost.snapshots, 3)
})
