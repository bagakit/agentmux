import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { register, registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

register(new URL('./helpers/prompt-receipt-source-loader.mjs', import.meta.url))
const conversationSource = new URL('../../conversation/src/', import.meta.url)
const conversationEntries = new Map([['@agentmux/conversation', 'index.ts'], ['@agentmux/conversation/records', 'records.ts'],
  ['@agentmux/conversation/semantics', 'conversation-stream.ts']])
registerHooks({ resolve(specifier, context, nextResolve) {
  const entry = conversationEntries.get(specifier)
  if (entry) return nextResolve(new URL(entry, conversationSource).href, context)
  if (context.parentURL?.startsWith(conversationSource.href) && specifier.startsWith('./') && specifier.endsWith('.js')) {
    return nextResolve(specifier.replace(/\.js$/, '.ts'), context)
  }
  return nextResolve(specifier, context)
} })
const { AgentMuxClient } = await import('../src/client.ts')
const { AgentMuxFileAgentSessionStore } = await import('../src/agent-session-store.ts')
const { capturedStream, commitCapturedMutation, readCapturedHistoryOpening, readCapturedProcessHistory, readCapturedProcessPage } = await import('../src/captured-history.ts')
const { rebuildCapturedOrder, selectCapturedOrder } = await import('../src/captured-history-order.ts')

const reference = { hostId: 'local', agentSessionId: 'original-conversation' }
const agentSessionId = reference.agentSessionId
const run = { runId: 'original-run' }
const newest = 'latest-reply'
const prepare = db => rebuildCapturedOrder(db, agentSessionId)
const ids = page => page.items.map(({ item }) => item.event.reference.source.recordId)
const lastSource = page => page.window.checkpoint.frontier.cuts.find(source => source.kind === 'captured')

async function withIsolatedStore(test) {
  const root = await mkdtemp(join(tmpdir(), 'amux-order-proof-'))
  const before = { AGENTMUX_HOME: process.env.AGENTMUX_HOME, AGENTMUX_MESSAGE_QUEUE_PATH: process.env.AGENTMUX_MESSAGE_QUEUE_PATH }
  const path = join(root, 'sessions.db')
  let client, db
  try {
    process.env.AGENTMUX_HOME = root
    process.env.AGENTMUX_MESSAGE_QUEUE_PATH = join(root, 'original-messages')
    const store = new AgentMuxFileAgentSessionStore(path)
    await store.compareAndSwap(null, { ...reference, kind: 'agent', providerId: 'claude', executorId: 'claude',
      workspacePath: root, run, retiredRuns: [], createdAt: 1, updatedAt: 1, hookBindingId: 'test-binding', hookToken: 'test-token' })
    client = new AgentMuxClient({ store })
    db = new DatabaseSync(path)
    await test({ client, store, db })
  } finally {
    db?.close()
    try { await client?.dispose() }
    finally {
      for (const [name, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
      await rm(root, { recursive: true, force: true })
    }
  }
}

function originalRows(db) {
  return ['captured_streams', 'captured_record_heads', 'captured_record_versions'].map(table =>
    db.prepare(`SELECT * FROM ${table} WHERE session_id=? ORDER BY 1,2,3`).all(agentSessionId))
}

function capture(store, id, createdAt, content = id) {
  return store.applyTimelineMutation(reply(id, createdAt, content))
}

function reply(id, createdAt, content = id) {
  return { type: 'append', agentSessionId, item: {
    id, agentSessionId, kind: 'assistant_message', source: 'native-hook', status: 'complete',
    title: content, content, createdAt, updatedAt: createdAt
  } }
}

const promptKey = index => ({ kind: 'prompt', agentSessionId, expectedRun: run, submissionId: `earlier-${index}` })

async function saveInputs(client, count) {
  let saved
  for (let index = 0; index < count; index++) {
    saved = await client.messageQueue.savePromptInput({
      key: promptKey(index),
      admissionIntent: { kind: 'manual-actor', expectedRun: run }, execution: 'immediate',
      environment: { providerId: 'claude', executorId: 'claude' },
      source: { kind: 'prompt', authorHuman: true, prompt: `Earlier input ${index}` }
    })
  }
  return saved.recordedAt
}

async function complete(client, input) {
  let page = await client.readAgentConversation(input)
  const items = [...page.items]
  while (!page.window.complete) {
    assert(page.nextCursor, 'a partial frame must have a continuation')
    page = await client.readAgentConversation({ ...input, cursor: page.nextCursor })
    items.push(...page.items)
  }
  return { ...page, items }
}

async function proveOpening(limit, preparedBeforeReplay, processDetails) {
  await withIsolatedStore(async ({ client, store, db }) => {
    const count = limit + 5
    const recordedAt = await saveInputs(client, count)
    const latestPosition = (await capture(store, newest, recordedAt + 10, 'The original latest reply')).position
    const committed = { ...reference, limit, inputProjection: 'committed', retainLatest: true, maxBytes: 4 * 1024 * 1024,
      ...(processDetails ? { processDetails } : {}) }
    const before = await complete(client, committed)
    assert.deepEqual(ids(before), [newest])
    if (preparedBeforeReplay) prepare(db)
    await complete(client, { ...reference, limit }) // Real journal projection materializes the old inputs.
    if (!preparedBeforeReplay) {
      const physical = await complete(client, committed)
      assert(!ids(physical).includes(newest), 'preparation must start from the existing broken database state')
    }
    const original = originalRows(db)
    prepare(db)
    prepare(db)
    assert.deepEqual(originalRows(db), original, 'an index rebuild must leave all original rows and cuts intact')
    const head = await complete(client, committed)
    assert.equal(ids(head)[0], newest, 'the SDK must select the truly latest original before limiting the page')
    assert.equal(ids(head).length, limit)
    assert.equal(head.window.navigation.newer, null)
    assert(head.window.navigation.older)
    assert.equal(lastSource(head).sequence, count + 1)
    assert.equal(lastSource(head).epoch, lastSource(before).epoch)
    const exact = await store.readCapturedHistory(agentSessionId, { epoch: lastSource(before).epoch,
      throughSequence: lastSource(before).sequence, recordId: newest, recordRevision: latestPosition.revision, limit: 1 })
    assert.equal(exact.records[0].item.content, 'The original latest reply')
    assert.equal(exact.records[0].firstSequence, latestPosition.firstSequence)
    assert.equal(exact.records[0].revision, latestPosition.revision)
    await capture(store, 'new-live-reply', recordedAt + 20)
    const older = await complete(client, { ...committed, cursor: head.window.navigation.older })
    assert.deepEqual(lastSource(older), lastSource(head))
    assert.equal(ids(older)[0], newest)
    assert(!ids(older).includes('new-live-reply'))
    assert.equal(new Set(ids(older)).size, ids(older).length)
    assert(ids(older).includes(`prompt:earlier-${count - limit}`))
    const record = head.items[0].item.records[0]
    const anchor = { record: record.reference, revision: record.revision, frontier: head.window.checkpoint }
    const originalVersion = await complete(client, { ...reference, limit, maxBytes: committed.maxBytes, anchor })
    assert.deepEqual(ids(originalVersion), [newest])
    assert.deepEqual(originalVersion.window.anchor, anchor)
    assert.deepEqual(originalVersion.items[0].item.records[0], record)
    const reopened = await complete(client, committed)
    assert.equal(ids(reopened)[0], 'new-live-reply')
    console.log(JSON.stringify({ proof: 'sdk-opening', limit, details: processDetails ?? 'plain', delayed: count, preparedBeforeReplay,
      originalCut: lastSource(before).sequence, frozenCut: lastSource(head).sequence, rangeCount: ids(older).length }))
  })
}

async function proveReclassification() {
  await withIsolatedStore(async ({ client, store, db }) => {
    const recordedAt = await saveInputs(client, 1)
    const prompt = 'prompt:earlier-0'
    await capture(store, newest, recordedAt + 10)
    const initial = (await store.applyTimelineMutation({ type: 'append', agentSessionId, item: {
      id: prompt, agentSessionId, kind: 'user_message', source: 'user', status: 'complete', title: 'User input',
      content: 'Earlier input 0', createdAt: recordedAt, updatedAt: recordedAt, authorHuman: true,
      publicContent: 'confirmed', inputRef: promptKey(0)
    } })).position
    prepare(db)
    const request = { ...reference, limit: 2, inputProjection: 'committed', retainLatest: true }
    const previous = await complete(client, request)
    assert.deepEqual(ids(previous), [prompt, newest])
    await complete(client, { ...reference, limit: 2 })
    const current = await complete(client, request)
    assert.deepEqual(ids(current), [newest, prompt])
    const beforeCut = lastSource(previous), afterCut = lastSource(current)
    const frozen = await store.readCapturedHistory(agentSessionId, { order: { through: beforeCut.sequence, before: [] },
      epoch: beforeCut.epoch, throughSequence: beforeCut.sequence, limit: 1 })
    assert.equal(frozen.records[0].recordId, prompt)
    assert.equal(frozen.records[0].revision, initial.revision)
    assert(frozen.stream.gaps.some(gap => gap.code === 'AGENT_CONVERSATION_VERSION_UNAVAILABLE'))
    const frozenMembership = await store.readCapturedHistory(agentSessionId, { order: { through: beforeCut.sequence, before: [] },
      epoch: beforeCut.epoch, throughSequence: afterCut.sequence, limit: 1 })
    assert.equal(frozenMembership.records[0].item.id, prompt)
    assert.equal(frozenMembership.records[0].firstSequence, initial.firstSequence)
    assert.deepEqual(ids(await complete(client, { ...request, cursor: previous.window.replay })), ids(previous))
    console.log(JSON.stringify({ proof: 'reclassified-original', beforeCut: beforeCut.sequence, afterCut: afterCut.sequence,
      frozenMembershipPreserved: true, retiredBodyReported: true, acceptedFrameReplayed: true }))
  })
}

async function proveFaultAndRollback() {
  await withIsolatedStore(async ({ client, store, db }) => {
    await capture(store, newest, 100)
    prepare(db)
    const committed = { ...reference, limit: 2, inputProjection: 'committed' }
    const head = await complete(client, committed)
    db.exec(`CREATE TRIGGER injected_order_failure BEFORE INSERT ON captured_order_members
      BEGIN SELECT RAISE(ABORT, 'test derived write failure'); END`)
    const second = await capture(store, 'after-fault', 200)
    assert(second.changed, 'a derived write must not block the original capture')
    const failed = await complete(client, committed)
    assert(failed.coverage.some(row => row.source.kind === 'captured' && row.current === 'unavailable' &&
      row.gaps.some(gap => gap.code === 'AGENT_CONVERSATION_CAPTURE_ORDER_UNAVAILABLE')))
    const original = originalRows(db)
    assert.throws(() => prepare(db), /derived write failure/)
    assert.deepEqual(originalRows(db), original)
    db.exec('DROP TRIGGER injected_order_failure')
    prepare(db)
    const recovered = await complete(client, committed)
    assert.deepEqual(ids(recovered), ['after-fault', newest])
    const frozen = await store.readCapturedHistory(agentSessionId, { epoch: lastSource(head).epoch,
      throughSequence: lastSource(head).sequence, limit: 2 })
    assert.deepEqual(frozen.records.map(record => record.item.id), [newest])
    db.exec('DROP TABLE captured_order_members; DROP TABLE captured_order_cuts')
    assert.deepEqual(originalRows(db), original)
    const rolledBack = await complete(client, committed)
    assert.deepEqual(ids(rolledBack), ids(recovered))
    prepare(db)
    assert.deepEqual(ids(await complete(client, committed)), ids(recovered))
    console.log(JSON.stringify({ proof: 'fault-and-rollback', writerContinued: true,
      failedRebuildRolledBack: true, frozenOriginalPreserved: true, resultAfterRebuild: 'after-fault' }))
  })
  for (const fault of ['probe', 'savepoint', 'derived-rollback', 'derived-close']) {
    await withIsolatedStore(async ({ client, store, db }) => {
      await capture(store, newest, 100)
      prepare(db)
      const original = capturedStream(db, agentSessionId)
      const exec = DatabaseSync.prototype.exec
      const close = DatabaseSync.prototype.close
      let projection, failedClose = false
      let originalWasCommitted = false
      if (fault === 'probe') db.exec('ALTER TABLE captured_order_cuts RENAME COLUMN indexed_through TO broken_probe')
      if (fault === 'derived-rollback') db.exec(`CREATE TRIGGER broken_derived_transaction BEFORE INSERT ON captured_order_members
        BEGIN SELECT RAISE(ROLLBACK, 'test derived transaction rollback'); END`)
      if (fault === 'derived-close') db.exec(`CREATE TRIGGER broken_derived_transaction BEFORE INSERT ON captured_order_members
        BEGIN SELECT RAISE(ABORT, 'test derived statement failure'); END`)
      DatabaseSync.prototype.exec = function (sql) {
        if (sql === 'SAVEPOINT advance_captured_order') {
          projection = this
          originalWasCommitted = db.prepare('SELECT 1 FROM captured_record_versions WHERE session_id=? AND record_id=?')
            .get(agentSessionId, 'original-during-fault') !== undefined
          if (fault === 'savepoint') throw Error('test derived transaction could not start')
        }
        return exec.call(this, sql)
      }
      DatabaseSync.prototype.close = function () {
        if (fault === 'derived-close' && this === projection) {
          failedClose = true
          throw Error('test derived close failure')
        }
        close.call(this)
      }
      let result
      try { result = await capture(store, 'original-during-fault', 200) }
      finally {
        DatabaseSync.prototype.exec = exec
        DatabaseSync.prototype.close = close
      }
      assert(result.changed)
      assert.equal(result.position.sequence, original.sequence + 1)
      if (fault !== 'probe') assert(originalWasCommitted, 'the authoritative append must already be committed before projection begins')
      if (fault === 'derived-close') assert(failedClose)
      const exact = await store.readCapturedHistory(agentSessionId, { epoch: original.epoch, throughSequence: result.position.sequence,
        recordId: result.position.id, recordRevision: result.position.revision, limit: 1 })
      assert.equal(exact.records[0].item.content, 'original-during-fault')
      const unavailable = await complete(client, { ...reference, limit: 2, inputProjection: 'committed' })
      assert(unavailable.coverage.some(row => row.source.kind === 'captured' &&
        row.gaps.some(gap => gap.code === 'AGENT_CONVERSATION_CAPTURE_ORDER_UNAVAILABLE')))
      if (fault === 'probe') db.exec('ALTER TABLE captured_order_cuts RENAME COLUMN broken_probe TO indexed_through')
      if (fault === 'derived-rollback' || fault === 'derived-close') db.exec('DROP TRIGGER broken_derived_transaction')
      const unchanged = await capture(store, 'original-during-fault', 200)
      assert(!unchanged.changed)
      assert.deepEqual(unchanged.position, result.position)
      assert.equal(db.prepare('SELECT count(*) AS versions FROM captured_record_versions WHERE session_id=? AND record_id=?')
        .get(agentSessionId, result.position.id).versions, 1)
      prepare(db)
      const recovered = await complete(client, { ...reference, limit: 2, inputProjection: 'committed' })
      assert.deepEqual(ids(recovered), [result.position.id, newest])
      if (fault === 'derived-close') {
        try { assert((await capture(store, 'following-original-write', 300)).changed) }
        finally { close.call(projection) }
      }
      console.log(JSON.stringify({ proof: 'order-maintenance-fault', fault, original: result.position, durableVersions: 1, recovered: true }))
    })
  }
  await withIsolatedStore(async ({ store, db }) => {
    await capture(store, newest, 100)
    prepare(db)
    const original = capturedStream(db, agentSessionId)
    db.exec(`CREATE TRIGGER broken_original_transaction BEFORE INSERT ON captured_record_versions
      BEGIN SELECT RAISE(ROLLBACK, 'test original capture rollback'); END`)
    await assert.rejects(capture(store, 'cannot-confirm-original', 200), /Session persistence is unavailable/)
    assert.deepEqual(capturedStream(db, agentSessionId), original)
    assert.equal(db.prepare('SELECT indexed_through FROM captured_order_cuts WHERE session_id=? AND epoch=?')
      .get(agentSessionId, original.epoch).indexed_through, original.sequence)
    console.log(JSON.stringify({ proof: 'original-capture-rollback', originalConfirmed: false, indexAdvanced: false }))
  })
}

async function proveSparseNavigation(processDetails) {
  await withIsolatedStore(async ({ client, store, db }) => {
    await capture(store, 'reply-1', 1)
    db.exec('BEGIN IMMEDIATE')
    for (let sequence = 2; sequence <= 1_200; sequence++) commitCapturedMutation(db, reply(`reply-${sequence}`, sequence))
    db.exec('COMMIT')
    const recordedAt = await saveInputs(client, 105)
    await capture(store, newest, recordedAt + 10)
    await complete(client, { ...reference, limit: 100 })
    prepare(db)
    const options = { ...reference, limit: 100, maxBytes: 4 * 1024 * 1024, inputProjection: 'committed', retainLatest: true,
      ...(processDetails ? { processDetails } : {}) }
    const start = async () => {
      const head = await complete(client, options)
      assert.equal(ids(head)[0], newest)
      assert(ids(head).includes('prompt:earlier-104'))
      let page = head
      for (let index = 0; index < 12; index++) {
        assert(page.window.navigation.older)
        page = await complete(client, { ...options, cursor: page.window.navigation.older })
      }
      assert.equal(ids(page).length, 1_200)
      assert(!ids(page).includes(newest))
      return { head, page }
    }
    const scroll = await start()
    const click = await start()
    db.exec('UPDATE captured_order_cuts SET indexed_through = indexed_through - 1')
    const attempted = await complete(client, options)
    assert(attempted.coverage.some(source => source.gaps.some(gap => gap.code === 'AGENT_CONVERSATION_CAPTURE_ORDER_UNAVAILABLE')))
    const readStarted = Promise.withResolvers(), release = Promise.withResolvers()
    let physicalReads = 0
    const hold = async () => {
      physicalReads++
      readStarted.resolve()
      await release.promise
      throw Error('The original captured source is still unavailable')
    }
    store.readCapturedHistory = hold
    store[readCapturedProcessHistory] = hold
    store[readCapturedHistoryOpening] = hold
    const cached = cursor => Promise.race([
      complete(client, { ...options, cursor }),
      readStarted.promise.then(() => assert.fail('A retained return must not wait for its original source'))
    ])
    try {
      assert(scroll.page.window.navigation.newer)
      assert(click.page.window.navigation.latest)
      let adjacent = scroll.page
      for (let attempt = 0; adjacent.window.navigation.newer && attempt < 3; attempt++) {
        adjacent = await cached(adjacent.window.navigation.newer)
      }
      const retained = await cached(click.page.window.navigation.latest)
      assert(ids(adjacent).includes(newest))
      assert.deepEqual(ids(retained).slice(0, 100), ids(click.head))
      assert.deepEqual(lastSource(adjacent), lastSource(scroll.head))
      assert.deepEqual(lastSource(retained), lastSource(click.head))
      assert.equal(physicalReads, 0)
      console.log(JSON.stringify({ proof: 'sparse-navigation', details: processDetails ?? 'plain', sourceRecords: 1_306, windowRecords: 1_200,
        sourceCannotComplete: true, newerRecovered: true, latestCacheRecovered: true, physicalReads }))
    } finally { release.resolve() }
  })
}

async function proveOrderedProcessHeader() {
  await withIsolatedStore(async ({ client, store, db }) => {
    await capture(store, 'original-reply', 1)
    const toolInput = 'original process argument'.repeat(4_000)
    await store.applyTimelineMutation({ type: 'append', agentSessionId, item: {
      id: 'original-process', agentSessionId, kind: 'tool_call', source: 'agentmux', status: 'complete',
      title: 'Original process', toolName: 'tool', toolInput, createdAt: 2, updatedAt: 2
    } })
    prepare(db)
    const cut = capturedStream(db, agentSessionId)
    const detail = await store.readCapturedHistory(agentSessionId, { recordId: 'original-process', limit: 1 })
    assert.equal(detail.records[0].item.toolInput, toolInput)
    // The selected process is still valid through its separately signed header.
    // Make JSON decoding fail to detect an accidental full-body read in outline.
    db.prepare("UPDATE captured_record_versions SET item_json='invalid json' WHERE session_id=? AND record_id=?")
      .run(agentSessionId, 'original-process')
    const selected = readCapturedProcessPage(db, agentSessionId, { limit: 2, order: { through: cut.sequence, before: [] } })
    assert.equal(selected.records[0].processHeader.item.id, 'original-process')
    assert(!Object.hasOwn(selected.records[0].processHeader.item, 'toolInput'))
    const outline = await complete(client, { ...reference, inputProjection: 'committed', processDetails: 'outline', limit: 2 })
    assert(outline.items.some(entry => entry.kind === 'group' && entry.group.recordCount === 1))
    assert(outline.items.some(entry => entry.kind === 'item' && entry.item.event.reference.source.recordId === 'original-reply'))
    console.log(JSON.stringify({ proof: 'ordered-process-header', processOriginal: 'original-process', group: true, bodyDecodeAvoided: true }))
  })
}

async function proveScale() {
  await withIsolatedStore(async ({ db, store }) => {
    await capture(store, newest, 100)
    prepare(db)
    const cut = capturedStream(db, agentSessionId)
    const insert = db.prepare('INSERT INTO captured_order_members VALUES (?,?,?,?,?,?,NULL,?,?)')
    const inputLane = '[null,"source","incarnation"]'
    const sampled = []
    const plans = new Set()
    const sqlitePrepare = db.prepare.bind(db)
    db.prepare = sql => {
      const statement = sqlitePrepare(sql)
      if (sql.includes('ORDER BY position DESC,first_sequence DESC')) {
        const read = statement.all.bind(statement)
        statement.all = (...parameters) => {
          const rows = read(...parameters)
          for (const row of sqlitePrepare('EXPLAIN QUERY PLAN ' + sql).all(...parameters)) plans.add(row.detail)
          sampled.push(rows.length)
          return rows
        }
      }
      return statement
    }
    let inserted = 0
    for (const total of [100, 10_000]) {
      db.exec('BEGIN')
      for (let position = inserted + 1; position <= total; position++) {
        insert.run(agentSessionId, cut.epoch, inputLane, position, position + 1, 1, `input-${position}`, 1)
      }
      db.exec('COMMIT')
      inserted = total
      const selection = selectCapturedOrder(db, agentSessionId, cut, cut.sequence, [], 2)
      assert.deepEqual(selection.records.map(record => record.record_id), [newest, `input-${total}`])
      assert(selection.next)
      assert.deepEqual(sampled.splice(0), [1, 3])
      assert([...plans].every(plan => !plan.includes('SCAN ') && !plan.includes('TEMP B-TREE')))
      console.log(JSON.stringify({ proof: 'lane-seek-plan', olderPositions: total,
        selected: selection.records.length, candidatesFromSQLite: 4, queryPlan: [...plans] }))
    }
  })
}

const scenarios = new Map([
  ['existing', () => proveOpening(2, false)], ['incremental', () => proveOpening(100, true)],
  ['existing-outline', () => proveOpening(2, false, 'outline')], ['incremental-outline', () => proveOpening(100, true, 'outline')],
  ['reclassification', proveReclassification], ['fault', proveFaultAndRollback],
  ['navigation', proveSparseNavigation], ['navigation-outline', () => proveSparseNavigation('outline')],
  ['ordered-process', proveOrderedProcessHeader], ['scale', proveScale]
])
const selected = process.argv[2] ? [scenarios.get(process.argv[2])] : [...scenarios.values()]
for (const runScenario of selected) {
  assert(runScenario, 'unknown proof scenario')
  await runScenario()
}
