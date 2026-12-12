import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { register, registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { mixedToolOutput } from './helpers/captured-history-fixture.ts'
import { fixtureEpoch } from '../../../test/fixture-values.mjs'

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
const { consumeConversationWindowPage } = await import('../src/conversation-changes.ts')
const { readRoutedConversation } = await import('../src/conversation-reader.ts')
const { AgentMuxClient } = await import('../src/client.ts')
const { parseAgentMuxCliInvocation } = await import('../src/agentmux-cli-commands.ts')
const { AgentMuxRpcService } = await import('../src/public-rpc-service.ts')
const { AgentMuxFileAgentSessionStore } = await import('../src/agent-session-store.ts')
const { capturedStream, commitCapturedMutation, readCapturedHistoryOpening, readCapturedProcessHistory, readCapturedProcessPage } = await import('../src/captured-history.ts')
const { rebuildCapturedOrder, selectCapturedOrder } = await import('../src/captured-history-order.ts')
const { CapturedOrderTree, capturedOrderTreeSchema } = await import('../src/captured-order-tree.ts')

const reference = { hostId: 'local', agentSessionId: 'original-conversation' }
const agentSessionId = reference.agentSessionId
const run = { runId: 'original-run' }
const newest = 'latest-reply'
const prepare = db => rebuildCapturedOrder(db, agentSessionId)
const useLegacyOrder = db => db.exec('DROP TABLE captured_order_witnesses; DROP TABLE captured_order_tree_nodes; DROP TABLE captured_order_roots; DROP TABLE captured_order_cuts')
const ids = page => page.items.map(({ item }) => item.event.reference.source.recordId)
const lastSource = page => page.window.checkpoint.frontier.cuts.find(source => source.kind === 'captured')

async function withIsolatedStore(test, native = false) {
  const root = await mkdtemp(join(tmpdir(), 'amux-order-proof-'))
  const before = { AGENTMUX_HOME: process.env.AGENTMUX_HOME, AGENTMUX_MESSAGE_QUEUE_PATH: process.env.AGENTMUX_MESSAGE_QUEUE_PATH }
  const path = join(root, 'sessions.db')
  let client, db
  try {
    process.env.AGENTMUX_HOME = root
    process.env.AGENTMUX_MESSAGE_QUEUE_PATH = join(root, 'original-messages')
    const store = new AgentMuxFileAgentSessionStore(path)
    await store.compareAndSwap(null, { ...reference, kind: 'agent', providerId: 'claude', executorId: 'claude',
      ...(native ? { nativeHandle: { kind: 'provider', providerId: 'claude', sessionId: 'mixed-order', transcriptPath: join(root, 'native.jsonl') } } : {}),
      workspacePath: root, run, retiredRuns: [], createdAt: 1, updatedAt: 1, hookBindingId: 'test-binding', hookToken: 'test-token' })
    client = new AgentMuxClient({ store })
    db = new DatabaseSync(path)
    await test({ client, store, db, root })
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

function interceptNativeHistory(client, read) {
  const provider = client.providers.get('claude')
  const readOriginal = provider.readSessionHistoryPage.bind(provider)
  client.providers.replace({ ...provider, readSessionHistoryPage: input => read(input, readOriginal) })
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

async function complete(client, input, method = 'readAgentConversation') {
  let page = await client[method](input)
  const items = [...page.items]
  while (!page.window.complete) {
    assert(page.nextCursor, 'a partial frame must have a continuation')
    page = await client[method]({ ...input, cursor: page.nextCursor })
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
    else useLegacyOrder(db)
    const original = originalRows(db)
    const projected = await complete(client, { ...reference, limit, maxBytes: committed.maxBytes, ...(processDetails ? { processDetails } : {}) })
    assert.equal(ids(projected)[0], newest, 'ordinary input projection must keep the latest reply before it limits the page')
    assert.equal(originalRows(db)[2][0].item_json, original[2][0].item_json, 'preparation must preserve the original reply')
    const head = await complete(client, committed)
    assert.equal(ids(head)[0], newest, 'the SDK must select the truly latest original before limiting the page')
    if (!preparedBeforeReplay) {
      const rpc = new AgentMuxRpcService({ coreClients: () => [{ hostId: reference.hostId, client }] })
      try {
        const { command, params } = await parseAgentMuxCliInvocation(['agent', 'conversation', 'inspect', '--host', reference.hostId,
          '--session', agentSessionId, '--limit', String(limit), ...(processDetails ? ['--process-details', processDetails] : [])])
        assert.equal(command.method, 'agent.conversation.inspect')
        const result = await rpc.call(command.method, params, { principal: { kind: 'user', id: 'reader' } })
        assert.equal(ids(result)[0], newest, 'the original CLI invocation and RPC route use the same ordering')
        assert.equal(ids(result).length, limit)
      } finally { await rpc.dispose() }
    }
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
    db.exec(`CREATE TRIGGER injected_order_failure BEFORE INSERT ON captured_order_tree_nodes
      BEGIN SELECT RAISE(ABORT, 'test derived write failure'); END`)
    const second = await capture(store, 'after-fault', 200)
    assert(second.changed, 'a derived write must not block the original capture')
    const failed = await complete(client, committed)
    assert.deepEqual(ids(failed), ['after-fault', newest])
    assert(failed.coverage.some(row => row.source.kind === 'captured' && row.current === 'partial' &&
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
    db.exec('DROP TABLE captured_order_tree_nodes; DROP TABLE captured_order_roots; DROP TABLE captured_order_cuts')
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
      if (fault === 'derived-rollback') db.exec(`CREATE TRIGGER broken_derived_transaction BEFORE INSERT ON captured_order_tree_nodes
        BEGIN SELECT RAISE(ROLLBACK, 'test derived transaction rollback'); END`)
      if (fault === 'derived-close') db.exec(`CREATE TRIGGER broken_derived_transaction BEFORE INSERT ON captured_order_tree_nodes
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
      const opening = await complete(client, { ...reference, limit: 2, inputProjection: 'committed' })
      const pending = opening.coverage.some(row => row.source.kind === 'captured' &&
        row.gaps.some(gap => gap.code === 'AGENT_CONVERSATION_CAPTURE_ORDER_UNAVAILABLE'))
      assert.equal(pending, fault !== 'savepoint', 'a transient write failure recovers on ordinary opening; a sustained fault keeps its gap')
      assert.deepEqual(ids(opening), [result.position.id, newest])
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
        assert((await capture(store, 'following-original-write', 300)).changed)
        assert(!projection.isOpen, 'the Store owns the original projection cleanup')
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

async function proveProcessHeadOwner() {
  for (const fault of ['ROLLBACK', 'ABORT', 'FULL', 'hook-delete', 'original']) await withIsolatedStore(async ({ store, client, db }) => {
    const item = { ...reply('step', 1).item, kind: 'tool_call', toolName: 'shell', toolOutput: 'x'.repeat(48 * 1024) }
    const mutation = item => ({ type: 'upsert', agentSessionId, item })
    const first = await store.applyTimelineMutation(mutation(item))
    prepare(db)
    const next = mutation({ ...item, toolOutput: item.toolOutput + '!', updatedAt: 2 })
    const insert = fault === 'original' ? 'captured_record_versions' : 'captured_process_headers'
    const originalPrepare = DatabaseSync.prototype.prepare
    let full
    if (fault === 'FULL') {
      db.exec('CREATE TABLE pressure(body BLOB); CREATE TRIGGER inject BEFORE INSERT ON captured_process_headers BEGIN INSERT INTO pressure VALUES(zeroblob(1048576)); END')
      DatabaseSync.prototype.prepare = function(sql) {
        if (!sql.startsWith('INSERT INTO captured_process_headers')) return originalPrepare.call(this, sql)
        const pages = originalPrepare.call(this, 'PRAGMA page_count').get().page_count
        this.exec('PRAGMA max_page_count=' + (pages + 4))
        const stmt = originalPrepare.call(this, sql), run = stmt.run.bind(stmt)
        Object.defineProperty(stmt, 'run', { value: (...args) => {
          try { return run(...args) } catch (error) { full = error.errcode; throw error }
        } })
        return stmt
      }
    } else {
      const operation = fault === 'hook-delete' ? 'DELETE' : 'INSERT'
      db.exec(`CREATE TRIGGER inject BEFORE ${operation} ON ${insert} BEGIN SELECT RAISE(${fault === 'ABORT' ? 'ABORT' : 'ROLLBACK'},'injected'); END`)
    }
    const before = await store.readMetadata(agentSessionId)
    try {
      if (fault === 'original') {
        await assert.rejects(store.applyTimelineMutation(next), { code: 'AGENT_SESSION_STORE_UNAVAILABLE' })
      } else {
        const commit = fault === 'hook-delete'
          ? (await store.compareAndSwapMetadataWithTimeline(before, { ...before, updatedAt: 2 }, next)).timeline
          : await store.applyTimelineMutation(next)
        assert.equal(commit.position.sequence, 2)
        assert.equal(commit.changed, true)
        if (fault === 'hook-delete') assert.equal((await store.readMetadata(agentSessionId)).updatedAt, 2)
      }
    } finally { DatabaseSync.prototype.prepare = originalPrepare }
    if (fault === 'FULL') assert.equal(full, 13)
    const raw = await store.readCapturedHistory(agentSessionId)
    const expected = fault === 'original' ? 1 : 2
    assert.equal(raw.stream.sequence, expected)
    assert.equal(raw.records[0].item.toolOutput, expected === 1 ? item.toolOutput : next.item.toolOutput)
    const cut = db.prepare('SELECT indexed_through FROM captured_order_cuts WHERE session_id=? AND epoch=?').get(agentSessionId, first.stream.epoch)
    assert.equal(cut.indexed_through, expected)
    assert.equal(db.prepare('SELECT 1 FROM captured_process_headers WHERE sequence=2').get(), undefined)
    db.exec('DROP TRIGGER inject')
    const retry = await store.applyTimelineMutation(next)
    assert.equal(retry.changed, fault === 'original')
    assert.equal(retry.position.sequence, 2)
    const narrow = await store[readCapturedProcessHistory](agentSessionId, { limit: 1 })
    assert.equal(narrow.records[0].processHeader.item.id, item.id)
    assert.equal(narrow.records[0].revision, retry.position.revision)
    const old = await store.readCapturedHistory(agentSessionId, { throughSequence: 1, epoch: first.stream.epoch, recordId: item.id, recordRevision: first.position.revision })
    assert.equal(old.records[0].item, null)
    const outline = await complete(client, { ...reference, limit: 1, processDetails: 'outline', inputProjection: 'committed' })
    assert(outline.items.some(entry => entry.kind === 'group'))
    console.log(JSON.stringify({ fault, rawSequence: expected, replayChanged: retry.changed, recovered: retry.position.sequence }))
  })
}

// Measure only original body values crossing SQLite and their actual JSON decoding.
async function measureProcessRead(db, read) {
  const queries = [], prepare = DatabaseSync.prototype.prepare, parse = JSON.parse
  const marker = 'ORIGINAL-PROCESS-BYTES'
  let selected = 0, decoded = 0
  DatabaseSync.prototype.prepare = function (sql) {
    const stmt = prepare.call(this, sql)
    if (/^SELECT/i.test(sql) && /FROM captured_record_versions|JOIN captured_record_versions/i.test(sql)) {
      for (const method of ['all', 'get']) {
        const original = stmt[method].bind(stmt)
        Object.defineProperty(stmt, method, { value: (...args) => {
          const result = original(...args)
          queries.push(stmt.expandedSQL)
          for (const row of Array.isArray(result) ? result : [result]) {
            if (row?.item_json instanceof Uint8Array) selected += row.item_json.byteLength
            if (typeof row?.item_json === 'string' && row.item_json.includes(marker)) selected += Buffer.byteLength(row.item_json)
          }
          return result
        } })
      }
    }
    return stmt
  }
  JSON.parse = function (value, ...rest) {
    if (typeof value === 'string' && value.startsWith('{') && value.includes(marker)) decoded += Buffer.byteLength(value)
    return parse(value, ...rest)
  }
  let page
  try { page = await read() }
  finally { JSON.parse = parse; DatabaseSync.prototype.prepare = prepare }
  assert(queries.length, 'The selected original SQLite page must run')
  const stats = execFileSync('sqlite3', ['-batch', '-bail', '-readonly', db.location()], {
    input: '.mode off\n.stats on\n' + queries.map(sql => sql + ';').join('\n'), encoding: 'utf8' })
  const misses = [...stats.matchAll(/^Page cache misses:\s+(\d+)/gm)]
  assert.equal(misses.length, queries.length)
  return { page, cost: { selected, decoded, misses: misses.reduce((sum, match) => sum + Number(match[1]), 0) } }
}

async function proveProcessRead() {
  for (const size of [72 * 1024, 112 * 1024]) await withIsolatedStore(async ({ client, store, db }) => {
    const toolOutput = 'ORIGINAL-PROCESS-BYTES' + mixedToolOutput('large', 1536).slice(0, size)
    const item = { ...reply('original-step', 2).item, kind: 'tool_call', toolName: 'tool', toolOutput }
    // The unselected neighbor is never repaired, even if it has the same original bytes.
    const neighbor = { ...item, id: 'neighbor', createdAt: 0, updatedAt: 0 }
    await store.applyTimelineMutation({type: 'upsert', agentSessionId, item: neighbor})
    db.prepare('DELETE FROM captured_process_headers WHERE record_id=?').run(neighbor.id)
    const original = await store.applyTimelineMutation({ type: 'upsert', agentSessionId, item })
    await capture(store, 'healthy-peer', 3)
    prepare(db)
    const input = { ...reference, processDetails: 'outline', inputProjection: 'committed', limit: 2, maxBytes: 24 * 1024 }
    const read = request => measureProcessRead(db, () => complete(client, request))
    const valid = await read(input)
    assert(valid.page.items.some(entry => entry.kind === 'group'))
    assert.equal(valid.cost.selected, 0)
    assert.equal(valid.cost.decoded, 0)
    const recordId = item.id
    const source = page => page.coverage.find(entry => entry.source.kind === 'captured')
    const gapRead = async () => {
      const result = await read(input)
      assert.deepEqual(result.page.items.map(entry => entry.kind), ['item'])
      assert.deepEqual(ids(result.page), ['healthy-peer'])
      const coverage = source(result.page)
      assert.equal(coverage.current, 'partial')
      const gap = coverage.gaps.find(gap => gap.record?.source.recordId === recordId)
      assert.equal(gap?.code, 'AGENT_SESSION_HISTORY_BUDGET')
      assert.equal(typeof gap.continuation, 'string')
      assert.equal(result.cost.selected, 0)
      assert.equal(result.cost.decoded, 0)
      assert(result.cost.misses <= valid.cost.misses + 4)
      const live = await complete(client, { ...input, checkpoint: result.page.window.checkpoint, view: result.page.window.view }, 'readConversationChanges')
      assert.deepEqual(source(live).gaps.find(entry => entry.record?.source.recordId === recordId), gap)
      return { gap, cost: result.cost }
    }
    db.prepare("UPDATE captured_process_headers SET revision='wrong' WHERE record_id=?").run(recordId)
    const stale = await gapRead()
    db.prepare('DELETE FROM captured_process_headers WHERE record_id=?').run(recordId)
    const missing = await gapRead()
    const combined = await read({ ...input, limit: 3, maxBytes: size + 16384 })
    assert(combined.page.items.some(entry => entry.kind === 'group'))
    assert(source(combined.page).gaps.some(gap => gap.record?.source.recordId === neighbor.id))
    const stored = db.prepare('SELECT octet_length(item_json) AS bytes FROM captured_record_versions WHERE record_id=?').get(recordId).bytes
    assert(stored > 0 && stored < size)
    assert.equal(combined.cost.selected, stored)
    assert(combined.cost.decoded > size && combined.cost.decoded < size + 2048)
    db.prepare('DELETE FROM captured_process_headers WHERE record_id=?').run(recordId)
    const recovered = await read({ ...input, maxBytes: size + 16384 })
    assert(recovered.page.items.some(entry => entry.kind === 'group'))
    assert.equal(recovered.cost.selected, stored)
    assert.equal(recovered.cost.decoded, combined.cost.decoded)
    assert(recovered.cost.misses > valid.cost.misses + 5)
    assert.deepEqual(db.prepare('SELECT record_id FROM captured_process_headers').all().map(row => row.record_id), [recordId])
    const reopened = await read(input)
    assert(reopened.page.items.some(entry => entry.kind === 'group'))
    assert.equal(reopened.cost.selected, 0)
    assert.equal(reopened.cost.decoded, 0)
    // Route the same parent and gap through the public Core envelope. A failed new child
    // must release only its own window; replay and the parent remain owned by their caller.
    const routed = { ...input, hostId: 'routed-test-host' }
    db.prepare('DELETE FROM captured_process_headers WHERE record_id=?').run(recordId)
    const released = [], returned = []
    const readRoute = (request, cancel) => readRoutedConversation(request, async inner => {
      const page = await client.readAgentConversation(inner)
      returned.push(page.window)
      cancel?.abort()
      return page
    }, async view => {
      const receipt = await client.releaseConversationView({ ...reference, view })
      released.push(receipt)
      return receipt
    }, cancel?.signal)
    const parent = await readRoute(routed)
    const routedGap = source(parent).gaps.find(gap => gap.record?.source.recordId === recordId)
    const child = { hostId: routed.hostId, agentSessionId, cursor: routedGap.continuation }
    returned.length = 0
    await assert.rejects(readRoute(child, new AbortController()), { name: 'AbortError' })
    assert.equal(released.length, 1)
    assert.equal(released[0].viewId, returned[0].id)
    assert.equal(released[0].released, true)
    assert.equal((await readRoute({ ...routed, view: parent.window.view })).window.id, parent.window.id)
    returned.length = 0
    await assert.rejects(readRoute({ ...child, maxBytes: 5600 }), {code:'AGENT_SESSION_HISTORY_BUDGET'})
    assert(returned.length > 0, 'source returned a new child before the route exceeded its budget')
    assert.equal(released.length, 2)
    assert.equal(released[1].viewId, returned[0].id)
    const routedDetail = await readRoute(child)
    assert.equal(routedDetail.window.anchor.revision, original.position.revision)
    assert.equal(routedDetail.window.anchor.record.hostId, reference.hostId)
    assert.equal(routedDetail.window.anchor.frontier.hostId, routed.hostId)
    const exactInput = { ...reference, cursor: stale.gap.continuation }
    const exact = await complete(client, exactInput)
    assert.equal(exact.window.anchor.revision, original.position.revision)
    assert.equal(exact.window.itemCount, 1)
    const exactBody = page => {
      const unit = page.items[0].kind === 'fragment'
        ? JSON.parse(Buffer.concat(page.items.map(entry => Buffer.from(entry.dataBase64, 'base64'))).toString())
        : page.items[0].item
      return unit.records[0].original.item
    }
    assert.equal(exactBody(exact).toolOutput, toolOutput)
    // A version preserved before the retirement cut remains reachable after a current kind change.
    db.prepare('DELETE FROM captured_retirement_cuts WHERE session_id=?').run(agentSessionId)
    await store.applyTimelineMutation({ type: 'upsert', agentSessionId, item: { ...reply(recordId, 2, 'later public reply').item, updatedAt: 5 } })
    const oldBudgetRead = await store[readCapturedProcessHistory](agentSessionId, { epoch: original.stream.epoch,
      throughSequence: original.position.sequence, recordId, recordRevision: original.position.revision }, input.maxBytes)
    assert.equal(db.prepare('SELECT kind FROM captured_record_heads WHERE record_id=?').get(recordId).kind, 'assistant_message')
    assert.equal(oldBudgetRead.records[0].bodyBytes, recovered.cost.decoded)
    const frozen = await complete(client, exactInput)
    assert.equal(frozen.window.anchor.revision, original.position.revision)
    assert.equal(exactBody(frozen).toolOutput, toolOutput)
    db.prepare("UPDATE captured_record_versions SET item_json='null' WHERE session_id=? AND sequence=?").run(agentSessionId, original.position.sequence)
    const retired = await complete(client, { ...reference, cursor: missing.gap.continuation })
    assert.deepEqual(retired.items, [])
    assert(source(retired).gaps.some(gap => gap.code === 'AGENT_CONVERSATION_VERSION_UNAVAILABLE'))
    console.log(JSON.stringify({ proof: 'process-read', size, valid: valid.cost, stale: stale.cost, missing: missing.cost, recovered: recovered.cost, reopened: reopened.cost }))
  })
}

async function proveFrozenProcessRange() {
  await withIsolatedStore(async ({ client, store, db }) => {
    await capture(store, 'before-range', 1)
    const lower = (await client.conversationCheckpoint(reference)).checkpoint
    const item = { ...reply('unknown-range-member', 2).item, kind: 'tool_call', toolName: 'tool', toolOutput: 'x'.repeat(80 * 1024) }
    await store.applyTimelineMutation({ type: 'upsert', agentSessionId, item })
    await capture(store, 'healthy-in-range', 3)
    const through = (await client.conversationCheckpoint(reference)).checkpoint
    db.prepare('DELETE FROM captured_retirement_cuts WHERE session_id=?').run(agentSessionId)
    await store.applyTimelineMutation({ type:'upsert', agentSessionId, item: reply(item.id, 5, 'later public body').item })
    db.prepare('DELETE FROM captured_process_headers WHERE record_id=?').run(item.id)
    const page = await complete(client, { ...reference, processDetails:'outline', maxBytes: 24*1024, checkpoint:lower, through }, 'readConversationChanges')
    assert.deepEqual(ids(page), ['healthy-in-range'])
    const coverage = page.coverage.find(source => source.source.kind === 'captured')
    assert.equal(coverage.current, 'partial')
    const gaps = coverage.gaps
    assert(gaps.some(gap => gap.code === 'AGENT_CONVERSATION_INPUT_SOURCE_UNCONFIRMED'))
    assert(!gaps.some(gap => gap.record?.source.recordId === item.id || gap.continuation))
    console.log(JSON.stringify({ proof:'frozen-process-range', originalInputMembership:'unknown', healthyPeer:true, detailGranted:false }))
  })
}

async function proveDenseProcessCoverage() {
  for (const orderPending of [false, true]) await withIsolatedStore(async ({ client, store, db }) => {
    const sourceGaps = Array.from({ length: orderPending ? 99 : 100 }, (_, i) => ({ code: 'original-' + i, message: 'retained source gap' }))
    const count = orderPending ? 2 : 99
    if (orderPending) await capture(store, 'older-original', 1)
    const toolOutput = 'x'.repeat(80 * 1024)
    for (let i = 0; i < count; i++) await store.applyTimelineMutation({type: 'append', agentSessionId,
      item: { ...reply('dense-' + i, i+1).item, kind:'tool_call', toolName:'tool', toolOutput } })
    await capture(store, 'healthy-peer', 500)
    prepare(db)
    if (orderPending) db.exec('DELETE FROM captured_order_roots')
    db.exec('DELETE FROM captured_process_headers')
    db.prepare('UPDATE captured_streams SET gaps_json=? WHERE session_id=?').run(JSON.stringify(sourceGaps), agentSessionId)
    const route = { ...reference, hostId: 'route-test', processDetails:'outline', inputProjection:'committed', limit: 100 }
    const read = input => readRoutedConversation(input, inner => client.readAgentConversation(inner),
      view => client.releaseConversationView({ ...reference, view }))
    const coverage = result => result.coverage.find(source => source.source.kind === 'captured')
    const assemble = async input => {
      let page = await read(input), collected = consumeConversationWindowPage(page), pages = 1
      while (collected.kind === 'pending') {
        assert(coverage(page).gaps.length <= 100)
        assert(Buffer.byteLength(JSON.stringify(page)) <= 65536)
        page = await read({ ...input, cursor: page.nextCursor })
        collected = consumeConversationWindowPage(page, collected.pending)
        assert(++pages < 30)
      }
      return { page, snapshot: collected.snapshot, pages }
    }
    const { page, snapshot, pages } = await assemble({ ...route, limit: count + 1 })
    assert.equal(page.window.itemCount, 1)
    assert.deepEqual(ids(page), ['healthy-peer'])
    const ordinaryGaps = coverage(page).gaps
    assert.deepEqual(ordinaryGaps.slice(0, sourceGaps.length), sourceGaps)
    assert.equal(ordinaryGaps.length, 100)
    const gaps = coverage(snapshot).gaps
    assert.deepEqual(gaps.filter(gap => !gap.record), ordinaryGaps)
    assert.equal(new Set(gaps.filter(gap => gap.continuation).map(gap => gap.record.source.recordId)).size, count)
    assert.equal(snapshot.units[0].event.reference.source.recordId, 'healthy-peer')
    const exact = await read({ hostId: route.hostId, agentSessionId, cursor: gaps[0].continuation })
    assert.equal(exact.window.anchor.record.source.recordId, gaps[0].record.source.recordId)
    if (orderPending) {
      assert.equal(ordinaryGaps.at(-1).code, 'AGENT_CONVERSATION_CAPTURE_ORDER_UNAVAILABLE')
      assert(page.window.navigation.older)
      const older = await assemble({ ...route, cursor: page.window.navigation.available?.older ?? page.window.navigation.older, limit: count + 1 })
      assert(older.snapshot.units.some(unit => unit.event.reference.source.recordId === 'older-original'),
        'Earlier must reach the original healthy captured record')
      assert.deepEqual(coverage(older.snapshot).gaps.filter(gap => !gap.record), ordinaryGaps)
    }
    console.log(JSON.stringify({ proof:'dense-process-coverage', limit:count + 1, budget:65536,
      sourceGaps:sourceGaps.length, selectedGaps:count, pages, orderPending }))
  })
  await withIsolatedStore(async ({ client, store, db }) => {
    await capture(store, 'original-before-order-failure', 1)
    prepare(db)
    db.exec('DELETE FROM captured_order_roots')
    const sourceGaps = Array.from({ length: 100 }, (_, i) => ({ code: 'source-' + i, message: 'Retained original gap' }))
    db.prepare('UPDATE captured_streams SET gaps_json=? WHERE session_id=?').run(JSON.stringify(sourceGaps), agentSessionId)
    const input = { ...reference, inputProjection: 'committed', limit: 2 }
    const opening = await complete(client, input)
    await capture(store, 'original-after-order-failure', 2)
    const changed = await complete(client, { ...input, view: opening.window.view, checkpoint: opening.window.checkpoint }, 'readConversationChanges')
    assert(ids(changed).includes('original-after-order-failure'))
    for (const page of [opening, changed]) {
      const captured = page.coverage.find(source => source.source.kind === 'captured')
      assert.equal(captured.current, 'partial', 'Accept the original ordering fact even when all diagnostic slots are filled')
      assert.deepEqual(captured.gaps, sourceGaps)
    }
    console.log(JSON.stringify({ proof: 'saturated-order-coverage', originalGaps: 100, remainedPartial: true }))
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

function withOrderSelectorFixture(members, proof) {
  const db = new DatabaseSync(':memory:')
  const session = 'captured-order-fixture'
  const epoch = 'same-original-epoch'
  const through = members.length
  try {
    db.exec('CREATE TABLE captured_streams (session_id TEXT PRIMARY KEY)')
    db.prepare('INSERT INTO captured_streams VALUES (?)').run(session)
    db.exec(capturedOrderTreeSchema)
    db.exec(`CREATE TABLE captured_order_cuts (
      session_id TEXT NOT NULL,epoch TEXT NOT NULL,baseline INTEGER NOT NULL,indexed_through INTEGER NOT NULL,
      PRIMARY KEY(session_id,epoch,baseline));
     CREATE TABLE captured_order_roots (
      session_id TEXT NOT NULL,epoch TEXT NOT NULL,through_sequence INTEGER NOT NULL,root_id INTEGER,
      PRIMARY KEY(session_id,epoch,through_sequence));`)
    const tree = new CapturedOrderTree(db, session, epoch)
    const root = tree.rebuild(members)
    const publish = db.prepare('INSERT INTO captured_order_roots VALUES (?,?,?,?)')
    const advance = db.prepare('UPDATE captured_order_cuts SET indexed_through=? WHERE session_id=? AND epoch=?')
    db.prepare('INSERT INTO captured_order_cuts VALUES (?,?,?,?)').run(session, epoch, through, through)
    publish.run(session, epoch, through, root)
    proof({ db, tree, root, through, publish: (sequence, next) => publish.run(session, epoch, sequence, next),
      advance: sequence => advance.run(sequence, session, epoch),
      select: (sequence, cut, before, limit) => selectCapturedOrder(db, session, { epoch, sequence }, cut, before, limit) })
  } finally { db.close() }
}

const selectorMember = (lane, position, first_sequence, record_id, recorded_at) =>
  ({ lane, position, first_sequence, record_id, recorded_at })
const selectorIds = result => result.records.map(row => row.record_id)

function measureOrderSelector(db, select) {
  const originalPrepare = db.prepare
  const trace = { prepared: [], calls: [] }
  db.prepare = function (sql) {
    const statement = originalPrepare.call(this, sql)
    trace.prepared.push(sql)
    for (const method of ['get', 'all', 'iterate']) {
      const execute = statement[method].bind(statement)
      statement[method] = (...args) => {
        trace.calls.push({ sql, method, args })
        return execute(...args)
      }
    }
    return statement
  }
  let result
  try { result = select() }
  finally { db.prepare = originalPrepare }
  const rootReads = trace.calls.filter(call => /\bFROM\s+captured_order_roots\b/i.test(call.sql))
  const nodeReads = trace.calls.filter(call => /\bFROM\s+captured_order_tree_nodes\b/i.test(call.sql))
  assert.equal(rootReads.length, 1, 'one indexed lookup must select the exact historical root')
  assert(nodeReads.length > 0, 'the requested old page must actually read the historical tree')
  for (const { sql, method, args } of [...rootReads, nodeReads[0]]) {
    assert.equal(method, 'get')
    const plan = db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...args).map(row => row.detail)
    assert(plan.some(detail => /\bSEARCH\b/.test(detail)), JSON.stringify(plan))
    assert(plan.every(detail => !/SCAN |TEMP B-TREE/.test(detail)), JSON.stringify(plan))
  }
  return { result, prepared: trace.prepared, gets: trace.calls.filter(call => call.method === 'get').length,
    calls: trace.calls.map(({ sql, method }) => [sql, method]), nodeIds: nodeReads.map(call => call.args[0]) }
}

function proveScale() {
  const lane = '[null,"input","original"]'
  const olderThan = [[lane, 90_000, 5]]
  const members = [100, 200, 300, 400, 90_000].map((position, index) =>
    selectorMember(lane, position, index + 1, `original-${position}`, index + 1))
  for (const newLanes of [false, true]) {
    withOrderSelectorFixture(members, ({ db, tree, root, through, publish, advance, select }) => {
      let latest = root
      let inserted = 0
      let baseline
      const samples = []
      for (const additions of [0, 100, 10_000]) {
        db.exec('BEGIN')
        while (inserted < additions) {
          const offset = ++inserted
          const sequence = through + offset
          const source = newLanes ? `[null,"later-${offset}","original"]` : lane
          latest = tree.insert(latest, selectorMember(source, 90_000 - offset, sequence, `later-${offset}`, sequence))
          publish(sequence, latest)
        }
        const current = through + additions
        advance(current)
        db.exec('COMMIT')

        const sample = measureOrderSelector(db, () => select(current, through, olderThan, 3))
        assert.deepEqual(selectorIds(sample.result), ['original-400', 'original-300', 'original-200'])
        assert.deepEqual(sample.result.next, [[lane, 200, 2]])
        baseline ??= sample
        assert.deepEqual(sample, baseline, 'future membership must not change old IDs, cursor, SQL calls, or node IDs')
        if (additions) {
          assert.deepEqual(selectorIds(select(current, current, olderThan, 1)), [`later-${newLanes ? additions : 1}`])
        }
        samples.push({ additions, prepares: sample.prepared.length, gets: sample.gets, nodeReads: sample.nodeIds.length })
      }
      console.log(JSON.stringify({ proof: 'frozen-selector-cost', arrivals: newLanes ? 'new-lanes' : 'same-lane-lower-position', through, samples }))
    })
  }
}

function proveEmptyLane() {
  const members = [200, 100, null, 50].map((clock, index) => {
    const label = 'abcd'[index]
    return selectorMember(`[null,"lane-${label}","original"]`, 1, index + 1, label, clock)
  })
  withOrderSelectorFixture(members, ({ through, select }) => {
    const full = select(through, through, [], members.length)
    assert.deepEqual(selectorIds(full), ['a', 'b', 'd', 'c'])
    assert.equal(full.next, null)
    const paged = []
    let before = []
    for (let index = 0; index < members.length; index++) {
      const page = select(through, through, before, 1)
      assert.equal(page.records.length, 1)
      paged.push(...selectorIds(page))
      before = page.next
      assert.equal(before === null, index === members.length - 1)
    }
    assert.deepEqual(paged, selectorIds(full))
    console.log(JSON.stringify({ proof: 'frozen-selector-empty-lane', ids: paged }))
  })
  const journalOnly = [20, null, 10].map((clock, index) => {
    const label = 'abc'[index]
    return selectorMember(`[null,"lane-${label}","original"]`, 1, index + 1, label, clock)
  })
  withOrderSelectorFixture(journalOnly, ({ through, select }) => {
    // Only the actual lanes at the frozen cut participate in its merge tree.
    assert.deepEqual(selectorIds(select(through, through, [], 3)), ['c', 'b', 'a'])
  })
}

async function proveProcessGapSurvivesLaterCapture() {
  for (const prepared of [false, true]) await withIsolatedStore(async ({ client, store, db }) => {
    const step = { ...reply('unread-process', 2).item, kind: 'tool_call', toolOutput: 'x'.repeat(96 * 1024) }
    const original = await store.applyTimelineMutation({ type: 'append', agentSessionId, item: step })
    if (prepared) prepare(db)
    db.prepare('DELETE FROM captured_process_headers WHERE record_id=?').run(step.id)
    const input = { ...reference, processDetails: 'outline', inputProjection: 'committed', maxBytes: 64 * 1024 }
    const first = await complete(client, input)
    const gap = page => page.coverage.find(source => source.source.kind === 'captured')?.gaps.find(entry => entry.record?.source.recordId === step.id)
    assert.deepEqual(first.items, [])
    assert(gap(first)?.continuation)
    await capture(store, 'later-independent-observation', 3)
    const change = page => complete(client, { ...input, checkpoint: page.window.checkpoint, view: page.window.view }, 'readConversationChanges')
    const next = await change(first)
    assert.deepEqual(ids(next), ['later-independent-observation'])
    assert(gap(next), 'an unrelated captured update keeps the gap from a page with no readable peers')
    assert.deepEqual(gap(next), gap(first))
    const exact = await complete(client, { ...reference, cursor: gap(next).continuation })
    assert.equal(exact.window.anchor.revision, original.position.revision)
    await store.applyTimelineMutation({ type: 'update', agentSessionId, itemId: step.id, updatedAt: 4, toolOutput: 'small current output' })
    assert.equal(gap(await change(next)), undefined, 'a selected replacement for the same record clears its old outline gap')
    console.log(JSON.stringify({ proof: 'unrelated-update-keeps-process-gap', prepared, sameVersion: true, clearsOnRevisit: true }))
  })
}

async function proveUnconfirmedRoots() {
  const unavailable = { code: 'AGENT_CONVERSATION_CAPTURE_ORDER_UNAVAILABLE' }
  withOrderSelectorFixture([selectorMember('', 1, 1, 'original-root', 1)], ({ db, root, through, select }) => {
    db.prepare('UPDATE captured_order_tree_nodes SET left_id=node_id WHERE node_id=?').run(root)
    assert.throws(() => select(through, through, [], 1), unavailable)
    db.exec('UPDATE captured_order_roots SET root_id=NULL')
    assert.throws(() => select(through, through, [], 1), unavailable)
  })
  await withIsolatedStore(async ({ client, store, db }) => {
    await capture(store, 'certified-prefix', 1)
    prepare(db)
    let original = capturedStream(db, agentSessionId)
    for (const table of ['captured_order_tree_nodes', 'captured_order_roots', 'captured_order_cuts', 'captured_order_witnesses']) {
      db.exec(`CREATE TRIGGER fail_single_projection_write BEFORE ${table === 'captured_order_cuts' ? 'UPDATE' : 'INSERT'} ON ${table}
        BEGIN SELECT RAISE(IGNORE); END`)
      try {
        assert((await capture(store, table, original.sequence + 1)).changed)
        const current = capturedStream(db, agentSessionId)
        assert.throws(() => selectCapturedOrder(db, agentSessionId, current, current.sequence, [], 2), unavailable)
        assert(selectCapturedOrder(db, agentSessionId, current, original.sequence, [], 2).records.length > 0)
      } finally { db.exec('DROP TRIGGER fail_single_projection_write') }
      prepare(db)
      original = capturedStream(db, agentSessionId)
      assert.equal(selectCapturedOrder(db, agentSessionId, original, original.sequence, [], 2).records[0].record_id, table)
    }
    const request = { ...reference, inputProjection: 'committed', limit: 1 }
    const ordered = await complete(client, request)
    db.prepare('DELETE FROM captured_order_roots WHERE session_id=? AND epoch=? AND through_sequence=?')
      .run(agentSessionId, original.epoch, original.sequence)
    assert.throws(() => selectCapturedOrder(db, agentSessionId, original, original.sequence, [], 2), unavailable)
    const fresh = await complete(client, request)
    assert.deepEqual(lastSource(fresh), lastSource(ordered))
    assert.deepEqual(ids(fresh), ids(ordered))
    assert(fresh.coverage.some(source => source.source.kind === 'captured' && source.current === 'partial' &&
      source.gaps.some(gap => gap.code === unavailable.code)))
    const frozen = await complete(client, { ...request, cursor: ordered.window.navigation.older })
    assert.deepEqual(lastSource(frozen), lastSource(ordered))
    assert(frozen.coverage.some(source => source.source.kind === 'captured' && source.current === 'unavailable'))
  })
  await withIsolatedStore(async ({ store, db }) => {
    await capture(store, 'head-with-missing-version', 1)
    await capture(store, 'other-head', 2)
    useLegacyOrder(db)
    db.prepare('DELETE FROM captured_record_versions WHERE session_id=? AND sequence=?').run(agentSessionId, 1)
    assert.throws(() => prepare(db), unavailable)
  })
  await withIsolatedStore(async ({ store, db }) => {
    await capture(store, 'covered', 1)
    prepare(db)
    db.exec(`CREATE TRIGGER stalled_order BEFORE UPDATE ON captured_order_cuts BEGIN SELECT RAISE(ABORT, 'stalled'); END`)
    await capture(store, 'version-lost-its-head', 2)
    db.exec('DROP TRIGGER stalled_order')
    db.prepare('DELETE FROM captured_record_heads WHERE session_id=? AND record_id=?').run(agentSessionId, 'version-lost-its-head')
    assert.throws(() => prepare(db), unavailable)
  })
  await withIsolatedStore(async ({ store, db }) => {
    const id = 'body-only-order-repair'
    await capture(store, id, 1)
    prepare(db)
    const original = capturedStream(db, agentSessionId)
    db.exec(`CREATE TRIGGER stalled_order BEFORE UPDATE ON captured_order_cuts BEGIN SELECT RAISE(ABORT, 'stalled'); END`)
    const body = reply(id, 1, 'edited body at the same original position')
    const result = await store.applyTimelineMutation({ ...body, type: 'upsert', item: { ...body.item, updatedAt: 2 } })
    db.exec('DROP TRIGGER stalled_order')
    prepare(db)
    const roots = db.prepare('SELECT root_id FROM captured_order_roots WHERE session_id=? AND epoch=? ORDER BY through_sequence')
      .all(agentSessionId, original.epoch)
    assert.equal(roots.length, 2, 'repair must publish a root receipt even when membership did not change')
    assert.equal(roots[0].root_id, roots[1].root_id)
    const page = await store.readCapturedHistory(agentSessionId, { epoch: original.epoch,
      order: { through: result.position.sequence, before: [] }, limit: 1 })
    assert.equal(page.records[0].item.content, body.item.content)
  })
  console.log(JSON.stringify({ proof: 'order-root-integrity', knownCutRequired: true, orphanSourceRejected: true }))
}

function capturedSelection(record) {
  return {
    id: record.item?.id ?? record.recordId,
    firstSequence: record.firstSequence,
    sequence: record.sequence,
    revision: record.revision,
    retired: record.item === null
  }
}

function capturedWireMembers(frame) {
  return frame.items.flatMap(entry => entry.kind === 'item' ? entry.item.records : [])
    .filter(record => record.reference.source.kind === 'captured')
    .map(record => ({ id: record.reference.source.recordId, firstSequence: record.order.firstSequence, revision: record.revision }))
}

// Forward each query to the real Store and observe its selected version headers before projection.
function observeCapturedSelections(store, processDetails, substitute = (_query, page) => page) {
  const key = processDetails === 'outline' ? readCapturedProcessHistory : 'readCapturedHistory'
  const read = store[key].bind(store)
  const selections = []
  store[key] = async (id, query) => {
    if (!query?.order) return read(id, query)
    assert.equal(id, agentSessionId)
    const selection = { query }
    selections.push(selection)
    try {
      const page = substitute(query, await read(id, query))
      selection.records = page.records.map(capturedSelection)
      return page
    } catch (error) {
      selection.error = error.code ?? error.message
      throw error
    }
  }
  return selections
}

async function proveHistoricalCoverage(processDetails) {
  await withIsolatedStore(async ({ client, store, db }) => {
    const processId = 'original-next-process'
    const promptId = 'prompt:earlier-0'
    await capture(store, 'original-earliest', 10)
    const process = (await store.applyTimelineMutation({ type: 'append', agentSessionId, item: {
      id: processId, agentSessionId, kind: 'tool_call', source: 'agentmux', status: 'complete',
      title: 'Original next process', toolName: 'inspect', toolInput: 'original argument',
      createdAt: 20, updatedAt: 20
    } })).position
    await capture(store, 'original-near-head', 40)
    await capture(store, 'original-head', 50)
    const prompt = (await store.applyTimelineMutation({ type: 'append', agentSessionId, item: {
      id: promptId, agentSessionId, kind: 'user_message', source: 'user', status: 'recorded',
      title: 'Original older input', content: 'Original older input', createdAt: 30, updatedAt: 30,
      authorHuman: true, publicContent: 'confirmed', inputRef: promptKey(0),
      inputOrigin: { queueId: 'original-input-queue', incarnation: 'original-input-incarnation', sequence: 1 },
      inputSubmission: { status: 'admitted', observation: 'closed' }
    } })).position
    prepare(db)
    const request = { ...reference, inputProjection: 'committed', limit: 2, maxBytes: 4 * 1024 * 1024,
      ...(processDetails ? { processDetails } : {}) }
    const read = cursor => complete(client, { ...request, ...(cursor ? { cursor } : {}) })
    const openings = [await read(), await read(), await read()]
    const cursors = openings.map(page => page.window.navigation.older)
    assert(cursors.every(Boolean), 'every original opening must issue its first Older cursor')
    assert.equal(new Set(cursors).size, 3, 'each phase must use an unvisited original view')
    const originalCut = lastSource(openings[0])
    assert.equal(originalCut.sequence, 5)
    for (const opening of openings) {
      assert.deepEqual(lastSource(opening), originalCut)
      assert.deepEqual(capturedWireMembers(opening).map(member => member.id), ['original-head', 'original-near-head'])
    }

    const selections = observeCapturedSelections(store, processDetails)
    const verifyOlder = async (cursor, phase) => {
      selections.length = 0
      const page = await read(cursor)
      assert.equal(selections.length, 1, phase + ' must physically read the next captured page')
      assert.equal(selections[0].error, undefined, phase + ' must read original order successfully')
      const expected = [prompt, process].map(position => ({ ...position, retired: false }))
      assert.deepEqual(selections[0].records, expected, phase + ' must select the original next members and versions')
      const query = selections[0].query
      assert.equal(query.epoch, originalCut.epoch)
      assert.equal(query.throughSequence, originalCut.sequence)
      assert.equal(query.order.through, originalCut.sequence)
      assert(query.order.before.length > 0, phase + ' must use the original lane continuation')
      assert.deepEqual(lastSource(page), originalCut)
      const coverage = page.coverage.find(source => source.source.kind === 'captured')
      assert.equal(coverage.current, 'partial')
      assert.deepEqual(coverage.gaps, [])
      const entries = page.items.map(entry => entry.kind === 'group' ? 'process-group' : entry.item.event.reference.source.recordId)
      assert.deepEqual(entries, ['original-head', 'original-near-head', promptId, processDetails ? 'process-group' : processId])
      assert(page.window.navigation.older, 'the earlier original remains reachable')
      const expectedWire = ({ id, firstSequence, revision }) => ({ id, firstSequence, revision })
      assert.deepEqual(capturedWireMembers(page).slice(2), (processDetails ? [prompt] : [prompt, process]).map(expectedWire))
      if (processDetails) {
        const [{ group }] = page.items.filter(entry => entry.kind === 'group')
        assert.equal(group.recordCount, 1)
        const detail = await complete(client, { ...request, processDetails: 'deferred', cursor: group.read })
        assert.deepEqual(capturedWireMembers(detail), [expectedWire(process)])
        assert.deepEqual(lastSource(detail), originalCut)
      }
    }

    await verifyOlder(cursors[0], 'before fault')
    db.exec(`CREATE TRIGGER historical_order_failure BEFORE UPDATE ON captured_order_cuts
      BEGIN SELECT RAISE(ABORT, 'test historical derived watermark unavailable'); END`)
    try {
      const newer = await capture(store, 'captured-while-order-stalled', 70)
      assert(newer.changed, 'the original capture must commit during the derived fault')
      assert.equal(newer.stream.epoch, originalCut.epoch)
      assert.equal(newer.stream.sequence, originalCut.sequence + 1)
      const exact = await store.readCapturedHistory(agentSessionId, { epoch: newer.stream.epoch,
        throughSequence: newer.stream.sequence, recordId: newer.position.id, recordRevision: newer.position.revision, limit: 1 })
      assert.deepEqual(exact.records.map(capturedSelection), [{ ...newer.position, retired: false }])
      const partial = await read()
      assert.deepEqual(lastSource(partial), { ...originalCut, sequence: newer.stream.sequence })
      assert(capturedWireMembers(partial).some(member => member.id === 'captured-while-order-stalled'))
      assert(partial.coverage.some(source => source.source.kind === 'captured' && source.current === 'partial' &&
        source.gaps.some(gap => gap.code === 'AGENT_CONVERSATION_CAPTURE_ORDER_UNAVAILABLE')), 'fresh current order must report the actual derived fault')
      await verifyOlder(cursors[1], 'during fault')
    } finally { db.exec('DROP TRIGGER historical_order_failure') }

    const original = originalRows(db)
    prepare(db)
    assert.deepEqual(originalRows(db), original)
    const rebuilt = await read()
    assert.equal(capturedWireMembers(rebuilt)[0].id, 'captured-while-order-stalled')
    assert.equal(lastSource(rebuilt).sequence, originalCut.sequence + 1)
    await verifyOlder(cursors[2], 'after rebuild')
    console.log(JSON.stringify({ proof: 'historical-captured-coverage', processDetails: processDetails ?? 'plain',
      epoch: originalCut.epoch, originalCut: originalCut.sequence, currentCut: lastSource(rebuilt).sequence, views: cursors.length }))
  })
}

async function proveRetiredCapturedReturn() {
  await withIsolatedStore(async ({ client, store, db }) => {
    const total = 1_350, lastId = `return-reply-${total}`
    await capture(store, 'return-reply-1', 1)
    db.exec('BEGIN IMMEDIATE')
    for (let sequence = 2; sequence <= total; sequence++) commitCapturedMutation(db, reply(`return-reply-${sequence}`, sequence))
    db.exec('COMMIT')
    prepare(db)

    const limit = 100
    const request = { ...reference, inputProjection: 'committed', limit, maxBytes: 4 * 1024 * 1024 }
    const read = cursor => complete(client, { ...request, ...(cursor ? { cursor } : {}) })
    const first = await read(), originalCut = lastSource(first), originalMembers = capturedWireMembers(first)
    assert.equal(originalCut.sequence, total)
    assert.deepEqual(originalMembers.map(member => member.id), Array.from({ length: limit }, (_, index) => `return-reply-${total - index}`))
    let page = first
    for (let turn = 0; turn < 13; turn++) {
      assert(page.window.navigation.older)
      page = await read(page.window.navigation.older)
    }
    assert.equal(capturedWireMembers(page).length, 1_200)
    assert(!capturedWireMembers(page).some(member => member.id === lastId), 'the original head must be evicted before the return')
    assert.equal(page.window.navigation.latest, undefined)

    const revised = reply(lastId, total, 'later replacement that cannot fill the original gap')
    const commit = await store.applyTimelineMutation({ ...revised, type: 'upsert', item: { ...revised.item, updatedAt: total + 1 } })
    assert(commit.changed)
    assert.equal(commit.stream.epoch, originalCut.epoch)
    assert.equal(commit.stream.sequence, total + 1)
    assert.notEqual(commit.position.revision, originalMembers[0].revision)
    const original = await store.readCapturedHistory(agentSessionId, { epoch: originalCut.epoch, throughSequence: originalCut.sequence,
      recordId: lastId, recordRevision: originalMembers[0].revision, limit: 1 })
    assert.deepEqual(original.records.map(capturedSelection), [{ ...originalMembers[0], sequence: total, retired: true }])

    let omitHealthyMember = false
    const selections = observeCapturedSelections(store, undefined, (query, selected) => {
      if (!omitHealthyMember || query.order.before.length) return selected
      omitHealthyMember = false
      return { ...selected, records: selected.records.filter(record => record.item?.id !== originalMembers[1].id) }
    })
    assert(page.window.navigation.newer)
    page = await read(page.window.navigation.newer)
    assert.equal(capturedWireMembers(page)[0].id, `return-reply-${total - limit}`)
    const returnToHead = page.window.navigation.newer
    assert(returnToHead)
    omitHealthyMember = true
    await assert.rejects(() => read(returnToHead), { code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' },
      'a matching retired header must not excuse a missing healthy selected member')
    assert.equal(omitHealthyMember, false, 'the tampered original page must actually reach the Reader')

    selections.length = 0
    const returned = await read(returnToHead)
    assert.equal(selections.length, 1, 'returning must physically read the evicted original page')
    assert.deepEqual(selections[0].query.order, { through: originalCut.sequence, before: [] })
    assert.equal(selections[0].query.throughSequence, originalCut.sequence)
    assert.equal(selections[0].query.epoch, originalCut.epoch)
    assert.deepEqual(selections[0].records, originalMembers.map((member, index) => ({ ...member, sequence: total - index, retired: index === 0 })))
    const members = capturedWireMembers(returned)
    assert.deepEqual(members.slice(0, limit - 1), originalMembers.slice(1))
    assert.equal(members[limit - 1].id, `return-reply-${total - limit}`)
    assert(!members.some(member => member.id === lastId))
    assert.deepEqual(lastSource(returned), originalCut)
    assert.equal(returned.window.navigation.newer, null)
    const coverage = returned.coverage.find(source => source.source.kind === 'captured')
    assert.equal(coverage.current, 'partial')
    assert.deepEqual(coverage.gaps.map(gap => gap.code), ['AGENT_CONVERSATION_VERSION_UNAVAILABLE'])
    assert.equal(coverage.gaps[0].continuation, undefined)
    console.log(JSON.stringify({ proof: 'retired-captured-return', before: total, returnedPhysicalMembers: selections[0].records.length,
      retainedVisibleMembers: limit - 1, originalRevision: originalMembers[0].revision, changedMembershipRejected: true }))
  })
}

async function proveHistoricalReturn() {
  await proveHistoricalCoverage()
  await proveHistoricalCoverage('outline')
  await proveRetiredCapturedReturn()
  await withIsolatedStore(async ({ store, db }) => {
    await capture(store, 'other-original', 100)
    const input = reply('prompt:earlier-0', 200)
    const base = { ...input, item: { ...input.item, kind: 'user_message', source: 'user', authorHuman: true,
      publicContent: 'confirmed', inputRef: promptKey(0) } }
    await store.applyTimelineMutation(base)
    prepare(db)
    const initial = capturedStream(db, agentSessionId)
    db.exec(`CREATE TRIGGER historical_order_failure BEFORE UPDATE ON captured_order_cuts
      BEGIN SELECT RAISE(ABORT, 'test historical derived watermark unavailable'); END`)
    const move = sequence => store.applyTimelineMutation({ ...base, type: 'upsert', item: {
      ...base.item, updatedAt: 200 + sequence, inputOrigin: { queueId: 'late-original', incarnation: 'same-original', sequence },
      inputSubmission: { status: 'admitted', observation: 'closed' }
    } })
    const middle = await move(3)
    const later = await move(4)
    assert.equal(initial.sequence + 1, middle.position.sequence)
    assert.equal(middle.position.sequence + 1, later.position.sequence)
    db.exec('DROP TRIGGER historical_order_failure')
    prepare(db)
    const stream = capturedStream(db, agentSessionId)
    const select = cut => selectCapturedOrder(db, agentSessionId, stream, cut, [], 2).records
      .find(member => member.record_id === base.item.id)
    assert.deepEqual([select(initial.sequence).position, select(middle.position.sequence).position, select(later.position.sequence).position],
      [initial.sequence, 3, 4])
    const preserved = await store.readCapturedHistory(agentSessionId, { epoch: initial.epoch, throughSequence: middle.position.sequence,
      recordId: middle.position.id, recordRevision: middle.position.revision, limit: 1 })
    assert.deepEqual(preserved.records.map(capturedSelection), [{ ...middle.position, retired: false }])
    const beforeRollback = capturedStream(db, agentSessionId)
    const originalBeforeRollback = originalRows(db)
    db.exec(`CREATE TRIGGER cannot_record_original AFTER INSERT ON captured_record_versions
      BEGIN SELECT RAISE(ROLLBACK, 'test original version transaction rollback'); END`)
    await assert.rejects(move(5), /Session persistence is unavailable/)
    assert.deepEqual(capturedStream(db, agentSessionId), beforeRollback)
    assert.deepEqual(originalRows(db), originalBeforeRollback)
    db.exec('DROP TRIGGER cannot_record_original')
    db.exec('DROP TABLE captured_order_tree_nodes')
    assert.throws(() => prepare(db), { code: 'AGENT_CONVERSATION_CAPTURE_ORDER_UNAVAILABLE' })
    console.log(JSON.stringify({ proof: 'retained-order-fact-catch-up', original: initial.sequence,
      middle: middle.position.sequence, latest: later.position.sequence, originalTransactionRollbackPreserved: true, missingPrefixReported: true }))
  })
}

async function proveUncoveredLegacyOrder() {
  await withIsolatedStore(async ({ client, store, db }) => {
    await capture(store, 'covered-at-opening', 10)
    prepare(db)
    const covered = capturedStream(db, agentSessionId)
    db.exec(`CREATE TRIGGER old_projection_did_not_advance BEFORE UPDATE ON captured_order_cuts
      BEGIN SELECT RAISE(ABORT, 'test legacy unsaved projection'); END`)
    await capture(store, 'first-known-before-missing', 11)
    const known = await capture(store, 'last-known-before-missing', 12)
    const write = reply('legacy-later', 20)
    const unsupported = await store.applyTimelineMutation(write)
    const replacement = { ...write, type: 'upsert', item: { ...write.item, content: 'later current version', updatedAt: 30 } }
    const current = await store.applyTimelineMutation(replacement)
    db.exec('DROP TRIGGER old_projection_did_not_advance')
    // A pre-existing store may have retired the old body without retaining its order fact.
    db.prepare("UPDATE captured_record_versions SET item_json='null' WHERE session_id=? AND epoch=? AND sequence=?")
      .run(agentSessionId, covered.epoch, unsupported.position.sequence)
    const original = originalRows(db)
    const stream = capturedStream(db, agentSessionId)
    for (let retry = 0; retry < 2; retry++) {
      const receipt = await store.applyTimelineMutation(replacement)
      assert.equal(receipt.changed, false)
      assert.deepEqual(receipt.position, current.position)
      assert.deepEqual(selectorIds(selectCapturedOrder(db, agentSessionId, stream, known.position.sequence, [], 2)),
        ['last-known-before-missing', 'first-known-before-missing'])
      assert.throws(() => selectCapturedOrder(db, agentSessionId, stream, unsupported.position.sequence, [], 2),
        { code: 'AGENT_CONVERSATION_CAPTURE_ORDER_UNAVAILABLE' })
    }
    prepare(db)
    assert.deepEqual(originalRows(db), original)
    assert.deepEqual(selectorIds(selectCapturedOrder(db, agentSessionId, stream, covered.sequence, [], 2)), ['covered-at-opening'])
    const head = await complete(client, { ...reference, limit: 2, inputProjection: 'committed' })
    assert.equal(lastSource(head).sequence, current.position.sequence)
    assert.deepEqual(ids(head), ['legacy-later', 'last-known-before-missing'])
    await capture(store, 'after-second-covered-range', 40)
    assert.deepEqual(selectorIds(selectCapturedOrder(db, agentSessionId, capturedStream(db, agentSessionId), covered.sequence, [], 2)),
      ['covered-at-opening'])
    console.log(JSON.stringify({ proof: 'legacy-unknown-order-range', covered: covered.sequence,
      verifiedPrefix: known.position.sequence, unknown: unsupported.position.sequence, current: current.position.sequence }))
  })
  await withIsolatedStore(async ({ store, db }) => {
    await capture(store, 'original-prefix', 1)
    prepare(db)
    db.exec(`CREATE TRIGGER stalled_order BEFORE UPDATE ON captured_order_cuts BEGIN SELECT RAISE(ABORT, 'stalled'); END`)
    const legacy = reply('legacy-history', 2)
    const missingFact = await store.applyTimelineMutation(legacy)
    await store.applyTimelineMutation({ ...legacy, type: 'upsert', item: { ...legacy.item, content: 'revised', updatedAt: 3 } })
    await capture(store, 'later-original-missing-head', 4)
    db.exec('DROP TRIGGER stalled_order')
    db.prepare("UPDATE captured_record_versions SET item_json='null' WHERE session_id=? AND sequence=?").run(agentSessionId, missingFact.position.sequence)
    db.prepare('DELETE FROM captured_record_heads WHERE session_id=? AND record_id=?').run(agentSessionId, 'later-original-missing-head')
    assert.throws(() => prepare(db), { code: 'AGENT_CONVERSATION_CAPTURE_ORDER_UNAVAILABLE' })
    const current = capturedStream(db, agentSessionId)
    assert.deepEqual(selectorIds(selectCapturedOrder(db, agentSessionId, current, 1, [], 2)), ['original-prefix'])
  })
}

const writerOwnerRead = { ...reference, inputProjection: 'committed', limit: 10, maxBytes: 1024 * 1024 }
const appendWriterRecord = (id, time) => reply(id, time, 'original content for ' + id)
const capturedIndexCut = (db, epoch) => db.prepare('SELECT indexed_through FROM captured_order_cuts WHERE session_id=? AND epoch=? ORDER BY baseline DESC LIMIT 1')
  .get(agentSessionId, epoch)?.indexed_through

async function withWriterFixture(run, prepared = true) {
  await withIsolatedStore(async ({ store, client, db }) => {
    const baseline = await store.applyTimelineMutation(appendWriterRecord(newest, 100))
    if (prepared) prepare(db)
    else useLegacyOrder(db)
    await run({ path: store.path, store, client, db, baseline })
  })
}

function versionCount(db, epoch, recordId) {
  return db.prepare('SELECT count(*) AS n FROM captured_record_versions WHERE session_id=? AND epoch=? AND record_id=?')
    .get(agentSessionId, epoch, recordId).n
}

async function verifyOriginal(store, db, original, item) {
  const fresh = new AgentMuxFileAgentSessionStore(store.path)
  const { records } = await fresh.readCapturedHistory(agentSessionId, {
    epoch: original.stream.epoch, throughSequence: original.position.sequence,
    recordId: original.position.id, recordRevision: original.position.revision, limit: 1
  })
  assert.deepEqual(records, [{
    item, firstSequence: original.position.firstSequence, sequence: original.position.sequence, revision: original.position.revision
  }])
  assert.equal(versionCount(db, original.stream.epoch, original.position.id), 1)
}

async function sdkPage(client) {
  const page = await client.readAgentConversation(writerOwnerRead)
  assert(page.window.complete, 'the isolated original has fewer records than the requested page')
  const source = page.coverage.find(entry => entry.source.kind === 'captured')
  const checkpoint = page.window.checkpoint.frontier.cuts.find(entry => entry.kind === 'captured')
  assert(source && checkpoint, 'the exact captured original must remain visible as a source')
  return { source, checkpoint, recordIds: page.items.map(({ item }) => item.event.reference.source.recordId) }
}

async function filesIdentity(path) {
  return await Promise.all([path, path + '.lock'].map(async file => {
    const { dev, ino } = await stat(file, { bigint: true })
    return { dev, ino }
  }))
}

async function proveOwnerCleanup() {
  await withWriterFixture(async ({ path, store, db, baseline }) => {
    const original = appendWriterRecord('original-ack-before-cleanup-failure', 200)
    const following = appendWriterRecord('following-original-write', 300)
    const filesBefore = await filesIdentity(path)
    const exec = DatabaseSync.prototype.exec
    const close = DatabaseSync.prototype.close
    let projection, inject = true, rollbackFaults = 0, closeFaults = 0, nativeCloseReceipts = 0
    // This statement-level failure leaves the projection's SQLite transaction open.
    db.exec("CREATE TRIGGER writer_owner_projection_failure BEFORE INSERT ON captured_order_tree_nodes " +
      "BEGIN SELECT RAISE(ABORT, 'test projection statement failure'); END")
    DatabaseSync.prototype.exec = function (sql) {
      if (/^SAVEPOINT (?:advance|rebuild)_captured_order$/.test(sql)) {
        if (projection && this !== projection) {
          assert.equal(nativeCloseReceipts, 1, 'never open a second ordering writer while the original handle remains')
        } else if (!projection) {
          assert.equal(versionCount(db, baseline.stream.epoch, original.item.id), 1,
            'an independent connection must see the original COMMIT before projection begins')
          projection = this
        }
      }
      if (this === projection && inject && /^ROLLBACK\b/.test(sql)) {
        rollbackFaults++
        throw Error('test failed projection rollback before native call')
      }
      return exec.call(this, sql)
    }
    DatabaseSync.prototype.close = function () {
      if (this === projection && inject) {
        closeFaults++
        throw Error('test failed projection close before native call')
      }
      const result = close.call(this)
      if (this === projection) nativeCloseReceipts++
      return result
    }
    try {
      const received = await store.applyTimelineMutation(original)
      assert(received.changed)
      assert.equal(received.stream.sequence, baseline.stream.sequence + 1)
      assert(rollbackFaults && closeFaults, 'both cleanup calls must really be faulted')
      assert(projection?.isTransaction, 'hold the exact stranded projection handle through recovery')
      assert.equal(nativeCloseReceipts, 0)
      assert.equal(capturedIndexCut(db, baseline.stream.epoch), baseline.stream.sequence)
      await verifyOriginal(store, db, received, original.item)

      inject = false
      // Keep the trigger and the handle in place. Only the normal Store write can release it.
      const repeated = await store.applyTimelineMutation(original)
      assert(!repeated.changed, 'recovery must not apply an already acknowledged capture again')
      assert.deepEqual(repeated.position, received.position)
      assert.deepEqual(repeated.stream, received.stream)
      assert.equal(nativeCloseReceipts, 1, 'Store must natively close the exact failed handle without fixture cleanup')
      await verifyOriginal(store, db, received, original.item)
      db.exec('DROP TRIGGER writer_owner_projection_failure')
      const next = await store.applyTimelineMutation(following)
      assert(next.changed)
      assert.equal(next.stream.sequence, received.stream.sequence + 1)
      await verifyOriginal(store, db, next, following.item)
      assert.deepEqual(await filesIdentity(path), filesBefore, 'recovery must use the original SQLite file and flock inode')
      console.log(JSON.stringify({ proof: 'writer-owned-projection-cleanup', rollbackFaults, closeFaults, nativeCloseReceipts,
        original: received.position, following: next.position, originalFilesPreserved: true }))
    } finally {
      DatabaseSync.prototype.exec = exec
      DatabaseSync.prototype.close = close
    }
  })
}

async function proveBusyRecovery(replay) {
  await withWriterFixture(async ({ path, store, client, db, baseline }) => {
    const original = appendWriterRecord('original-during-real-reader', 200)
    const following = appendWriterRecord('original-after-real-reader', 300)
    const filesBefore = await filesIdentity(path)
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'delete',
      'SQLite rollback journaling is required to exercise a real reader blocking projection commit')
    const exec = DatabaseSync.prototype.exec
    let projection, readerLocked = false, nativeBusy
    DatabaseSync.prototype.exec = function (sql) {
      if (/^SAVEPOINT (?:advance|rebuild)_captured_order$/.test(sql) && !projection) projection = this
      if (this === projection && sql === 'COMMIT' && !readerLocked) {
        exec.call(db, 'BEGIN')
        readerLocked = true
        assert.equal(versionCount(db, baseline.stream.epoch, original.item.id), 1,
          'the independent reader must see the original before it prevents projection commit')
        try { return exec.call(this, sql) }
        catch (error) { nativeBusy = error; throw error }
      }
      return exec.call(this, sql)
    }
    let received
    try {
      received = await store.applyTimelineMutation(original)
      assert(received.changed)
      assert.equal(received.stream.sequence, baseline.stream.sequence + 1)
      assert(readerLocked && db.isTransaction)
      assert.equal(nativeBusy?.errcode & 0xff, 5, 'native SQLite, not the harness, must report SQLITE_BUSY at projection commit')
      assert.equal(capturedIndexCut(db, baseline.stream.epoch), baseline.stream.sequence)
      await verifyOriginal(store, db, received, original.item)
      const lagged = await sdkPage(client)
      assert.equal(lagged.checkpoint.sequence, received.stream.sequence)
      assert(lagged.source.gaps.some(gap => gap.code === 'AGENT_CONVERSATION_CAPTURE_ORDER_UNAVAILABLE'))
    } finally {
      DatabaseSync.prototype.exec = exec
      if (readerLocked && db.isTransaction) exec.call(db, 'ROLLBACK')
    }

    const recovered = await store.applyTimelineMutation(replay ? original : following)
    assert.equal(recovered.changed, !replay)
    if (replay) {
      assert.deepEqual(recovered.position, received.position)
      assert.deepEqual(recovered.stream, received.stream)
    } else {
      assert.equal(recovered.stream.sequence, received.stream.sequence + 1)
      await verifyOriginal(store, db, recovered, following.item)
    }
    await verifyOriginal(store, db, received, original.item)
    assert.equal(capturedIndexCut(db, baseline.stream.epoch), recovered.stream.sequence, 'the ordinary original writer must close the real derived gap')
    const ready = await sdkPage(client)
    assert.deepEqual(ready.recordIds, [...(replay ? [] : [following.item.id]), original.item.id, newest])
    assert.equal(ready.checkpoint.epoch, baseline.stream.epoch)
    assert.equal(ready.checkpoint.sequence, recovered.stream.sequence)
    assert.deepEqual(ready.source.gaps, [])
    assert.equal(capturedStream(db, agentSessionId).sequence, recovered.stream.sequence)
    assert.deepEqual(await filesIdentity(path), filesBefore)
    console.log(JSON.stringify({ proof: replay ? 'writer-busy-exact-replay' : 'writer-busy-next-capture',
      sqliteErrcode: nativeBusy.errcode, original: received.position, recoveredThrough: recovered.stream.sequence,
      originalFilesPreserved: true, originalVersions: 1 }))
  })
}

async function proveBodyOnlyCost() {
  const samples = []
  for (const prepared of [false, true]) {
    await withWriterFixture(async ({ store, db, baseline }) => {
      const source = appendWriterRecord(newest, 100)
      const update = (content, updatedAt) => ({ ...source, type: 'upsert', item: { ...source.item, content, updatedAt } })
      // Make the measured operation a steady-state replacement in both fixtures.
      await store.applyTimelineMutation(update('warm original body', 110))
      const exec = DatabaseSync.prototype.exec
      const prepare = DatabaseSync.prototype.prepare
      const transactions = []
      const mutations = []
      let writer
      const projections = new Set()
      const ownerOf = connection => connection === writer ? 'original' : projections.has(connection) ? 'ordering' : 'separate-read'
      DatabaseSync.prototype.exec = function (sql) {
        if (sql === 'BEGIN IMMEDIATE') writer = this
        if (/^SAVEPOINT (?:advance|rebuild)_captured_order$/.test(sql)) projections.add(this)
        const before = this.isTransaction
        const result = exec.call(this, sql)
        if (this.isTransaction !== before) transactions.push({
          owner: ownerOf(this), opened: !before, sql
        })
        return result
      }
      DatabaseSync.prototype.prepare = function (sql) {
        const owner = this
        const statement = prepare.call(owner, sql)
        if (/^\s*(?:INSERT|UPDATE|DELETE)\b/i.test(sql)) {
          const run = statement.run.bind(statement)
          statement.run = (...args) => {
            const result = run(...args)
            mutations.push({ owner: ownerOf(owner),
              table: /\b(?:INTO|UPDATE|FROM)\s+(\w+)/i.exec(sql)?.[1], rows: Number(result.changes) })
            return result
          }
        }
        return statement
      }
      let receipt
      try { receipt = await store.applyTimelineMutation(update('measured original body', 120)) }
      finally {
        DatabaseSync.prototype.exec = exec
        DatabaseSync.prototype.prepare = prepare
      }
      assert(receipt.changed)
      assert.equal(receipt.position.firstSequence, baseline.position.firstSequence)
      assert.equal(receipt.position.sequence, baseline.position.sequence + 2)
      assert.equal(receipt.stream.epoch, baseline.stream.epoch)
      const closes = transactions.filter(transaction => !transaction.opened)
      const originalTransactions = closes.filter(transaction => transaction.owner === 'original')
      const derivedTransactions = closes.filter(transaction => transaction.owner === 'ordering')
      assert.deepEqual(originalTransactions.map(transaction => transaction.sql), ['COMMIT'])
      assert(derivedTransactions.length <= Number(prepared), 'body-only update has at most one independent ordering transaction')
      assert(!mutations.some(change => change.table === 'captured_order_tree_nodes'),
        'same original order must reuse the immutable root rather than allocating new nodes')
      assert(mutations.some(change => change.owner === 'original' && change.table === 'captured_record_versions' && change.rows === 1))
      if (prepared) assert.equal(capturedIndexCut(db, baseline.stream.epoch), receipt.stream.sequence)
      const originalMutations = mutations.filter(change => change.owner === 'original')
      samples.push({ prepared, originalTransactions: originalTransactions.length, derivedTransactions: derivedTransactions.length,
        separateReadTransactions: closes.filter(transaction => transaction.owner === 'separate-read').length,
        originalMutations, derivedMutations: mutations.filter(change => change.owner === 'ordering') })
    }, prepared)
  }
  assert.deepEqual(samples[0].originalMutations, samples[1].originalMutations,
    'preparing order must not amplify original SQL work performed in the authoritative transaction')
  console.log(JSON.stringify({ proof: 'writer-body-only-structural-cost', samples }))
}

async function proveWriterOwner() {
  await proveOwnerCleanup()
  await proveBusyRecovery(true)
  await proveBusyRecovery(false)
  await proveBodyOnlyCost()
  await withWriterFixture(async ({ store, db, baseline }) => {
    db.exec('BEGIN IMMEDIATE')
    const count = 70
    const pending = Array.from({ length: count }, (_, index) => appendWriterRecord('pending-' + index, 200 + index))
    for (const mutation of pending) commitCapturedMutation(db, mutation)
    db.exec('COMMIT')
    const execute = () => store.applyTimelineMutation(pending.at(-1))
    const first = await execute()
    const indexed = capturedIndexCut(db, baseline.stream.epoch)
    assert(!first.changed && indexed > baseline.stream.sequence && indexed < first.position.sequence,
      'a normal acknowledged replay may advance an oversized suffix without draining it all')
    const second = await execute()
    assert.deepEqual(second.position, first.position)
    assert.equal(capturedIndexCut(db, baseline.stream.epoch), second.position.sequence)
    assert.equal(versionCount(db, baseline.stream.epoch, second.position.id), 1)
    console.log(JSON.stringify({ proof: 'writer-bounded-order-recovery', original: baseline.stream.sequence, indexed, recovered: second.position.sequence }))
  })
}

async function proveRetirementWitness() {
  await withWriterFixture(async ({ store, db, baseline }) => {
    const original = appendWriterRecord(newest, 100)
    const edit = (content, updatedAt) => ({ ...original, type: 'upsert', item: { ...original.item, content, updatedAt } })
    const version = sequence => db.prepare('SELECT item_json FROM captured_record_versions WHERE session_id=? AND epoch=? AND sequence=?')
      .get(agentSessionId, baseline.stream.epoch, sequence).item_json
    db.exec(`CREATE TRIGGER reject_retirement_witness BEFORE INSERT ON captured_order_witnesses
      BEGIN SELECT RAISE(ROLLBACK, 'test independent retirement witness rollback'); END`)
    const first = await store.applyTimelineMutation(edit('first new commit', 101))
    const second = await store.applyTimelineMutation(edit('second new commit', 102))
    assert(first.changed && second.changed)
    assert.equal(version(baseline.position.sequence), 'null')
    assert.equal(JSON.parse(version(first.position.sequence)).content, 'first new commit')
    db.exec('DROP TRIGGER reject_retirement_witness')
    const replay = await store.applyTimelineMutation(edit('second new commit', 102))
    assert(!replay.changed)
    assert.deepEqual(replay.position, second.position)
    db.prepare('UPDATE captured_order_witnesses SET recorded_at=recorded_at+1 WHERE session_id=? AND epoch=? AND sequence=?')
      .run(agentSessionId, baseline.stream.epoch, second.position.sequence)
    assert.deepEqual((await store.applyTimelineMutation(edit('second new commit', 102))).position, second.position)
    await store.applyTimelineMutation(edit('final confirmed commit', 103))
    assert.equal(version(second.position.sequence), 'null')
    assert.equal(JSON.parse(version(first.position.sequence)).content, 'first new commit')
  })
  await withWriterFixture(async ({ client, store, db }) => {
    db.exec('DELETE FROM captured_order_cuts')
    const original = appendWriterRecord(newest, 100)
    const replaced = await store.applyTimelineMutation({ ...original, type: 'upsert',
      item: { ...original.item, content: 'body accepted with an orphaned root', updatedAt: 102 } })
    assert(replaced.changed)
    const previous = await store.readCapturedHistory(agentSessionId, { recordId: newest, throughSequence: 1 })
    assert.equal(previous.records[0].item.content, original.item.content)
    const fresh = await complete(client, writerOwnerRead)
    assert(fresh.coverage.find(source => source.source.kind === 'captured').gaps
      .some(gap => gap.code === 'AGENT_CONVERSATION_CAPTURE_ORDER_UNAVAILABLE'))
    assert.deepEqual(ids(fresh), [newest])
  })
}

async function proveUnpreparedRetirementOwner() {
  await withIsolatedStore(async ({ client, store, db }) => {
    const saved = await capture(store, 'unprepared-edit', 100, 'prior body')
    useLegacyOrder(db)
    db.exec(`CREATE TABLE captured_retired_order(
      session_id TEXT NOT NULL, epoch TEXT NOT NULL, sequence INTEGER NOT NULL,
      lane TEXT NOT NULL, position INTEGER NOT NULL, recorded_at REAL,
      PRIMARY KEY(session_id,epoch,sequence));
      CREATE TRIGGER reject_old_retirement_write BEFORE INSERT ON captured_retired_order
      BEGIN SELECT RAISE(ROLLBACK, 'optional obsolete order table cannot accept writes'); END`)
    const edit = { ...reply(saved.position.id, 101, 'updated body'), type: 'upsert' }
    const current = await store.applyTimelineMutation(edit)
    assert.deepEqual(current.position, { ...saved.position, sequence: 2,
      revision: current.position.revision })
    assert.notEqual(current.position.revision, saved.position.revision)
    assert(current.changed)
    assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='captured_order_cuts'").get(), undefined)
    const page = await complete(client, { ...reference, inputProjection: 'committed', limit: 2 })
    assert.equal(page.items[0].item.records[0].original.item.content, 'updated body')
    assert.deepEqual(lastSource(page), { kind: 'captured', epoch: saved.stream.epoch, sequence: 2 })
    const old = await store.readCapturedHistory(agentSessionId, { epoch: saved.stream.epoch, throughSequence: 1,
      recordId: saved.position.id, recordRevision: saved.position.revision, limit: 1 })
    assert.deepEqual(old.records.map(capturedSelection), [{ ...saved.position, retired: true }])
    assert(old.stream.gaps.some(gap => gap.code === 'AGENT_CONVERSATION_VERSION_UNAVAILABLE'))
    const replay = await store.applyTimelineMutation(edit)
    assert(!replay.changed)
    assert.deepEqual(replay.position, current.position)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM captured_record_versions WHERE session_id=?').get(agentSessionId).n, 2)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM captured_retired_order').get().n, 0)
    console.log(JSON.stringify({ proof: 'unprepared-retirement-owner', committed: current.position, exactReplay: true }))
  })
}

async function journalEntry(store, id, index, clock) {
  await store.applyTimelineMutation({ type: 'append', agentSessionId, item: {
    id, agentSessionId, kind: 'user_message', source: 'user', status: 'recorded',
    title: id, content: id, createdAt: clock, updatedAt: clock, authorHuman: true, publicContent: 'confirmed',
    inputRef: promptKey(index), inputOrigin: { queueId: 'lane-' + id, incarnation: 'original', sequence: 1 },
    inputSubmission: { status: 'admitted', observation: 'closed' }
  } })
}

async function proveBatchedLegacyOpening() {
  await withIsolatedStore(async ({ client, store, db }) => {
    const saved = await capture(store, newest, 1000)
    useLegacyOrder(db)
    for (let index = 1; index <= 137; index++) await journalEntry(store, `earlier-${index}`, index, index)
    const read = { ...reference, limit: 2, inputProjection: 'committed' }
    const prepare = DatabaseSync.prototype.prepare, batches = [], firstSlice = Promise.withResolvers()
    DatabaseSync.prototype.prepare = function (sql) {
      const statement = prepare.call(this, sql)
      if (sql.startsWith('INSERT INTO captured_order_seeds ')) {
        const run = statement.run.bind(statement)
        statement.run = (...args) => {
          const result = run(...args)
          batches.push(args[2])
          if (batches.length === 1) firstSlice.resolve()
          return result
        }
      }
      return statement
    }
    const editAfterFirstSlice = firstSlice.promise.then(() => {
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM captured_order_cuts').get().count, 0, 'no incomplete root can enter a read cut')
      return commitCapturedMutation(db, { ...reply(newest, 1000, 'Latest reply after an old writer updated it'), type: 'upsert' })
    })
    let first, edit
    try {
      first = await complete(client, read)
      assert(first.coverage.some(source => source.gaps.some(gap => gap.code === 'AGENT_CONVERSATION_CAPTURE_ORDER_UNAVAILABLE')))
      assert(batches.length > 0, 'the ordinary opening must start preparing its stored order')
      edit = await editAfterFirstSlice
      for (let i = 0; i < 100 && !db.prepare('SELECT baseline FROM captured_order_cuts').get(); i++) await new Promise(resolve => setTimeout(resolve, 10))
      assert.deepEqual(batches, [64, 128, edit.position.sequence])
    } finally { DatabaseSync.prototype.prepare = prepare }
    assert.equal(db.prepare('SELECT baseline FROM captured_order_cuts').get().baseline, edit.position.sequence)
    const current = await complete(client, read)
    assert.equal(ids(current)[0], newest)
    assert.equal(current.items[0].item.records[0].original.item.content, 'Latest reply after an old writer updated it')
    assert.deepEqual(lastSource(current), { kind: 'captured', epoch: saved.stream.epoch, sequence: edit.position.sequence })
    const previous = await complete(client, { ...read, cursor: first.window.navigation.older })
    assert.deepEqual(lastSource(previous), lastSource(first), 'the first physical cursor retains its original cut')
    assert.deepEqual(ids(previous), [...ids(first), 'earlier-135', 'earlier-134'])
    for (let i = 0; i < 100 && db.prepare('SELECT 1 FROM captured_order_seeds').get(); i++) await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM captured_order_seed_members').get().count, 0)
    const nodes = db.prepare('SELECT COUNT(*) AS count FROM captured_order_tree_nodes').get().count
    assert(nodes < edit.position.sequence + 2 * 64, 'obsolete drafts inside each preparation interval must stay in memory')
    console.log(JSON.stringify({ proof: 'bounded-ordinary-legacy-opening', slice: 64, originalCut: lastSource(first).sequence,
      preparedCut: lastSource(current).sequence, originalCursor: true, oldWriter: true, stagingCleaned: true, nodes }))
  })
}

async function proveManyJournalLanes() {
  await withIsolatedStore(async ({ client, store, db }) => {
    await capture(store, 'original-opening', 1)
    const total = 1150
    db.exec('BEGIN IMMEDIATE')
    for (let index = 0; index < total; index++) {
      const id = `journal-${index}`
      commitCapturedMutation(db, { type: 'append', agentSessionId, item: {
        id, agentSessionId, kind: 'user_message', source: 'user', status: 'recorded',
        title: id, content: id, createdAt: index + 2, updatedAt: index + 2, authorHuman: true, publicContent: 'confirmed',
        inputRef: promptKey(index), inputOrigin: { queueId: 'original-input-queue', incarnation: `incarnation-${String(index).padStart(24, '0')}`, sequence: 1 },
        inputSubmission: { status: 'admitted', observation: 'closed' }
      } })
    }
    db.exec('COMMIT')
    prepare(db)
    const read = input => readRoutedConversation(input, inner => client.readAgentConversation(inner),
      view => client.releaseConversationView({ ...reference, view }))
    for (const maxBytes of [64 * 1024, 4 * 1024 * 1024]) {
      const options = { ...reference, hostId: 'routed-history', inputProjection: 'committed', limit: 100, maxBytes, retainLatest: true }
      const unitIds = page => page.units.map(unit => unit.event.reference.source.recordId)
      const assemble = async (cursor, base) => {
        let pending
        do {
          const page = await read({ ...options, ...(cursor ? { cursor } : {}) })
          assert(Buffer.byteLength(JSON.stringify(page)) <= maxBytes)
          const result = consumeConversationWindowPage(page, pending, base)
          if (result.kind === 'complete') return result.snapshot
          pending = result.pending
          cursor = page.nextCursor
          assert(cursor)
        } while (true)
      }
      let page = await assemble()
      const original = unitIds(page), cut = lastSource(page)
      assert.equal(original[0], `journal-${total - 1}`)
      assert.equal(cut.sequence, total + 1)
      const seen = new Set(original), cursors = new Set()
      while (page.window.navigation.older) {
        const cursor = page.window.navigation.older
        assert(!cursors.has(cursor), 'Each continuation must read a different original page')
        cursors.add(cursor)
        page = await assemble(cursor, page)
        unitIds(page).forEach(id => seen.add(id))
        assert.deepEqual(lastSource(page), cut)
      }
      assert.equal(seen.size, total + 1)
      assert(seen.has('original-opening'))
      const restored = page.window.navigation.latest ? await assemble(page.window.navigation.latest, page) : page
      assert.deepEqual(unitIds(restored).slice(0, original.length), original, 'The original current page remains readable')
      const maxCursorBytes = Math.max(...[...cursors].map(cursor => Buffer.byteLength(cursor)))
      assert(maxCursorBytes < 2048, 'The wire cursor must stay bounded as original lanes accumulate')
      console.log(JSON.stringify({ proof: 'many-journal-lanes', maxBytes, accepted: seen.size, pages: cursors.size + 1,
        maxCursorBytes }))
    }
  })
}

async function proveNativeEarlierCannotEstablishOpeningCut() {
  await withIsolatedStore(async ({ client, root }) => {
    await writeNative(root, [['earlier-native-original', 1], ['first-native-original', 2]])
    let earlierCursor
    interceptNativeHistory(client, async (input, readOriginal) => {
      const page = await readOriginal(input)
      if (!input.cursor) return { ...page, changesCursor: undefined }
      earlierCursor = input.cursor
      assert(page.changesCursor)
      return page
    })
    const options = { ...reference, inputProjection: 'committed', limit: 1 }
    const first = await settledOrder(client, options)
    assert.deepEqual(ids(first), ['first-native-original'])
    assert(!first.window.checkpoint.frontier.cuts.some(cut => cut.kind === 'native'))
    const cursor = first.window.navigation.older
    assert(cursor)
    const earlier = await settledOrder(client, { ...options, cursor })
    assert(earlierCursor)
    assert(ids(earlier).includes('earlier-native-original'))
    assert(!earlier.window.checkpoint.frontier.cuts.some(cut => cut.kind === 'native'),
      'A noninitial physical native page cannot grant the missing first-page cut')
  }, true)
}

async function frozenPrefixes(processDetails) {
  for (const [hasObservation, clocks, expected] of [
    [false, [20, 9e15, 10], ['C', 'B', 'A']],
    [true, [0, 9e15, 0], ['A', 'D', 'C', 'B']]
  ]) await withIsolatedStore(async ({ client, store, db }) => {
    if (hasObservation) await capture(store, 'A', 20)
    for (const [index, clock] of clocks.entries())
      await journalEntry(store, String.fromCharCode((hasObservation ? 66 : 65) + index), index, clock)
    prepare(db)
    const options = { ...reference, inputProjection: 'committed', processDetails }
    for (let limit = 1; limit <= expected.length; limit++) {
      let page = await complete(client, { ...options, limit })
      assert.deepEqual(ids(page), expected.slice(0, limit))
      assert.equal(lastSource(page).sequence, expected.length)
      while (page.window.navigation.older) {
        const previous = ids(page)
        page = await complete(client, { ...options, limit, cursor: page.window.navigation.older })
        assert(ids(page).length > previous.length)
        assert.deepEqual(ids(page), expected.slice(0, ids(page).length))
      }
      assert.deepEqual(ids(page), expected)
    }
  })
}

async function settledOrder(client, input) {
  const page = await complete(client, input)
  const pending = page.coverage.flatMap(source => source.gaps).find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')
  return pending?.continuation ? complete(client, { ...input, cursor: pending.continuation }) : page
}

async function writeNative(root, times) {
  const entries = times.map(([id, time]) => JSON.stringify({ type: 'assistant', uuid: id, sessionId: 'mixed-order',
    timestamp: new Date(time).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: id + ' original' }] } }))
  await writeFile(join(root, 'native.jsonl'), entries.join('\n') + '\n')
}

async function retiredOrder(processDetails, native) {
  await withIsolatedStore(async ({ client, store, db, root }) => {
    const now = fixtureEpoch(1)
    await capture(store, 'A', now + 100)
    const prior = await capture(store, 'B', now)
    if (native) await writeNative(root, [['N', now + 50]])
    else await journalEntry(store, 'C', 0, now + 50)
    await capture(store, 'H', now + 200)
    prepare(db)
    const options = { ...reference, inputProjection: 'committed', processDetails }
    const read = (limit, cursor) => settledOrder(client, { ...options, limit, cursor })
    const middle = native ? 'N' : 'C'
    const full = await read(4), head = await read(1)
    assert.deepEqual(ids(full), ['H', middle, 'B', 'A'])
    assert.deepEqual(ids(head), native ? ['H', middle] : ['H'])
    const replacement = reply('B', now, 'later B')
    await store.applyTimelineMutation({ ...replacement, type: 'upsert', item: { ...replacement.item, updatedAt: now + 300 } })
    const exact = await store.readCapturedHistory(agentSessionId, { recordId: 'B', throughSequence: lastSource(head).sequence,
      recordRevision: prior.position.revision, limit: 1 })
    assert.equal(exact.records[0].item, null)
    let page = await read(1, head.window.navigation.older)
    for (let n = 0; page.window.navigation.older && n < 4; n++) page = await read(1, page.window.navigation.older)
    assert.equal(page.window.navigation.older, null)
    assert.deepEqual(lastSource(page), lastSource(head))
    assert.deepEqual(ids(page), ['H', middle, 'A'])
    assert(page.coverage.find(source => source.source.kind === 'captured').gaps.some(gap => gap.code === 'AGENT_CONVERSATION_VERSION_UNAVAILABLE'))
  }, native)
}

async function mixedNativePrefixes(processDetails) {
  await withIsolatedStore(async ({ client, store, db, root }) => {
    const now = fixtureEpoch(1)
    await writeNative(root, [['P', now + 300], ['Q', now + 5], ['N', now + 50]])
    await capture(store, 'A', now + 100)
    await capture(store, 'B', now)
    await journalEntry(store, 'J', 0, now + 60)
    await capture(store, 'H', now + 200)
    prepare(db)
    const options = { ...reference, processDetails, inputProjection: 'committed' }
    const expected = ['H', 'J', 'N', 'Q', 'P', 'B', 'A']
    let full
    for (const limit of [1, 2, 3, 4]) {
      let page = await settledOrder(client, { ...options, limit })
      assert.deepEqual(ids(page).slice(0, limit), expected.slice(0, limit))
      for (let n = 0; n < 5; n++) {
        assert.deepEqual(ids(page), expected.filter(id => ids(page).includes(id)))
        if (!page.window.navigation.older) break
        page = await settledOrder(client, { ...options, cursor: page.window.navigation.older, limit })
      }
      assert.deepEqual(ids(page), expected)
      full = page
    }
    const original = full.items.find(entry => entry.item.event.reference.source.recordId === 'A').item.records[0]
    const replacement = reply('A', now + 100, 'updated A')
    await store.applyTimelineMutation({ ...replacement, type: 'upsert' })
    await journalEntry(store, 'L', 1, now + 50)
    const updates = await complete(client, { ...options, view: full.window.view, checkpoint: full.window.checkpoint, limit: 10 }, 'readConversationChanges')
    assert.deepEqual(ids(updates), ['H', 'J', 'N', 'L', 'Q', 'P', 'B', 'A'])
    const changed = updates.items.find(entry => entry.item.event.reference.source.recordId === 'A').item.records[0]
    assert.deepEqual(changed.order, original.order)
    assert.notEqual(changed.revision, original.revision)
    assert.equal(changed.original.item.content, 'updated A')
  }, true)
}

async function unreadCapturedRevision(processDetails) {
  await withIsolatedStore(async ({ client, store, db }) => {
    for (const [index, clock] of [20, 9e15, 10].entries()) await journalEntry(store, 'ABC'[index], index, clock)
    prepare(db)
    const options = { ...reference, inputProjection: 'committed', processDetails, limit: 1 }
    const head = await complete(client, options)
    assert.deepEqual(ids(head), ['C'])
    const ordinary = await complete(client, { ...reference, processDetails, limit: 1 })
    const edit = await store.applyTimelineMutation({ type: 'update', agentSessionId, itemId: 'A', title: 'Updated A', updatedAt: 30 })
    async function changes(view) {
      return complete(client, { ...options, checkpoint: head.window.checkpoint, view }, 'readConversationChanges')
    }
    const detached = await complete(client, { ...reference, processDetails, limit: 1, checkpoint: ordinary.window.checkpoint }, 'readConversationChanges')
    assert.deepEqual(ids(detached), ['A'])
    let page = await changes(head.window.view)
    assert.deepEqual(ids(page), ['C', 'A'])
    const changed = page.items.at(-1).item.records[0]
    assert.equal(changed.revision, edit.position.revision)
    assert.equal(changed.order.firstSequence, edit.position.firstSequence)
    assert.equal(changed.original.item.title, 'Updated A')
    assert.equal(lastSource(page).sequence, edit.position.sequence)
    for (let n = 0; n < 3 && page.window.navigation.older; n++)
      page = await complete(client, { ...options, cursor: page.window.navigation.older })
    assert.deepEqual(ids(page), ['C', 'B', 'A'])
    assert.equal(page.window.navigation.older, null)
  })
}

async function unreadNativeBoundary(processDetails, barrier) {
  await withIsolatedStore(async ({ client, store, db, root }) => {
    const now = fixtureEpoch(1)
    await writeNative(root, [['N', now + 50]])
    await capture(store, 'A', now + 100)
    await capture(store, 'B', now + barrier)
    await capture(store, 'H', now + 200)
    prepare(db)
    const options = { ...reference, inputProjection: 'committed', processDetails, limit: 1 }
    const head = await settledOrder(client, options)
    assert.deepEqual(ids(head), ['H', 'N'])
    const edit = await store.applyTimelineMutation({ type: 'update', agentSessionId, itemId: 'A', title: 'Updated A', updatedAt: now + 300 })
    const calls = []
    for (const method of ['readCapturedHistory', readCapturedProcessHistory]) {
      const original = store[method].bind(store)
      store[method] = (...args) => { calls.push(args[1]); return original(...args) }
    }
    const live = await complete(client, { ...options, view: head.window.view, checkpoint: head.window.checkpoint }, 'readConversationChanges')
    assert.deepEqual(ids(live), ['H', 'A', 'N'])
    assert.equal(calls.length, 1)
    assert.equal(calls[0].afterSequence, 3)
    const expected = barrier < 50 ? ['H', 'N', 'B', 'A'] : ['H', 'B', 'A', 'N']
    const older = await settledOrder(client, { ...options, cursor: live.window.navigation.older })
    assert.deepEqual(ids(older), expected)
    assert.equal(older.items.find(entry => entry.item.event.reference.source.recordId === 'A').item.records[0].revision, edit.position.revision)
    assert.deepEqual(ids(await settledOrder(client, { ...options, limit: 4 })), expected)
    console.log(JSON.stringify({ proof: 'unread-native-boundary', details: processDetails ?? 'plain', barrier,
      head: ids(head), changes: ids(live), older: ids(older), changesReads: 1 }))
  }, true)
}

async function evictedCapturedRevision() {
  await withIsolatedStore(async ({ client, store, db }) => {
    await capture(store, 'F1', 1)
    db.exec('BEGIN IMMEDIATE')
    for (let n = 2; n <= 1201; n++) commitCapturedMutation(db, reply('F' + n, n))
    db.exec('COMMIT')
    await journalEntry(store, 'J', 0, 2000)
    prepare(db)
    const options = { ...reference, inputProjection: 'committed', limit: 100, maxBytes: 4 * 1024 * 1024 }
    const head = await complete(client, options)
    assert.equal(ids(head)[0], 'J')
    let older = head
    for (let n = 0; n < 13 && ids(older).includes('J'); n++)
      older = await complete(client, { ...options, cursor: older.window.navigation.older })
    assert(!ids(older).includes('J'))
    assert.equal(ids(older).length, 1200)
    const edit = await store.applyTimelineMutation({ type: 'update', agentSessionId, itemId: 'J', title: 'Changed while outside', updatedAt: 2001 })
    const live = await complete(client, { ...options, view: older.window.view, checkpoint: older.window.checkpoint }, 'readConversationChanges')
    assert.equal(ids(live)[0], 'J')
    assert.equal(live.items[0].item.records[0].revision, edit.position.revision)
    assert.equal(live.items[0].item.records[0].order.firstSequence, edit.position.firstSequence)
    console.log(JSON.stringify({ proof: 'evicted-captured-revision', records: ids(live).length, first: ids(live)[0] }))
  })
}

async function restoredCapturedPrefix() {
  await withIsolatedStore(async ({ client, store, db, root }) => {
    const now = fixtureEpoch(1)
    await writeNative(root, [['N', now + 50]])
    await capture(store, 'A', now + 100)
    await capture(store, 'B', now)
    db.exec('BEGIN IMMEDIATE')
    for (let n = 1; n <= 1230; n++) commitCapturedMutation(db, reply('F' + n, now + 200 + n))
    db.exec('COMMIT')
    prepare(db)
    const options = { ...reference, inputProjection: 'committed', limit: 100, maxBytes: 4 * 1024 * 1024, retainLatest: true }
    let page = await settledOrder(client, options)
    for (let n = 0; n < 14 && !ids(page).includes('A'); n++) page = await settledOrder(client, { ...options, cursor: page.window.navigation.older })
    assert(ids(page).includes('B') && ids(page).includes('A'))
    assert(page.window.navigation.latest)
    const latest = await settledOrder(client, { ...options, cursor: page.window.navigation.latest })
    assert(ids(latest).includes('N') && !ids(latest).includes('A') && !ids(latest).includes('B'))
    await store.applyTimelineMutation({ type: 'update', agentSessionId, itemId: 'A', title: 'Revised outside restored page', updatedAt: now + 2000 })
    const { retainLatest: _retained, ...changes } = options
    const live = await complete(client, { ...changes, view: latest.window.view, checkpoint: latest.window.checkpoint }, 'readConversationChanges')
    assert.deepEqual(ids(live).filter(id => ['A', 'N'].includes(id)), ['A', 'N'])
    page = live
    for (let n = 0; n < 14 && !ids(page).includes('B'); n++) page = await settledOrder(client, { ...options, cursor: page.window.navigation.older })
    assert.deepEqual(ids(page).filter(id => ['A', 'B', 'N'].includes(id)), ['N', 'B', 'A'])
    console.log(JSON.stringify({ proof: 'restored-captured-prefix', restored: ids(latest).length, readBack: ['N', 'B', 'A'] }))
  }, true)
}

async function multipleUnreadRevisions(processDetails) {
  await withIsolatedStore(async ({ client, store, db }) => {
    for (const [index, clock] of [20, 9e15, 10].entries()) await journalEntry(store, 'ABC'[index], index, clock)
    prepare(db)
    const options = { ...reference, inputProjection: 'committed', limit: 1, processDetails }
    const head = await complete(client, options)
    for (const id of ['A', 'B']) await store.applyTimelineMutation({ type: 'update', agentSessionId, itemId: id, title: 'Updated ' + id, updatedAt: 9e15 + 1 })
    await capture(store, 'L', 100)
    let page = await complete(client, { ...options, limit: 3, view: head.window.view, checkpoint: head.window.checkpoint }, 'readConversationChanges')
    assert.deepEqual(new Set(ids(page)), new Set(['L', 'A', 'B', 'C']))
    assert.equal(ids(page)[0], 'L')
    assert.equal(ids(page)[1], 'C')
    const acceptedB = page.items.find(entry => entry.item.event.reference.source.recordId === 'B').item.records[0]
    await store.applyTimelineMutation({ type: 'update', agentSessionId, itemId: 'B', title: 'B after the accepted cut', updatedAt: 9e15 + 2 })
    for (let n = 0; n < 4 && page.window.navigation.older; n++) page = await complete(client, { ...options, cursor: page.window.navigation.older })
    assert.deepEqual(ids(page), ['L', 'C', 'B', 'A'])
    assert.deepEqual(page.items.find(entry => entry.item.event.reference.source.recordId === 'B').item.records[0], acceptedB)
    assert(page.coverage.some(source => source.gaps.some(gap => gap.code === 'AGENT_CONVERSATION_VERSION_UNAVAILABLE')))
    assert.equal(page.window.navigation.older, null)
  })
}

async function unreadCanonicalRevision(processDetails) {
  await withIsolatedStore(async ({ client, store, db, root }) => {
    const now = fixtureEpoch(1)
    const target = 'unread-native-q'
    await writeNative(root, [['N', now + 50]])
    const original = reply('A', now + 100)
    await store.applyTimelineMutation({ ...original, item: { ...original.item, conversation: {
      sameEvent: { ...reference, source: { kind: 'native', providerId: 'claude', nativeSessionId: 'mixed-order', recordId: target } }
    } } })
    await capture(store, 'B', now)
    await capture(store, 'H', now + 200)
    prepare(db)
    const options = { ...reference, inputProjection: 'committed', limit: 1, processDetails }
    const expected = ['H', 'N', 'B', target]
    assert.deepEqual(ids(await settledOrder(client, { ...options, limit: 4 })), expected)
    const head = await settledOrder(client, options)
    assert.deepEqual(ids(head), ['H', 'N'])
    const edit = await store.applyTimelineMutation({ type: 'update', agentSessionId, itemId: 'A', title: 'Updated A', updatedAt: now + 300 })
    let page = await complete(client, { ...options, view: head.window.view, checkpoint: head.window.checkpoint }, 'readConversationChanges')
    assert(page.items.some(entry => entry.item.event.reference.source.recordId === target))
    for (let n = 0; n < 4 && page.window.navigation.older; n++)
      page = await settledOrder(client, { ...options, cursor: page.window.navigation.older })
    assert.equal(page.window.navigation.older, null)
    assert.deepEqual(ids(page), expected)
    assert.deepEqual(ids(await settledOrder(client, { ...options, limit: 4 })), expected)
    const accepted = page.items.find(entry => entry.item.event.reference.source.recordId === target).item
    assert.equal(accepted.records[0].revision, edit.position.revision)
    assert.equal(accepted.records[0].original.item.title, 'Updated A')
    assert(accepted.event.diagnostics.some(diagnostic => diagnostic.code === 'CONVERSATION_ANCHOR_UNREAD'))
    assert.equal(lastSource(page).sequence, edit.position.sequence)
    console.log(JSON.stringify({ proof: 'unread-canonical-revision', details: processDetails ?? 'plain', order: ids(page) }))
  }, true)
}

async function proveFrozenPrefixes() {
  for (const details of [undefined, 'outline']) {
    await frozenPrefixes(details)
    await mixedNativePrefixes(details)
    await retiredOrder(details, false)
    await retiredOrder(details, true)
  }
  console.log(JSON.stringify({ proof: 'frozen-prefix', native: true, retired: true, plainAndOutline: true }))
}

async function proveMixedWindowBoundaries(processDetails) {
  await withIsolatedStore(async ({ client, store, db, root }) => {
    const now = fixtureEpoch(1)
    await writeNative(root, [['P', now + 300], ['Q', now + 5], ['N', now + 50]])
    await capture(store, 'F1', 1)
    db.exec('BEGIN IMMEDIATE')
    for (let i = 2; i <= 1201; i++) commitCapturedMutation(db, reply('F' + i, i))
    db.exec('COMMIT')
    await capture(store, 'A', now + 100)
    await capture(store, 'B', now)
    await journalEntry(store, 'J', 0, now + 60)
    await capture(store, 'H', now + 200)
    prepare(db)

    const options = { ...reference, limit: 100, maxBytes: 4 * 1024 * 1024, inputProjection: 'committed', processDetails }
    const expected = ['H', 'J', 'N', 'Q', 'P', 'B', 'A',
      ...Array.from({ length: 1201 }, (_, index) => 'F' + (1201 - index)).filter(id => id !== 'F1050')]
    const extent = frame => {
      const records = ids(frame)
      const first = expected.indexOf(records[0])
      assert(first >= 0)
      assert.deepEqual(records, expected.slice(first, first + records.length), 'The bounded frame cannot conceal an interior original')
      return { first, last: first + records.length - 1 }
    }
    let page = await settledOrder(client, options)
    const frozen = lastSource(page)
    await store.applyTimelineMutation({ ...reply('F1050', 1050, 'newer F1050'), type: 'upsert' })
    let next = extent(page), retired = false
    let nativeReads = 0
    interceptNativeHistory(client, (input, readOriginal) => {
      nativeReads++
      return readOriginal(input)
    })
    while (next.last < expected.length - 1) {
      assert(page.window.navigation.older)
      page = await settledOrder(client, { ...options, cursor: page.window.navigation.older })
      retired ||= page.coverage.some(source => source.gaps.some(gap => gap.code === 'AGENT_CONVERSATION_VERSION_UNAVAILABLE'))
      const following = extent(page)
      assert(following.last > next.last, 'Older must make progress toward the original beginning')
      assert.deepEqual(lastSource(page), frozen)
      next = following
    }
    assert(retired, 'The retired original advances its own position and still reports its body gap')
    assert.equal(nativeReads, 0, 'Older cannot re-read a native head that was already at EOF')
    assert(!page.window.navigation.older, 'At the original beginning, a newer original cannot become an Older target')
    while (next.first > 0) {
      assert(page.window.navigation.newer)
      page = await settledOrder(client, { ...options, cursor: page.window.navigation.newer })
      const following = extent(page)
      assert(following.first < next.first, 'Newer must restore an adjacent original')
      assert.deepEqual(lastSource(page), frozen)
      next = following
    }
    assert.equal(page.window.navigation.newer, null)
  }, true)
}

async function proveLateWindowBoundary(source, side, unreadTail = false) {
  await withIsolatedStore(async ({ client, store, db, root }) => {
    const now = fixtureEpoch(1)
    const late = now + (side === 'newer' ? 10000 : -10000)
    const original = Array.from({ length: 1400 }, (_, index) => ['F' + (index + 1), now + index + 1])
    const release = Promise.withResolvers()
    let entered = false, tailBlocked = unreadTail, recoveredTail = false
    if (source === 'native') {
      await writeNative(root, [...(unreadTail ? [['T', now - 10001]] : []), ['X', late]])
      await capture(store, ...original[0])
      db.exec('BEGIN IMMEDIATE')
      for (const entry of original.slice(1)) commitCapturedMutation(db, reply(...entry))
      db.exec('COMMIT')
      interceptNativeHistory(client, async (input, readOriginal) => {
        entered = true
        await release.promise
        if (tailBlocked && input.cursor) throw Error('The original native tail is temporarily unavailable')
        const page = await readOriginal(unreadTail ? { ...input, limit: 1 } : input)
        if (input.cursor && page.items.some(item => item.id === 'T')) recoveredTail = true
        return page
      })
    } else {
      await writeNative(root, original)
      await capture(store, 'X', late)
      const read = store[readCapturedHistoryOpening].bind(store)
      store[readCapturedHistoryOpening] = async (...args) => {
        entered = true
        await release.promise
        return read(...args)
      }
    }
    prepare(db)

    const options = { ...reference, limit: 100, maxBytes: 4 * 1024 * 1024, inputProjection: 'committed' }
    const read = cursor => complete(client, { ...options, cursor })
    const move = side === 'newer' ? 'older' : 'newer'
    const has = (page, id = 'X') => ids(page).includes(id)
    let page
    try {
      page = await read()
      for (let step = 0; step < 5; step++) {
        assert(page.window.navigation.older)
        page = await read(page.window.navigation.older)
      }
      const opening = page.coverage.flatMap(entry => entry.gaps).find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')
      assert(entered && opening?.continuation)
      release.resolve()
      page = await read(opening.continuation)
      assert(has(page), 'The late original must actually have been presented before eviction')
      if (move === 'newer') {
        for (let step = 0; step < 15 && page.window.navigation.older; step++) page = await read(page.window.navigation.older)
      }
      for (let step = 0; step < 15 && has(page); step++) {
        const next = page.window.navigation.available?.[move] ?? page.window.navigation[move]
        assert(next)
        page = await read(next)
      }
      assert(!has(page) && ids(page).length === 1200, 'The original must leave a full accepted window')
      assert(page.window.navigation[side], 'Return must follow actual eviction, even if that source originally opened late')
      if (unreadTail) {
        assert(!recoveredTail)
        tailBlocked = false
        assert(page.window.navigation.older)
        const continued = await read(page.window.navigation.older)
        assert(recoveredTail && has(continued, 'T'), 'Retaining a newer return must not discard an unvisited original Older tail')
        assert(!has(continued), 'The original Older tail cannot silently restore the displaced Newer head')
        page = continued
      }
      for (let step = 0; step < 15 && !has(page); step++) {
        assert(page.window.navigation[side])
        page = await read(page.window.navigation[side])
      }
      assert(has(page))
      assert.equal(ids(page)[side === 'newer' ? 0 : ids(page).length - 1], 'X')
    } finally { release.resolve() }
  }, true)
}

async function proveOnlyAdjacentSourceIsRead() {
  await withIsolatedStore(async ({ client, store, db, root }) => {
    const now = fixtureEpoch(1)
    await writeNative(root, [['X', now - 1]])
    await capture(store, 'F1', now + 1)
    db.exec('BEGIN IMMEDIATE')
    for (let i = 2; i <= 1210; i++) commitCapturedMutation(db, reply('F' + i, now + i))
    db.exec('COMMIT')
    prepare(db)
    const options = { ...reference, limit: 100, maxBytes: 4 * 1024 * 1024, inputProjection: 'committed' }
    let page = await settledOrder(client, options)
    for (let step = 0; step < 14 && page.window.navigation.older; step++)
      page = await settledOrder(client, { ...options, cursor: page.window.navigation.older })
    assert(ids(page).includes('X') && !ids(page).includes('F1210'))
    assert(page.window.navigation.newer)
    let nativeReads = 0
    interceptNativeHistory(client, (input, readOriginal) => {
      nativeReads++
      return readOriginal(input)
    })
    page = await settledOrder(client, { ...options, cursor: page.window.navigation.newer })
    assert(ids(page).includes('F1210'))
    assert.equal(nativeReads, 0, 'A source already at the head cannot participate in another source’s Newer read')
  }, true)
}

async function proveIndependentNativeOpening() {
  await withIsolatedStore(async ({ client, store, db, root }) => {
    const now = fixtureEpoch(1)
    const originals = ['oldest', 'middle', 'newest']
    await writeNative(root, originals.map((id, index) => [id, now + index + 1]))
    await capture(store, 'captured-opening', now)
    prepare(db)
    const page = await settledOrder(client, { ...reference, limit: originals.length, inputProjection: 'committed' })
    const native = page.items.filter(({ item }) => item.event.reference.source.kind === 'native')
    assert.deepEqual(ids({ items: native }), originals.toReversed(), 'A new Session opening must not inherit another fixture’s native page limit')
  }, true)
}

async function proveDirectionalNavigation() {
  for (const details of [undefined, 'outline']) await proveMixedWindowBoundaries(details)
  await proveOnlyAdjacentSourceIsRead()
  await proveLateWindowBoundary('native', 'newer')
  await proveLateWindowBoundary('captured', 'newer')
  await proveLateWindowBoundary('native', 'older')
  await proveLateWindowBoundary('native', 'newer', true)
  await proveIndependentNativeOpening()
  console.log(JSON.stringify({ proof: 'navigation-holes', mixedFrames: ['plain', 'outline'], lateSources: ['native', 'captured'],
    recoveredEdges: ['older', 'newer'], unvisitedTail: true, independentNativeOpening: true }))
}

const scenarios = new Map([
  ['navigation-holes', proveDirectionalNavigation],
  ['frozen-prefix', proveFrozenPrefixes],
  ['restored-prefix', restoredCapturedPrefix],
  ['unread-canonical', async () => {
    for (const details of [undefined, 'outline']) await unreadCanonicalRevision(details)
  }],
  ['unread-revision', async () => {
    await evictedCapturedRevision()
    for (const details of [undefined, 'outline']) {
      await multipleUnreadRevisions(details)
      await unreadCapturedRevision(details)
      for (const barrier of [0, 90]) await unreadNativeBoundary(details, barrier)
    }
  }],
  ['unprepared-retirement-owner', proveUnpreparedRetirementOwner],
  ['writer-owner', proveWriterOwner],
  ['retirement-witness', proveRetirementWitness],
  ['batched-legacy-opening', proveBatchedLegacyOpening],
  ['many-journal-lanes', proveManyJournalLanes],
  ['native-earlier-cut', proveNativeEarlierCannotEstablishOpeningCut],
  ['historical-coverage', proveHistoricalReturn],
  ['legacy-unknown-order', proveUncoveredLegacyOrder],
  ['root-integrity', proveUnconfirmedRoots],
  ['process-gap-retention', proveProcessGapSurvivesLaterCapture],
  ['existing', () => proveOpening(2, false)], ['incremental', () => proveOpening(100, true)],
  ['existing-outline', () => proveOpening(2, false, 'outline')], ['incremental-outline', () => proveOpening(100, true, 'outline')],
  ['reclassification', proveReclassification], ['fault', proveFaultAndRollback],
  ['navigation', proveSparseNavigation], ['navigation-outline', () => proveSparseNavigation('outline')],
  ['process-head-owner', async () => { await proveProcessHeadOwner(); await proveProcessRead(); await proveDenseProcessCoverage(); await proveFrozenProcessRange() }], ['process-read', proveProcessRead], ['dense-process', proveDenseProcessCoverage], ['frozen-process', proveFrozenProcessRange], ['ordered-process', proveOrderedProcessHeader], ['scale', proveScale], ['merge-empty-lane', proveEmptyLane]
])
const selected = process.argv[2] ? [scenarios.get(process.argv[2])] : [...scenarios.values()]
for (const runScenario of selected) {
  assert(runScenario, 'unknown proof scenario')
  await runScenario()
}
