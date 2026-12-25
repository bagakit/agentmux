import { expect, it, vi, type TestContext } from 'vitest'
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { AgentMuxFileAgentSessionStore, agentSessionRetirementRevision } from '../src/agent-session-store.js'
import { capturedStorageRecords, capturedStorageSession, mixedToolOutput } from './helpers/captured-history-fixture.js'
import { createSessionArchive, readSessionArchive } from '../src/session-archive.js'
import { objectCliEnvironment } from './helpers/object-cli-rpc.js'
import { runSourceObjectCli } from './helpers/source-object-cli.js'
import { agentMuxCommandHelp } from '../src/agentmux-cli-help.js'
import { readCurrentSessionDatabase } from '../src/agent-session-database.js'
import * as atomic from '../src/cli-atomic-file.js'

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'amux-archive-')))
  t.onTestFinished(() => rm(root, { recursive: true, force: true }))
  const state = join(root, 'state'), output = join(root, 'history.amux'), file = join(state, 'agent-sessions.json')
  const native = join(root, 'native.jsonl')
  const store = new AgentMuxFileAgentSessionStore(file), session = capturedStorageSession(state)
  const id = session.agentSessionId
  session.nativeHandle = { kind: 'provider', providerId: session.providerId, sessionId: 'bound', transcriptPath: native }
  await store.compareAndSwap(null, session)
  const append = async (item: ReturnType<typeof capturedStorageRecords>[number]) =>
    store.applyTimelineMutation({ type: 'append', agentSessionId: item.agentSessionId, item })
  const create = () => createSessionArchive(state, id, output)
  const cli = (args: string[], env = {}) => runSourceObjectCli(['storage', 'session', 'archive', ...args],
    objectCliEnvironment(root, { HOME: root, ...env }), '', 30000)
  const args = ['create', '--state-directory', state, '--session', id, '--output', output]
  const retire = async () => {
    const stop = { kind: 'stop' as const, reservationId: 'closed', ownerId: 'archive-test', ownerPid: process.pid,
      agentSessionId: id, expectedRun: session.run, operationId: 'closed', expiresAt: Date.now() + 60000,
      stopOperation: { daemonInstance: 'archive-test', operationKey: 'no-runtime', runId: session.run.runId } }
    await store.reserveLifecycle(stop)
    return (await store.commitLifecycle(stop, null))!
  }
  return { root, state, file, output, native, store, session, id, create, append, retire, cli, args }
}

it('creates and independently pages the exact history through fresh source CLI processes', async t => {
  const f = await fixture(t), items = capturedStorageRecords(1)
  expect(agentMuxCommandHelp('storage.session.archive.create')).toContain('--output FILE')
  expect(agentMuxCommandHelp('storage.session.archive.read')).toContain('--after N')
  for (const item of items) await f.append(item.kind === 'tool_call' ? { ...item, content: 'private tool body' } : item)
  const answer = '  exact response 中🙂\n' + 'reply'.repeat(4000)
  await f.append({ id: 'answer', agentSessionId: f.id, kind: 'assistant_message', title: 'Reply',
    status: 'complete', source: 'native-hook', content: answer, createdAt: 101, updatedAt: 102 })
  const before = await readFile(f.file)
  const created = await f.cli(f.args)
  expect(created.code, created.stderr + created.stdout).toBe(0)
  const result = JSON.parse(created.stdout).result
  const bytes = await readFile(f.output)
  expect(result).toMatchObject({ records: 4, scope: 'history-only', bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    session: { agentSessionId: f.id, native: f.session.nativeHandle, originalSession: 'unchecked', captured: { throughSequence: 4 } } })
  expect((await stat(f.output)).mode & 0o777).toBe(0o600)
  expect(bytes.length).toBeLessThan(Buffer.byteLength(answer))
  expect((await readFile(f.file)).equals(before)).toBe(true)
  await rename(f.state, join(f.root, 'offline'))
  const read = await f.cli(['read', '--file', f.output, '--limit', '2'])
  expect(read.code, read.stderr + read.stdout).toBe(0)
  const page = JSON.parse(read.stdout).result
  expect(result.indexSha256).toMatch(/^[0-9a-f]{64}$/)
  expect(page.indexSha256).toBe(result.indexSha256)
  expect(page.nextAfter).toBe(2)
  expect(page.items).toMatchObject([{ sequence: 1, content: items[0]!.content }, { sequence: 2, type: 'tool_call', toolName: 'shell' }])
  expect(page.items[1]).not.toHaveProperty('content')
  expect(page.items[1]).not.toHaveProperty('toolInput')
  expect(page.items[1]).not.toHaveProperty('toolOutput')
  const next = ['read', '--file', f.output, '--after', String(page.nextAfter), '--index-sha256', result.indexSha256]
  const rest = await f.cli(next)
  expect(rest.code, rest.stderr + rest.stdout).toBe(0)
  expect(JSON.parse(rest.stdout).result).toMatchObject({ nextAfter: null, items: [
    { sequence: 3, activityState: items[2]!.activityState }, { sequence: 4, content: answer }] })
  expect(await readdir(f.root)).not.toContain('state')

  await rename(join(f.root, 'offline'), f.state)
  await f.append({ ...items[0]!, id: 'additional' })
  const replacement = join(f.root, 'replacement')
  await createSessionArchive(f.state, f.id, replacement)
  await rename(replacement, f.output)
  const stale = await f.cli(next)
  expect(stale.code).not.toBe(0)
  expect(stale.stderr + stale.stdout).toContain('AGENT_SESSION_HISTORY_SOURCE_CHANGED')
}, 100000)

it('retains original prompt bytes, separate ACK facts and no private launch material', async t => {
  const f = await fixture(t), prompt = ' exact claim\n with spaces  '
  const plan = { kind: 'native-rpc' as const, operation: 'start-or-steer' as const, protocolId: 'original-protocol',
    sourceId: 'original-source', actorId: 'private-actor', threadId: 'bound' }
  const submit = (submissionId: string, at: number): typeof f.session => ({ ...f.session, updatedAt: f.session.updatedAt + at,
    promptCompletionAdmission: { transport: 'native', submissionId, operationId: submissionId, nativeTurnCut: { claimedAt: at },
      acknowledged: false, notApplied: false, native: { plan, outcome: 'claimed' },
      intent: { run: f.session.run, ownerInstanceId: 'private-owner', prompt, plan, execution: 'immediate',
        message: { userContent: prompt, authorHuman: true } } } })
  const first = submit('z-first', 100)
  await f.store.compareAndSwap(f.session, first)
  await f.store.compareAndSwap(first, submit('a-second', 200))
  await f.create()
  const read = await readSessionArchive(f.output)
  expect(read.items).toMatchObject([
    { kind: 'input', runId: f.session.run.runId, submissionId: 'a-second', claimedAt: 200, prompt, userContent: prompt,
      acknowledged: false, nativeAdmission: 'claimed' },
    { submissionId: 'z-first', claimedAt: 100, prompt, userContent: prompt }])
  expect(JSON.stringify(read)).not.toMatch(/private-actor|private-owner|hookToken|launchPlan/)
  expect(read.session.gaps).toContainEqual({ code: 'CAPTURED_STREAM_UNCONFIRMED' })
})

it('keeps final assistant content once while preserving old progress positions and body retirement', async t => {
  const f = await fixture(t)
  const first = { id: 'progress', agentSessionId: f.id, kind: 'assistant_message' as const, title: 'Reply',
    status: 'streaming' as const, source: 'native-hook' as const, createdAt: 10, updatedAt: 11, content: mixedToolOutput('progress', 140) }
  await f.append(first)
  // Simulate a pre-retirement head retained across an upgrade.
  const db = (await readCurrentSessionDatabase(f.file))!
  try { db.prepare('DELETE FROM captured_retirement_cuts WHERE session_id=?').run(f.id) }
  finally { db.close() }
  await f.store.applyTimelineMutation({ type: 'upsert', agentSessionId: f.id, item: { ...first, updatedAt: 12, content: 'more' } })
  await f.store.applyTimelineMutation({ type: 'upsert', agentSessionId: f.id, item: { ...first, updatedAt: 13, status: 'complete', content: 'final' } })
  await f.create()
  const read = await readSessionArchive(f.output)
  expect(read.items).toMatchObject([
    { kind: 'event', sequence: 1, status: 'streaming' },
    { kind: 'gap', sequence: 2, code: 'CAPTURED_VERSION_RETIRED', recordId: 'progress' },
    { kind: 'event', sequence: 3, firstSequence: 1, recordId: 'progress', status: 'complete', content: 'final' }
  ])
  expect(read.items.filter(item => item.content !== undefined)).toHaveLength(1)
})

it('keeps only ordered event facts with unrelated records, missing originals and detached cold details', async t => {
  const f = await fixture(t)
  const detail = mixedToolOutput('stable', 240)
  const items = capturedStorageRecords(24)
  for (const item of items) {
    if (item.kind === 'tool_call') { item.status = 'complete'; item.toolOutput = detail }
    await f.append(item)
  }
  const retired = await f.retire()
  const request = { hostId: 'local', agentSessionId: f.id, expectedRetiredAt: retired.observedAt,
    expectedRetirementRevision: agentSessionRetirementRevision(retired), tier: 'cold' as const }
  expect((await f.store.tierRecord(request)).frames).toBeGreaterThan(0)
  await rename(join(f.state, 'agent-sessions.sqlite.cold'), join(f.root, 'detached'))
  const oldPoint = join(f.state, 'recovery', 'generations')
  await mkdir(oldPoint, { recursive: true })
  await writeFile(join(oldPoint, 'original.json'), 'pinned original')
  const started = performance.now()
  const original = await f.create()
  const elapsedMs = performance.now() - started
  const second = join(f.root, 'next.amux')
  const other = capturedStorageSession(f.root, 'other')
  await f.store.compareAndSwap(null, other)
  for (const item of capturedStorageRecords(10, 8192, 'other')) await f.append(item)
  await writeFile(f.native, 'native-only'.repeat(50000))
  const changed = await createSessionArchive(f.state, f.id, second)
  expect(changed.sha256).toBe(original.sha256)
  expect(changed.bytes).toBeLessThan(Buffer.byteLength(detail))
  expect(await readFile(join(oldPoint, 'original.json'), 'utf8')).toBe('pinned original')
  expect(await readdir(oldPoint)).toEqual(['original.json'])
  const page = await readSessionArchive(second, 0, 200)
  expect(page.session.state).toBe('retired')
  expect(page.items.map(row => row.sequence)).toEqual(items.map((_, index) => index + 1))
  expect(page.items.filter(row => row.type === 'tool_call')).toHaveLength(24)
  expect(JSON.stringify(page)).not.toContain('toolOutput')
  expect((await readSessionArchive(second, 62, 3)).items.map(row => row.ordinal)).toEqual([63, 64, 65])
  const publish = vi.spyOn(atomic, 'writeNewCliFile')
  let replayWrites: number
  try {
    await expect(f.create()).rejects.toMatchObject({ code: 'EEXIST' })
    replayWrites = publish.mock.calls.length
    expect(replayWrites).toBe(0)
  } finally { publish.mockRestore() }
  expect((await readFile(second)).equals(await readFile(f.output))).toBe(true)
  const cost = { writeBytes: original.bytes, replayWrites, retainedBytes: (await stat(f.output)).size, elapsedMs,
    unrelatedBytes: (await stat(f.native)).size, rawToolBytes: Buffer.byteLength(detail) * 24 }
  expect(cost.writeBytes).toBe(cost.retainedBytes)
  console.log('archive cost', JSON.stringify(cost))

  const db = (await readCurrentSessionDatabase(f.file))!
  try {
    expect(db.prepare('DELETE FROM captured_process_headers WHERE session_id=? AND sequence=2').run(f.id).changes).toBe(1)
  } finally { db.close() }
  const damaged = join(f.root, 'missing-header')
  await createSessionArchive(f.state, f.id, damaged)
  const incomplete = await readSessionArchive(damaged)
  expect(incomplete.items[1]).toMatchObject({ kind: 'gap', code: 'COLD_EVENT_HEADER_UNAVAILABLE', recordId: items[1]!.id, sequence: 2 })
  expect(incomplete.items[2]).toMatchObject({ sequence: 3, activityState: items[2]!.activityState })
  expect(incomplete.gaps).toBe(1)
  await f.store.deleteRecord(retired, 'archive-delete')
  await expect(createSessionArchive(f.state, f.id, join(f.root, 'deleted'))).rejects.toThrow()
})

for (const which of ['selected', 'unrelated']) it('rejects an interleaved committed edit of the ' + which + ' Session', async t => {
  const f = await fixture(t)
  const write = atomic.writeNewCliFile
  const race = vi.spyOn(atomic, 'writeNewCliFile').mockImplementationOnce(async (path, data) => {
    if (which === 'selected') await f.append(capturedStorageRecords(1)[0]!)
    else await f.store.compareAndSwap(null, capturedStorageSession(f.root, 'other'))
    return await write(path, data)
  })
  try { await expect(f.create()).rejects.toMatchObject({ code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' }) }
  finally { race.mockRestore() }
  if (which === 'selected') expect((await f.store.readCapturedHistory(f.id)).records.length).toBe(1)
  else expect((await f.store.loadMetadata()).map(row => row.agentSessionId)).toContain('other')
  expect(await readdir(f.root)).toEqual(['state'])
})

it('rejects existing, indirect, corrupt and wrong targets without creating another catalog', async t => {
  const f = await fixture(t)
  await f.append(capturedStorageRecords(1)[0]!)
  await expect(createSessionArchive(f.state, 'not-here', f.output)).rejects.toMatchObject({ code: 'UNKNOWN_AGENT_SESSION' })
  await expect(createSessionArchive(f.state, f.id, join(f.state, 'private'))).rejects.toMatchObject({ code: 'INVALID_CLI_ARGUMENT' })
  await f.create()
  const bytes = await readFile(f.output)
  const alias = join(f.root, 'alias')
  await symlink(f.output, alias)
  await expect(readSessionArchive(alias)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  await expect(readSessionArchive(f.output, 2)).rejects.toThrow()
  const start = bytes.length - 40 - Number(bytes.readBigUInt64LE(bytes.length - 8))
  const index = JSON.parse(bytes.subarray(start, -40).toString('utf8'))
  for (const rawBytes of [undefined, -1, 0, 1.5, Number.MAX_SAFE_INTEGER]) {
    index.blocks[0].rawBytes = rawBytes
    const body = Buffer.from(JSON.stringify(index))
    const footer = Buffer.alloc(40)
    createHash('sha256').update(body).digest().copy(footer)
    footer.writeBigUInt64LE(BigInt(body.length), 32)
    await writeFile(f.output, Buffer.concat([bytes.subarray(0, start), body, footer]))
    await expect(readSessionArchive(f.output)).rejects.toMatchObject({ code: 'STORAGE_RECOVERY_INVALID' })
  }
  for (const position of [0, bytes.indexOf('history-only'), bytes.length - 1]) {
    const broken = Buffer.from(bytes)
    broken[position] = broken[position]! ^ 1
    await writeFile(f.output, broken)
    await expect(readSessionArchive(f.output)).rejects.toThrow()
  }
})

it('refuses an indirect identity and a WAL database before SQLite can create sidecars', async t => {
  const f = await fixture(t)
  const marker = f.file + '.sqlite-identity'
  await rename(marker, marker + '.saved')
  await symlink(marker + '.saved', marker)
  await expect(f.create()).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  await unlink(marker)
  await rename(marker + '.saved', marker)
  const db = (await readCurrentSessionDatabase(f.file))!
  try { db.exec('PRAGMA journal_mode=WAL') } finally { db.close() }
  const names = await readdir(f.state)
  await expect(f.create()).rejects.toMatchObject({ code: 'AGENT_SESSION_STORE_UNAVAILABLE' })
  expect((await readdir(f.state)).sort()).toEqual(names.sort())
  expect(await readdir(f.root)).toEqual(['state'])
})

it('refuses managed callers and selected endpoints before local history operations', async t => {
  const f = await fixture(t)
  for (const [args, env] of [[f.args, { AGENTMUX_AGENT_SESSION_ID: 'agent', AGENTMUX_AGENT_CAPABILITY: 'untrusted' }],
      [['read', '--file', f.output], { AGENTMUX_RPC_ENDPOINT: 'unix:' + join(f.root, 'inherited.sock') }]] as const) {
    const result = await f.cli([...args], env)
    expect(result.code).not.toBe(0)
    expect(result.stderr + result.stdout).toContain('CONTROL_PERMISSION_DENIED')
  }
  expect(await readdir(f.root)).toEqual(['state'])
}, 70000)
