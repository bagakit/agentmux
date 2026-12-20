import type { BigIntStatsFs } from 'node:fs'
import { statfs } from 'node:fs/promises'
import { CapturedFrameMaintenance } from '../src/captured-frame-maintenance.js'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { retainedFileBytes } from '../../../test/helpers/retained-file-bytes.mjs'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { commitCapturedMutation, readCapturedProcessHistory } from '../src/captured-history.js'
import { rebuildCapturedOrder, selectCapturedOrder } from '../src/captured-history-order.js'
import { decodeCapturedFrame } from '../src/captured-body.js'
import { conversationRevision } from '../src/conversation-stream.js'
import type { AgentTimelineItem } from '../src/types.js'
import { capturedStorageRecords, capturedStorageSession, mixedToolOutput } from './helpers/captured-history-fixture.js'
import { messageJournalIo } from './helpers/message-journal-io.js'

vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, statfs: vi.fn(fs.statfs) }
})

async function fixture(cleanup: (dispose: () => Promise<void>) => void, count = 3, times: readonly number[] = []) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amux-old-tools-')))
  const session = capturedStorageSession(root), id = session.agentSessionId
  const path = join(root, 'sessions.sqlite')
  const store = new AgentMuxFileAgentSessionStore(path)
  cleanup(() => rm(root, { recursive: true, force: true }))
  await store.compareAndSwap(null, session)
  await store.readCapturedHistory(id)
  const db = new DatabaseSync(path)
  cleanup(async () => { db.close() })
  const records = capturedStorageRecords(count)
  const tools = records.filter(item => item.kind === 'tool_call')
    .map((item, i) => {
      const at = times[i] ?? item.createdAt
      return { ...item, createdAt: at, updatedAt: at, toolOutput: mixedToolOutput(item.id, 123) }
    })
  // Real versions, original order and revisions. Model a pre-frame writer
  // whose JSON whitespace differs from the current serializer's.
  db.exec('BEGIN')
  const commits = tools.map(item => commitCapturedMutation(db, { type: 'append', agentSessionId: id, item }))
  const json = tools.map(item => JSON.stringify(item) + '  \n')
  const put = db.prepare('UPDATE captured_record_versions SET item_json=? WHERE sequence=?')
  json.forEach((value, i) => put.run(value, i + 1))
  db.exec('DELETE FROM captured_tool_frames; UPDATE captured_retirement_cuts SET after_sequence=1; COMMIT')
  rebuildCapturedOrder(db, id)
  const work = vi.spyOn(CapturedFrameMaintenance.prototype, 'prepare')
  const prepared = async () => {
    // Keep the test loop running while production's unref'ed turns yield.
    const tick = setInterval(() => {}, 5)
    try { await work.mock.results.at(-1)?.value } finally { clearInterval(tick) }
  }
  cleanup(async () => { try { await prepared() } finally { work.mockRestore() } })
  const trigger = (key: string, target = store) => target.applyTimelineMutation({
    type: 'append', agentSessionId: id, item: { ...tools[0]!, id: key }
  })
  const body = (sequence: number) => db.prepare('SELECT item_json FROM captured_record_versions WHERE sequence=?').get(sequence)!.item_json
  return { prepared, path, root, store, db, session, id, trigger, commits, json, body, tools, user: records[0]! }
}

it('keeps the protected prefix, input and prior cuts readable through exact, ordered and summary reads', async ({ onTestFinished }) => {
  const { prepared, path, store, db, session, id, trigger, commits, json, body, tools, user } = await fixture(onTestFinished)
  const original = commits.at(-1)!.stream
  const cut = { epoch: original.epoch, throughSequence: original.sequence, order: { through: original.sequence, before: [] } }
  const frozen = await store.readCapturedHistory(id, cut)
  const input = { ...user, content: 'input '.repeat(1500) }
  const submitted = await store.applyTimelineMutation({ type: 'append', agentSessionId: id, item: input })
  const unsupported = { ...tools[0]!, id: 'small', toolOutput: 'small' }
  await store.applyTimelineMutation({ type: 'append', agentSessionId: id, item: unsupported })
  await prepared()
  expect(body(2)).toBe(json[1])
  const writer = new AgentMuxFileAgentSessionStore(path)
  let notifications = 0
  const release = writer.observeDurableChanges(() => { notifications++ })
  const appended = await trigger('new frame', writer)
  await prepared()
  expect(body(2)).toBe(json[1])
  await trigger('publish', writer)
  release()
  expect(notifications).toBe(2)
  expect(body(1)).toBe(json[0])
  expect(typeof body(submitted.position.sequence)).toBe('string')
  const reader = new AgentMuxFileAgentSessionStore(path)
  expect(await reader.readMetadata(id)).toEqual(session)
  expect(await reader.readCapturedHistory(id, cut)).toEqual(frozen)
  expect((await reader.readCapturedHistory(id, { recordId: input.id })).records[0]!.item).toEqual(input)
  const { sequence, revision, id: recordId } = commits[1]!.position
  expect(body(sequence)).toBeInstanceOf(Uint8Array)
  expect(decodeCapturedFrame(body(sequence) as Uint8Array, revision)).toEqual(Buffer.from(json[1]!))
  const exact = { epoch: original.epoch, throughSequence: original.sequence, recordId, recordRevision: revision }
  expect((await reader.readCapturedHistory(id, exact)).records[0]!.item).toEqual(tools[1])
  const usage = await reader.readCapturedUsage(id, { limit: json.length })
  expect(usage).toMatchObject({ logicalBytes: json.reduce((sum, value) => sum + Buffer.byteLength(value), 0) })
  expect((await reader[readCapturedProcessHistory](id, exact, 1)).records).toMatchObject([{ bodyBytes: Buffer.byteLength(json[1]!) }])
  const head = db.prepare('SELECT raw_bytes,created_at FROM captured_tool_frames WHERE sequence=?').get(sequence)
  expect(head).toEqual({ raw_bytes: Buffer.byteLength(json[1]!), created_at: tools[1]!.createdAt })
  expect(appended.stream.epoch).toBe(original.epoch)
  expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' })
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
})

it('packs old ordinary replies and context without changing a frozen page, a user input or an unrecognized message', async ({ task, onTestFinished }) => {
  const probe = await messageJournalIo()
  onTestFinished(() => probe.close())
  const { prepared, trigger, path, store, db, body, id, user, tools, json } = await fixture(onTestFinished, 1)
  const pageBytes = Number(db.prepare('PRAGMA page_size').get()!.page_size)
  const reply: AgentTimelineItem = { agentSessionId: id, id: '答'.repeat(66), createdAt: 13, updatedAt: 13,
    kind: 'assistant_message', source: 'native-hook', title: 'Reply', status: 'complete', content: '' }
  reply.content = 'x'.repeat(pageBytes - Buffer.byteLength(JSON.stringify(reply)) - 200)
  const context: AgentTimelineItem = { ...reply, id: 'context', kind: 'system_message', source: 'agentmux',
    content: '  Original context 中🙂\n'.repeat(512) }
  const input = { ...user, content: context.content! }
  const future = { ...context, id: 'future' }
  const originals = [input, future, reply, context]
  const raw = originals.map(item => JSON.stringify(item === future ? { ...item, futureField: true } : item) + '  \n')
  db.exec('BEGIN')
  const saved = originals.map((item, i) => {
    const { position } = commitCapturedMutation(db, { type: 'append', agentSessionId: id, item }, true)
    db.prepare('UPDATE captured_record_versions SET item_json=? WHERE sequence=?').run(raw[i]!, position.sequence)
    return position
  })
  db.exec('COMMIT')
  rebuildCapturedOrder(db, id)
  const through = saved.at(-1)!.sequence
  const cut = { throughSequence: through, order: { through, before: [] } }
  const page = await store.readCapturedHistory(id, cut)
  const usage = { status: 'measured', records: through, logicalBytes: Buffer.byteLength(json[0]! + raw.join('')) }
  expect(await store.readCapturedUsage(id, { limit: through })).toMatchObject(usage)
  const sizes = () => db.prepare(`SELECT count(*) AS pages, sum(pagetype='overflow') AS overflow
    FROM dbstat WHERE name IN ('captured_record_versions','captured_tool_frames')`).get()!
  let now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  onTestFinished(() => { clock.mockRestore() })
  await trigger('prepare messages')
  await prepared()
  await trigger('finish first batch')
  const advance = (key: string) => store.applyTimelineMutation({
    type: 'append', agentSessionId: id, item: { ...tools[0]!, id: key, toolOutput: 'x'.repeat(pageBytes) }
  })
  now += 1000
  probe.target(path)
  await advance('next batch')
  probe.reset()
  await prepared()
  const read = probe.stats()
  const before = sizes()
  probe.reset()
  const commit = await advance('publish messages')
  const write = probe.stats()
  const after = sizes()
  const reader = new AgentMuxFileAgentSessionStore(path)
  expect(await reader.readCapturedHistory(id, cut)).toEqual(page)
  expect(await reader.readCapturedUsage(id, { limit: through })).toMatchObject(usage)
  expect(body(2)).toEqual(raw[0])
  expect(body(3)).toEqual(raw[1])
  let encodedBytes = 0
  for (const i of [2, 3]) {
    const { id: recordId, sequence, revision: recordRevision } = saved[i]!
    const frame = body(sequence)
    expect(frame).toBeInstanceOf(Uint8Array)
    expect(decodeCapturedFrame(frame as Uint8Array, recordRevision)).toEqual(Buffer.from(raw[i]!))
    const exact = await reader.readCapturedHistory(id, { epoch: page.stream.epoch, recordId, recordRevision })
    expect(exact.records[0]!.item).toEqual(originals[i])
    encodedBytes += (frame as Uint8Array).byteLength
  }
  const rawBytes = Buffer.byteLength(raw[2]! + raw[3]!)
  Object.assign(task.meta, { pageBytes, rawBytes, encodedBytes, before, after, read, write })
  expect(read).toMatchObject({ writeBytes: 0, failures: 0 })
  expect(write.failures).toBe(0)
  expect(encodedBytes).toBeLessThan(rawBytes / 2)
  expect(after.pages).toBeLessThan(Number(before.pages))
  expect(await advance('publish messages')).toMatchObject({ changed: false, position: commit.position })
  expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' })
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
})

it('keeps adjacent 16-digit creation times distinct when a reader rebuilds order from old and new tools', async ({ onTestFinished }) => {
  const old = [999_999_999_999_999, 1_111_111_111_111_111, 1_111_111_111_111_112]
  const { prepared, trigger, store, db, id, path, body, tools, json } = await fixture(onTestFinished, old.length, old)
  const at = old[2]! + 1
  const fresh = { ...tools[1]!, id: 'fresh', createdAt: at, updatedAt: at }
  await trigger('prepare')
  await prepared()
  const { stream } = await store.applyTimelineMutation({ type: 'append', agentSessionId: id, item: fresh })
  const ordered = { epoch: stream.epoch, throughSequence: stream.sequence, order: { through: stream.sequence, before: [] } }
  const page = await store.readCapturedHistory(id, ordered)
  db.exec('DROP TABLE captured_order_witnesses; DROP TABLE captured_order_tree_nodes; DROP TABLE captured_order_roots; DROP TABLE captured_order_cuts')
  rebuildCapturedOrder(db, id)
  const rebuilt = selectCapturedOrder(db, id, stream, stream.sequence, [], 5)
  expect(rebuilt.records.map(record => record.recorded_at)).toEqual([at, old[0], old[2], old[1], old[0]])
  expect(await new AgentMuxFileAgentSessionStore(path).readCapturedHistory(id, ordered)).toEqual(page)
  expect(body(2)).toBe(json[1])
  expect(body(3)).toBe(json[2])
  expect(body(4)).toBeInstanceOf(Uint8Array)
  expect(typeof body(5)).toBe('string')
  expect(db.prepare('SELECT after_id=through_id AS complete FROM captured_frame_progress').get()?.complete).toBe(1)
})

it.for(['ABORT', 'ROLLBACK'])('retries after %s during indexing without losing either projection or the commit', async (action, { onTestFinished }) => {
  const { prepared, path, id, db, trigger, body, json } = await fixture(onTestFinished)
  db.exec(`CREATE TRIGGER block_frame BEFORE INSERT ON captured_tool_frames WHEN NEW.sequence=3
    BEGIN SELECT RAISE(${action},'blocked frame'); END`)
  const warn = vi.spyOn(process, 'emitWarning')
  onTestFinished(() => { warn.mockRestore() })
  const first = await trigger('prepare')
  await prepared()
  const result = await trigger('original')
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('blocked frame'), { code: 'AGENT_CAPTURE_COMPRESSION_FAILED' })
  expect(body(2)).toBe(json[1])
  expect(body(3)).toBe(json[2])
  expect(db.prepare('SELECT sequence FROM captured_tool_frames').all()).toEqual([{ sequence: first.position.sequence }, { sequence: result.position.sequence }])
  expect(db.prepare('SELECT sequence FROM captured_process_headers').all()).toEqual([{ sequence: first.position.sequence }, { sequence: result.position.sequence }])
  const reopened = new AgentMuxFileAgentSessionStore(path)
  const page = await reopened.readCapturedHistory(id, { order: { through: result.stream.sequence, before: [] } })
  expect(page.records.map(r => r.item?.id)).toContain('original')
  db.exec('DROP TRIGGER block_frame')
  await trigger('new attempt', reopened)
  await prepared()
  await trigger('retry', reopened)
  expect(body(2)).toBeInstanceOf(Uint8Array)
  expect(body(3)).toBeInstanceOf(Uint8Array)
})

it('leaves the original available on low space and resumes with the next committed tool write', async ({ onTestFinished }) => {
  const { prepared, trigger, path, body, json, store, id } = await fixture(onTestFinished)
  await trigger('prepare')
  await prepared()
  const pressure = vi.mocked(statfs).mockClear().mockResolvedValue({ bavail: 20n, bsize: 4096n } as BigIntStatsFs)
  try {
    const result = await trigger('low')
    expect(pressure).toHaveBeenCalled()
    expect(body(2)).toBe(json[1])
    expect((await store.readCapturedHistory(id, { recordId: 'low' })).stream).toEqual(result.stream)
  } finally { pressure.mockReset() }
  const reader = new AgentMuxFileAgentSessionStore(path)
  expect((await reader.readCapturedHistory(id, { recordId: 'low' })).records).toHaveLength(1)
  expect(body(2)).toBe(json[1])
  await trigger('free', reader)
  await prepared()
  await trigger('retry', reader)
  expect(body(2)).toBeInstanceOf(Uint8Array)
})

it('keeps one stalled space probe across replays and other healthy writes', async ({ onTestFinished }) => {
  const { prepared, trigger, store, id, user, body, json } = await fixture(onTestFinished)
  const first = await trigger('prepare')
  await prepared()
  const suspended = Promise.withResolvers<BigIntStatsFs>()
  const volume = vi.mocked(statfs).mockClear().mockReturnValue(suspended.promise)
  try {
    for (let i = 0; i < 4; i++)
      expect(await trigger('prepare')).toMatchObject({ changed: false, position: first.position })
    expect((await store.applyTimelineMutation({ type: 'append', agentSessionId: id, item: user })).changed).toBe(true)
    expect((await trigger('publish')).changed).toBe(true)
    expect(volume).toHaveBeenCalledTimes(1)
    expect(body(2)).toBe(json[1])
  } finally {
    volume.mockReset()
    suspended.resolve({ bavail: 20n, bsize: 4096n } as BigIntStatsFs)
  }
})

it('limits the packed bytes per commit and resumes at the original upper bound across writers', async ({ onTestFinished }) => {
  const { prepared, path, db, trigger, body, json } = await fixture(onTestFinished, 6)
  let now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  onTestFinished(() => { clock.mockRestore() })
  db.exec("UPDATE captured_record_versions SET revision='wrong' WHERE sequence=2; UPDATE captured_record_versions SET item_json='null' WHERE sequence=3")
  await trigger('one')
  await prepared()
  await trigger('publish')
  expect(body(2)).toBe(json[1])
  expect(body(3)).toBe('null')
  expect(body(4)).toBeInstanceOf(Uint8Array)
  const charged = db.prepare('SELECT sum(raw_bytes) AS bytes FROM captured_tool_frames WHERE sequence<=6').get()!
  expect(Number(charged.bytes)).toBeLessThanOrEqual(32 * 1024)
  expect(body(6)).toBe(json[5])
  await trigger('two', new AgentMuxFileAgentSessionStore(path))
  await prepared()
  expect(body(6)).toBe(json[5])
  const old = db.prepare('SELECT through_id FROM captured_frame_progress').get()
  now += 1000
  const resumed = new AgentMuxFileAgentSessionStore(path)
  await trigger('three', resumed)
  await prepared()
  await trigger('final', resumed)
  expect(body(6)).toBeInstanceOf(Uint8Array)
  expect(db.prepare('SELECT through_id FROM captured_frame_progress').get()).toEqual(old)
  expect(db.prepare('SELECT through_id=after_id AS done FROM captured_frame_progress').get()!.done).toBe(1)
})

it('does not overwrite a later change to the exact bytes or cut', async ({ onTestFinished }) => {
  const { prepared, trigger, body, db, json } = await fixture(onTestFinished)
  await trigger('prepare')
  await prepared()
  const changed = json[1]!.replace('  \n', ' \n ')
  db.prepare('UPDATE captured_record_versions SET item_json=? WHERE sequence=2').run(changed)
  await trigger('publish')
  expect(body(2)).toBe(changed)
  expect(body(3)).toBeInstanceOf(Uint8Array)
})

it('discards an obsolete batch when another writer advances the stream protection', async ({ onTestFinished }) => {
  const { prepared, trigger, body, db, json } = await fixture(onTestFinished)
  await trigger('prepare')
  await prepared()
  db.exec('UPDATE captured_retirement_cuts SET after_sequence=3')
  await trigger('publish')
  expect(body(2)).toBe(json[1])
  expect(body(3)).toBe(json[2])
})

it.for(['failed', 'absent', 'selected', 'restored', 'rollback'])('checks retired summaries only after a failed projection or an observed gap (%s)',
  async (mode, { task, onTestFinished }) => {
    const { path, db, store, id, tools } = await fixture(onTestFinished, 1)
    const starts = Array.from({ length: mode === 'selected' ? 2 : 1 }, (_, i) => ({ ...tools[0]!, id: 'old-' + i, toolOutput: 'working' }))
    const write = (item: AgentTimelineItem, target = store) => target.applyTimelineMutation({ agentSessionId: id, type: 'upsert', item })
    const prior = []
    for (const item of starts) prior.push((await write(item)).position)
    if (mode === 'absent') db.exec('CREATE TEMP TABLE saved AS SELECT * FROM captured_process_headers; DELETE FROM captured_process_headers')
    const fault = mode === 'failed' ? "ABORT,'projection failed'" : 'IGNORE'
    db.exec(`CREATE TRIGGER keep_header BEFORE DELETE ON captured_process_headers BEGIN SELECT RAISE(${fault}); END`)
    const finished = starts.map(item => ({ ...item, status: 'complete' as const, toolOutput: 'complete result' }))
    for (const item of finished) await write(item)
    db.exec('DROP TRIGGER keep_header')
    // A previously absent summary that appears later cannot have enqueued
    // cleanup solely because the earlier DELETE affected zero rows.
    if (mode === 'absent') db.exec('INSERT INTO captured_process_headers SELECT * FROM saved')
    const last = prior.at(-1)!.sequence
    const summaries = () => db.prepare('SELECT sequence FROM captured_process_headers WHERE session_id=? AND sequence<=? ORDER BY sequence')
      .all(id, last).map(row => row.sequence)
    const stale = prior.map(position => position.sequence)
    expect(summaries()).toEqual(stale)
    const bytes = () => db.prepare(`SELECT coalesce(sum(octet_length(header_json)),0) AS bytes FROM captured_process_headers
      WHERE session_id=? AND sequence<=?`).get(id, last)!.bytes
    const before = bytes()
    if (mode === 'selected') db.exec(`WITH RECURSIVE filler(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM filler WHERE n<512)
      INSERT INTO captured_process_headers SELECT 'other','other',n,'other','old',hex(zeroblob(2048)),'old' FROM filler`)
    const probe = await messageJournalIo()
    onTestFinished(() => probe.close())
    probe.target(path)
    const original = mode === 'failed' || mode === 'absent'
    const writer = original ? store : new AgentMuxFileAgentSessionStore(path)
    const cut = { throughSequence: last, limit: starts.length }
    probe.reset()
    const gap = await new AgentMuxFileAgentSessionStore(path)[readCapturedProcessHistory](id, cut)
    expect(gap.records).toMatchObject([...prior].reverse().map(position => ({ item: null, revision: position.revision })))
    expect(gap.stream.gaps).toContainEqual(expect.objectContaining({ code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE' }))
    if (!original) expect(await writer[readCapturedProcessHistory](id, cut)).toEqual(gap)
    const read = probe.stats()
    expect(read).toMatchObject({ failures: 0, writeBytes: 0, syncs: 0 })
    expect((await write(finished[0]!, writer)).changed).toBe(false)
    expect(summaries()).toEqual(stale)
    if (mode === 'restored') db.prepare('UPDATE captured_record_versions SET item_json=? WHERE sequence=?')
      .run(JSON.stringify(starts[0]), stale[0]!)
    if (mode === 'rollback') db.exec(`CREATE TRIGGER fail_cleanup BEFORE DELETE ON captured_process_headers
      WHEN OLD.sequence=${stale[0]} BEGIN SELECT RAISE(ROLLBACK,'cleanup blocked'); END`)
    probe.reset()
    const publication = await write({ ...starts[0]!, id: 'publish' }, writer)
    const writeCost = probe.stats()
    if (mode === 'selected') {
      expect(summaries()).toEqual([stale[0]])
      await write({ ...starts[0]!, id: 'next' }, writer)
      expect(db.prepare("SELECT count(*) AS n FROM captured_process_headers WHERE session_id='other'").get()?.n).toBe(512)
    }
    expect(summaries()).toEqual(mode === 'failed' || mode === 'selected' ? [] : stale)
    const reader = new AgentMuxFileAgentSessionStore(path)
    if (mode === 'restored') expect((await reader.readCapturedHistory(id, cut)).records[0]?.item).toEqual(starts[0])
    else expect(await reader[readCapturedProcessHistory](id, cut)).toEqual(gap)
    for (const item of finished) {
      expect((await reader.readCapturedHistory(id, { recordId: item.id })).records[0]?.item).toEqual(item)
      expect((await reader[readCapturedProcessHistory](id, { recordId: item.id })).records)
        .toMatchObject([{ processHeader: { item: { id: item.id, status: 'complete' } } }])
    }
    const through = publication.stream.sequence
    const current = await reader.readCapturedHistory(id, { throughSequence: through, order: { through, before: [] } })
    expect(current.records[0]?.item?.id).toBe('publish')
    expect(writeCost.failures).toBe(0)
    expect(read.readBytes).toBeLessThan(256 * 1024)
    expect(writeCost.readBytes).toBeLessThan(512 * 1024)
    expect(writeCost.writeBytes).toBeLessThan(512 * 1024)
    Object.assign(task.meta, { read, writeCost, summaryBytes: { before, after: bytes() } })
  })

it('stops reading ahead once the first two old tools fill the batch', async ({ task, onTestFinished }) => {
  const probe = await messageJournalIo()
  onTestFinished(() => probe.close())
  const observations = []
  for (const count of [4, 64]) {
    const { prepared, path, trigger, db, body, json } = await fixture(onTestFinished, count)
    probe.target(path)
    await trigger('prepare')
    probe.reset()
    await prepared()
    const read = probe.stats()
    expect(read).toMatchObject({ failures: 0, writeBytes: 0, syncs: 0 })
    expect(read.readBytes).toBeGreaterThan(0)
    await trigger('publish')
    expect(body(2)).toBeInstanceOf(Uint8Array)
    expect(body(3)).toBeInstanceOf(Uint8Array)
    expect(body(4)).toBe(json[3])
    expect(db.prepare('SELECT after_id FROM captured_frame_progress').get()?.after_id).toBe(3)
    observations.push({ count, ...read })
  }
  Object.assign(task.meta, { observations })
  // A larger tree can add lookup pages. The remaining sixty bodies must not
  // add their leaf pages to every two-tool read.
  expect(observations[1]!.readBytes - observations[0]!.readBytes).toBeLessThan(32 * 1024)
})

it('resumes at a deferred last row of a full window even across a rowid gap', async ({ onTestFinished }) => {
  const { prepared, path, db, trigger, body, json, commits, tools, id } = await fixture(onTestFinished, 64)
  db.exec('UPDATE captured_retirement_cuts SET after_sequence=61; UPDATE captured_record_versions SET rowid=512 WHERE sequence=64')
  let now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  onTestFinished(() => { clock.mockRestore() })
  await trigger('prepare')
  await prepared()
  await trigger('publish')
  expect(body(61)).toBe(json[60])
  expect(body(62)).toBeInstanceOf(Uint8Array)
  expect(body(63)).toBeInstanceOf(Uint8Array)
  expect(body(64)).toBe(json[63])
  const progress = () => db.prepare('SELECT after_id,through_id FROM captured_frame_progress').get()
  expect(progress()).toEqual({ after_id: 511, through_id: 513 })
  now += 1000
  const writer = new AgentMuxFileAgentSessionStore(path)
  await trigger('resume', writer)
  await prepared()
  await trigger('finish', writer)
  expect(progress()).toEqual({ after_id: 513, through_id: 513 })
  const { id: recordId, revision } = commits[63]!.position
  expect(decodeCapturedFrame(body(64) as Uint8Array, revision)).toEqual(Buffer.from(json[63]!))
  const page = await new AgentMuxFileAgentSessionStore(path).readCapturedHistory(id, { recordId, recordRevision: revision, throughSequence: 64 })
  expect(page.records[0]?.item).toEqual(tools[63])
})

it('skips a window of borderline user bodies before charging either tool slot', async ({ task, onTestFinished }) => {
  const probe = await messageJournalIo()
  onTestFinished(() => probe.close())
  const { prepared, id, path, db, body, user, trigger, tools } = await fixture(onTestFinished, 1)
  let now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  onTestFinished(() => { clock.mockRestore() })
  // With the protected first row, these fill a complete metadata window.
  const bytes = Number(db.prepare('PRAGMA page_size').get()!.page_size) - 256
  db.exec('BEGIN')
  const originals = Array.from({ length: 63 }, (_, index) => {
    const item = { ...user, id: String(index) + 'u'.repeat(180), content: '' }
    item.content = 'u'.repeat(bytes - Buffer.byteLength(JSON.stringify(item)))
    const { position } = commitCapturedMutation(db, { type: 'append', agentSessionId: id, item })
    return body(position.sequence)
  })
  const item = { ...tools[0]!, id: 't'.repeat(181), toolOutput: '' }
  item.toolOutput = 't'.repeat(bytes - Buffer.byteLength(JSON.stringify(item)))
  const { position } = commitCapturedMutation(db, { type: 'append', agentSessionId: id, item })
  db.prepare('UPDATE captured_record_versions SET item_json=? WHERE sequence=?').run(JSON.stringify(item), position.sequence)
  db.exec('DELETE FROM captured_tool_frames; COMMIT')
  rebuildCapturedOrder(db, id)
  probe.target(path)
  await trigger('prepare')
  probe.reset()
  await prepared()
  const read = probe.stats()
  probe.reset()
  await trigger('publish')
  const write = probe.stats()
  const progress = db.prepare('SELECT after_id,through_id FROM captured_frame_progress').get()
  Object.assign(task.meta, { bytes, read, write, progress })
  expect(progress).toEqual({ after_id: 64, through_id: 66 })
  expect(read).toMatchObject({ failures: 0, writeBytes: 0 })
  expect(read.readBytes).toBeGreaterThan(0)
  expect(read.readBytes).toBeLessThan(originals.length * bytes)
  expect(write.failures).toBe(0)
  expect(write.writeBytes).toBeGreaterThan(0)
  expect(write.writeBytes).toBeLessThan(512 * 1024)
  expect(body(position.sequence)).toBe(JSON.stringify(item))
  now += 1000
  await trigger('resume')
  await prepared()
  await trigger('finish')
  expect(decodeCapturedFrame(body(position.sequence) as Uint8Array, position.revision)).toEqual(Buffer.from(JSON.stringify(item)))
  expect(originals.map((_, i) => body(i + 2))).toEqual(originals)
})

it('reclaims old overflow pages when the exact version keys push a sub-page tool over the boundary', async ({ task, onTestFinished }) => {
  const probe = await messageJournalIo()
  onTestFinished(() => probe.close())
  const { prepared, id, store, path, db, body, commits, tools } = await fixture(onTestFinished, 1)
  const pageBytes = Number(db.prepare('PRAGMA page_size').get()!.page_size)
  const epoch = commits[0]!.stream.epoch
  const versions = db.prepare('UPDATE captured_record_versions SET item_json=? WHERE sequence=?')
  // Equal-length originals. Only the longer UTF-8 record IDs in rows 3 and 4
  // make the row reach a page. The earlier inline control must not take a slot.
  db.exec('BEGIN')
  const target = { ...tools[0]!, id: 'A' + '工'.repeat(60), toolOutput: '' }
  const trigger = (key: string) => store.applyTimelineMutation({
    type: 'append', agentSessionId: id, item: { ...target, id: key, toolOutput: 'x'.repeat(pageBytes) }
  })
  const bytes = pageBytes - Buffer.byteLength(id + epoch + target.id + conversationRevision(target))
  const saved = ['inline', target.id, 'B' + '工'.repeat(60)].map(recordId => {
    const item = { ...target, id: recordId }
    item.toolOutput = 'x'.repeat(bytes - Buffer.byteLength(JSON.stringify(item)) - 1)
    const json = JSON.stringify(item) + '\n'
    const { position } = commitCapturedMutation(db, { type: 'append', agentSessionId: id, item })
    versions.run(json, position.sequence)
    return { item, position, json }
  })
  db.exec('DELETE FROM captured_tool_frames; COMMIT')
  rebuildCapturedOrder(db, id)
  const cut = { epoch, throughSequence: 4, order: { through: 4, before: [] } }
  const frozen = await store.readCapturedHistory(id, cut)
  const usage = () => db.prepare(`SELECT count(*) AS pages, sum(pagetype='overflow') AS overflow
    FROM dbstat WHERE name IN ('captured_record_versions','captured_tool_frames')`).get()!
  probe.target(path)
  await trigger('prepare')
  probe.reset()
  await prepared()
  const read = probe.stats()
  const before = usage()
  expect(before.overflow).toBeGreaterThanOrEqual(2)
  probe.reset()
  const appended = await trigger('publish')
  const write = probe.stats()
  const after = usage()
  expect(body(2)).toBe(saved[0]!.json)
  expect(Number(before.overflow) - Number(after.overflow)).toBe(2)
  expect(Number(after.pages)).toBeLessThan(Number(before.pages))
  expect(read).toMatchObject({ failures: 0, writeBytes: 0, syncs: 0 })
  expect(write.failures).toBe(0)
  expect(write.writeBytes).toBeLessThan(512 * 1024)
  probe.reset()
  expect(await trigger('publish')).toMatchObject({ changed: false, position: appended.position })
  const replay = probe.stats()
  expect(replay.writeBytes).toBe(0)
  const reader = new AgentMuxFileAgentSessionStore(path)
  expect(await reader.readCapturedHistory(id, cut)).toEqual(frozen)
  for (const { item, position, json } of saved.slice(1)) {
    expect(decodeCapturedFrame(body(position.sequence) as Uint8Array, position.revision)).toEqual(Buffer.from(json))
    const exact = await reader.readCapturedHistory(id, { epoch, recordId: item.id, recordRevision: position.revision })
    expect(exact.records[0]?.item).toEqual(item)
  }
  Object.assign(task.meta, { pageBytes, bytes, before, after, read, write, replay })
})

it('releases overflow pages with a fixed metadata window and no repeated write or extra saved copy', async ({ task, onTestFinished }) => {
  const probe = await messageJournalIo()
  onTestFinished(() => probe.close())
  const observations = []
  for (const extra of [512, 0]) {
    const { prepared, root, path, db, trigger, id } = await fixture(onTestFinished)
    const used = () => Number(db.prepare('SELECT page_size*(page_count-freelist_count) AS bytes FROM pragma_page_size,pragma_page_count,pragma_freelist_count').get()!.bytes)
    const initial = used()
    // An ineligible prefix after these tools must not expand the window.
    db.exec(`WITH RECURSIVE filler(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM filler WHERE n<${64 + extra})
      INSERT INTO captured_record_versions
      SELECT 'other','old',n,'unrelated','old',n,CAST(zeroblob(3000) AS TEXT) FROM filler`)
    probe.target(path)
    await trigger('prepare')
    probe.reset()
    await prepared()
    const read = probe.stats()
    expect(read.writeBytes).toBe(0)
    expect(read.readBytes).toBeGreaterThan(0)
    expect(read.readBytes).toBeLessThan(768 * 1024)
    const before = used()
    const retained = await retainedFileBytes(root)
    probe.reset()
    const start = performance.now()
    const added = await trigger('valid')
    const elapsedMs = performance.now() - start
    const written = probe.stats()
    const after = used()
    const retainedBytes = await retainedFileBytes(root)
    expect(Number(db.prepare('PRAGMA freelist_count').get()!.freelist_count)).toBeGreaterThan(0)
    expect(retainedBytes - retained).toBeLessThanOrEqual(16 * 1024)
    expect(written.failures).toBe(0)
    expect(written.writeBytes).toBeGreaterThan(0)
    expect(written.readBytes).toBeLessThan(1024 * 1024)
    expect(written.writeBytes).toBeLessThan(1024 * 1024)
    expect(db.prepare('SELECT after_id FROM captured_frame_progress').get()!.after_id).toBe(64)
    probe.reset()
    expect(await trigger('valid')).toMatchObject({ changed: false, position: added.position })
    const replay = probe.stats()
    expect(replay).toMatchObject({ failures: 0, writeBytes: 0 })
    expect(await retainedFileBytes(root)).toBe(retainedBytes)
    expect((await new AgentMuxFileAgentSessionStore(path).readCapturedHistory(id)).records).toHaveLength(5)
    observations.push({ extra, initial, before, after, read, retainedBytes, elapsedMs, replayWriteBytes: replay.writeBytes, ...written })
  }
  Object.assign(task.meta, { observations })
})
