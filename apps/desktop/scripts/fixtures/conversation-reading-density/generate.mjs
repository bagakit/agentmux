import assert from 'node:assert/strict'
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { candidateResolve } from '../../candidate-package-resolve.mjs'
import { fixtureEpoch } from '../../../../../test/fixture-values.mjs'
import { settledConversationOpening } from '../../../../../packages/core/test/helpers/settled-conversation-opening.ts'
import { sessionId, source, originalRows, appendedRow, snapshots, reply, draft } from './scene.mjs'

const root = resolve(import.meta.dirname, '../../../../..'), coreBuildInputs = {}
const observed = registerHooks({ resolve(specifier, context, next) {
  if (!specifier.startsWith('@agentmux/')) return next(specifier, context)
  const file = candidateResolve(root, specifier, { onManifest: (path, bytes) => {
    coreBuildInputs[relative(root, path)] = createHash('sha256').update(bytes).digest('hex')
  } })
  return { url: pathToFileURL(file).href, shortCircuit: true }
}, load(url, context, next) {
  const loaded = next(url, context)
  if (url.startsWith('file:')) {
    const file = fileURLToPath(url)
    if (file.startsWith(join(root, 'packages/')) && /\.[cm]?[jt]s$/u.test(file)) coreBuildInputs[relative(root, file)] = createHash('sha256').update(readFileSync(file)).digest('hex')
  }
  return loaded
} })
const { AgentMuxClient, AgentMuxFileAgentSessionStore } = await import(pathToFileURL(join(root, 'packages/core/dist/index.js')).href)
const { consumeConversationWindowPage, requestRelativeConversationView } = await import(pathToFileURL(join(root, 'packages/core/dist/conversation.js')).href)
assert.ok(coreBuildInputs['packages/core/dist/index.js'] && coreBuildInputs['packages/core/dist/conversation.js'], 'The exact candidate Core entry points were actually loaded')
assert.ok(process.argv[2], 'An explicitly owned private sample directory is required')
const roundtrip = process.argv.includes('--roundtrip')
const directory = resolve(process.argv[2]), nativePath = join(directory, 'native.jsonl')
await mkdir(directory, { recursive: true })
const jsonl = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n'
const historyFind = process.argv.includes('--history-find')
const rows = originalRows(directory, historyFind || roundtrip || process.argv.includes('--ruler-return'))
if (historyFind) for (const row of rows.filter(row => ['earlier-1', 'earlier-2'].includes(row.payload?.id))) {
  // A near match at the top should not steal the literal, whitespace-sensitive hit below the fold.
  row.payload.content[0].text = ['构建失败时先查版本和依赖。', ...Array.from({ length: 24 }, (_, i) =>
    `检查 ${i + 1} · 确认安装包版本、依赖清单和工作区路径与这次运行一致。`),
    '上一次 构建失败 的原因已经记录，可以回到这个版本逐项核对。', '下一步，核对变更后重新运行。'].join('\n\n')
}
if (historyFind) {
  const reply = rows.find(row => row.payload?.id === 'earlier-29')
  reply.payload = { id: 'original-answers', type: 'message', role: 'user', content: [{ type: 'input_text',
    text: '<send_user_message_question_reply>\n' + JSON.stringify([
      { questionItemId: 'branch', question: '要继续哪个分支？', answer: '继续当前分支' },
      { questionItemId: 'settings', question: '如何处理本地设置？', answer: '保留原配置' }
    ]) + '\n</send_user_message_question_reply>' }] }
}
await writeFile(nativePath, jsonl(rows))
const store = new AgentMuxFileAgentSessionStore(join(directory, 'sessions.sqlite'))
const session = { kind: 'agent', agentSessionId: sessionId, providerId: source.providerId, executorId: source.providerId, hostId: 'local', workspacePath: directory,
  run: { runId: 'private-unstarted-run' }, retiredRuns: [], hookBindingId: 'private-reading', hookToken: 'private-reading',
  createdAt: fixtureEpoch(1), updatedAt: fixtureEpoch(1),
  nativeHandle: { kind: 'provider', providerId: source.providerId, sessionId: source.nativeSessionId, transcriptPath: nativePath } }
await store.compareAndSwap(null, session)
for (const item of snapshots) await store.applyTimelineMutation({ type: 'append', agentSessionId: sessionId, item })
const client = new AgentMuxClient({ store })
try {
  const ref = { hostId: 'local', agentSessionId: sessionId, limit: roundtrip || historyFind ? 16 : 100, maxBytes: 4 * 1024 * 1024 }
  const before = await readFile(nativePath), frame = await settledConversationOpening(input => client.readAgentConversation(input), ref)
  const continuations = {}
  async function assemble(first, base, selection = {}) {
    let part = first, result = consumeConversationWindowPage(part, undefined, base)
    while (result.kind === 'pending') {
      const cursor = part.nextCursor
      assert.ok(cursor && !continuations[cursor], 'Original bounded page must advance its cursor')
      part = await client.readAgentConversation({ ...ref, ...selection, cursor, limit: 100 })
      continuations[cursor] = part
      result = consumeConversationWindowPage(part, result.pending, base)
    }
    return result
  }
  const assembled = await assemble(frame)
  assert.equal(assembled.kind, 'complete', 'One complete bounded public Core frame')
  assert.ok(assembled.snapshot.units.length > 0)
  const originals = assembled.snapshot.units.flatMap(unit => unit.records)
  const report = originals.find(record => record.original.item.id === 'collaboration-report')?.original.item
  assert.deepEqual(report?.collaboration, { kind: 'message', source, sender: '/root/reviewer', recipient: '/root' }, 'Built Core must contain the current native collaboration parser')
  assert.equal(report.turnId, 'original-review-turn')
  assert.ok(originals.some(record => record.original.item.id === 'reply-observation'))
  assert.deepEqual(await readFile(nativePath), before, 'Public reading preserves original bytes')
  if (historyFind) {
    const { historyFindSample } = await import('./history-find-sample.mjs')
    const extra = await historyFindSample({ root, directory, client, ref, source, opening: assembled.snapshot, assemble })
    await writeFile(join(directory, 'reading.json'), JSON.stringify({ frame, ...extra, continuations, coreBuildInputs, session, expected: { draft, sessionId } }))
  } else if (process.argv.includes('--steady')) {
    const changes = await client.readConversationChanges({ ...ref, checkpoint: frame.window.checkpoint, view: frame.window.view })
    const refreshed = await assemble(changes, assembled.snapshot)
    assert.equal(refreshed.kind, 'complete')
    assert.deepEqual(refreshed.snapshot.units, assembled.snapshot.units, 'The same original records remain readable')
    await writeFile(join(directory, 'reading.json'), JSON.stringify({ frame, changes, expected: { draft, sessionId } }))
  } else if (roundtrip) {
    const changesByView = {}
    async function recordChanges(snapshot) {
      const view = requestRelativeConversationView(snapshot.window.view)
      const result = await client.readConversationChanges({ ...ref, view, checkpoint: snapshot.window.checkpoint })
      changesByView[view] = result
      return (await assemble(result, snapshot)).snapshot
    }
    const current = await recordChanges(assembled.snapshot)
    const cursor = current.window.navigation.older
    assert.ok(cursor)
    const older = await client.readAgentConversation({ ...ref, cursor: requestRelativeConversationView(cursor), limit: 100 })
    const accepted = await assemble(older, current)
    assert.equal(accepted.kind, 'complete')
    assert.equal(older.window.id, frame.window.id)
    assert.equal(accepted.snapshot.window.navigation.newer, null)
    assert.ok(accepted.snapshot.units.flatMap(unit => unit.records).some(record => record.original.item.id === 'earlier-0'))
    assert.ok(!originals.some(record => record.original.item.id === 'earlier-0'))
    await recordChanges(accepted.snapshot)
    await writeFile(join(directory, 'reading.json'), JSON.stringify({ frame, older, continuations, changesByView, earlierCursor: requestRelativeConversationView(cursor), coreBuildInputs, session, expected: { reply, draft, sessionId } }))
  } else {
    await appendFile(nativePath, jsonl([appendedRow]))
    const changes = await client.readConversationChanges({ ...ref, checkpoint: frame.window.checkpoint, view: frame.window.view })
    const changed = consumeConversationWindowPage(changes)
    assert.equal(changed.kind, 'complete')
    assert.ok(changed.snapshot.units.some(unit => unit.records.some(record => record.original.item.id === 'later-progress')))
    assert.deepEqual(await store.readMetadata(sessionId), session, 'No Session or Run mutation during reads')
    await writeFile(join(directory, 'reading.json'), JSON.stringify({ frame, changes, coreBuildInputs, session, expected: { reply, draft, sessionId },
      boundary: 'Nonempty original Codex/FileStore/Core public reader frames and durable changes; saved private transcript and Hook observations only. No model, live Run, installed App, recovery or delivery claim.' }) + '\n')
  }
} finally { await client.dispose(); observed.deregister() }
