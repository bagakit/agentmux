import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { hashRecoveryFile } from '@agentmux/core'
import { ContextStore } from '../src/context/store.js'
import { createHostContextStorageRecoverySource } from '../src/context/storage-recovery.js'

const source = { adapterId: 'synthetic', accountId: 'person', channelId: 'room' }
const target = { spaceId: 'mote', zoneId: 'home', expectedResource: { hostId: 'local', workspaceId: 'homes', workspacePath: '/synthetic' } }
const cleanup: string[] = []

afterEach(() => {
  for (const root of cleanup.splice(0)) rmSync(root, { recursive: true, force: true })
})

function root() {
  const value = mkdtempSync(join(tmpdir(), 'mote-context-storage-'))
  cleanup.push(value)
  return value
}

function initialize(path: string) {
  const store = new ContextStore(path)
  store.sources.configure({ source, enabled: true, retention: 'full' })
  const db = new DatabaseSync(path)
  db.prepare('INSERT INTO signals(seq,source,native,data) VALUES (?,?,?,?)')
    .run(1, JSON.stringify(source), 'message-1', JSON.stringify({ id: 'message-1', kind: 'text', senderId: 'sender', at: 1, text: 'synthetic' }))
  db.prepare('INSERT INTO past_signals(seq,source,data) VALUES (?,?,?)')
    .run(2, JSON.stringify(source), JSON.stringify({ id: 'message-1', kind: 'text', senderId: 'sender', at: 1, text: 'old version' }))
  db.close()
  return store
}

it('preserves a used namespace and refuses a missing or replaced database', () => {
  const path = join(root(), 'user-context.sqlite')
  const store = initialize(path)
  const before = store.inspectStorage()
  store.close()
  const identity = readFileSync(path + '.sqlite-identity', 'utf8').trim()
  expect(identity).toMatch(/^[A-Za-z0-9_-]+$/u)
  expect(before.facts).toMatchObject({ signals: 1, pastSignals: 1 })

  rmSync(path)
  new DatabaseSync(path).close()
  expect(() => new ContextStore(path).inspectStorage()).toThrow(/unconfirmed/i)

  writeFileSync(path, 'not a database')
  expect(() => new ContextStore(path).inspectStorage()).toThrow()
})

it('migrates a legacy Context database without losing its source rows', () => {
  const path = join(root(), 'legacy.sqlite')
  const legacy = new DatabaseSync(path)
  legacy.exec(`CREATE TABLE channels(source TEXT PRIMARY KEY);
    INSERT INTO channels(source) VALUES ('synthetic');
    CREATE TABLE subscriptions(id TEXT PRIMARY KEY, target TEXT NOT NULL, mote TEXT NOT NULL,
      source TEXT NOT NULL, grant_json TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, reviewed INTEGER NOT NULL DEFAULT 0);
    INSERT INTO subscriptions(id,target,mote,source,grant_json) VALUES
      ('subscription-1','${JSON.stringify(target)}','mote','synthetic','{}')`)
  legacy.close()

  const store = new ContextStore(path)
  store.inspectStorage()
  const db = new DatabaseSync(path, { readOnly: true })
  expect(db.prepare('SELECT count(*) AS count FROM channels').get()?.count).toBe(1)
  expect(db.prepare('SELECT count(*) AS count FROM subscriptions').get()?.count).toBe(1)
  expect(Number(db.prepare('PRAGMA application_id').get()?.application_id)).toBe(0x414d5543)
  expect(Number(db.prepare('PRAGMA user_version').get()?.user_version)).toBe(1)
  expect(db.prepare('SELECT incarnation FROM context_identity').get()?.incarnation).toBeTruthy()
  db.close()
  expect(store.inspectStorage().facts.subscriptions).toBe(1)
  store.close()
})

it('measures synthetic storage and compacts without deleting revoked or historical facts', () => {
  const path = join(root(), 'cost.sqlite')
  const store = initialize(path)
  const db = new DatabaseSync(path)
  db.exec(`INSERT INTO subscriptions(id,target,mote,source,grant_json,active,reviewed)
    VALUES ('revoked','${JSON.stringify(target)}','mote','${JSON.stringify(source)}','{}',0,1);
    INSERT INTO actions(id,subscription,body,status) VALUES ('operation','revoked','synthetic','revoked');
    INSERT INTO context_delivery(subscription,receiving,revision) VALUES ('revoked',0,3);`)
  const insert = db.prepare('INSERT INTO personal_signals(seq,source,native,data) VALUES (?,?,?,?)')
  for (let sequence = 3; sequence <= 2002; sequence++)
    insert.run(sequence, JSON.stringify(source), `personal-${sequence}`, JSON.stringify({ id: `personal-${sequence}`, kind: 'text', senderId: 'sender', at: sequence, text: 'x'.repeat(120) }))
  db.close()

  const before = store.inspectStorage()
  expect(before.bytes).toBeGreaterThan(0)
  expect(before.facts).toMatchObject({ signals: 1, personalSignals: 2000, pastSignals: 1, actions: 1, deliveries: 1 })
  expect(store.inspectStorage(1).overQuota).toBe(true)
  expect(() => store.ensureStorageQuota(1)).toThrow(/over quota/i)
  const compacted = store.compactStorage()
  expect(compacted.after.facts).toEqual(before.facts)
  expect(compacted.after.overQuota).toBe(false)
  const queryPlan = new DatabaseSync(path, { readOnly: true }).prepare(
    'EXPLAIN QUERY PLAN SELECT seq,data FROM signals WHERE source=? AND seq>? ORDER BY seq LIMIT ?'
  ).all(JSON.stringify(source), 0, 11)
  expect(queryPlan.some(row => String(row.detail).includes('by_channel'))).toBe(true)
  store.close()

  const constrained = new ContextStore(path, 1)
  const access = constrained.sources.access(source)
  try {
    constrained.append(
      { source, generation: access.generation, retention: access.retention },
      null,
      { cursor: 'blocked', more: false, events: [] }
    )
    throw new Error('The quota guard did not block the collection commit.')
  } catch (error) {
    expect(error).toMatchObject({ code: 'CONTEXT_STORAGE_QUOTA_EXCEEDED' })
  }
  expect(constrained.inspectStorage().facts).toEqual(before.facts)
  constrained.close()
}, 30000)

it('captures both Host Context databases and reports a later missing member', async () => {
  const directory = root()
  const contextPath = join(directory, 'user-context.sqlite')
  const store = initialize(contextPath)
  const threadsPath = join(directory, 'mote-schedule-threads.sqlite')
  const threads = new DatabaseSync(threadsPath)
  threads.exec('CREATE TABLE threads(id TEXT PRIMARY KEY, body TEXT NOT NULL)')
  threads.close()
  store.close()

  const source = createHostContextStorageRecoverySource(directory)
  const capture = await source.capture(join(directory, 'capture-1'))
  expect(capture.members.map(member => member.id).sort()).toEqual(['mote-schedule-threads.sqlite', 'user-context.sqlite', 'user-context.sqlite.sqlite-identity'])

  const contextMember = capture.members.find(member => member.id === 'user-context.sqlite')!
  rmSync(contextPath)
  const digest = await hashRecoveryFile(contextMember.file)
  await expect(source.restoreMissing!({ ...contextMember, sha256: digest.sha256, operationId: 'restore-context' })).resolves.toBe('restored')
  const restored = new DatabaseSync(contextPath, { readOnly: true })
  expect(restored.prepare('SELECT count(*) AS count FROM signals').get()?.count).toBe(1)
  restored.close()
  writeFileSync(contextPath, 'present-conflict')
  await expect(source.restoreMissing!({ ...contextMember, sha256: digest.sha256, operationId: 'conflict-context' })).resolves.toBe('conflict')
  expect(readFileSync(contextPath, 'utf8')).toBe('present-conflict')

  rmSync(threadsPath)
  const second = await source.capture(join(directory, 'capture-2'))
  expect(second.gaps).toEqual(expect.arrayContaining([
    expect.objectContaining({ memberId: 'mote-schedule-threads.sqlite', code: 'RECOVERY_SOURCE_MEMBER_MISSING' })
  ]))
})
