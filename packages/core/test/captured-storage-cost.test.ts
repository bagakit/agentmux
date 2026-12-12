import { mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { AgentMuxStorageRecovery, type RecoveryManifest } from '../src/storage-recovery.js'
import { sessionRecoverySource } from '../src/storage-recovery-sources.js'
import { capturedStorageRecords, capturedStorageSession, mixedToolOutput } from './helpers/captured-history-fixture.js'
import { messageJournalIo } from './helpers/message-journal-io.js'

const count = 12
const samples = ['repeated', 'mixed', 'shortMixed', 'small'] as const

function records(sample: typeof samples[number]) {
  return capturedStorageRecords(count).filter(item => item.kind === 'tool_call').map(item => {
    // Same number of commits and records per page. Mixed rows have stable fields and unique values.
    const body = sample === 'small' ? '' : sample === 'repeated' ? 'result 中🙂\n'.repeat(6144)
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
        if (sample === 'small') {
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
        expect(await reader.readMetadata(id)).toEqual(session)
        const usage = await reader.readCapturedUsage(id, { limit: count })
        expect(usage).toMatchObject({ status: 'measured', complete: true, records: count, logicalBytes: inputBytes })
        if (usage.status !== 'measured') throw Error('Expected the original committed stream')
        expect(await append(items.at(-1)!)).toMatchObject({ changed: false, stream: last.stream, position: last.position })
        expect(storage(path).versions).toBe(count)
        const saved = await capture(root, store)
        const restored = new AgentMuxFileAgentSessionStore(saved.file)
        expect(await restored.readCapturedHistory(id, { limit: count })).toEqual(page)
        expect(await restored.readMetadata(id)).toEqual(session)
        benchmark[sample] = { records: count, outputBytes, inputBytes, logicalBytes: usage.logicalBytes, storedBytes: after.stored,
          backupObjectBytes: saved.bytes, serializedRatio: inputBytes / outputBytes, storedRatio: after.stored / inputBytes,
          pageRatio: usedPageBytes / inputBytes, writeRatio: written.writeBytes / inputBytes, readRatio: read.readBytes / inputBytes,
          usedPageBytes, writeBytes: written.writeBytes, readBytes: read.readBytes,
          writeMs, readMs, writeBytesPerSecond: inputBytes * 1000 / writeMs, readBytesPerSecond: inputBytes * 1000 / readMs }
      } finally { await rm(root, { recursive: true, force: true }) }
    }
  } finally { await probe.close() }
  // The same twelve commits have a fixed schema and journal cost. Bound it
  // independently so a regression in the control cannot mask extra body IO.
  const small = benchmark.small!
  expect(small.writeBytes).toBeLessThan(3 * 1024 * 1024)
  expect(small.readBytes).toBeLessThan(128 * 1024)
  for (const name of ['repeated', 'mixed']) {
    const sample = benchmark[name]!
    const fraction = name === 'repeated' ? 0.3 : 0.8
    expect(sample.writeBytes! - small.writeBytes!, name + ' incremental writes').toBeLessThan(sample.inputBytes! * fraction)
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
