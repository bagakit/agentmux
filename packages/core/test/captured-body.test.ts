import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { AgentMuxFileAgentSessionStore } from '../src/agent-session-store.js'
import { readCapturedProcessHistory } from '../src/captured-history.js'
import { rebuildCapturedOrder } from '../src/captured-history-order.js'
import { capturedStorageRecords, capturedStorageSession, mixedToolOutput } from './helpers/captured-history-fixture.js'

async function fixture(cleanup: (dispose: () => Promise<void>) => void) {
  const root = await mkdtemp(join(tmpdir(), 'amux-frame-'))
  const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.sqlite'))
  const session = capturedStorageSession(root), id = session.agentSessionId
  await store.compareAndSwap(null, session)
  const db = new DatabaseSync(store.path)
  cleanup(async () => { db.close(); await rm(root, { recursive: true, force: true }) })
  const item = { ...capturedStorageRecords(1)[1]!, toolOutput: mixedToolOutput('tool') }
  const submit = (toolOutput: string, key = item.id) => store.applyTimelineMutation({
    type: 'upsert', agentSessionId: id, item: { ...item, id: key, toolOutput }
  })
  const first = await submit(item.toolOutput)
  const ref = { epoch: first.stream.epoch, recordId: item.id, recordRevision: first.position.revision }
  return { store, id, item, db, submit, ref, first }
}

it('charges missing summaries to the original bytes and keeps ordering and usage readable without unpacking the frame', async ({ onTestFinished }) => {
  const { store, id, item, db, ref, first } = await fixture(onTestFinished)
  const logicalBytes = Buffer.byteLength(JSON.stringify(item))
  const frame = db.prepare('SELECT item_json FROM captured_record_versions').get()!.item_json as Uint8Array
  expect(frame.byteLength).toBeLessThan(logicalBytes - 1)
  db.exec('DELETE FROM captured_process_headers')
  const replace = db.prepare('UPDATE captured_record_versions SET item_json=? WHERE sequence=1')
  replace.run(frame.subarray(0, frame.length - 1))
  await expect(store.readCapturedHistory(id, ref)).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE' })
  rebuildCapturedOrder(db, id)
  expect(await store.readCapturedUsage(id, {})).toMatchObject({ logicalBytes, records: 1 })
  const preview = (bytes: number) => store[readCapturedProcessHistory](id, ref, bytes)
  expect((await preview(logicalBytes - 1)).records).toMatchObject([{ bodyBytes: logicalBytes, revision: first.position.revision }])
  replace.run(frame)
  expect((await preview(logicalBytes)).records).toMatchObject([{ processHeader: { item: { id: item.id } } }])
  expect((await store.readCapturedHistory(id, ref)).records[0]!.item).toEqual(item)
})

it('replaces a readable version when its size index is missing without changing the stream identity', async ({ onTestFinished }) => {
  const { db, item, id, store, first, submit } = await fixture(onTestFinished)
  db.exec('DROP TABLE captured_tool_frames')
  const toolOutput = item.toolOutput + 'tail'
  const next = await submit(toolOutput)
  expect(next.stream).toMatchObject({ epoch: first.stream.epoch, sequence: first.stream.sequence + 1 })
  expect((await store.readCapturedHistory(id, { recordId: item.id })).records[0]!.item).toEqual({ ...item, toolOutput })
  expect(db.prepare('SELECT sequence FROM captured_tool_frames').all()).toEqual([{ sequence: next.position.sequence }])
})

it('rolls back retirement together with a failed frame index and rejects a valid frame from a different revision', async ({ onTestFinished }) => {
  const { store, id, item, db, submit, first, ref } = await fixture(onTestFinished)
  const frame = db.prepare('SELECT item_json FROM captured_record_versions').get()!.item_json!
  db.exec("CREATE TRIGGER fail_index BEFORE INSERT ON captured_tool_frames BEGIN SELECT RAISE(ABORT,'index failed'); END")
  const changed = item.toolOutput + 'tail'
  await expect(submit(changed)).rejects.toThrow()
  expect((await store.readCapturedHistory(id, ref)).records[0]!.item).toEqual(item)
  expect(await store.readCapturedUsage(id, {})).toMatchObject({ records: 1, logicalBytes: Buffer.byteLength(JSON.stringify(item)) })
  db.exec('DROP TRIGGER fail_index')
  const next = await submit(changed)
  expect(next.position.sequence).toBe(first.position.sequence + 1)
  expect(db.prepare('SELECT sequence FROM captured_tool_frames').all()).toEqual([{ sequence: next.position.sequence }])
  expect((await store.readCapturedHistory(id, ref)).records[0]!.item).toBeNull()
  await submit('unrelated', 'other')
  db.prepare('UPDATE captured_record_versions SET item_json=? WHERE sequence=?').run(frame, next.position.sequence)
  await expect(store.readCapturedHistory(id, { recordId: item.id })).rejects.toMatchObject({ code: 'AGENT_CONVERSATION_VERSION_UNAVAILABLE' })
  expect((await store.readCapturedHistory(id, { recordId: 'other' })).records[0]!.item?.toolOutput).toBe('unrelated')
})
