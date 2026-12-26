import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { commitCapturedMutation } from '../src/captured-history.js'
import { AgentMuxClient } from '../src/client.js'
import { capturedStorageRecords, capturedStorageSession, installOriginalHeads } from './helpers/captured-history-fixture.js'

it.each(['original', 'clustered'])('Core reads the exact three recent windows through bounded SQLite head partitions (%s)', async layout => {
  const root = await mkdtemp(join(tmpdir(), 'agentmux-recent-window-'))
  const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.json'))
  const client = new AgentMuxClient({ store })
  const session = capturedStorageSession(root)
  const agentSessionId = session.agentSessionId
  const history = capturedStorageRecords(512).map((item, index) => item.kind === 'tool_call' && index % 2 === 1
    ? { id: item.id, agentSessionId, kind: 'assistant_message' as const, source: item.source, status: 'complete' as const,
      createdAt: item.createdAt, updatedAt: item.updatedAt, title: 'Original answer', content: 'Typed output' }
    : item)
  try {
    await store.compareAndSwap(null, session)
    await store.applyTimelineMutation({ type: 'append', agentSessionId, item: history[0]! })
    const updated = { ...history.at(-2)!, updatedAt: history.at(-2)!.updatedAt + 1, title: 'Latest original result' }
    const db = new DatabaseSync(store.path)
    try {
      db.exec('BEGIN')
      if (layout === 'original') installOriginalHeads(db)
      for (const item of history.slice(1)) commitCapturedMutation(db, { type: 'append', agentSessionId, item })
      commitCapturedMutation(db, { type: 'upsert', agentSessionId, item: updated })
      db.exec('COMMIT')
      const sizes = db.prepare(`SELECT name, sum(pgsize) AS bytes FROM dbstat
        WHERE name IN (SELECT name FROM sqlite_schema WHERE tbl_name='captured_record_heads') GROUP BY name`).all()
      const bytes = Object.fromEntries(sizes.map(row => [String(row.name), Number(row.bytes)]))
      const total = Object.values(bytes).reduce((sum, n) => sum + n, 0)
      console.info({ layout, heads: history.length, bytes, total })
      // With 1,536 interleaved heads these indexes grow by 16 and 22 pages.
      // Allow two more pages each for splits, including their internal pages.
      if (layout === 'original') {
        expect(bytes.captured_first).toBeLessThanOrEqual(72 * 1024)
        expect(bytes.captured_recent).toBeLessThanOrEqual(96 * 1024)
      } else {
        // A single secondary tree now includes the epoch from the primary key.
        expect(bytes.captured_first).toBeUndefined()
        expect(bytes.captured_recent).toBeLessThanOrEqual(120 * 1024)
        expect(total).toBeLessThanOrEqual(384 * 1024)
      }

      // A stray row from another epoch sorts first. It must not take a
      // window slot or redirect this stream to an unrelated version.
      db.prepare(`INSERT INTO captured_record_heads VALUES (?,'other',?,?,1,'user_message',0)`)
        .run(agentSessionId, history[0]!.id, history.length + 1)
    } finally { db.close() }

    const queryPlan: Array<{ parent: number; detail: string }> = []
    function expectIndexedWindow(window: 'history' | 'recent') {
      expect(queryPlan.map(row => row.detail)).toContainEqual(expect.stringMatching(/SEARCH v USING INDEX .*\(session_id=\? AND epoch=\? AND sequence=\?\)/))
      const heads = queryPlan.filter(row => row.detail.startsWith('SEARCH captured_record_heads') || row.detail.startsWith('SEARCH h '))
      expect(heads.length).toBeGreaterThanOrEqual(window === 'recent' ? 3 : 1)
      for (const { parent, detail } of heads) {
        // SQLite may sort the bounded union of recent partitions. Sorting
        // within a head search would visit the entire partition before LIMIT.
        const sorts = queryPlan.filter(row => row.parent === parent && /USE TEMP B-TREE FOR .*ORDER BY/.test(row.detail))
        expect(sorts, detail).toEqual([])
        if (layout === 'clustered') expect(detail).toContain('session_id=? AND epoch=?')
        expect(detail).toMatch(window === 'recent'
          ? /captured_recent \(session_id=\? AND (?:epoch=\? AND )?activity=\? AND kind=\?\)/
          : layout === 'clustered' ? /PRIMARY KEY \(session_id=\? AND epoch=\? AND first_sequence<\?\)/
          : /captured_first \(session_id=\? AND (?:epoch=\? AND )?first_sequence<\?\)/)
      }
      queryPlan.length = 0
    }
    const prepare = DatabaseSync.prototype.prepare
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql: string) {
      const result = prepare.call(this, sql)
      if (result.columns().some(column => column.name === 'first_sequence')) {
        const describe = prepare.call(this, `EXPLAIN QUERY PLAN ${sql}`)
        const all = result.all.bind(result)
        result.all = (...args) => {
          for (const row of Reflect.apply(describe.all, describe, args)) queryPlan.push({ parent: Number(row.parent), detail: String(row.detail) })
          return Reflect.apply(all, undefined, args)
        }
      }
      return result
    })
    try {
      const frozen = await store.readCapturedHistory(agentSessionId, { throughSequence: history.length, limit: 4 })
      expect(frozen.records.map(record => record.item)).toEqual(history.slice(-4).reverse())
      expect(frozen.nextBeforeFirstSequence).toBe(history.length - 3)
      expectIndexedWindow('history')

      const snapshot = await client.sessionTimeline(agentSessionId)
      const expected = history.slice(-600).map(item => item.id === updated.id ? updated : item)
      expect(snapshot).toMatchObject({ agentSessionId, sourceHostId: session.hostId, revision: history.length + 1 })
      expect(snapshot.items).toEqual(expected)
      expect(snapshot.stream?.positions?.map(position => position.id)).toEqual(expected.map(item => item.id))
      expect(snapshot.stream?.positions?.find(position => position.id === updated.id)).toMatchObject({
        firstSequence: history.length - 1, sequence: history.length + 1
      })
      expectIndexedWindow('recent')
      const preview = await client.sessionTimeline(agentSessionId, { processDetails: 'deferred' })
      expect(preview.stream).toEqual(snapshot.stream)
      expect(preview.items).toEqual(expected.map(item => {
        if (item.kind !== 'tool_call' && item.kind !== 'lifecycle') return item
        const { toolInput, toolOutput, ...header } = item
        return { kind: 'captured', item: header, fields: item.kind === 'tool_call' ? ['toolInput', 'toolOutput'] : [] }
      }))
      expectIndexedWindow('recent')
    } finally { spy.mockRestore() }
  } finally {
    await client.dispose()
    await rm(root, { recursive: true, force: true })
  }
})
