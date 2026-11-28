import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const recordCount = 640

export async function seedProviderHistory(home, workspacePath) {
  const timestamp = new Date().toISOString()
  const directory = join(home, 'sessions', ...timestamp.slice(0, 10).split('-'))
  const nativeSessionId = randomUUID()
  const records = [{ type: 'session_meta', timestamp, payload: { id: nativeSessionId, cwd: workspacePath, source: 'cli', timestamp } }]
  for (let index = 0; index < recordCount; index++) {
    const user = index % 2 === 0
    records.push({ type: 'response_item', timestamp, payload: { type: 'message', id: 'probe-' + index,
      role: user ? 'user' : 'assistant',
      content: [{ type: user ? 'input_text' : 'output_text', text: 'Original record ' + index + ' ' + 'history fixture '.repeat(110) }],
    } })
  }
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'rollout-' + nativeSessionId + '.jsonl'), records.map(item => JSON.stringify(item)).join('\n') + '\n')
  return nativeSessionId
}

export async function contendWithProviderReads(clients, discovery, nativeSessionId, whileReading) {
  const { sessions } = await clients[0].call('agent.native.ls', discovery)
  const original = sessions.find(session => session.source.nativeHandle.sessionId === nativeSessionId)
  assert.ok(original, 'Public discovery must resolve the seeded original Provider history')
  const params = { hostId: discovery.hostId, executorId: discovery.executorId, source: original.source, limit: 16 }
  const observed = { method: 'agent.native.history', readers: [] }
  let running = true
  const readLoop = async (client, reader) => {
    let cursor
    const seen = new Set(), cursors = new Set()
    while (running) {
      const started = performance.now()
      const page = await client.call('agent.native.history', { ...params, ...(cursor ? { cursor } : {}) })
      reader.elapsedMs += performance.now() - started
      reader.requests++
      for (const item of page.items) {
        assert.ok(!seen.has(item.id), 'Original history page repeated a record')
        seen.add(item.id)
      }
      reader.items += page.items.length
      cursor = page.nextCursor
      if (cursor) {
        assert.ok(!cursors.has(cursor), 'Original history cursor did not advance')
        cursors.add(cursor)
      } else {
        assert.equal(seen.size, recordCount, 'Original history walk omitted a record')
        reader.completePasses++
        seen.clear()
        cursors.clear()
      }
    }
  }
  const readers = clients.map(client => {
    const reader = { requests: 0, items: 0, elapsedMs: 0, completePasses: 0 }
    observed.readers.push(reader)
    return readLoop(client, reader).catch(error => { reader.error = error.message })
  })
  try { await whileReading(observed) } finally { running = false; await Promise.all(readers) }
  for (const reader of observed.readers) {
    assert.equal(reader.error, undefined)
    assert.ok(reader.requests >= 2 && reader.items > 0, 'Background public reader made no paging progress')
  }
}
