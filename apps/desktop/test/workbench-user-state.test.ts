import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync, spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { profilePairedRoutes } from '@agentmux/host/native-paired-routes'
import { connectionOfferUrl } from '@agentmux/relay/offer'
import { meshDeviceMapId } from '../src/shared/mesh-device-link'
import { durableWriteFile } from '@agentmux/core/durable-write'
import { recoveryDigest } from '@agentmux/core/storage-recovery'
import { DatabaseSync, StatementSync } from 'node:sqlite'
import { WorkbenchUserStateStore } from '../src/main/workbench-user-state'
import { WorkbenchUserDatabase } from '../src/main/workbench-user-database'
import { terminalRegionReadingRecord, type WorkbenchInputQueueChange } from '../src/shared/workbench-user-state'
import { knowledgeDraftKey, type SavedKnowledgeDraft } from '../src/shared/topic-knowledge-draft'
import { sourceSetupDraftSession } from '../src/renderer/src/lib/source-setup-draft'
import type { SavedSourceSetupDraft } from '../src/shared/source-setup-draft'
import { sideQuestionDraftKey, type SavedSideQuestionDraft, type SideQuestionDraftOwner } from '../src/shared/side-question-draft'
import { attentionQuestionDraftAddress, type AttentionQuestionDraftOwner } from '../src/shared/attention-question-draft'
import { createHash } from 'node:crypto'

const roots: string[] = []
const value = (text: string) => JSON.stringify({ version: 1, state: {
  agentComposerDrafts: { 'original-region': text },
  agentSteerQueues: { 'original-session': [{ operationId: 'original-input', text, expectedRunId: 'original-run' }] },
  documents: { 'original-workspace\0notes.md': { text, baseRevision: 'original-file-revision' } },
  arbitraryRetainedField: { original: true }
} })
const decoded = (raw: string | null) => JSON.parse(raw!)
const readDocument = async (owner: WorkbenchUserStateStore) => decoded(await owner.read())
const archived = (operationId: string, enqueuedAt: number, text = operationId) => {
  const run = { runId: 'original-run' }, key = { kind: 'prompt', agentSessionId: 'original-session', submissionId: operationId, expectedRun: run }
  const ref = { key, waitGeneration: 1 }
  return { operationId, enqueuedAt, text, archived: true,
    directInputControl: { kind: 'agent', hostId: 'local', agentSessionId: 'original-session', run },
    directInputBinding: { expectedRun: run },
    inputReceipt: { status: 'terminal-confirmed', persistence: 'confirmed', observation: 'closed', key, ref,
      control: { ref, state: 'dispatch-authorized', at: enqueuedAt, gateId: 'original-gate' } } }
}
const save = (draft: string, changes: WorkbenchInputQueueChange[] = []) =>
  JSON.stringify({ version: 1, state: { agentComposerDrafts: { 'original-region': draft } }, inputQueueDelta: { changes } })

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'agentmux-user-state-')); roots.push(root)
  return { root, path: join(root, 'workbench-user-state.json') }
}

afterEach(async () => { vi.restoreAllMocks(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 10 }))) })

it('uses only the original saved binding in both processes without loading drafts or creating a profile', async () => {
  const { root, path } = await fixture()
  const routes = profilePairedRoutes(join(root, 'agentmux.config.json'))!
  expect(profilePairedRoutes(join(root, 'other.json'))).toBeUndefined()
  expect(await routes('first')).toEqual([])
  const owner = new WorkbenchUserStateStore(path)
  await expect(stat(owner.databasePath)).rejects.toMatchObject({ code: 'ENOENT' })
  const offer = { v: 2 as const, serverId: 'original-device', daemonPublicKeyB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    relay: { endpoint: 'gateway.invalid', useTls: true } }
  const link = connectionOfferUrl('https://gateway.invalid/', offer)
  const document = JSON.parse(value('private draft'))
  document.state.meshDeviceLinks = { saved: ['invalid', link, link], bindings: { [meshDeviceMapId(offer)]: { runtimeId: 'first' } } }
  await owner.write(JSON.stringify(document))
  expect(await owner.savedDeviceRoutes('first')).toHaveLength(1)
  expect(await routes('first')).toHaveLength(1)
  expect(await routes('other')).toEqual([])
  document.state.meshDeviceLinks.bindings = {}
  await owner.write(JSON.stringify(document))
  expect(await routes('first')).toEqual([])
  expect(await owner.savedDeviceRoutes('first')).toEqual([])
  document.state.meshDeviceLinks.bindings = { [meshDeviceMapId(offer)]: { runtimeId: 'second' } }
  await owner.write(JSON.stringify(document))
  const db = new DatabaseSync(owner.databasePath)
  try {
    const result = db.prepare("UPDATE document_rows SET body = ? WHERE scope = 'agentComposerDrafts' AND name = 'original-region'").run('unreadable')
    expect(result.changes).toBe(1)
  } finally { db.close() }
  expect(await routes('second')).toHaveLength(1)
  expect(await routes('first')).toEqual([])
  await writeFile(owner.databasePath + '.identity', '00000000-0000-0000-0000-000000000000')
  await expect(routes('first')).rejects.toMatchObject({ code: 'WORKBENCH_USER_DATABASE_UNAVAILABLE' })
})

// SQLite's in-process connection bookkeeping can mask a lost OS lock.
function competingDraft(path: string) {
  return execFileSync(process.execPath, ['--no-warnings', '-e', `
    const db = new (require('node:sqlite').DatabaseSync)(process.argv[1])
    try {
      db.exec('PRAGMA busy_timeout = 0; BEGIN IMMEDIATE')
      const result = db.prepare("UPDATE document_rows SET body = ? WHERE scope = 'agentComposerDrafts' AND name = 'original-region'")
        .run(JSON.stringify('Competing draft'))
      if (result.changes !== 1) throw Error('No original draft')
      db.exec('COMMIT')
      process.stdout.write('committed')
    } catch (error) {
      if (error.errcode !== 5) throw error
      process.stdout.write('busy')
    } finally { db.close() }
  `, path], { encoding: 'utf8' })
}

describe('SQLite checkpoint ownership', () => {
  it('pairs the initial projection with its own revision when a process commits before the read reply', async () => {
    const { path } = await fixture()
    await new WorkbenchUserStateStore(path).write(value('Original'))
    const owner = new WorkbenchUserStateStore(path)
    const read = WorkbenchUserDatabase.prototype.read
    vi.spyOn(WorkbenchUserDatabase.prototype, 'read').mockImplementationOnce(async function (this: WorkbenchUserDatabase) {
      const snapshot = await read.call(this)
      expect(competingDraft(this.path)).toBe('committed')
      return snapshot
    })
    expect(await readDocument(owner)).toEqual(decoded(value('Original')))
    expect(owner.observe().availability).toBe('unconfirmed')
    await expect(owner.write(save('Stale'))).rejects.toMatchObject({ code: 'WORKBENCH_USER_DATABASE_CHANGED' })
    expect((await readDocument(new WorkbenchUserStateStore(path))).state.agentComposerDrafts['original-region']).toBe('Competing draft')
  })

  it('pins the first read across restart, a competing process and a later diagnostic read', async () => {
    const { path } = await fixture()
    await new WorkbenchUserStateStore(path).write(value('Original'))
    const owner = new WorkbenchUserStateStore(path)
    expect(await readDocument(owner)).toEqual(decoded(value('Original')))
    expect(competingDraft(owner.databasePath)).toBe('committed')
    expect((await readDocument(owner)).state.agentComposerDrafts['original-region']).toBe('Competing draft')
    await expect(owner.writeFromRenderer({}, { value: save('Stale'), writeRevision: 1 }, () => true))
      .rejects.toMatchObject({ code: 'WORKBENCH_USER_DATABASE_CHANGED' })
    expect((await readDocument(new WorkbenchUserStateStore(path))).state.agentComposerDrafts['original-region']).toBe('Competing draft')
  })

  it('cannot turn an observed absence into permission to replace a concurrent first save', async () => {
    const { path } = await fixture(), owner = new WorkbenchUserStateStore(path)
    expect(await owner.read()).toBeNull()
    await new WorkbenchUserStateStore(path).write(value('First native save'))
    await expect(owner.writeFromRenderer({}, { value: save('Stale empty projection'), writeRevision: 1 }, () => true))
      .rejects.toMatchObject({ code: 'WORKBENCH_USER_DATABASE_CHANGED' })
    expect(await readDocument(new WorkbenchUserStateStore(path))).toEqual(decoded(value('First native save')))
  })

  it('adopts a confirmed native import winner and permits subsequent edits', async () => {
    const { path } = await fixture(), owner = new WorkbenchUserStateStore(path)
    expect(await owner.read()).toBeNull()
    await new WorkbenchUserStateStore(path).write(value('First native save'))
    expect(decoded(await owner.importIfAbsent(value('Earlier browser draft')))).toEqual(decoded(value('First native save')))
    await owner.write(save('Next edit'))
    expect((await readDocument(new WorkbenchUserStateStore(path))).state.agentComposerDrafts['original-region']).toBe('Next edit')
  })

  it('preserves a competing draft after initial publication with an unconfirmed directory sync', async () => {
    const { path } = await fixture()
    let calls = 0
    const owner = new WorkbenchUserStateStore(path, { syncDirectory: async () => {
      if (++calls === 1) throw Error('Directory sync unconfirmed')
    } })
    expect(await owner.read()).toBeNull()
    await expect(owner.write(save('First edit'))).rejects.toMatchObject({ phase: 'after-replace' })
    expect(competingDraft(owner.databasePath)).toBe('committed')
    await expect(owner.write(save('Retry'))).rejects.toMatchObject({ code: 'WORKBENCH_USER_DATABASE_CHANGED' })
    expect((await readDocument(new WorkbenchUserStateStore(path))).state.agentComposerDrafts['original-region']).toBe('Competing draft')
  })

  it('keeps the original baseline after a rejected delta and protects the other process on full retry', async () => {
    const { path } = await fixture(), owner = new WorkbenchUserStateStore(path), frame = {}
    await owner.write(value('Original'))
    const stale = JSON.stringify({ version: 1, state: {}, inputQueueDelta: { changes: [], agentFocusBase: 'another-save' } })
    await expect(owner.writeFromRenderer(frame, { value: stale, writeRevision: 1 }, () => true))
      .rejects.toMatchObject({ code: 'WORKBENCH_USER_STATE_INVALID' })
    expect(competingDraft(owner.databasePath)).toBe('committed')
    await expect(owner.writeFromRenderer(frame, { value: save('Full retry'), writeRevision: 2 }, () => true))
      .rejects.toMatchObject({ code: 'WORKBENCH_USER_DATABASE_CHANGED' })
    expect((await readDocument(new WorkbenchUserStateStore(path))).state.agentComposerDrafts['original-region']).toBe('Competing draft')
  })

  it.each(['before', 'after'])('keeps a second process out %s COMMIT until the saved revision is known', async phase => {
    const { path } = await fixture(), owner = new WorkbenchUserStateStore(path)
    await owner.write(value('Original'))
    const exec = DatabaseSync.prototype.exec
    let peer: string | undefined
    vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (this: DatabaseSync, sql) {
      if (sql === 'COMMIT' && phase === 'before') peer = competingDraft(owner.databasePath)
      exec.call(this, sql)
      if (sql === 'COMMIT' && phase === 'after') peer = competingDraft(owner.databasePath)
    })
    await owner.write(save('Updated'))
    vi.restoreAllMocks()
    expect(peer).toBe('busy')
    expect((await readDocument(new WorkbenchUserStateStore(path))).state.agentComposerDrafts['original-region']).toBe('Updated')
    expect(competingDraft(owner.databasePath)).toBe('committed')
  })

  it('does not acknowledge an intervening commit or adopt its revision for the next save', async () => {
    const { path } = await fixture(), owner = new WorkbenchUserStateStore(path), frame = {}
    const original = await owner.write(value('Original'))
    const write = WorkbenchUserDatabase.prototype.write
    let peer: string | undefined
    vi.spyOn(WorkbenchUserDatabase.prototype, 'write').mockImplementationOnce(async function (this: WorkbenchUserDatabase, ...args) {
      const receipt = await write.apply(this, args)
      peer = competingDraft(this.path)
      return receipt
    })
    await expect(owner.writeFromRenderer(frame, { value: save('Updated'), writeRevision: 1 }, () => true))
      .rejects.toMatchObject({ code: 'WORKBENCH_USER_DATABASE_CHANGED' })
    expect(peer).toBe('committed')
    expect(owner.observe()).toMatchObject({ diskDurability: 'unconfirmed', lastConfirmedWrite: original })
    await expect(owner.writeFromRenderer(frame, { value: save('Full retry'), writeRevision: 2 }, () => true))
      .rejects.toMatchObject({ code: 'WORKBENCH_USER_DATABASE_CHANGED' })
    expect((await readDocument(new WorkbenchUserStateStore(path))).state.agentComposerDrafts['original-region']).toBe('Competing draft')
  })
})

it('confirms the original document without rebuilding rows while a SQLite reader blocks commit', async () => {
  const { path } = await fixture()
  const owner = new WorkbenchUserStateStore(path)
  await owner.write(value('Original draft'))
  const reader = new DatabaseSync(owner.databasePath, { readOnly: true })
  reader.exec('BEGIN')
  reader.prepare('SELECT body FROM document_rows').get()
  const exec = DatabaseSync.prototype.exec
  let blockedCommits = 0
  vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (this: DatabaseSync, sql) {
    if (sql === 'COMMIT' && this !== reader && reader.isOpen) blockedCommits++
    return exec.call(this, sql)
  })
  const release = setTimeout(() => { reader.exec('COMMIT'); reader.close() }, 800)
  try {
    await expect(owner.write(value('Updated draft'))).resolves.toMatchObject({ diskDurability: 'confirmed' })
    expect(blockedCommits).toBe(1)
    expect(await readDocument(owner)).toEqual(decoded(value('Updated draft')))
  } finally {
    clearTimeout(release)
    if (reader.isOpen) reader.close()
  }
})

it('preserves the original revision across a busy timeout and a competing SQLite commit', async () => {
  const { path } = await fixture()
  const owner = new WorkbenchUserStateStore(path)
  await owner.write(value('Original draft'))
  const writer = new DatabaseSync(owner.databasePath)
  try {
    writer.exec('BEGIN IMMEDIATE')
    await expect(owner.write(value('Pending draft'))).rejects.toMatchObject({ code: 'WORKBENCH_USER_DATABASE_BUSY' })
    expect(await readDocument(owner)).toEqual(decoded(value('Original draft')))
    const change = writer.prepare("UPDATE document_rows SET body = ? WHERE scope = 'agentComposerDrafts' AND name = 'original-region'")
    expect(change.run(JSON.stringify('Competing draft')).changes).toBe(1)
    writer.exec('COMMIT')
    await expect(owner.write(value('Pending draft'))).rejects.toMatchObject({ code: 'WORKBENCH_USER_DATABASE_CHANGED' })
    expect((await readDocument(new WorkbenchUserStateStore(path))).state.agentComposerDrafts['original-region']).toBe('Competing draft')
  } finally { writer.close() }
})

function child(args: string[], loadLog?: string): Promise<any> {
  const source = pathToFileURL(resolve('apps/desktop/src/main/workbench-user-state.ts')).href
  const worker = `
    import { WorkbenchUserStateStore } from ${JSON.stringify(source)};
    const [path, operation, value] = process.argv.slice(1);
    const owner = new WorkbenchUserStateStore(path);
    const result = operation === 'write' ? await owner.write(value) : await owner.read();
    await owner.flushDiagnostics();
    process.stdout.write(JSON.stringify({ result, observation: owner.observe() }));`
  const loader = resolve('packages/core/scripts/helpers/core-source-loader.mjs')
  return new Promise((yes, no) => {
    const process = spawn(globalThis.process.execPath, ['--import', loader, '--input-type=module', '--eval', worker, '--', ...args],
      { stdio: ['ignore', 'pipe', 'pipe'], env: loadLog ? { ...globalThis.process.env, AGENTMUX_SOURCE_LOAD_LOG: loadLog } : undefined })
    let output = '', errors = ''
    process.stdout.on('data', data => { output += data }); process.stderr.on('data', data => { errors += data })
    process.on('error', no); process.on('close', code => {
      if (code !== 0) no(new Error('User-state process failed: ' + errors))
      else { try { yes(JSON.parse(output)) } catch (error) { no(error) } }
    })
  })
}

const sideOwner: SideQuestionDraftOwner = { hostId: 'original-host', agentSessionId: 'original-session', workspaceId: 'original-space',
  tabGroupId: 'original-group', tabId: 'original-tab', regionId: 'original-region' }
const sideRecord: SavedSideQuestionDraft = { revision: 'draft-first', draft: { operationId: 'original-fork', source: {
  agentSessionId: sideOwner.agentSessionId, expectedRun: { runId: 'original-run' },
  expectedNativeHandle: { kind: 'provider', providerId: 'codex', sessionId: 'native-session', transcriptPath: join(tmpdir(), 'amux-private-side.jsonl') }
}, messageId: 'original-message', quote: 'Original quotation\nSecond line', question: '  Keep my actual question.  ', started: false } }

const setupRecord: SavedSourceSetupDraft = { revision: 'first', draft: {
  adding: { adapterId: 'slack', accountId: 'TTEST:UTEST', fromFile: true,
    chats: [{ channelId: 'C1', name: 'One' }, { channelId: 'C2', name: 'One' }], manual: ' D3 ',
    policy: { enabled: true, continuous: true, retention: 'metadata', initialHistory: 'all' } },
  selected: [{ source: { adapterId: 'feishu', accountId: 'ou_one', channelId: 'oc_four' }, retention: 'full' }]
} }

function draftProcess(path: string, input: unknown, record: unknown) {
  const source = pathToFileURL(resolve('apps/desktop/src/main/workbench-user-state.ts')).href
  const loader = resolve('packages/core/scripts/helpers/core-source-loader.mjs')
  async function run(code: string, abrupt = false): Promise<string> {
    const script = `import { WorkbenchUserStateStore } from ${JSON.stringify(source)};
      const [path, owner, record, parent] = process.argv.slice(1);
      const store = new WorkbenchUserStateStore(path);
      const target = JSON.parse(owner), draft = JSON.parse(record);
      ${code}`
    const worker = spawn(process.execPath, ['--import', loader, '--input-type=module', '--eval', script, '--',
      path, JSON.stringify(input), JSON.stringify(record), value('Original parent reply draft')], { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = '', stderr = ''
    worker.stdout.on('data', chunk => { stdout += chunk }); worker.stderr.on('data', chunk => { stderr += chunk })
    const timeout = setTimeout(() => worker.kill('SIGKILL'), 12_000)
    try {
      return await new Promise<string>((done, fail) => {
        worker.on('error', fail)
        worker.on('close', (code, signal) => {
          if (abrupt ? signal === 'SIGKILL' && stdout === 'committed' : code === 0) done(stdout)
          else fail(new Error(`Private workbench draft process: ${code}/${signal}: ${stderr}`))
        })
      })
    } finally { clearTimeout(timeout) }
  }
  return run
}

function knowledgeRecord(root: string): SavedKnowledgeDraft {
  const target = { topicId: 'original', expectedResource: { workspaceId: 'work', hostId: 'local', workspacePath: root,
    zoneId: 'original-zone', zonePath: join(root, 'original') } }
  const fields = { title: 'Actual title', scope: 'Original scope', content: 'Newer edit', form: 'derived', certainty: 'proposal' } as const
  return { revision: 'first', draft: { entryId: 'draft-id', target, fields, submission: {
    topicId: target.topicId, expectedResource: target.expectedResource, entryId: 'draft-id', ...fields,
    content: 'Frozen submission', sources: [], expectedRevision: null } } }
}

it.each([false, true])('protects a delayed source setup while a fresh editor opens, changed=%s', async changed => {
  const { path } = await fixture()
  const store = new WorkbenchUserStateStore(path)
  await store.writeSourceSetupDraft(null, setupRecord)
  let resume!: () => void
  const paused = new Promise<void>(resolve => { resume = resolve })
  const observe = store.readSourceSetupDraft.bind(store)
  vi.spyOn(store, 'readSourceSetupDraft').mockImplementationOnce(async () => { await paused; return observe() })
  const writes = vi.spyOn(store, 'writeSourceSetupDraft')
  const session = sourceSetupDraftSession(store)
  const first = session.load()
  session.openEditor()
  resume()
  await first
  expect(session.get().draft).toBeNull()
  expect(session.get().issue).toContain('saved draft')
  if (changed) {
    const local = { adding: { ...setupRecord.draft.adding!, accountId: 'TOTHER:UOTHER' }, selected: [] }
    session.edit(local)
    await expect(session.retry()).rejects.toThrow('changed elsewhere')
    expect(session.get().draft).toEqual(local)
    expect(await observe()).toEqual(setupRecord)
    session.edit(null)
    const discard = session.checkpoint()
    session.closeEditor()
    await discard
  } else {
    session.closeEditor()
    await session.load()
  }
  expect(session.get()).toMatchObject({ draft: setupRecord.draft, issue: null })
  expect(writes).not.toHaveBeenCalled()
})

it('reopens the latest source setup in a second process, protects its revision and never resurrects a cancelled draft', async () => {
  const { path } = await fixture()
  const run = draftProcess(path, null, setupRecord)
  const open = `const { sourceSetupDraftSession, checkpointSourceSetupDrafts } = await import(${JSON.stringify(
    pathToFileURL(resolve('apps/desktop/src/renderer/src/lib/source-setup-draft.ts')).href)})
    const session = sourceSetupDraftSession(store)
    await session.load()`
  await run(`await store.write(parent)
    ${open}
    session.edit({ ...draft.draft, selected: [] })
    session.edit(draft.draft)
    await checkpointSourceSetupDrafts()
    process.stdout.write('committed', () => process.kill(process.pid, 'SIGKILL'))`, true)
  const restored = JSON.parse(await run(`${open}
    process.stdout.write(JSON.stringify({ content: session.get().draft, record: await store.readSourceSetupDraft(), parent: await store.read() }))`))
  expect(restored.content).toEqual(setupRecord.draft)
  expect(restored.record.draft).toEqual(setupRecord.draft)
  expect(JSON.parse(restored.parent).state.agentComposerDrafts).toEqual({ 'original-region': 'Original parent reply draft' })
  expect(restored.parent).not.toContain('ou_one')
  const store = new WorkbenchUserStateStore(path)
  await expect(store.writeSourceSetupDraft('stale', null)).rejects.toMatchObject({ code: 'SOURCE_SETUP_DRAFT_CONFLICT' })
  expect(await store.readSourceSetupDraft()).toEqual(restored.record)
  await run(`${open}
    session.edit(null)
    await session.checkpoint()
    process.stdout.write('committed', () => process.kill(process.pid, 'SIGKILL'))`, true)
  expect(await run(`${open}
    process.stdout.write(JSON.stringify(session.get().draft))`)).toBe('null')
}, 30_000)

it('recovers a knowledge draft and its distinct frozen submission in another process after abrupt writer exit', async () => {
  const { path, root } = await fixture(), record = knowledgeRecord(root)
  const key = knowledgeDraftKey(record.draft.target)
  const run = draftProcess(path, key, record)
  await run(`await store.write(parent)
    const { KnowledgeDraftSession } = await import(${JSON.stringify(pathToFileURL(resolve('apps/desktop/src/renderer/src/lib/knowledge-draft-session.ts')).href)})
    const session = new KnowledgeDraftSession(target, store)
    await session.load()
    session.edit(draft.draft)
    const interval = setInterval(() => session.edit({ ...draft.draft }), 50)
    setTimeout(async () => {
      clearInterval(interval)
      if (!(await store.readKnowledgeDraft(target))) throw Error('Continuous editing postponed the first draft write')
      process.stdout.write('committed', () => process.kill(process.pid, 'SIGKILL'))
    }, 1400)`, true)
  const restored = JSON.parse(await run(`process.stdout.write(JSON.stringify({ record: await store.readKnowledgeDraft(target),
    parent: JSON.parse(await store.read()).state.agentComposerDrafts }))`))
  expect(restored.record.draft).toEqual(record.draft)
  expect(restored.parent).toEqual({ 'original-region': 'Original parent reply draft' })
  const store = new WorkbenchUserStateStore(path)
  await expect(store.writeKnowledgeDraft(key, 'stale', null)).rejects.toMatchObject({ code: 'KNOWLEDGE_DRAFT_CONFLICT' })
  await expect(store.readKnowledgeDraft(key)).resolves.toEqual(restored.record)
  const other = knowledgeDraftKey({ ...record.draft.target, expectedResource: { ...record.draft.target.expectedResource!, zonePath: join(root, 'other') } })
  expect(await store.readKnowledgeDraft(other)).toBeNull()
  expect(() => store.writeKnowledgeDraft(other, null, record)).toThrow('could not be verified')
}, 30_000)

it('reopens the actual side-question member in new processes and preserves the parent draft after abrupt writer exit', async () => {
  const { path } = await fixture()
  const run = draftProcess(path, sideOwner, sideRecord)
  const read = 'process.stdout.write(JSON.stringify({ draft: await store.readSideQuestionDraft(target), parent: JSON.parse(await store.read()).state.agentComposerDrafts }));'
  await run('await store.write(parent); await store.writeSideQuestionDraft(target, null, draft); process.stdout.write("committed", () => process.kill(process.pid,"SIGKILL"));', true)
  expect(JSON.parse(await run(read))).toEqual({ draft: sideRecord, parent: { 'original-region': 'Original parent reply draft' } })
  await run('const held = await store.readSideQuestionDraft(target); await store.writeSideQuestionDraft(target, held.revision, { revision: "started", draft: { ...held.draft, started: true } }); process.stdout.write("committed", () => process.kill(process.pid,"SIGKILL"));', true)
  expect(JSON.parse(await run(read))).toEqual({ draft: { revision: 'started', draft: { ...sideRecord.draft, started: true } },
    parent: { 'original-region': 'Original parent reply draft' } })
}, 30_000)

it('uses the exact original side-question Host, Session and occurrence and rejects an older independent writer', async () => {
  const { path } = await fixture(), first = new WorkbenchUserStateStore(path), stale = new WorkbenchUserStateStore(path)
  const latest = { revision: 'newer', draft: { ...sideRecord.draft, question: 'Newest local edit' } }
  await first.write(value('Untouched parent'))
  await first.writeSideQuestionDraft(sideOwner, null, sideRecord)
  const old = await stale.readSideQuestionDraft(sideOwner)
  for (const part of ['hostId', 'agentSessionId', 'workspaceId', 'tabGroupId', 'tabId', 'regionId'] as const) {
    expect(await first.readSideQuestionDraft({ ...sideOwner, [part]: 'another-original' })).toBeNull()
  }
  await first.writeSideQuestionDraft(sideOwner, sideRecord.revision, latest)
  await expect(stale.writeSideQuestionDraft(sideOwner, old!.revision, null)).rejects.toMatchObject({ code: 'SIDE_QUESTION_DRAFT_CONFLICT' })
  await expect(stale.writeSideQuestionDraft(sideOwner, old!.revision, { ...sideRecord, revision: 'old-late-write' })).rejects.toMatchObject({ code: 'SIDE_QUESTION_DRAFT_CONFLICT' })
  expect(await stale.readSideQuestionDraft(sideOwner)).toEqual(latest)
  expect((await readDocument(first)).state.agentComposerDrafts).toEqual({ 'original-region': 'Untouched parent' })
})

function observeDraftRows() {
  const cost = { reads: 0, bytesRead: 0, writes: 0, bytesWritten: 0 }
  const prepare = DatabaseSync.prototype.prepare
  const observer = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql) {
    const statement = prepare.call(this, sql)
    if (!sql.includes('document_rows')) return statement
    function count(row: unknown) {
      cost.reads++
      cost.bytesRead += Buffer.byteLength(JSON.stringify(row))
    }
    // Preserve both SQLite signatures, including direct positional parameters.
    statement.get = new Proxy(statement.get, { apply(target, self, args) {
      const row = Reflect.apply(target, self, args)
      if (row) count(row)
      return row
    } })
    statement.all = new Proxy(statement.all, { apply(target, self, args) {
      const rows = Reflect.apply(target, self, args)
      rows.forEach(count)
      return rows
    } })
    statement.run = new Proxy(statement.run, { apply(target, self, args) {
      const result = Reflect.apply(target, self, args)
      cost.writes += Number(result.changes)
      if (result.changes) cost.bytesWritten += Buffer.byteLength(JSON.stringify(args))
      return result
    } })
    return statement
  })
  return { cost, observer }
}

it.each(['side-question', 'knowledge', 'source setup'])('reads and writes a single %s row at either history size', async kind => {
  const { path } = await fixture(), owner = new WorkbenchUserStateStore(path)
  await owner.write(value('Original parent reply draft'))
  const record = knowledgeRecord(path), address = knowledgeDraftKey(record.draft.target)
  const scope = kind === 'source setup' ? 'sourceSetupDraft' : kind === 'knowledge' ? 'topicKnowledgeDraft' : 'sideQuestionDraft'
  const initial = kind === 'source setup' ? setupRecord : kind === 'knowledge' ? record : sideRecord
  const key = kind === 'source setup' ? 'local-main' : kind === 'knowledge' ? createHash('sha256').update(address).digest('hex') : sideQuestionDraftKey(sideOwner)
  const sample = async () => {
    const { cost, observer } = observeDraftRows()
    try {
      if (kind === 'source setup') {
        expect(await owner.readSourceSetupDraft()).toEqual(setupRecord)
        await owner.writeSourceSetupDraft(setupRecord.revision, { ...setupRecord, revision: 'changed',
          draft: { ...setupRecord.draft, selected: [] } })
      } else if (kind === 'knowledge') {
        expect(await owner.readKnowledgeDraft(address)).toEqual(record)
        await owner.writeKnowledgeDraft(address, record.revision, { ...record, revision: 'changed',
          draft: { ...record.draft, fields: { ...record.draft.fields, content: 'Updated' } } })
      } else {
        expect(await owner.readSideQuestionDraft(sideOwner)).toEqual(sideRecord)
        await owner.writeSideQuestionDraft(sideOwner, sideRecord.revision, { ...sideRecord, revision: 'changed', draft: { ...sideRecord.draft, question: 'Updated' } })
      }
      return cost
    } finally { observer.mockRestore() }
  }
  const database = new DatabaseSync(owner.databasePath)
  try {
    const put = database.prepare("INSERT OR REPLACE INTO document_rows VALUES (?, ?, ?)")
    put.run(scope, key, JSON.stringify(initial))
    const baseline = await sample()
    database.exec('BEGIN')
    for (let index = 0; index < 1_000; index++) put.run(scope, `unrelated-${index}`, 'x'.repeat(1024))
    put.run(scope, key, JSON.stringify(initial))
    database.exec('COMMIT')
    expect(await sample()).toEqual(baseline)
    expect(baseline).toMatchObject({ reads: 2, writes: 2 })
    expect(database.prepare("SELECT count(*) AS count FROM document_rows WHERE scope = ?").get(scope)?.count).toBe(1_001)
    expect(database.prepare("SELECT count(*) AS count FROM document_rows WHERE scope = 'recoveryRevisions'").get()?.count).toBe(1)
  } finally { database.close() }
})

it.each(['side-question', 'source setup'])('changes the SQLite backup member revision only when its %s data changes', async kind => {
  const { root, path } = await fixture(), store = new WorkbenchUserStateStore(path)
  await store.write(value('Original parent reply draft'))
  const capture = async (name: string) => {
    const directory = join(root, name)
    await mkdir(directory)
    const result = await store.recoverySource().capture(directory)
    expect(result.gaps).toEqual([])
    expect(result.members).toHaveLength(1)
    return result.members[0]!
  }
  const before = await capture('before')
  if (kind === 'side-question') await store.writeSideQuestionDraft(sideOwner, null, sideRecord)
  else await store.writeSourceSetupDraft(null, setupRecord)
  const after = await capture('after')
  expect(after.revision).not.toBe(before.revision)
  expect((await capture('unchanged')).revision).toBe(after.revision)
  const snapshot = new DatabaseSync(after.file, { readOnly: true })
  try {
    const row = snapshot.prepare("SELECT body FROM document_rows WHERE scope = ? AND name = ?")
      .get(...(kind === 'side-question' ? ['sideQuestionDraft', sideQuestionDraftKey(sideOwner)] : ['sourceSetupDraft', 'local-main']))
    expect(JSON.parse(String(row?.body))).toEqual(kind === 'side-question' ? sideRecord : setupRecord)
  } finally { snapshot.close() }
})

it('keeps exact native answer versions and bounds database work when unrelated drafts grow', async () => {
  const { path } = await fixture()
  const store = new WorkbenchUserStateStore(path)
  const run = { runId: 'original-run' }
  const target: AttentionQuestionDraftOwner = { hostId: 'local', agentSessionId: 'original-agent', runId: run.runId,
    request: { kind: 'question', id: 'original-request', agentSessionId: 'original-agent', nativeToolCallId: 'original-call',
      evidence: { source: 'native-rpc', observedAt: 123, run, nativeSessionId: 'original-native' },
      questions: [{ id: 'choice', prompt: 'Pick a channel', options: [{ id: 'canary', label: 'Canary' }] },
        { id: 'notes', prompt: 'Release notes', options: [], acceptsText: true }] } }
  const choice = { questionId: 'choice', optionId: 'canary' }, notes = { questionId: 'notes', text: '  Reopen the exact draft.  ' }
  await store.write(value('Original Composer draft'))
  await store.editAttentionQuestionDraft(target, [choice])
  const otherView = new WorkbenchUserStateStore(path)
  await otherView.editAttentionQuestionDraft(target, [notes])
  const original = { answers: [choice, notes], changedVersion: false }
  expect(await store.readAttentionQuestionDraft(target)).toEqual(original)
  const changed = { ...target, request: { ...target.request,
    questions: [{ ...target.request.questions[0]!, options: [{ id: 'canary', label: 'Different scope' }] }, target.request.questions[1]!] } }
  expect(await store.readAttentionQuestionDraft(changed)).toEqual({ answers: [], changedVersion: true })

  const foreign = { answers: [], changedVersion: false }
  expect(await store.readAttentionQuestionDraft({ ...target, hostId: 'other-host' })).toEqual(foreign)
  expect(await store.readAttentionQuestionDraft({ ...target, agentSessionId: 'other-session',
    request: { ...target.request, agentSessionId: 'other-session' } })).toEqual(foreign)
  expect(await store.readAttentionQuestionDraft({ ...target, runId: 'another-run', request: { ...target.request,
    evidence: { ...target.request.evidence, run: { runId: 'another-run' } } } })).toEqual(foreign)
  expect(await store.readAttentionQuestionDraft({ ...target, request: { ...target.request, id: 'another-request' } })).toEqual(foreign)
  expect(await store.readAttentionQuestionDraft({ ...target, request: { ...target.request, nativeToolCallId: 'another-call' } })).toEqual(foreign)

  const sample = async () => {
    const { cost, observer } = observeDraftRows()
    try {
      expect(await store.readAttentionQuestionDraft(target)).toEqual(original)
      expect(await store.readAttentionQuestionDraft(changed)).toEqual({ answers: [], changedVersion: true })
      await store.editAttentionQuestionDraft(target, [{ ...notes, text: 'A later original edit.' }])
      return cost
    } finally { observer.mockRestore() }
  }
  const baseline = await sample()
  expect(baseline).toMatchObject({ reads: 3, writes: 2 })
  await store.editAttentionQuestionDraft(target, [notes])
  const db = new DatabaseSync(store.databasePath)
  try {
    const prefix = createHash('sha256').update(attentionQuestionDraftAddress(target).original).digest('hex')
    db.exec('BEGIN')
    const insert = db.prepare("INSERT INTO document_rows VALUES ('attentionQuestionDraft', ?, ?)")
    for (let index = 0; index < 1_000; index++) {
      insert.run(`unrelated-${index}`, 'x'.repeat(1024))
      insert.run(`${prefix}:old-${index}`, 'x'.repeat(1024))
    }
    db.exec('COMMIT')
    expect(await sample()).toEqual(baseline)
    expect(db.prepare("SELECT count(*) AS count FROM document_rows WHERE scope = 'attentionQuestionDraft'").get()?.count).toBe(2_001)
    expect(db.prepare("SELECT count(*) AS count FROM document_rows WHERE scope = 'recoveryRevisions'").get()?.count).toBe(1)
    expect((await readDocument(store)).state.agentComposerDrafts).toEqual({ 'original-region': 'Original Composer draft' })
    const version = createHash('sha256').update(attentionQuestionDraftAddress(target).version).digest('hex')
    const exact = `${prefix}:${version}`
    db.prepare("UPDATE document_rows SET body = 'null' WHERE scope = 'attentionQuestionDraft' AND name = ?").run(exact)
    await expect(store.readAttentionQuestionDraft(target)).rejects.toThrow('The original question draft could not be read.')
    await expect(store.editAttentionQuestionDraft(target, [choice])).rejects.toThrow('The original question draft could not be read.')
    expect(db.prepare("SELECT body FROM document_rows WHERE scope = 'attentionQuestionDraft' AND name = ?").get(exact)?.body).toBe('null')
  } finally { db.close() }
})

describe('Main-owned Desktop user state', () => {
  it('distinguishes absence, holds original user members and returns a producer receipt for the exact bytes', async () => {
    const { path } = await fixture(), owner = new WorkbenchUserStateStore(path)
    expect(await owner.read()).toBeNull()
    expect(owner.observe()).toMatchObject({ availability: 'missing', diskDurability: 'unconfirmed' })
    const original = '\n' + value('Unsent original input') + '\n'
    const receipt = await owner.write(original)
    expect(receipt).toMatchObject({ path, diskDurability: 'confirmed', sizeBytes: Buffer.byteLength(original) })
    expect(receipt.contentDigest).toMatch(/^[a-f0-9]{64}$/)
    expect((await readFile(owner.databasePath)).subarray(0, 16).toString()).toBe('SQLite format 3\0')
    expect(await readDocument(owner)).toEqual(decoded(original))
    expect(owner.observe()).toMatchObject({ availability: 'present', contentDigest: receipt.contentDigest,
      diskDurability: 'unconfirmed', confirmedAt: null, lastConfirmedWrite: receipt, lastFailure: null })
    expect((await stat(owner.databasePath)).mode & 0o777).toBe(0o600)
  })

  it('queues reads and later writes behind the originally admitted write', async () => {
    const { path } = await fixture()
    let release!: () => void, started!: () => void
    const gate = new Promise<void>(resolve => { release = resolve }), ready = new Promise<void>(resolve => { started = resolve })
    const owner = new WorkbenchUserStateStore(path, { syncDirectory: async () => { started(); await gate } })
    const first = owner.write(value('First'))
    await ready
    const reading = owner.read(), second = owner.write(value('Second'))
    expect(owner.observe().lastConfirmedWrite).toBeNull()
    release()
    await first
    expect(decoded(await reading)).toEqual(decoded(value('First')))
    await second
    expect(await readDocument(owner)).toEqual(decoded(value('Second')))
  })

  it('retains the original file after failed migration and records safe cross-restart failure metadata', async () => {
    const { path } = await fixture(), original = value('Private original draft')
    await writeFile(path, original)
    const obstruction = path + '.original-' + recoveryDigest(original) + '.json'
    await mkdir(obstruction)
    const owner = new WorkbenchUserStateStore(path)
    await expect(owner.write(value('Newest unsaved input'))).rejects.toMatchObject({ phase: 'before-replace', code: 'EISDIR' })
    expect(await readFile(path, 'utf8')).toBe(original)
    await expect(readFile(owner.databasePath)).rejects.toMatchObject({ code: 'ENOENT' })
    await owner.flushDiagnostics()
    const diagnostic = await readFile(path + '.failure.json', 'utf8')
    expect(diagnostic).not.toContain('Private')
    expect(diagnostic).not.toContain('Newest')
    await rm(obstruction, { recursive: true })
    const restarted = await child([path, 'read'])
    expect(decoded(restarted.result)).toEqual(decoded(original))
    expect(restarted.observation).toMatchObject({ diskDurability: 'unconfirmed', lastFailure: { operation: 'read', phase: 'before-replace', code: 'EISDIR' } })
    await expect(owner.write(value('Newest unsaved input'))).resolves.toMatchObject({ diskDurability: 'confirmed' })
    expect(await readDocument(owner)).toEqual(decoded(value('Newest unsaved input')))
  })

  it('reconfirms identical bytes after an after-replace directory-sync failure', async () => {
    const { path } = await fixture(), input = value('Original input remains pending')
    let writes = 0
    const owner = new WorkbenchUserStateStore(path, { syncDirectory: async () => {
      if (++writes === 1) throw Object.assign(new Error('Directory sync failed'), { code: 'EIO' })
    } })
    expect(await owner.read()).toBeNull()
    await expect(owner.write(input)).rejects.toMatchObject({ phase: 'after-replace' })
    expect(await readDocument(owner)).toEqual(decoded(input))
    expect(owner.observe()).toMatchObject({ diskDurability: 'unconfirmed', confirmedAt: null })
    await expect(owner.write(input)).resolves.toMatchObject({ diskDurability: 'confirmed' })
    expect(writes).toBe(2)
    expect(owner.observe().lastFailure).toMatchObject({ phase: 'after-replace', code: 'EIO' })
  })

  it('does not replace corrupt original data with a valid new or empty document', async () => {
    const { path } = await fixture(), corrupt = '{ "private original draft": '
    await writeFile(path, corrupt)
    const owner = new WorkbenchUserStateStore(path)
    await expect(owner.read()).rejects.toMatchObject({ code: 'WORKBENCH_USER_STATE_INVALID' })
    await expect(owner.write(value('New default'))).rejects.toMatchObject({ code: 'WORKBENCH_USER_STATE_INVALID' })
    expect(await readFile(path, 'utf8')).toBe(corrupt)
    await owner.flushDiagnostics()
    expect(await readFile(path + '.failure.json', 'utf8')).not.toContain('private original draft')
    expect(owner.observe()).toMatchObject({ availability: 'unconfirmed', diskDurability: 'unconfirmed' })
  })

  it('rejects only malformed incoming writes and keeps the healthy saved state available', async () => {
    const { path } = await fixture(), owner = new WorkbenchUserStateStore(path)
    const receipt = await owner.write(value('Saved'))
    for (const invalid of ['', '{}', '{"state":[],"version":1}', '{"state":{},"version":"1"}', 'null']) {
      await expect(owner.write(invalid)).rejects.toMatchObject({ code: 'WORKBENCH_USER_STATE_INVALID' })
      expect(await readDocument(owner)).toEqual(decoded(value('Saved')))
      expect(owner.observe()).toMatchObject({ diskDurability: 'unconfirmed', contentDigest: receipt.contentDigest,
        lastConfirmedWrite: receipt, lastFailure: { phase: 'request' } })
    }
  })

  it('does not turn a read failure into absence or poison the later explicit retry', async () => {
    const { path } = await fixture(), original = value('Preserved')
    await writeFile(path, original)
    let unavailable = true
    const owner = new WorkbenchUserStateStore(path, { read: async (target, encoding) => {
      if (target === path && unavailable) throw Object.assign(new Error('Private denied source'), { code: 'EACCES' })
      return readFile(target, encoding)
    } })
    await expect(owner.read()).rejects.toMatchObject({ code: 'EACCES' })
    await expect(owner.write(value('New'))).rejects.toMatchObject({ code: 'EACCES' })
    expect(await readFile(path, 'utf8')).toBe(original)
    unavailable = false
    expect(await readDocument(owner)).toEqual(decoded(original))
    await expect(owner.write(value('New'))).resolves.toMatchObject({ diskDurability: 'confirmed' })
  })

  it('obtains a writer ACK for identical explicit saves; a process read cannot manufacture that receipt', async () => {
    const { path } = await fixture()
    const owner = new WorkbenchUserStateStore(path)
    const receipt = await owner.write(value('Same'))
    expect(await owner.write(value('Same'))).toMatchObject({ ...receipt, confirmedAt: expect.any(Number) })
    const restarted = new WorkbenchUserStateStore(path)
    expect(await readDocument(restarted)).toEqual(decoded(value('Same')))
    expect(restarted.observe().diskDurability).toBe('unconfirmed')
    await expect(restarted.write(value('Same'))).resolves.toMatchObject({ ...receipt, confirmedAt: expect.any(Number) })
  })

  it('reads exact original drafts, queue identities and unsaved content from a second real process', async () => {
    const { root, path } = await fixture(), original = value('Original bytes survive process exit')
    const writer = join(root, 'writer.ndjson'), reader = join(root, 'reader.ndjson')
    const written = await child([path, 'write', original], writer)
    expect(written.result.diskDurability).toBe('confirmed')
    const recovered = await child([path, 'read'], reader)
    for (const log of [writer, reader]) {
      const loads = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
      const loaded = loads.filter(entry => entry.kind === 'module-load').map(entry => entry.path)
      for (const entry of ['durable-write', 'storage-recovery', 'errors', 'public-agent-fork']) {
        expect(loaded).toContain(resolve('packages/core/src', entry + '.ts'))
      }
      expect(loaded).not.toContain(resolve('packages/core/src/index.ts'))
      expect(loaded).not.toContain(resolve('packages/core/src/client.ts'))
    }
    expect(decoded(recovered.result)).toEqual(decoded(original))
    expect(JSON.parse(recovered.result)).toMatchObject({ version: 1, state: {
      agentComposerDrafts: { 'original-region': 'Original bytes survive process exit' },
      agentSteerQueues: { 'original-session': [{ operationId: 'original-input', expectedRunId: 'original-run' }] },
      arbitraryRetainedField: { original: true }
    } })
    expect(recovered.observation.diskDurability).toBe('unconfirmed')
    expect(recovered.observation.lastConfirmedWrite).toBeNull()
  })

  it('does not extend an original writer ACK to an externally replaced equal-byte file', async () => {
    const { path } = await fixture(), original = value('Same bytes, another file')
    const owner = new WorkbenchUserStateStore(path), receipt = await owner.write(original)
    expect(owner.observe()).toMatchObject({ diskDurability: 'confirmed', lastConfirmedWrite: receipt })
    await durableWriteFile(owner.databasePath, await readFile(owner.databasePath), { requireDirectorySync: true })
    expect(await readDocument(owner)).toEqual(decoded(original))
    expect(owner.observe()).toMatchObject({ availability: 'unconfirmed', contentDigest: null,
      diskDurability: 'unconfirmed', confirmedAt: null, lastConfirmedWrite: receipt })
  })

  it('does not confirm unchanged receipt metadata after an external SQLite update', async () => {
    const { path } = await fixture(), owner = new WorkbenchUserStateStore(path), original = value('Original author')
    const receipt = await owner.write(original)
    const database = new DatabaseSync(owner.databasePath)
    try {
      database.prepare("UPDATE document_rows SET body = ? WHERE scope = 'agentComposerDrafts' AND name = 'original-region'")
        .run(JSON.stringify('Foreign author'))
    } finally { database.close() }
    expect((await readDocument(owner)).state.agentComposerDrafts['original-region']).toBe('Foreign author')
    expect(owner.observe()).toMatchObject({ availability: 'unconfirmed', contentDigest: null, lastConfirmedWrite: receipt })
    await expect(owner.write(original)).rejects.toMatchObject({ code: 'WORKBENCH_USER_DATABASE_CHANGED' })
  })

  it('keeps saving the original SQLite draft after a filesystem timestamp change', async () => {
    const { path } = await fixture(), owner = new WorkbenchUserStateStore(path)
    const original = value('Before metadata change'), edited = value('Original draft after editing')
    await owner.write(original)
    const before = await readFile(owner.databasePath)
    await utimes(owner.databasePath, 1, 1)
    expect(await readFile(owner.databasePath)).toEqual(before)
    expect(await readDocument(owner)).toEqual(decoded(original))
    const write = await owner.write(edited).catch(error => ({ issue: String(error) }))
    expect(write).toMatchObject({ diskDurability: 'confirmed' })
    expect(decoded((await child([path, 'read'])).result)).toEqual(decoded(edited))
  }, 40_000)

  it('rejects a competing SQLite commit made between opening the database and entering the writer transaction', async () => {
    const { path } = await fixture(), owner = new WorkbenchUserStateStore(path)
    await owner.write(value('Original draft'))
    const write = WorkbenchUserDatabase.prototype.write
    vi.spyOn(WorkbenchUserDatabase.prototype, 'write').mockImplementationOnce(async function (this: WorkbenchUserDatabase, ...args) {
      const competing = new DatabaseSync(this.path)
      try {
        competing.prepare("UPDATE document_rows SET body = ? WHERE scope = 'agentComposerDrafts' AND name = 'original-region'").run(JSON.stringify('Competing edit'))
      } finally { competing.close() }
      return write.apply(this, args)
    })
    await expect(owner.write(value('Stale edit'))).rejects.toMatchObject({ code: 'WORKBENCH_USER_DATABASE_CHANGED' })
    await expect(owner.write(value('Another stale edit'))).rejects.toMatchObject({ code: 'WORKBENCH_USER_DATABASE_CHANGED' })
    expect((await readDocument(owner)).state.agentComposerDrafts['original-region']).toBe('Competing edit')
  })

  it('keeps original user data available when its diagnostic sidecar is malformed', async () => {
    const { path } = await fixture(), original = value('Healthy original')
    await new WorkbenchUserStateStore(path).write(original)
    await writeFile(path + '.failure.json', 'invalid diagnostic')
    expect(await readDocument(new WorkbenchUserStateStore(path))).toEqual(decoded(original))
  })

  it('imports only within the original native queue and returns a concurrent normal write as the winner', async () => {
    const { path } = await fixture(), owner = new WorkbenchUserStateStore(path)
    expect(await owner.read()).toBeNull()
    const latest = value('Newest legitimate user write'), old = value('Stale imported browser data')
    const written = owner.write(latest), imported = owner.importIfAbsent(old)
    await written
    expect(decoded(await imported)).toEqual(decoded(latest))
    expect(await readDocument(owner)).toEqual(decoded(latest))
  })

  it('imports exact existing user bytes once and never overwrites the native winner', async () => {
    const { path } = await fixture(), owner = new WorkbenchUserStateStore(path), original = value('Original imported bytes')
    expect(await owner.importIfAbsent(original)).toBe(original)
    expect(owner.observe()).toMatchObject({ diskDurability: 'confirmed', lastConfirmedWrite: { diskDurability: 'confirmed' } })
    expect(decoded(await owner.importIfAbsent('malformed stale source'))).toEqual(decoded(original))
    expect(await readDocument(owner)).toEqual(decoded(original))
  })

  it('does not let a stalled auxiliary diagnostic block the original failure or the next user save', async () => {
    const { path } = await fixture()
    let release!: () => void, started!: () => void, fail = true
    const held = new Promise<void>(yes => { release = yes }), ready = new Promise<void>(yes => { started = yes })
    const owner = new WorkbenchUserStateStore(path, { syncDirectory: async () => {
      if (fail) { fail = false; throw Object.assign(new Error('Original failure'), { code: 'ENOSPC' }) }
    }, write: async (target, body, options) => {
      if (target.endsWith('.failure.json')) { started(); await held }
      return durableWriteFile(target, body, options)
    } })
    try {
      await expect(owner.write(value('Original failed input'))).rejects.toMatchObject({ code: 'ENOSPC' })
      await ready
      await expect(owner.write(value('New explicit retry'))).resolves.toMatchObject({ diskDurability: 'confirmed' })
      expect(await readDocument(owner)).toEqual(decoded(value('New explicit retry')))
    } finally { release(); await owner.flushDiagnostics() }
  })
  it('acknowledges an equal concurrent native winner before legacy import may release its bytes', async () => {
    const { path } = await fixture(), original = value('Equal retained original')
    await writeFile(path, original)
    const syncDirectory = vi.fn(async () => { throw Error('Winner directory sync unconfirmed') })
    const owner = new WorkbenchUserStateStore(path, { syncDirectory })
    await expect(owner.importIfAbsent(original)).rejects.toThrow('Winner directory sync unconfirmed')
    expect(syncDirectory).toHaveBeenCalledTimes(1)
    expect(await readFile(path, 'utf8')).toBe(original)
    expect(owner.observe().lastConfirmedWrite).toBeNull()
  })

  it('a stalled historical diagnostic read does not delay user data or overwrite a newer failure', async () => {
    const { path } = await fixture(), original = value('Healthy original')
    await writeFile(path, original)
    let release!: (value: string) => void
    const historical = new Promise<string>(resolve => { release = resolve })
    const owner = new WorkbenchUserStateStore(path, { read: (file, encoding) => file.endsWith('.failure.json') ? historical : readFile(file, encoding) })
    let settled = false
    const reading = owner.read().then(value => { settled = true; return value })
    try {
      await vi.waitFor(() => expect(settled).toBe(true), { timeout: 1000 })
      expect(decoded(await reading)).toEqual(decoded(original))
      await expect(owner.write(value('Still usable'))).resolves.toMatchObject({ diskDurability: 'confirmed' })
      await expect(owner.write('malformed')).rejects.toThrow()
      const current = owner.observe().lastFailure
      release(JSON.stringify({ schema: 'agentmux.workbench-user-state-failure.v1', failure: {
        operation: 'read', phase: null, code: 'OLDER_DIAGNOSTIC', observedAt: 1 } }))
      await Promise.resolve()
      expect(owner.observe().lastFailure).toEqual(current)
      expect(owner.observe().lastFailure?.code).toBe('WORKBENCH_USER_STATE_INVALID')
    } finally { release('{}'); await reading; await owner.flushDiagnostics() }
  })

  it('rolls back the draft when the same move to draft cannot archive its original queue row', async () => {
    const { path } = await fixture(), owner = new WorkbenchUserStateStore(path), frame = {}
    const pending = { operationId: 'original-input', text: 'queued body', runId: 'original-run', status: 'queued' }
    const before = JSON.stringify({ version: 1, state: { agentComposerDrafts: { 'original-region': 'original draft' },
      agentSteerQueues: { 'original-session': [pending] } } })
    await owner.write(before)
    const database = new DatabaseSync(owner.databasePath)
    try {
      database.exec(`CREATE TRIGGER reject_archive BEFORE UPDATE OF body ON input_queue
        WHEN OLD.owner = 'original-session' BEGIN SELECT RAISE(ABORT, 'test simulated archive write failure'); END;`)
      const moved = { ...pending, archived: true, movedToDraft: true }
      const payload = save('original draft\n\nqueued body', [{ ownerKey: 'original-session',
        order: [pending.operationId], upsert: [{ operationId: pending.operationId, entry: moved }], remove: [] }])
      const request = { value: payload, writeRevision: 1 }
      const rendererOwner = new WorkbenchUserStateStore(path)
      await expect(rendererOwner.writeFromRenderer(frame, request, () => true)).rejects.toThrow('test simulated archive write failure')
      expect(await readDocument(new WorkbenchUserStateStore(path))).toEqual(decoded(before))
      database.exec('DROP TRIGGER reject_archive')
      await expect(rendererOwner.writeFromRenderer(frame, request, () => true)).resolves.toMatchObject({
        writeRevision: 1, contentDigest: recoveryDigest(payload), diskDurability: 'confirmed'
      })
      const recovered = await child([path, 'read'])
      expect(decoded(recovered.result).state).toEqual({
        agentComposerDrafts: { 'original-region': 'original draft\n\nqueued body' }, agentSteerQueues: { 'original-session': [moved] }
      })
    } finally { database.close() }
  })

  it('cuts eligible old archived bodies out of the hot snapshot and pages exact saved rows', async () => {
    const { path } = await fixture(), owner = new WorkbenchUserStateStore(path), frame = {}
    const a = archived('archive-a', 20), b = archived('archive-b', 20), c = archived('archive-c', 10)
    const pending = { operationId: 'pending', text: 'still held', awaitingExplicitSend: true }
    const original = JSON.stringify({ version: 1, state: { agentComposerDrafts: { 'original-region': 'older draft' },
      agentSteerQueues: { 'original-session': [a, b, c, pending], elsewhere: Array.from({ length: 128 }, (_, index) =>
        archived('unrelated-' + index, 100 + index, 'unrelated body '.repeat(2048))) } } })
    await writeFile(path, original)
    const active = await readDocument(owner)
    expect(Object.keys(active.state.agentSteerQueues)).toEqual(['original-session'])
    expect(active.state.agentSteerQueues).toEqual({ 'original-session': [pending] })
    expect(await readFile(path, 'utf8')).toBe(original)
    expect(await readFile(path + '.original-' + recoveryDigest(original) + '.json', 'utf8')).toBe(original)
    const first = await owner.readInputArchive({ ownerKey: 'original-session', limit: 2 })
    expect(first.entries).toEqual([{ ownerKey: 'original-session', entry: b }, { ownerKey: 'original-session', entry: a }])
    expect(first.nextCursor).not.toBeNull()
    expect(await owner.readInputArchive({ ownerKey: 'original-session', after: first.nextCursor!, limit: 2 }))
      .toEqual({ entries: [{ ownerKey: 'original-session', entry: c }], nextCursor: null })
    expect(await owner.readInputArchive({ ownerKey: 'original-session', operationId: 'archive-a' }))
      .toEqual({ entries: [{ ownerKey: 'original-session', entry: a }], nextCursor: null })
    await expect(owner.readInputArchive({ ownerKey: 'elsewhere', after: first.nextCursor!, limit: 2 })).rejects.toThrow()
    const database = new DatabaseSync(owner.databasePath)
    try {
      const lookup = database.prepare(`EXPLAIN QUERY PLAN SELECT owner, body, enqueued_at, ordinal FROM input_queue
        WHERE cold = 1 AND owner = ? AND operation_id = ? ORDER BY enqueued_at DESC, ordinal DESC LIMIT ?`)
      expect(lookup.get('original-session', 'archive-a', 2)?.detail).toContain('input_archive_operation')
      database.exec(`CREATE TRIGGER guard_untouched_archive BEFORE UPDATE OF body ON input_queue
        WHEN OLD.cold = 1 BEGIN SELECT RAISE(ABORT, 'ordinary draft save rewrote an unrelated archive'); END;`)
      // Installing the guard commits a schema change. Hydrate the writer from that actual version.
      const rendererOwner = new WorkbenchUserStateStore(path)
      expect(await readDocument(rendererOwner)).toEqual(active)
      const receipt = await rendererOwner.writeFromRenderer(frame, { value: save('only this draft changed'), writeRevision: 1 }, () => true)
      expect(receipt.inputQueueArchiveOwners).toBeUndefined()
      expect((await readDocument(rendererOwner)).state.agentSteerQueues).toEqual({ 'original-session': [pending] })
      expect((await rendererOwner.readInputArchive({ ownerKey: 'original-session', operationId: 'archive-a' })).entries[0]?.entry).toEqual(a)
    } finally { database.close() }
  })

  it('retains duplicated old operation identities without granting a replacement write', async () => {
    const { path } = await fixture(), owner = new WorkbenchUserStateStore(path)
    const rows = [archived('same', 1, 'first original'), archived('same', 2, 'second original')]
    const original = JSON.stringify({ version: 1, state: { agentComposerDrafts: { 'original-region': 'original draft' },
      agentSteerQueues: { 'original-session': rows } } })
    await writeFile(path, original)
    expect((await readDocument(owner)).state.agentSteerQueues).toEqual({ 'original-session': rows })
    expect(await owner.readInputArchive({ ownerKey: 'original-session', operationId: 'same' })).toEqual({ entries: [], nextCursor: null })
    await expect(owner.write(save('newer unrelated draft'))).resolves.toMatchObject({ diskDurability: 'confirmed' })
    await expect(owner.write(save('untouched on failure', [{ ownerKey: 'original-session', order: [], upsert: [], remove: ['same'] }])))
      .rejects.toMatchObject({ code: 'WORKBENCH_INPUT_OPERATION_AMBIGUOUS' })
    expect((await readDocument(owner)).state).toEqual({
      agentComposerDrafts: { 'original-region': 'newer unrelated draft' }, agentSteerQueues: { 'original-session': rows }
    })
    expect(await readFile(path, 'utf8')).toBe(original)
  })

  it('keeps migrated original bytes inert when the acknowledged database disappears', async () => {
    const { path } = await fixture(), owner = new WorkbenchUserStateStore(path)
    const original = value('original migration input')
    await writeFile(path, original)
    await owner.read()
    await owner.write(save('a later durable draft'))
    await unlink(owner.databasePath)
    const restarted = new WorkbenchUserStateStore(path)
    await expect(restarted.read()).rejects.toMatchObject({ code: 'WORKBENCH_USER_DATABASE_UNAVAILABLE' })
    await expect(restarted.write(save('must stay in memory'))).rejects.toMatchObject({ code: 'WORKBENCH_USER_DATABASE_UNAVAILABLE' })
    expect(await readFile(path, 'utf8')).toBe(original)
    await expect(readFile(owner.databasePath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

})


it('preserves an exact terminal Region reading across new Main owners and ordinary document saves', async () => {
  const { path } = await fixture()
  const owner = new WorkbenchUserStateStore(path)
  await owner.write(value('Original draft'))
  const record = { source: { hostId: 'local', sessionId: 'source-session', runId: 'source-run' },
    seedId: '617c341f-60e8-4558-95b4-ed5fccf1e2ab', throughByte: 4096, resizeRevision: 3, cols: 80, rows: 24, historyRows: 500, line: 301 }
  await owner.writeTerminalRegionReading('original-terminal-region', record)
  await owner.write(value('Updated draft'))
  const reopened = new WorkbenchUserStateStore(path)
  expect(await reopened.readTerminalRegionReading('original-terminal-region')).toEqual(record)
  expect(await reopened.readTerminalRegionReading('another-region')).toBeNull()
  expect(await readDocument(reopened)).toEqual(decoded(value('Updated draft')))
  await expect(reopened.writeTerminalRegionReading('original-terminal-region', { ...record, line: 500 })).rejects.toThrow()
  expect(await reopened.readTerminalRegionReading('original-terminal-region')).toEqual(record)
  await reopened.writeTerminalRegionReading('original-terminal-region', null)
  expect(await owner.readTerminalRegionReading('original-terminal-region')).toBeNull()
})


it('keeps the exact terminal selection on the original row across reopening without retaining text', async () => {
  const { path } = await fixture()
  const owner = new WorkbenchUserStateStore(path)
  await owner.write(value('Original draft'))
  const selection = { anchor: { x: 0, y: 302 }, active: { x: 4, y: 300 }, mode: 'normal' as const, selectAll: false }
  const record = { source: { hostId: 'local', sessionId: 'source-session', runId: 'source-run', runtimeId: 'original-runtime' },
    seedId: '617c341f-60e8-4558-95b4-ed5fccf1e2ab', throughByte: 4096, resizeRevision: 3, cols: 80, rows: 24, historyRows: 500, line: 299,
    selection }
  const untrusted = { ...record, selection: { ...selection, text: 'private', anchor: { ...selection.anchor, text: 'private' } } }
  await owner.writeTerminalRegionReading('original', untrusted)
  await owner.write(value('Updated draft'))
  const reopened = new WorkbenchUserStateStore(path)
  expect(await reopened.readTerminalRegionReading('original')).toEqual(record)
  expect(await reopened.readTerminalRegionReading('other')).toBeNull()
  await reopened.writeTerminalRegionReading('original', null)
  expect(await owner.readTerminalRegionReading('original')).toBeNull()
})

it('drops malformed terminal selection coordinates without changing the original reading line', () => {
  const record = { source: { hostId: 'local', sessionId: 'source-session', runId: 'source-run' },
    seedId: '617c341f-60e8-4558-95b4-ed5fccf1e2ab', throughByte: 4096, resizeRevision: 3, cols: 80, rows: 24, historyRows: 500, line: 301 }
  const selection = { anchor: { x: 1, y: 302 }, active: { x: 80, y: 300 }, mode: 'normal', selectAll: false }
  expect(terminalRegionReadingRecord({ ...record, selection }).selection).toEqual(selection)
  const wide = { ...selection, mode: 'column', active: { x: 0xffff, y: 301 } }
  expect(terminalRegionReadingRecord({ ...record, selection: wide }).selection).toEqual(wide)
  const wrapped = { mode: 'word', selectAll: false, anchor: { x: 1, y: 0 }, minimumEnd: { x: 80, y: 999 } }
  expect(terminalRegionReadingRecord({ ...record, historyRows: 1000, selection: wrapped }).selection).toEqual(wrapped)
  for (const invalid of [
    { selectAll: true }, { mode: 'unknown' }, { anchor: { x: -1, y: 302 } }, { active: { x: 81, y: 300 } },
    { active: { x: 0, y: 524 } }, { active: { x: 2.5, y: 300 } }, { active: selection.anchor },
    { mode: 'column', active: { x: Number.MAX_SAFE_INTEGER, y: 301 } },
    { mode: 'word', minimumEnd: { x: 10, y: 524 } }, { mode: 'word', minimumEnd: { x: 10, y: 20_000 } },
    { mode: 'word', anchor: { x: 1, y: 523 }, minimumEnd: { x: 10, y: 524 } },
    { minimumEnd: { x: 0, y: 302 } }, { minimumEnd: { x: 1, y: 301 } }, { minimumEnd: { x: 1, y: Number.MAX_SAFE_INTEGER } }
  ]) {
    expect(terminalRegionReadingRecord({ ...record, selection: { ...selection, ...invalid } })).toEqual(record)
  }
})

it.each([1, 1024])('keeps terminal selection reads and writes on one row beside %i unrelated workfaces', async count => {
  const { path } = await fixture()
  const started = new WorkbenchUserStateStore(path)
  const draft = value('Original draft')
  await started.write(draft)
  const database = new DatabaseSync(started.databasePath)
  const record = { source: { hostId: 'local', sessionId: 'source-session', runId: 'source-run' },
    seedId: '617c341f-60e8-4558-95b4-ed5fccf1e2ab', throughByte: 4096, resizeRevision: 3, cols: 80, rows: 24, historyRows: 500, line: 301,
    selection: { anchor: { x: 0, y: 302 }, active: { x: 4, y: 300 }, mode: 'normal' as const, selectAll: false } }
  try {
    database.exec('BEGIN')
    const insert = database.prepare("INSERT INTO document_rows VALUES ('terminalReading', ?, ?)")
    const serialized = JSON.stringify(record)
    for (let index = 0; index < count; index++) insert.run('unrelated-' + index, serialized)
    database.exec(`COMMIT;
      CREATE TABLE read_test_changes (name TEXT);
      CREATE TRIGGER read_test_insert AFTER INSERT ON document_rows BEGIN INSERT INTO read_test_changes VALUES (NEW.name); END;
      CREATE TRIGGER read_test_update AFTER UPDATE ON document_rows BEGIN INSERT INTO read_test_changes VALUES (NEW.name); END;`)
  } finally { database.close() }
  const owner = new WorkbenchUserStateStore(path)
  const oversized = { ...record, selection: { ...record.selection, text: 'private'.repeat(count * 128) } }
  await owner.writeTerminalRegionReading('target', oversized)
  const databaseOwner = new WorkbenchUserDatabase(path), stamp = databaseOwner.fileStamp()
  await owner.writeTerminalRegionReading('target', record)
  expect(databaseOwner.fileStamp()).toBe(stamp)
  const reopened = new WorkbenchUserStateStore(path)
  const one = vi.spyOn(StatementSync.prototype, 'get')
  const many = vi.spyOn(StatementSync.prototype, 'all')
  const reading = await reopened.readTerminalRegionReading('target')
  const bodies = [...one.mock.results.map(result => result.value), ...many.mock.results.flatMap(result => result.value)]
    .filter(row => typeof row?.body === 'string').map(row => row.body)
  one.mockRestore()
  many.mockRestore()
  expect(reading).toEqual(record)
  expect(bodies.map(body => JSON.parse(body))).toEqual([record])
  const observer = new DatabaseSync(owner.databasePath, { readOnly: true })
  try {
    expect(observer.prepare('SELECT name FROM read_test_changes').all()).toEqual([{ name: 'target' }])
    expect(observer.prepare("SELECT count(*) AS count FROM document_rows WHERE scope = 'terminalReading'").get()?.count).toBe(count + 1)
    expect(observer.prepare("SELECT length(body) AS bytes FROM document_rows WHERE scope = 'terminalReading' AND name = 'target'").get()?.bytes).toBeLessThan(400)
  } finally { observer.close() }
  expect(await readDocument(owner)).toEqual(decoded(draft))
})

it('reads only confirmed Survey collection IDs for Inbox migration and rejects an unknown collection', async () => {
  const { path } = await fixture()
  const storage = new WorkbenchUserStateStore(path)
  await expect(storage.readSurveyZoneIds()).rejects.toThrow()
  const document = JSON.parse(value('Keep this draft'))
  document.state.surveyCollectedZones = { research: true }
  const saving = storage.write(JSON.stringify(document))
  const collected = storage.readSurveyZoneIds()
  await saving
  expect(await collected).toEqual(new Set(['research']))
  expect((await readDocument(storage)).state.agentComposerDrafts).toEqual(document.state.agentComposerDrafts)
  const stale = new WorkbenchUserStateStore(path)
  await stale.read()
  await storage.write(value('New version'))
  await expect(stale.readSurveyZoneIds()).rejects.toThrow()
  document.state.surveyCollectedZones = { research: 'unconfirmed' }
  await storage.write(JSON.stringify(document))
  await expect(storage.readSurveyZoneIds()).rejects.toThrow()
})
