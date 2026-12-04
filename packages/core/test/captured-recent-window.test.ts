import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { commitCapturedMutation } from '../src/captured-history.js'
import { AgentMuxClient } from '../src/client.js'
import { capturedStorageRecords, capturedStorageSession } from './helpers/captured-history-fixture.js'

it('Core reads the exact three recent windows through bounded SQLite head partitions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agentmux-recent-window-'))
  const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.json'))
  const client = new AgentMuxClient({ store })
  const session = capturedStorageSession(root)
  const agentSessionId = session.agentSessionId
  const history = capturedStorageRecords(232).map((item, index) => item.kind === 'tool_call' && index % 2 === 1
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
      for (const item of history.slice(1)) commitCapturedMutation(db, { type: 'append', agentSessionId, item })
      commitCapturedMutation(db, { type: 'upsert', agentSessionId, item: updated })
      db.exec('COMMIT')
    } finally { db.close() }

    const queryPlan: string[] = []
    function expectIndexedRecentWindow() {
      expect(queryPlan).toContainEqual(expect.stringMatching(/SEARCH v USING INDEX .*\(session_id=\? AND epoch=\? AND sequence=\?\)/))
      const headSearches = queryPlan.filter(line => line.startsWith('SEARCH captured_record_heads') || line.startsWith('SEARCH h '))
      expect(headSearches.length).toBeGreaterThanOrEqual(3)
      for (const line of headSearches) expect(line).toContain('captured_recent (session_id=? AND epoch=? AND activity=? AND kind=?)')
      queryPlan.length = 0
    }
    const prepare = DatabaseSync.prototype.prepare
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql: string) {
      const result = prepare.call(this, sql)
      if (sql.includes('captured_record_versions v') && sql.includes('ORDER BY h.first_sequence')) {
        const describe = prepare.call(this, `EXPLAIN QUERY PLAN ${sql}`)
        const all = result.all.bind(result)
        result.all = (...args) => {
          for (const row of Reflect.apply(describe.all, describe, args)) queryPlan.push(String(row.detail))
          return Reflect.apply(all, undefined, args)
        }
      }
      return result
    })
    try {
      const snapshot = await client.sessionTimeline(agentSessionId)
      const expected = history.slice(-600).map(item => item.id === updated.id ? updated : item)
      expect(snapshot).toMatchObject({ agentSessionId, sourceHostId: session.hostId, revision: history.length + 1 })
      expect(snapshot.items).toEqual(expected)
      expect(snapshot.stream?.positions?.map(position => position.id)).toEqual(expected.map(item => item.id))
      expect(snapshot.stream?.positions?.find(position => position.id === updated.id)).toMatchObject({
        firstSequence: history.length - 1, sequence: history.length + 1
      })
      expectIndexedRecentWindow()
      const preview = await client.sessionTimeline(agentSessionId, { processDetails: 'deferred' })
      expect(preview.stream).toEqual(snapshot.stream)
      expect(preview.items).toEqual(expected.map(item => {
        if (item.kind !== 'tool_call' && item.kind !== 'lifecycle') return item
        const { toolInput, toolOutput, ...header } = item
        return { kind: 'captured', item: header, fields: item.kind === 'tool_call' ? ['toolInput', 'toolOutput'] : [] }
      }))
      expectIndexedRecentWindow()
    } finally { spy.mockRestore() }
  } finally {
    await client.dispose()
    await rm(root, { recursive: true, force: true })
  }
})
