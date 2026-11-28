import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { createRequire, register, registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

const previous = 'ffc4f38c6eede3b4eb02ffad54961b0ab2c38277'
const session = { hostId: 'local', agentSessionId: 'original-format-session' }
const decoy = { ...session, agentSessionId: 'independent-format-session' }
const originalRun = { runId: 'original-format-run' }
const bodyGap = 'AGENT_CONVERSATION_VERSION_UNAVAILABLE'
const orderGap = 'AGENT_CONVERSATION_CAPTURE_ORDER_UNAVAILABLE'
const request = { ...session, inputProjection: 'committed', limit: 12, maxBytes: 16 * 1024 }

function exit(child, name) {
  return new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => code === 0 ? resolve() : reject(new Error(`${name} failed: ${code ?? signal}`)))
  })
}

async function extract(root, name, commit) {
  const path = join(root, name)
  await mkdir(path)
  const archive = spawn('git', ['archive', commit, 'packages/core/src', 'packages/core/package.json', 'packages/conversation/src',
    'packages/conversation/package.json', 'packages/core/test/helpers/prompt-receipt-source-loader.mjs'], { stdio: ['ignore', 'pipe', 'inherit'] })
  const tar = spawn('tar', ['-x', '-C', path], { stdio: ['pipe', 'ignore', 'inherit'] })
  archive.stdout.pipe(tar.stdin)
  await Promise.all([exit(archive, 'git archive'), exit(tar, 'tar')])
  for (const workspace of ['', 'packages/core', 'packages/conversation']) {
    await symlink(resolve(workspace, 'node_modules'), join(path, workspace, 'node_modules'))
  }
  return path
}

async function load(path) {
  const prefix = pathToFileURL(path + '/')
  const core = new URL('packages/core/src/', prefix), conversation = new URL('packages/conversation/src/', prefix)
  const exports = new Map([['@agentmux/conversation', 'index.ts'], ['@agentmux/conversation/records', 'records.ts'],
    ['@agentmux/conversation/semantics', 'conversation-stream.ts']])
  register(new URL('packages/core/test/helpers/prompt-receipt-source-loader.mjs', prefix))
  registerHooks({ resolve(specifier, context, next) {
    if (!context.parentURL?.startsWith(prefix.href)) return next(specifier, context)
    if (exports.has(specifier)) return next(new URL(exports.get(specifier), conversation).href, context)
    if (context.parentURL.startsWith(conversation.href) && specifier.startsWith('./') && specifier.endsWith('.js'))
      return next(specifier.replace(/\.js$/, '.ts'), context)
    return next(specifier, context)
  } })
  const { AgentMuxFileAgentSessionStore } = await import(new URL('agent-session-store.ts', core))
  const { AgentMuxClient } = await import(new URL('client.ts', core))
  const { consumeConversationWindowPage } = await import(new URL('conversation-changes.ts', core))
  const { readCapturedProcessHistory } = await import(new URL('captured-history.ts', core))
  return { AgentMuxFileAgentSessionStore, AgentMuxClient, consumeConversationWindowPage, readCapturedProcessHistory, core }
}

function isolate(state) {
  for (const key of Object.keys(process.env)) if (/^(AGENTMUX_|CTXMUX_)/u.test(key)) delete process.env[key]
  Object.assign(process.env, { AGENTMUX_HOME: state, AGENTMUX_STATE_DIRECTORY: state, AGENTMUX_RUNTIME_DIRECTORY: join(state, 'rt'),
    AGENTMUX_AGENT_SESSION_STORE: join(state, 'sessions.db'), AGENTMUX_MESSAGE_QUEUE_PATH: join(state, 'messages.ndjson') })
}

const capture = (store, target, type, id, createdAt, text, updatedAt = createdAt) => store.applyTimelineMutation({
  type, agentSessionId: target.agentSessionId, item: { id, agentSessionId: target.agentSessionId, kind: 'assistant_message', source: 'native-hook',
    status: 'complete', title: id, content: text, createdAt, updatedAt }
})

async function seed(store, target, state, run) {
  await store.compareAndSwap(null, { ...target, kind: 'agent', providerId: 'claude', executorId: 'claude', workspacePath: state,
    run, retiredRuns: [], createdAt: 1, updatedAt: 1, hookBindingId: 'fixture-binding', hookToken: 'fixture-token' })
  return await capture(store, target, 'append', 'foundation', 1, `${target.agentSessionId} foundation`)
}

const captured = frame => frame.coverage.find(source => source.source.kind === 'captured')
const gapCodes = frame => captured(frame).gaps.map(gap => gap.code)
const frontier = snapshot => snapshot.window.checkpoint.frontier.cuts.find(source => source.kind === 'captured')
const contents = snapshot => snapshot.units.flatMap(unit => unit.records.map(record => record.original.item.content).filter(Boolean))

async function read(api, client, input, method = 'readAgentConversation') {
  let pending
  for (let fragments = 0, cursor = input.cursor; fragments < 32; fragments++) {
    const page = await client[method]({ ...input, ...(cursor === undefined ? {} : { cursor }) })
    assert(Buffer.byteLength(JSON.stringify(page)) <= input.maxBytes)
    const result = api.consumeConversationWindowPage(page, pending)
    if (result.kind === 'complete') return result.snapshot
    pending = result.pending
    assert(page.nextCursor, 'unfinished frames must progress through their own wire cursor')
    cursor = page.nextCursor
  }
  assert.fail('wire assembly did not make bounded progress')
}

async function revise(store, target, prefix, time) {
  const recordId = `${prefix}-edit`
  const prior = await capture(store, target, 'append', recordId, time, `${prefix} retired body`)
  const current = await capture(store, target, 'upsert', recordId, time, `${prefix} revised body`, time + 1)
  const after = await capture(store, target, 'append', `${prefix}-after`, time + 2, `${prefix} later body`)
  assert.deepEqual([prior.changed, current.changed, after.changed], [true, true, true])
  assert.equal(prior.position.firstSequence, current.position.firstSequence)
  return { prior: prior.position, current: current.position, after: after.position, epoch: after.stream.epoch }
}

async function reviseProcessWithStaleHeader(store, target, id) {
  const item = { id, agentSessionId: target.agentSessionId, kind: 'tool_call', source: 'native-hook',
    status: 'complete', title: 'Original process', toolName: 'inspect', toolOutput: 'Original process output', createdAt: 12, updatedAt: 12 }
  const prior = await store.applyTimelineMutation({ type: 'append', agentSessionId: target.agentSessionId, item })
  const db = new DatabaseSync(store.path)
  try {
    assert(db.prepare('SELECT 1 FROM captured_process_headers WHERE session_id=? AND sequence=?')
      .get(target.agentSessionId, prior.position.sequence))
    db.exec(`CREATE TRIGGER keep_stale_process_version BEFORE DELETE ON captured_process_headers
      BEGIN SELECT RAISE(IGNORE); END`)
    await store.applyTimelineMutation({ type: 'upsert', agentSessionId: target.agentSessionId,
      item: { ...item, toolOutput: 'Later process output', updatedAt: 13 } })
    assert(db.prepare('SELECT 1 FROM captured_process_headers WHERE session_id=? AND sequence=?')
      .get(target.agentSessionId, prior.position.sequence))
  } finally {
    db.exec('DROP TRIGGER IF EXISTS keep_stale_process_version')
    db.close()
  }
  return prior.position
}

async function oldDelete(client, store) {
  const retiredRun = (await store.readMetadata(session.agentSessionId)).run
  assert.deepEqual(retiredRun, originalRun)
  const operationId = 'private-retirement'
  const reservation = { kind: 'stop', reservationId: operationId, ownerId: 'private-cross-version-probe', ownerPid: process.pid,
    agentSessionId: session.agentSessionId, expectedRun: retiredRun, operationId, expiresAt: Date.now() + 60_000,
    stopOperation: { daemonInstance: 'fixture-only', operationKey: operationId, runId: retiredRun.runId } }
  await store.reserveLifecycle(reservation)
  await store.commitLifecycle(reservation, null)
  const fact = await client.inspectAgentSessionRecord(session)
  assert.equal(fact.state, 'retired')
  const request = { ...session, operationId: 'private-public-delete', expectedRetiredAt: fact.retiredAt, expectedRetirementRevision: fact.retirementRevision }
  const receipt = await client.deleteAgentSessionRecord(request)
  assert.equal(receipt.deletion.phase, 'complete')
  assert.equal(receipt.persistence, 'confirmed')
  await assert.rejects(() => client.readAgentConversation(session), { code: 'AGENT_SESSION_RECORD_DELETED' })
  return receipt
}

async function actor(action, source, state, argument) {
  isolate(state)
  const api = await load(source), store = new api.AgentMuxFileAgentSessionStore()
  if (action === 'old-write-during-order') {
    const lock = createRequire(new URL('agent-session-store.ts', api.core))('fs-native-extensions')
    const tryLock = lock.tryLock, attempted = join(state, 'writer-attempted')
    lock.tryLock = fd => {
      const acquired = tryLock(fd)
      if (!existsSync(attempted)) writeFileSync(attempted, acquired ? 'acquired' : 'waited')
      return acquired
    }
    try {
      writeFileSync(join(state, 'writer-ready'), '')
      await waitForMarker(join(state, 'begin-write'))
      const result = await capture(store, session, 'append', 'overlapping-write', 2, 'Old writer during projection')
      return { pid: process.pid, position: result.position, epoch: result.stream.epoch }
    } finally { lock.tryLock = tryLock }
  }
  if (action === 'candidate-write') {
    const { rebuildCapturedOrder } = await import(new URL('captured-history-order.ts', api.core))
    const db = new DatabaseSync(store.path)
    try { for (const target of [session, decoy]) rebuildCapturedOrder(db, target.agentSessionId) }
    finally { db.close() }
    return { pid: process.pid, write: await revise(store, session, 'candidate', 4), decoy: await revise(store, decoy, 'decoy', 3),
      stale: await reviseProcessWithStaleHeader(store, decoy, 'candidate-process') }
  }
  const client = new api.AgentMuxClient({ store })
  // Explicit record removal and captured reads do not need any live Run or Provider I/O.
  client.connect = async () => { assert.fail('the private proof unexpectedly attempted Runtime connection') }
  try {
    if (action === 'old-delete') return { pid: process.pid, receipt: await oldDelete(client, store) }
    assert.equal(action, 'old-reopen-write')
    const { prior, epoch } = JSON.parse(argument)
    assert.deepEqual((await store.readMetadata(session.agentSessionId)).run, originalRun)
    const exact = await store.readCapturedHistory(session.agentSessionId, { epoch, throughSequence: prior.sequence,
      recordId: prior.id, recordRevision: prior.revision, limit: 1 })
    assert.deepEqual(exact.records, [{ recordId: prior.id, revision: prior.revision, firstSequence: prior.firstSequence,
      sequence: prior.sequence, item: null }])
    assert(exact.stream.gaps.some(gap => gap.code === bodyGap))
    for (const processDetails of [undefined, 'outline']) {
      const current = await read(api, client, { ...request, processDetails })
      assert.deepEqual(frontier(current).epoch, epoch)
      assert(contents(current).includes('candidate revised body'))
      assert(contents(current).includes('candidate later body'))
    }
    return { pid: process.pid, write: await revise(store, session, 'legacy', 8),
      stale: await reviseProcessWithStaleHeader(store, decoy, 'legacy-process') }
  } finally { await client.dispose() }
}

async function runActor(action, path, state, argument = null) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-transform-types', fileURLToPath(import.meta.url),
    '--actor', action, path, state, JSON.stringify(argument)], { stdio: ['ignore', 'pipe', 'inherit'] })
  const output = []
  const collect = async () => { for await (const part of child.stdout) output.push(part) }
  await Promise.all([exit(child, action), collect()])
  return JSON.parse(Buffer.concat(output).toString())
}

async function waitForMarker(path) {
  for (let attempts = 0; attempts < 200 && !existsSync(path); attempts++) await delay(10)
  assert(existsSync(path), 'the other process must reach its original operation')
}

async function proveOpeningWriteLock(oldPath, nextPath, state) {
  await mkdir(state)
  isolate(state)
  const old = await load(oldPath), next = await load(nextPath)
  const original = await seed(new old.AgentMuxFileAgentSessionStore(), session, state, originalRun)
  const store = new next.AgentMuxFileAgentSessionStore(), client = new next.AgentMuxClient({ store })
  const ready = join(state, 'writer-ready'), go = join(state, 'begin-write'), attempted = join(state, 'writer-attempted')
  const writer = runActor('old-write-during-order', oldPath, state)
  void writer.catch(() => {}) // Keep the failure available until the reader releases its lease.
  const exec = DatabaseSync.prototype.exec
  let waited = false
  try {
    await waitForMarker(ready)
    DatabaseSync.prototype.exec = function (sql) {
      const result = exec.call(this, sql)
      if (sql === 'BEGIN IMMEDIATE' && !existsSync(go)) {
        writeFileSync(go, '')
        const barrier = new Int32Array(new SharedArrayBuffer(4))
        for (let attempts = 0; attempts < 100 && !existsSync(attempted); attempts++) Atomics.wait(barrier, 0, 0, 5)
        if (existsSync(attempted)) waited = readFileSync(attempted, 'utf8') === 'waited'
      }
      return result
    }
    await read(next, client, request)
    assert(waited, 'the older process must contend on the original writer lease while the opening transaction holds it')
    const write = await writer
    assert.notEqual(write.pid, process.pid)
    assert.equal(write.epoch, original.stream.epoch)
    assert.equal(write.position.sequence, original.position.sequence + 1)
    assert(contents(await read(next, client, request)).includes('Old writer during projection'))
    return { waited, ...write }
  } finally {
    DatabaseSync.prototype.exec = exec
    if (!existsSync(go)) writeFileSync(go, '')
    await Promise.allSettled([client.dispose(), writer])
  }
}

const privateTables = ['captured_streams', 'captured_record_heads', 'captured_record_versions', 'captured_order_witnesses',
  'captured_order_roots', 'captured_order_cuts', 'captured_order_tree_nodes']

function rows(path, target, tables = privateTables) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return Object.fromEntries(tables.map(table => [table, db.prepare(`SELECT * FROM ${table} WHERE session_id=?`)
      .all(target.agentSessionId).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))]))
  } finally { db.close() }
}

async function proof(oldPath, nextPath, state) {
  isolate(state)
  const old = await load(oldPath), oldStore = new old.AgentMuxFileAgentSessionStore()
  await seed(oldStore, session, state, originalRun)
  await oldStore.applyTimelineMutation({ type: 'append', agentSessionId: session.agentSessionId, item: {
    id: 'original-process', agentSessionId: session.agentSessionId, kind: 'tool_call', source: 'native-hook', status: 'complete',
    title: 'Original process', toolName: 'inspect', toolOutput: 'Original process bytes', createdAt: 2, updatedAt: 2
  } })
  await capture(oldStore, session, 'append', 'prior', 3, 'original retained contribution')
  await seed(oldStore, decoy, state, { runId: 'independent-format-run' })
  const oldReader = new old.AgentMuxClient({ store: oldStore })
  let newReader
  try {
    const queries = [request, { ...request, processDetails: 'outline' }]
    const original = await Promise.all(queries.map(query => read(old, oldReader, query)))
    assert.deepEqual(original.map(frame => frontier(frame).sequence), [3, 3])
    assert(original[1].outline.some(entry => entry.kind === 'group'))
    const candidate = await runActor('candidate-write', nextPath, state), { prior, after, epoch } = candidate.write
    assert.equal(frontier(original[0]).epoch, epoch)
    const retired = rows(oldStore.path, session, ['captured_record_versions']).captured_record_versions.find(row => row.sequence === prior.sequence)
    assert.equal(retired.item_json, 'null', 'the old decoder must receive the literal TEXT sentinel')
    assert.equal(retired.revision, prior.revision)
    const { captured_order_witnesses: witnesses } = rows(oldStore.path, session, ['captured_order_witnesses'])
    assert(witnesses.some(row => row.epoch === epoch && row.sequence === prior.sequence &&
      row.record_id === prior.id && row.revision === prior.revision), 'the original retired revision must retain its witness in the same store')
    for (const [index, query] of queries.entries()) {
      const oldFrame = original[index]
      const later = await read(old, oldReader, { ...query, view: oldFrame.window.view, checkpoint: oldFrame.window.checkpoint }, 'readConversationChanges')
      assert.equal(later.window.id, oldFrame.window.id)
      assert.deepEqual(frontier(later), { kind: 'captured', epoch, sequence: after.sequence })
      assert(gapCodes(later).includes(bodyGap))
      for (const text of ['original retained contribution', 'candidate revised body', 'candidate later body']) assert(contents(later).includes(text))
    }
    const next = await load(nextPath)
    const store = new next.AgentMuxFileAgentSessionStore()
    newReader = new next.AgentMuxClient({ store })
    const short = { ...request, limit: 2 }
    const ordered = await read(next, newReader, short)
    assert(!gapCodes(ordered).includes(orderGap))
    assert.equal(frontier(ordered).sequence, after.sequence)
    assert(ordered.window.navigation.older)
    const legacy = await runActor('old-reopen-write', oldPath, state, { prior, epoch })
    assert.notEqual(legacy.pid, process.pid)
    assert.notEqual(legacy.pid, candidate.pid)
    for (const [api, readerStore] of [[old, oldStore], [next, store]]) {
      for (const stale of [candidate.stale, legacy.stale]) {
        const originalVersion = await readerStore[api.readCapturedProcessHistory](decoy.agentSessionId, {
          throughSequence: stale.sequence, recordId: stale.id, recordRevision: stale.revision
        })
        assert.deepEqual(originalVersion.records, [{ item: null, recordId: stale.id, firstSequence: stale.firstSequence,
          sequence: stale.sequence, revision: stale.revision }])
        assert(originalVersion.stream.gaps.some(gap => gap.code === bodyGap))
      }
    }
    const mixed = rows(store.path, session, ['captured_record_versions', 'captured_order_witnesses'])
    assert.equal(mixed.captured_record_versions.find(row => row.sequence === legacy.write.prior.sequence).item_json, 'null')
    assert(!mixed.captured_order_witnesses.some(row => row.sequence === legacy.write.prior.sequence))
    assert.deepEqual((await store.readMetadata(session.agentSessionId)).run, originalRun)
    const late = await read(next, newReader, short)
    assert.deepEqual(frontier(late), { kind: 'captured', epoch, sequence: legacy.write.after.sequence })
    assert.equal(captured(late).current, 'partial')
    assert(gapCodes(late).includes(orderGap))
    assert(contents(late).includes('legacy revised body') && contents(late).includes('legacy later body'))
    assert(late.window.navigation.older)
    const more = await read(next, newReader, { ...short, cursor: late.window.navigation.older })
    assert.deepEqual(frontier(more), frontier(late))
    assert(gapCodes(more).includes(orderGap))
    assert(contents(more).includes('candidate revised body'))
    const frozen = await read(next, newReader, { ...short, cursor: ordered.window.navigation.older })
    assert.deepEqual(frontier(frozen), frontier(ordered))
    assert(!gapCodes(frozen).includes(orderGap))
    assert(contents(frozen).includes('original retained contribution'))
    assert(contents(frozen).every(text => !text.startsWith('legacy ')))

    const independent = rows(store.path, decoy)
    for (const table of privateTables) assert(independent[table].length, `decoy must own rows in ${table}`)
    const deleted = await runActor('old-delete', oldPath, state)
    const removed = rows(store.path, session)
    for (const table of privateTables) assert.equal(removed[table].length, 0, `old public delete left target rows in ${table}`)
    assert.deepEqual(rows(store.path, decoy), independent)
    assert((await store.readCapturedHistory(decoy.agentSessionId)).records.some(row => row.item?.content === 'decoy later body'))
    return { oldLivePid: process.pid, candidate, legacy, deleted, retainedCut: frontier(frozen), rawCut: frontier(more) }
  } finally { await Promise.all([oldReader.dispose(), newReader?.dispose()]) }
}

if (process.argv[2] === '--actor') {
  console.log(JSON.stringify(await actor(...process.argv.slice(3))))
} else {
  assert(process.argv[2] === undefined || process.argv[2] === '--candidate')
  const candidate = process.argv[3] ?? execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  assert.match(candidate, /^[0-9a-f]{40}$/)
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amc-')))
  let result
  try {
    const [oldPath, nextPath] = await Promise.all([extract(root, 'old', previous), extract(root, 'new', candidate)])
    const state = join(root, 'state')
    await mkdir(state)
    result = await proof(oldPath, nextPath, state)
    result.projectionLock = await proveOpeningWriteLock(oldPath, nextPath, join(root, 'order-lock'))
  } finally { await rm(root, { recursive: true, force: true }) }
  console.log(JSON.stringify({ previousCommit: previous, candidateCommit: candidate, node: process.version,
    ...result, privateProfileRemoved: true }, null, 2))
}
