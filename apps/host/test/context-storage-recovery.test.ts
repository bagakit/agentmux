import { DatabaseSync, StatementSync } from 'node:sqlite'
import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import { AgentMuxStorageRecovery } from '@agentmux/core/storage-recovery'
import { mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { hashRecoveryFile } from '@agentmux/core'
import type { ContextSignal } from '@agentmux/core'
import { ContextStore } from '../src/context/store.js'
import { createHostContextStorageRecoverySource } from '../src/context/storage-recovery.js'
import { ContextMux } from '../src/context/amux/index.js'
import { HookRunner } from '../src/automation-hook-runner.js'
import { scopeKey } from '../src/automation-hook-journal.js'

vi.mock('node:fs/promises', async original => ({ ...await original<typeof import('node:fs/promises')>() }))
vi.mock('node:fs', async original => ({ ...await original<typeof import('node:fs')>() }))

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

const deleted = (id: string): ContextSignal => ({ id, kind: 'text', senderId: 'sender', at: 2, text: '', deleted: true })
const live = (id: string): ContextSignal => ({ id, kind: 'text', senderId: 'sender', at: 2, text: 'new' })

it('preserves a used namespace and refuses a missing or replaced database', () => {
  const path = join(root(), 'user-context.sqlite')
  const store = initialize(path)
  const before = store.inspectStorage()
  store.close()
  const identity = readFileSync(path + '.sqlite-identity', 'utf8').trim()
  expect(identity).toMatch(/^[A-Za-z0-9_-]+$/u)
  expect(before.facts).toMatchObject({ signals: 1, pastSignals: 1 })

  rmSync(path)
  expect(() => new ContextStore(path).inspectStorage()).toThrow(/missing/i)
  expect(statSync(path,{throwIfNoEntry:false})).toBeUndefined()

  writeFileSync(path, 'not a database')
  expect(() => new ContextStore(path).inspectStorage()).toThrow()
})

it('refuses an initialized database when its external identity file is missing', () => {
  const path = join(root(), 'missing-identity.sqlite')
  const store = initialize(path)
  store.close()
  rmSync(path + '.sqlite-identity')

  expect(() => new ContextStore(path).inspectStorage()).toThrow(/identity/i)
  expect(statSync(path + '.sqlite-identity',{throwIfNoEntry:false})).toBeUndefined()
  const database = new DatabaseSync(path,{readOnly:true})
  expect(database.prepare('SELECT count(*) AS count FROM signals').get()?.count).toBe(1)
  database.close()
})

function interruptCreation(path: string) {
  const publication = vi.spyOn(fs, 'linkSync').mockImplementationOnce(() => { throw Error('publication interrupted') })
  try { expect(() => new ContextStore(path).inspectStorage()).toThrow('publication interrupted') }
  finally { publication.mockRestore() }
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    expect(db.prepare('SELECT name FROM sqlite_schema').all()).toEqual([{ name: 'context_creation' }])
    const identity = db.prepare('SELECT incarnation FROM context_creation').get()?.incarnation
    expect(identity).toMatch(/^[a-f0-9]{32}$/u)
    return String(identity)
  } finally { db.close() }
}

it('continues the original creation after failed publication and directory sync without trusting staging bytes', () => {
  const directory = root(), path = join(directory, 'user-context.sqlite')
  const identity = interruptCreation(path)
  const target = path + '.sqlite-identity'
  writeFileSync(`${target}.${identity}.creating`, 'stale bytes')
  const sync = vi.spyOn(fs, 'fsyncSync').mockImplementationOnce(() => { throw Error('directory sync interrupted') })
  try {
    expect(() => new ContextStore(path).inspectStorage()).toThrow('directory sync interrupted')
    expect(readFileSync(target, 'utf8').trim()).toBe(identity)
    const resumed = new ContextStore(path)
    try { expect(resumed.sources.configure({ source, enabled: true, retention: 'full' }).enabled).toBe(true) }
    finally { resumed.close() }
    expect(sync).toHaveBeenCalledTimes(2)
  } finally { sync.mockRestore() }
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    expect(db.prepare('SELECT incarnation FROM context_identity').all()).toEqual([{ incarnation: identity }])
    expect(db.prepare('SELECT source FROM personal_sources').all()).toEqual([{ source: JSON.stringify(source) }])
    expect(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='context_creation'").get()).toBeUndefined()
  } finally { db.close() }
  expect(fs.readdirSync(directory).sort()).toEqual(['user-context.sqlite', 'user-context.sqlite.sqlite-identity'])
})

it('cannot resume a copied creation, a conflicting sidecar or an intent mixed with business tables', () => {
  const directory = root(), path = join(directory, 'user-context.sqlite')
  interruptCreation(path)
  const copy = join(directory, 'copy.sqlite')
  fs.copyFileSync(path, copy)
  expect(() => new ContextStore(copy).inspectStorage()).toThrow(/identity/i)
  expect(fs.existsSync(copy + '.sqlite-identity')).toBe(false)

  writeFileSync(path + '.sqlite-identity', 'somebody_else')
  expect(() => new ContextStore(path).inspectStorage()).toThrow(/identity/i)
  expect(readFileSync(path + '.sqlite-identity', 'utf8')).toBe('somebody_else')
  rmSync(path + '.sqlite-identity')
  const mixed = new DatabaseSync(path)
  try { mixed.exec('CREATE TABLE channels(source TEXT PRIMARY KEY)') } finally { mixed.close() }
  expect(() => new ContextStore(path).inspectStorage()).toThrow(/identity/i)
  expect(fs.existsSync(path + '.sqlite-identity')).toBe(false)
})

it('refuses a staging file presented as the published identity through a symlink', () => {
  const path = join(root(), 'user-context.sqlite'), file = path + '.sqlite-identity'
  const identity = interruptCreation(path), stage = `${file}.${identity}.creating`
  writeFileSync(stage, identity)
  fs.symlinkSync(stage, file)
  expect(() => new ContextStore(path).inspectStorage()).toThrow(/identity/i)
  expect(readFileSync(file, 'utf8')).toBe(identity)
  rmSync(file)
  const resumed = new ContextStore(path)
  try { expect(resumed.inspectStorage().facts.subscriptions).toBe(0) } finally { resumed.close() }
  expect(fs.lstatSync(file).isFile()).toBe(true)
  expect(readFileSync(file, 'utf8').trim()).toBe(identity)
})

it('does not replace an identity published after the preflight', () => {
  const path = join(root(), 'user-context.sqlite'), file = path + '.sqlite-identity'
  const write = fs.writeFileSync
  const race = vi.spyOn(fs, 'writeFileSync').mockImplementationOnce((name, bytes, options) => {
    write(name, bytes, options)
    write(file, 'other_owner', { flag: 'wx' })
  })
  try { expect(() => new ContextStore(path).inspectStorage()).toThrow(/identity/i) }
  finally { race.mockRestore() }
  expect(readFileSync(file, 'utf8')).toBe('other_owner')
  expect(() => new ContextStore(path).inspectStorage()).toThrow(/identity/i)
})

it.each([false, true])('never reissues an initialized identity from a matching temporary file, grant present = %s', granted => {
  const path = join(root(), 'user-context.sqlite'), file = path + '.sqlite-identity'
  const store = new ContextStore(path)
  try {
    if (granted) store.grant({ userId: 'local', subscriptionId: 'kept', source, target }, 'mote')
    else store.inspectStorage()
  } finally { store.close() }
  const value = readFileSync(file, 'utf8')
  renameSync(file, file + '.old.tmp')
  writeFileSync(`${file}.${value.trim()}.creating`, value)
  expect(() => new ContextStore(path).inspectStorage()).toThrow(/identity/i)
  expect(fs.existsSync(file)).toBe(false)
  renameSync(file + '.old.tmp', file)
  const reopened = new ContextStore(path)
  try { expect(reopened.inspectStorage().facts.subscriptions).toBe(Number(granted)) }
  finally { reopened.close() }
})

it('marks incomplete Context backups on the first capture and refuses a pending or mismatched restore', async () => {
  const directory = root(), path = join(directory, 'user-context.sqlite'), file = path + '.sqlite-identity'
  const identity = interruptCreation(path)
  const capture = (name: string) => createHostContextStorageRecoverySource(directory).capture(join(directory, name))
  writeFileSync(file, identity)
  const cut = await capture('interrupted')
  expect(cut.gaps).toContainEqual({ sourceId: 'host.context', memberId: 'user-context.sqlite', code: 'RECOVERY_SOURCE_UNAVAILABLE' })
  const store = initialize(path)
  store.close()
  const full = await capture('complete')
  expect(full.gaps).toEqual([])
  rmSync(file)
  expect((await capture('missing')).gaps).toContainEqual({ sourceId: 'host.context', memberId: 'user-context.sqlite.sqlite-identity', code: 'RECOVERY_SOURCE_MEMBER_MISSING' })
  writeFileSync(file, 'somebody_else')
  const conflict = await capture('conflicting')
  expect(conflict.gaps).toContainEqual({ sourceId: 'host.context', memberId: 'user-context.sqlite.sqlite-identity', code: 'RECOVERY_SOURCE_CHANGED' })
  rmSync(file)
  const recovery = createHostContextStorageRecoverySource(directory)
  const other = conflict.members.find(item => item.id === 'user-context.sqlite.sqlite-identity')!
  const { sha256 } = await hashRecoveryFile(other.file)
  await expect(recovery.restoreMissing!({ ...other, sha256, operationId: 'restore' })).resolves.toBe('conflict')
  expect(fs.existsSync(file)).toBe(false)
  writeFileSync(file, 'somebody_else')
  rmSync(path)
  for (const original of [full, cut]) {
    const member = original.members.find(item => item.id === 'user-context.sqlite')!
    const digest = await hashRecoveryFile(member.file)
    await expect(recovery.restoreMissing!({ ...member, sha256: digest.sha256, operationId: 'restore' })).resolves.toBe('conflict')
    expect(fs.existsSync(path)).toBe(false)
    rmSync(file, { force: true })
  }
})

it('restores an identity only against a matching database and can restore the complete pair', async () => {
  const directory = root(), path = join(directory, 'user-context.sqlite'), file = path + '.sqlite-identity'
  const store = initialize(path)
  store.close()
  const recovery = createHostContextStorageRecoverySource(directory)
  const capture = await recovery.capture(join(directory, 'complete'))
  const restore = async (id: string) => {
    const member = capture.members.find(item => item.id === id)!
    const { sha256 } = await hashRecoveryFile(member.file)
    return recovery.restoreMissing!({ ...member, sha256, operationId: 'restore' })
  }
  const original = readFileSync(file, 'utf8')
  rmSync(path)
  rmSync(file)
  expect(await restore('user-context.sqlite.sqlite-identity')).toBe('conflict')
  expect(fs.existsSync(file)).toBe(false)
  expect(await restore('user-context.sqlite')).toBe('restored')
  expect(await restore('user-context.sqlite.sqlite-identity')).toBe('restored')
  expect(readFileSync(file, 'utf8')).toBe(original)
  const reopened = new ContextStore(path)
  try { expect(reopened.inspectStorage().facts.signals).toBe(1) } finally { reopened.close() }
})

it('keeps the reused database identity when its live namespace changes between backup members', async () => {
  const directory = root(), path = join(directory, 'user-context.sqlite'), file = path + '.sqlite-identity'
  const other = join(root(), 'user-context.sqlite')
  initialize(path).close()
  initialize(other).close()
  const recovery = createHostContextStorageRecoverySource(directory)
  const first = await recovery.capture(join(directory, 'first'))
  const database = first.members.find(item => item.target === path)!
  const retained = { ...await hashRecoveryFile(database.file), capturedAt: database.capturedAt }
  const reuse = async (member: { target: string }, revision: string) =>
    member.target === path && revision === database.revision ? retained : undefined
  const stable = await recovery.captureIncremental!(join(directory, 'stable'), reuse, true)
  expect(stable.members.find(item => item.target === path)).toMatchObject(retained)
  expect(stable.gaps).toEqual([])
  let swapped = false
  const original = fsp.lstat
  const replace = vi.spyOn(fsp, 'lstat').mockImplementation(async (target, options) => {
    if (!swapped && target === file) {
      swapped = true
      renameSync(other, path)
      renameSync(other + '.sqlite-identity', file)
    }
    return original(target, options)
  })
  try {
    const cut = await recovery.captureIncremental!(join(directory, 'changing'), reuse, true)
    expect(swapped).toBe(true)
    expect(cut.members.find(item => item.target === path)).toMatchObject(retained)
    expect(cut.gaps).toContainEqual({ sourceId: 'host.context', memberId: 'user-context.sqlite.sqlite-identity', code: 'RECOVERY_SOURCE_CHANGED' })
  } finally { replace.mockRestore() }
  expect((await recovery.capture(join(directory, 'next'))).gaps).toEqual([])
})

it('never republishes raw grants if an existing target vanishes during restore', async () => {
  const directory = root(), path = join(directory, 'user-context.sqlite')
  const store = initialize(path)
  store.grant({ userId: 'local', subscriptionId: 'old', source, target }, 'mote')
  const recovery = createHostContextStorageRecoverySource(directory)
  const capture = await recovery.capture(join(directory, 'backup'))
  const member = capture.members.find(entry => entry.target === path)!
  const { sha256 } = await hashRecoveryFile(member.file)
  store.revoke('old')
  store.close()
  const original = fsp.open
  let removed = false
  const disappear = vi.spyOn(fsp, 'open').mockImplementation(async (target, flags, mode) => {
    if (!removed && target === path) {
      removed = true
      rmSync(path)
    }
    return original(target, flags, mode)
  })
  try {
    const result = await recovery.restoreMissing!({ ...member, sha256, operationId: 'restore' })
    expect(removed).toBe(true)
    if (!fs.existsSync(path)) expect(result).toBe('conflict')
    else {
      const recovered = new ContextStore(path)
      try {
        expect(recovered.get('old').subscription.active).toBe(false)
        expect(recovered.sources.info(source).enabled).toBe(false)
      } finally { recovered.close() }
    }
  } finally { disappear.mockRestore() }
})

it.each([false,true])('expires search cursors after a formal restore reuses a sequence and policy generation (searched before capture %s)', async searched => {
  const directory = root(), path = join(directory, 'user-context.sqlite')
  const recovery = new AgentMuxStorageRecovery(join(root(),'recovery'), 'local', [createHostContextStorageRecoverySource(directory)])
  const policy = { source, enabled: true, retention: 'full' } as const
  const input = { sources: [source], text: 'new', limit: 1 }
  const project = () => undefined
  const operationId = 'restore-search'
  const store = new ContextStore(path)
  try {
    store.sources.configure(policy)
    store.append(store.sources.access(source),null,{ cursor: 'start', more: false, events: [{ ...live('center'), at: 20 }] })
    if (searched) expect(store.search(input,project).checked).toBe(1)
    const original = new DatabaseSync(path,{ readOnly: true })
    try {
      expect(!!original.prepare("SELECT 1 FROM sqlite_schema WHERE name='personal_search_epoch'").get()).toBe(searched)
    } finally { original.close() }
    const { generationId, manifestHash } = await recovery.capture()
    store.sources.configure({ ...policy, enabled: false })
    store.sources.configure(policy)
    const access = store.sources.access(source)
    store.append(access,'start',{ cursor: 'page', more: false, events: [{ ...live('older'), at: 10 }] })
    const page = store.search(input,project)
    const cursor = page.next!
    const sameRow = { ...page.items[0]!.ref, expectedVersion: page.items[0]!.version }
    const previous = store.search({ ...input, cursor },project).items[0]!
    expect(cursor).toMatchObject({ at: 20, sequence: 1 })
    expect(store.search({ ...input, cursor },project).items[0]?.ref.sequence).toBe(2)
    store.close()
    rmSync(path)
    expect((await recovery.restorePreflight({ operationId, generationId, manifestHash })).state).toBe('prepared')
    expect((await recovery.restoreApply(operationId)).state).toBe('complete')
    const recovered = new ContextStore(path)
    try {
      expect(recovered.sources.info(source).enabled).toBe(false)
      recovered.sources.configure(policy)
      const restoredAccess = recovered.sources.access(source)
      expect(restoredAccess.generation).toBe(access.generation)
      recovered.append(restoredAccess,'start',{ cursor: 'page', more: false, events: [{ ...live('newer'), at: 30 }] })
      expect(() => recovered.item(sameRow)).toThrow(/refresh/i)
      expect(() => recovered.history({ source, recent: true, order: 'sent', anchor: previous.ref.sequence,
        expectedVersion: previous.version })).toThrow(/refresh/i)
      expect(() => recovered.search({ ...input, cursor },project)).toThrow(/refresh/i)
      const fresh = recovered.search(input,project)
      expect(() => recovered.item(sameRow)).toThrow(/refresh/i)
      expect(recovered.item({ ...fresh.items[0]!.ref, expectedVersion: fresh.items[0]!.version }).event.id).toBe('newer')
      expect(fresh.items).toMatchObject([{ at: 30, ref: { sequence: 2 } }])
      expect(recovered.search({ ...input, cursor: fresh.next! },project).items).toMatchObject([{ at: 20, ref: { sequence: 1 } }])
    } finally { recovered.close() }
  } finally {
    if (!store.signal.aborted) store.close()
    await recovery.dispose()
  }
})

it('finishes the same restore after losing the database publication receipt without reviving grants', async () => {
  const directory = root(), path = join(directory, 'user-context.sqlite'), file = path + '.sqlite-identity'
  const store = initialize(path)
  store.grant({ userId: 'local', subscriptionId: 'old', source, target }, 'mote')
  const location = join(root(), 'recovery')
  const original = readFileSync(file, 'utf8')
  const recovery = createHostContextStorageRecoverySource(directory)
  const owner = new AgentMuxStorageRecovery(location, 'local', [recovery])
  const operationId = 'restore-context'
  try {
    const { generationId, manifestHash } = await owner.capture()
    store.revoke('old')
    store.close()
    rmSync(path)
    rmSync(file)
    const plan = await owner.restorePreflight({ operationId, generationId, manifestHash })
    expect(plan.state).toBe('prepared')
    const publish = recovery.restoreMissing!
    recovery.restoreMissing = vi.fn(publish).mockImplementationOnce(async member => {
      const result = await publish(member)
      if (member.target === path && result === 'restored') throw Object.assign(Error('lost publication receipt'), { code: 'EIO' })
      return result
    })
    const first = await owner.restoreApply(operationId)
    expect(first).toMatchObject({ state: 'unknown', items: [{ code: 'EIO' }, {}] })
    expect(fs.existsSync(path)).toBe(true)
    expect(fs.existsSync(file)).toBe(false)
  } finally { await owner.dispose() }
  const cold = new AgentMuxStorageRecovery(location, 'local', [createHostContextStorageRecoverySource(directory)])
  try {
    const result = await cold.restoreApply(operationId)
    expect(result.state).toBe('complete')
    expect(readFileSync(file, 'utf8')).toBe(original)
    const recovered = new ContextStore(path)
    try {
      expect(recovered.get('old').subscription.active).toBe(false)
      expect(recovered.sources.info(source).enabled).toBe(false)
    } finally { recovered.close() }
  } finally { await cold.dispose() }
})

function saveThreads(directory: string) {
  const path = join(directory, 'mote-schedule-threads.sqlite')
  const db = new DatabaseSync(path)
  try {
    db.exec('CREATE TABLE threads(id TEXT PRIMARY KEY, body TEXT NOT NULL)')
    db.prepare('INSERT INTO threads VALUES (?,?)').run('original', JSON.stringify({ sessionId: 'kept-session' }))
  }
  finally { db.close() }
  return path
}

function verifyThreads(path: string) {
  const db = new DatabaseSync(path, { readOnly: true })
  try { expect(db.prepare('SELECT body FROM threads WHERE id=?').get('original')?.body).toBe(JSON.stringify({ sessionId: 'kept-session' })) }
  finally { db.close() }
}

it.each(['database removed', 'database replaced', 'identity removed', 'identity replaced'])(
  'rechecks the surviving Context member at apply after %s and retains independent thread recovery', async change => {
    const directory = root(), path = join(directory, 'user-context.sqlite'), file = path + '.sqlite-identity'
    initialize(path).close()
    const threads = saveThreads(directory)
    const recovery = new AgentMuxStorageRecovery(join(root(), 'recovery'), 'local', [createHostContextStorageRecoverySource(directory)])
    try {
      const { generationId, manifestHash } = await recovery.capture()
      const [missing, surviving] = change.startsWith('database') ? [file, path] as const : [path, file] as const
      rmSync(missing)
      rmSync(threads)
      const operationId = 'pair-recheck'
      expect((await recovery.restorePreflight({ operationId, generationId, manifestHash })).state).toBe('prepared')
      rmSync(surviving)
      if (change.endsWith('replaced')) {
        const other = join(root(), 'user-context.sqlite')
        initialize(other).close()
        renameSync(surviving === path ? other : other + '.sqlite-identity', surviving)
      }
      const replacement = fs.existsSync(surviving) ? await hashRecoveryFile(surviving) : null
      const result = await recovery.restoreApply(operationId)
      expect(result.state).toBe('unknown')
      expect(result.items).toContainEqual(expect.objectContaining({ state: 'unknown', code: 'RECOVERY_SOURCE_CHANGED' }))
      expect(fs.existsSync(missing)).toBe(false)
      expect(fs.existsSync(surviving) ? await hashRecoveryFile(surviving) : null).toEqual(replacement)
      verifyThreads(threads)
      expect(await recovery.restoreInspect(operationId)).toEqual(result)
    } finally { await recovery.dispose() }
  }
)

it('keeps a missing counterpart unconfirmed when it disappears during publication', async () => {
  const directory = root(), path = join(directory, 'user-context.sqlite'), file = path + '.sqlite-identity'
  initialize(path).close()
  const recovery = new AgentMuxStorageRecovery(join(root(), 'recovery'), 'local', [createHostContextStorageRecoverySource(directory)])
  try {
    const { generationId, manifestHash } = await recovery.capture()
    rmSync(path)
    const operationId = 'publication-race'
    await recovery.restorePreflight({ operationId, generationId, manifestHash })
    const original = fsp.link
    const move = vi.spyOn(fsp, 'link').mockImplementation(async (from, to) => {
      await original(from, to)
      if (to === path) rmSync(file)
    })
    try {
      const result = await recovery.restoreApply(operationId)
      expect(fs.existsSync(file)).toBe(false)
      expect(result.state).toBe('unknown')
      expect((await recovery.restoreApply(operationId)).state).toBe('unknown')
    } finally { move.mockRestore() }
  } finally { await recovery.dispose() }
})

it.each(['database', 'identity'])('restores the missing %s with a healthy counterpart', async missing => {
  const directory = root(), path = join(directory, 'user-context.sqlite'), file = path + '.sqlite-identity'
  initialize(path).close()
  const original = readFileSync(file, 'utf8')
  const recovery = new AgentMuxStorageRecovery(join(root(), 'recovery'), 'local', [createHostContextStorageRecoverySource(directory)])
  try {
    const { generationId, manifestHash } = await recovery.capture()
    rmSync(missing === 'database' ? path : file)
    const operationId = 'single-member'
    expect((await recovery.restorePreflight({ operationId, generationId, manifestHash })).state).toBe('prepared')
    expect((await recovery.restoreApply(operationId)).state).toBe('complete')
    expect(readFileSync(file, 'utf8')).toBe(original)
    const opened = new ContextStore(path)
    try { expect(opened.inspectStorage().facts.signals).toBe(1) } finally { opened.close() }
  } finally { await recovery.dispose() }
})

it.each(['wrong identity', 'invalid identity', 'invalid database', 'threads only'])('preserves independent thread recovery with %s', async scenario => {
  const directory = root(), path = join(directory, 'user-context.sqlite'), file = path + '.sqlite-identity'
  initialize(path).close()
  const threads = saveThreads(directory)
  const recovery = new AgentMuxStorageRecovery(join(root(), 'recovery'), 'local', [createHostContextStorageRecoverySource(directory)])
  try {
    const { generationId, manifestHash } = await recovery.capture()
    const [missing, surviving] = scenario === 'invalid database' ? [file, path] as const : [path, file] as const
    rmSync(missing)
    rmSync(threads)
    const damaged = scenario.startsWith('invalid')
    const value = damaged ? 'invalid bytes!' : 'another_namespace'
    writeFileSync(surviving, value)
    const onlyThreads = scenario === 'threads only'
    const operationId = 'mismatch'
    const thread = { sourceId: 'host.context', memberId: 'mote-schedule-threads.sqlite' }
    const plan = await recovery.restorePreflight({ operationId, generationId, manifestHash, ...(onlyThreads ? { selectors: [thread] } : {}) })
    expect(plan.state).toBe(onlyThreads ? 'prepared' : 'unavailable')
    expect(plan.items).toContainEqual({ ...thread, state: 'missing' })
    const result = await recovery.restoreApply(operationId)
    expect(result.state).toBe(onlyThreads ? 'complete' : 'unavailable')
    if (!onlyThreads) expect(result.items).toContainEqual({
      sourceId: 'host.context', memberId: missing === path ? 'user-context.sqlite' : 'user-context.sqlite.sqlite-identity',
      state: 'unavailable', code: damaged ? 'RECOVERY_SOURCE_UNAVAILABLE' : 'RECOVERY_SOURCE_CHANGED'
    })
    expect(result.items).toContainEqual({ ...thread, state: 'restored' })
    verifyThreads(threads)
    expect(fs.existsSync(missing)).toBe(false)
    expect(readFileSync(surviving, 'utf8')).toBe(value)
  } finally { await recovery.dispose() }
})

it('reopens and retries without rewriting the identity or scanning unrelated history', () => {
  function measure(unrelated: number) {
    const directory = root(), path = join(directory, 'user-context.sqlite'), file = path + '.sqlite-identity'
    const request = { source, createOnly: true, enabled: true, retention: 'full' } as const
    const configure = (input: Parameters<ContextStore['sources']['configure']>[0]) => {
      const store = new ContextStore(path)
      try { return store.sources.configure(input) } finally { store.close() }
    }
    const writes = vi.spyOn(fs, 'writeFileSync')
    const written = () => writes.mock.calls.reduce((sum, [, data]) => sum + Buffer.byteLength(data), 0)
    try {
      const original = configure(request), identity = readFileSync(file, 'utf8')
      const writeBytes = written(), retainedBytes = statSync(file).size
      expect(writeBytes).toBe(Buffer.byteLength(identity))
      expect(retainedBytes).toBe(writeBytes)
      writes.mockClear()
      const db = new DatabaseSync(path)
      try {
        db.prepare('INSERT INTO channels(source) VALUES (?)').run('other')
        db.prepare('INSERT INTO signals(source,native,data) SELECT ?,value,? FROM json_each(?)')
          .run('other', 'x'.repeat(1024), JSON.stringify(Array.from({ length: unrelated }, (_, i) => i)))
      } finally { db.close() }
      const before = statSync(path, { bigint: true })
      const rows = vi.spyOn(StatementSync.prototype, 'all')
      let readRows: number
      try {
        expect(configure(request)).toEqual({ ...original, existing: true })
        readRows = rows.mock.results.reduce((sum, result) => sum + result.value.length, 0)
      } finally { rows.mockRestore() }
      expect(statSync(path, { bigint: true }).mtimeNs).toBe(before.mtimeNs)
      const replayWriteBytes = written()
      expect(replayWriteBytes).toBe(0)
      const edited = configure({ source, enabled: false, retention: 'metadata', expectedRevision: original.revision })
      expect(edited.enabled).toBe(false)
      expect(configure(request)).toEqual({ ...edited, existing: true })
      expect(written()).toBe(0)
      expect(readFileSync(file, 'utf8')).toBe(identity)
      expect(fs.readdirSync(directory).sort()).toEqual(['user-context.sqlite', 'user-context.sqlite.sqlite-identity'])
      return { writeBytes, replayWriteBytes, retainedBytes, readRows }
    } finally { writes.mockRestore() }
  }
  const baseline = measure(0), loaded = measure(3000)
  console.log(JSON.stringify({ probe: 'context-identity-file', baseline, loaded }))
  expect(loaded).toEqual(baseline)
})

it('initializes an existing empty SQLite file without treating it as a recovered database', () => {
  const path = join(root(), 'empty.sqlite')
  const database = new DatabaseSync(path)
  database.close()

  const store = new ContextStore(path)
  expect(store.inspectStorage().facts).toMatchObject({
    signals: 0, personalSignals: 0, pastSignals: 0, subscriptions: 0, actions: 0, deliveries: 0
  })
  expect(statSync(path + '.sqlite-identity').isFile()).toBe(true)
  store.close()
})

it.each([false, true])('migrates a legacy Context database without losing its source rows, publication interrupted = %s', interrupted => {
  const path = join(root(), 'legacy.sqlite')
  const legacy = new DatabaseSync(path)
  legacy.exec(`CREATE TABLE channels(source TEXT PRIMARY KEY);
    INSERT INTO channels(source) VALUES ('synthetic');
    CREATE TABLE subscriptions(id TEXT PRIMARY KEY, target TEXT NOT NULL, mote TEXT NOT NULL,
      source TEXT NOT NULL, grant_json TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, reviewed INTEGER NOT NULL DEFAULT 0);
    INSERT INTO subscriptions(id,target,mote,source,grant_json) VALUES
      ('subscription-1','${JSON.stringify(target)}','mote','synthetic','{}')`)
  legacy.close()

  const file = path + '.sqlite-identity'
  if (interrupted) {
    const sync = vi.spyOn(fs, 'fsyncSync').mockImplementationOnce(() => { throw Error('directory sync interrupted') })
    try { expect(() => new ContextStore(path).inspectStorage()).toThrow('directory sync interrupted') }
    finally { sync.mockRestore() }
  }
  const published = interrupted ? readFileSync(file, 'utf8').trim() : null
  const store = new ContextStore(path)
  store.inspectStorage()
  const db = new DatabaseSync(path, { readOnly: true })
  expect(db.prepare('SELECT count(*) AS count FROM channels').get()?.count).toBe(1)
  expect(db.prepare('SELECT count(*) AS count FROM subscriptions').get()?.count).toBe(1)
  expect(Number(db.prepare('PRAGMA application_id').get()?.application_id)).toBe(0x414d5543)
  expect(Number(db.prepare('PRAGMA user_version').get()?.user_version)).toBe(1)
  const identity = readFileSync(file, 'utf8').trim()
  expect(db.prepare('SELECT incarnation FROM context_identity').get()?.incarnation).toBe(identity)
  if (interrupted) expect(identity).toBe(published)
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
  db.exec('BEGIN')
  const insert = db.prepare('INSERT INTO personal_signals(seq,source,native,data) VALUES (?,?,?,?)')
  for (let sequence = 3; sequence <= 2002; sequence++)
    insert.run(sequence, JSON.stringify(source), `personal-${sequence}`, JSON.stringify({ id: `personal-${sequence}`, kind: 'text', senderId: 'sender', at: sequence, text: 'x'.repeat(120) }))
  db.exec('COMMIT')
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
  const appendAccess = { source, generation: access.generation, retention: access.retention }
  constrained.append(appendAccess,null,{cursor:'empty',more:false,events:[]})
  expect(constrained.sources.checkpoint(source).cursor).toBe('empty')
  constrained.append(appendAccess,'empty',{cursor:'deleted',more:false,events:[deleted('removed')]})
  expect(constrained.sources.checkpoint(source).cursor).toBe('deleted')
  constrained.append(appendAccess,'deleted',{cursor:'mixed',more:false,events:[deleted('removed-2'),live('new')]})
  expect(constrained.sources.checkpoint(source).cursor).toBe('deleted')
  expect(constrained.sources.info(source).issue).toMatch(/quota/i)
  const database = new DatabaseSync(path,{readOnly:true})
  try {
    expect(database.prepare('SELECT count(*) AS count FROM personal_signals WHERE native=?').get('removed-2')?.count).toBe(1)
    expect(database.prepare('SELECT count(*) AS count FROM personal_signals WHERE native=?').get('new')?.count).toBe(0)
  } finally { database.close() }
  constrained.append(appendAccess,'deleted',{cursor:'empty-after-quota',more:false,events:[]})
  expect(constrained.sources.checkpoint(source).cursor).toBe('empty-after-quota')
  expect(constrained.sources.info(source).issue).toBeNull()
  constrained.append(appendAccess,'empty-after-quota',{cursor:'live-only',more:false,events:[live('live-only')]})
  expect(constrained.sources.checkpoint(source).cursor).toBe('empty-after-quota')
  expect(constrained.sources.info(source).issue).toMatch(/quota/i)
  constrained.append(appendAccess,'empty-after-quota',{cursor:'empty-final',more:false,events:[]})
  expect(constrained.sources.checkpoint(source).cursor).toBe('empty-final')
  expect(constrained.sources.info(source).issue).toBeNull()
  expect(constrained.inspectStorage().facts).toMatchObject({
    ...before.facts,
    personalSignals: before.facts.personalSignals + 2
  })
  constrained.close()
}, 30000)

it('rolls back a page that crosses an explicit quota while retaining retractions and cursor recovery', () => {
  const path = join(root(), 'crossing.sqlite')
  const store = initialize(path)
  const before = store.inspectStorage()
  store.close()

  const constrained = new ContextStore(path, before.bytes)
  const access = constrained.sources.access(source)
  const appendAccess = { source, generation: access.generation, retention: access.retention }
  const oversized = { ...live('crossing-live'), text:'x'.repeat(200_000) }
  constrained.append(appendAccess,null,{cursor:'crossing',more:false,events:[oversized]})
  expect(constrained.sources.checkpoint(source)).toMatchObject({cursor:null,issue:expect.stringMatching(/quota/i)})
  expect(constrained.inspectStorage().bytes).toBe(before.bytes)

  const mixed = { ...live('blocked-live'), text:'x'.repeat(200_000) }
  expect(constrained.append(appendAccess,null,{cursor:'mixed',more:false,events:[deleted('crossing-deleted'),mixed]})).toBeUndefined()
  expect(constrained.sources.checkpoint(source)).toMatchObject({cursor:null,issue:expect.stringMatching(/quota/i)})
  const database = new DatabaseSync(path,{readOnly:true})
  try {
    expect(database.prepare('SELECT count(*) AS count FROM personal_signals WHERE native=?').get('crossing-deleted')?.count).toBe(1)
    expect(database.prepare('SELECT count(*) AS count FROM personal_signals WHERE native=?').get('blocked-live')?.count).toBe(0)
  } finally { database.close() }

  expect(constrained.append(appendAccess,null,{cursor:'empty-after-crossing',more:false,events:[]})).toMatchObject({page:{received:0,written:0}})
  expect(constrained.sources.checkpoint(source)).toMatchObject({cursor:'empty-after-crossing',issue:null})
  constrained.close()

  const sharedPath = join(root(), 'shared-crossing.sqlite')
  const sharedStore = initialize(sharedPath)
  const grant = sharedStore.grant({userId:'local',subscriptionId:'shared',source,target},'mote')
  const sharedBefore = sharedStore.inspectStorage()
  sharedStore.close()
  const constrainedShared = new ContextStore(sharedPath,sharedBefore.bytes)
  const sharedAccess = { source, subscriptionId:grant.subscriptionId, deliveryRevision:grant.deliveryRevision ?? 0 }
  constrainedShared.append(sharedAccess,null,{cursor:'shared-crossing',more:false,events:[oversized]})
  expect(constrainedShared.get('shared')).toMatchObject({
    cursor:null, subscription:{issue:expect.stringMatching(/quota/i)}
  })
  const sharedDatabase = new DatabaseSync(sharedPath,{readOnly:true})
  try {
    expect(sharedDatabase.prepare('SELECT count(*) AS count FROM signals WHERE native=?').get('crossing-live')?.count).toBe(0)
  } finally { sharedDatabase.close() }
  constrainedShared.append(sharedAccess,null,{cursor:'shared-empty',more:false,events:[]})
  expect(constrainedShared.get('shared')).toMatchObject({cursor:'shared-empty',subscription:{issue:null}})
  constrainedShared.close()
})

it('validates access, receiving and cursor before writing Context facts', () => {
  const path = join(root(), 'append-guards.sqlite')
  const store = initialize(path)
  const access = store.sources.access(source)
  expect(() => store.append({ source, generation: access.generation + 1, retention: access.retention },null,
    { cursor:'denied-generation',more:false,events:[live('denied-generation')] })).toThrow()
  const paused = store.grant({ userId:'local',subscriptionId:'paused',source,target,receiving:false },'mote')
  expect(() => store.append({ source, subscriptionId:paused.subscriptionId, deliveryRevision:paused.deliveryRevision ?? 0 },null,
    { cursor:'denied-receiving',more:false,events:[live('denied-receiving')] })).toThrow()
  const active = store.grant({ userId:'local',subscriptionId:'active',source,target:{...target,spaceId:'active'} },'mote')
  expect(() => store.append({ source, subscriptionId:active.subscriptionId, deliveryRevision:active.deliveryRevision ?? 0 },'stale',
    { cursor:'denied-cursor',more:false,events:[live('denied-cursor')] })).toThrow()
  const database = new DatabaseSync(path,{readOnly:true})
  try {
    expect(database.prepare('SELECT count(*) AS count FROM signals WHERE native IN (?,?,?)')
      .get('denied-generation','denied-receiving','denied-cursor')?.count).toBe(0)
  } finally { database.close() }
  store.close()
})

it('uses no default quota, keeps control writes available over an explicit quota and avoids inspect counts on append', () => {
  const path = join(root(), 'control.sqlite')
  const store = initialize(path)
  const inspected = vi.spyOn(store,'inspectStorage')
  const access = store.sources.access(source)
  store.append({ source, generation: access.generation, retention: access.retention },null,
    { cursor:'default',more:false,events:[live('default-live')] })
  expect(inspected).not.toHaveBeenCalled()
  store.close()

  const constrained = new ContextStore(path,1)
  const prepared = vi.spyOn(DatabaseSync.prototype,'prepare')
  const constrainedAccess = constrained.sources.access(source)
  prepared.mockClear()
  constrained.append({ source, generation: constrainedAccess.generation, retention: constrainedAccess.retention },'default',
    { cursor:'probe',more:false,events:[] })
  expect(prepared.mock.calls.some(([sql]) => String(sql).includes('SELECT count(*)'))).toBe(false)
  prepared.mockRestore()
  const grant = constrained.grant({ userId:'local',subscriptionId:'control',source,target },'mote')
  const paused = constrained.delivery({target,subscriptionId:'control',receiving:false,expectedRevision:0},'mote')
  expect(paused).toMatchObject({receiving:false,deliveryRevision:1})
  const resumed = constrained.delivery({target,subscriptionId:'control',receiving:true,expectedRevision:1},'mote')
  expect(resumed).toMatchObject({receiving:true,deliveryRevision:2})
  const action = constrained.approve(grant,{ subscriptionId:grant.subscriptionId,operationId:'pending',source,text:'draft' },false)
  expect(action.status).toBe('approved')
  expect(constrained.claim(grant,'pending')).toBe(true)
  constrained.sent(grant,'pending','message')
  constrained.review(grant,1)
  expect(constrained.revoke('control').active).toBe(false)
  expect(constrained.action(constrained.get('control').subscription,'pending').status).toBe('sent')
  constrained.close()
})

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

it('restores a missing Context database without reviving old grants or Hook authority', async () => {
  const directory = root()
  const contextPath = join(directory, 'user-context.sqlite')
  const store = initialize(contextPath)
  const grant = store.grant({ userId:'local',subscriptionId:'old-active',source,target },'mote')
  const database = new DatabaseSync(contextPath)
  database.exec(`
    CREATE TABLE context_ready(
      id INTEGER PRIMARY KEY, scope TEXT NOT NULL, at INTEGER NOT NULL, subscription TEXT NOT NULL,
      schedule TEXT NOT NULL, submission TEXT NOT NULL, through INTEGER NOT NULL);
    CREATE TABLE context_hooks(subscription TEXT PRIMARY KEY, through INTEGER NOT NULL);
    INSERT INTO context_hooks VALUES ('old-active',1);
    CREATE TABLE hook_watches(subscription TEXT PRIMARY KEY, since INTEGER NOT NULL, cursor TEXT, more INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL, issue TEXT);
    INSERT INTO hook_watches(subscription,since,due) VALUES ('old-active',1,0);
    CREATE TABLE hook_rules(id TEXT PRIMARY KEY, subscription TEXT NOT NULL, event TEXT NOT NULL,
      body TEXT NOT NULL, start INTEGER NOT NULL, managed INTEGER NOT NULL);
    CREATE TABLE hook_delegates(subscription TEXT PRIMARY KEY);
    CREATE TABLE hook_observation(subscription TEXT PRIMARY KEY, scope TEXT NOT NULL);
    INSERT INTO hook_delegates VALUES ('old-active');
    CREATE TABLE hook_batches(id INTEGER PRIMARY KEY, rule TEXT NOT NULL, event TEXT NOT NULL,
      revision INTEGER NOT NULL, status TEXT NOT NULL, due INTEGER NOT NULL, size INTEGER NOT NULL,
      threadId TEXT, agentSessionId TEXT, issue TEXT);
    INSERT INTO context_ready(id,scope,at,subscription,schedule,submission,through)
      VALUES (7,'scope',10,'old-active','rule','operation',1);
    INSERT INTO hook_batches(id,rule,event,revision,status,due,size,threadId,agentSessionId)
      VALUES (7,'rule','group',1,'unknown',0,1,'thread-1','agent-1');
  `)
  database.prepare('INSERT INTO actions(id,subscription,body,status) VALUES (?,?,?,?)')
    .run('pending-operation','old-active','draft','unknown')
  database.close()

  const recoverySource = createHostContextStorageRecoverySource(directory)
  const capture = await recoverySource.capture(join(directory,'capture-before-revoke'))
  const member = capture.members.find(item => item.id === 'user-context.sqlite')!
  store.revoke('old-active')
  store.close()
  rmSync(contextPath)
  const digest = await hashRecoveryFile(member.file)
  await expect(recoverySource.restoreMissing!({ ...member, sha256:digest.sha256, operationId:'restore-old-context' })).resolves.toBe('restored')

  const recovered = new ContextStore(contextPath)
  expect(recovered.get('old-active').subscription.active).toBe(false)
  expect(recovered.action(recovered.get('old-active').subscription,'pending-operation').status).toBe('unknown')
  const restored = new DatabaseSync(contextPath,{readOnly:true})
  try {
    expect(restored.prepare('SELECT count(*) AS count FROM context_hooks').get()?.count).toBe(0)
    expect(restored.prepare('SELECT count(*) AS count FROM hook_watches').get()?.count).toBe(0)
    expect(restored.prepare('SELECT status,due,threadId,agentSessionId FROM hook_batches WHERE id=7').get())
      .toMatchObject({status:'unknown',due:0,threadId:'thread-1',agentSessionId:'agent-1'})
  } finally { restored.close() }
  const rules = recovered.hooks.rules!
  expect(rules.submitted(0).map(batch => batch.id)).toContain(7)
  rules.finish(7,'accepted',{threadId:'thread-1',agentSessionId:'agent-1'})
  expect(rules.execution(7)?.status).toBe('accepted')
  expect(recovered.sources.info(source)).toMatchObject({
    enabled:false, issue:expect.stringContaining('current user confirmation')
  })
  const confirmed = recovered.sources.configure({source,enabled:true,retention:'metadata',continuous:false})
  expect(confirmed).toMatchObject({enabled:true,retention:'metadata',issue:null})
  expect(confirmed).not.toHaveProperty('continuous')
  const access = recovered.sources.access(source)
  recovered.append({source,generation:access.generation,retention:access.retention},null,
    {cursor:'manual',more:false,events:[live('manual') as ContextSignal]})
  expect(recovered.item({source,sequence:2}).event).toMatchObject({id:'manual'})
  recovered.close()
})

it('restores submitted receipts for reconcile-only polling and supports re-confirm plus manual collection', async () => {
  const directory = root()
  const contextPath = join(directory, 'user-context.sqlite')
  const store = new ContextStore(contextPath)
  store.sources.configure({ source, enabled:true, retention:'full' })
  store.append(store.sources.access(source),null,{
    cursor:'1', more:false, events:[{ id:'before', kind:'text', senderId:'sender', at:1, text:'before' }]
  })
  const collect = vi.fn().mockResolvedValue({ cursor:'2', more:false, events:[{ id:'after', kind:'text', senderId:'sender', at:2, text:'after' }] })
  const channels = [{
    adapterId:source.adapterId, capabilities:['automation'] as const,
    account:async()=>source.accountId,
    collect
  }]
  const person = { assertCurrent:async()=>{} }
  const open = (reopenedStore:ContextStore) => new ContextMux({
    path:contextPath, channels, authorize:async()=>target.spaceId, profile:async()=>undefined
  },reopenedStore)
  const owner = open(store)
  const subscription = await owner.call('context.subscribe',{userId:'local',subscriptionId:'submitted',source,target},person)
  store.hooks.set({
    target, subscriptionId:subscription.subscriptionId, enabled:true,
    rule:{event:'group',thread:'reuse',revision:0,prompt:'test-only',debounceMs:0,maxWaitMs:2_000}
  },'mote',()=>true)
  const rules = store.hooks.rules!
  const event = {id:'hook',kind:'text' as const,senderId:'sender',at:Date.now(),text:'hook',automationEvent:'group' as const}
  rules.page(subscription,scopeKey(target,'mote'),null,'hook-cursor',false,[event])
  const batch = rules.ready(Date.now()+1)[0]!
  expect(rules.claim(batch)).toBe(true)
  rules.beginSubmission(batch.id,{threadId:'thread-1',inputKey:{kind:'prompt',agentSessionId:'agent-1',expectedRun:{runId:'run'},submissionId:batch.submission}},'waiting for receipt')

  const recoverySource = createHostContextStorageRecoverySource(directory)
  const capture = await recoverySource.capture(join(directory,'capture-submitted'))
  const member = capture.members.find(item => item.id === 'user-context.sqlite')!
  await owner.call('context.revoke',{subscriptionId:subscription.subscriptionId},person)
  owner.close()
  renameSync(contextPath,join(directory,'moved.sqlite'))
  const digest = await hashRecoveryFile(member.file)
  await expect(recoverySource.restoreMissing!({ ...member,sha256:digest.sha256,operationId:'restore-submitted' })).resolves.toBe('restored')

  const recoveredStore = new ContextStore(contextPath)
  const reopened = open(recoveredStore)
  expect(recoveredStore.sources.info(source)).toMatchObject({
    enabled:false, retention:'metadata', issue:expect.stringContaining('current user confirmation')
  })
  const reconcile = vi.fn(async()=>undefined)
  const resumeWaiting = vi.fn(async()=>{ throw Error('Submitted receipt must not resume waiting') })
  const dispatch = vi.fn(async()=>{ throw Error('Submitted receipt must not dispatch again') })
  const runner = new HookRunner(recoveredStore,reopened,async()=>target.spaceId,async()=>{})
  runner.start({threads:{
    dispatch,isDispatching:()=>false,inspectOccurrence:vi.fn(),reconcileOccurrence:reconcile,readHistory:vi.fn(),resumeWaiting
  },resource:async()=>({path:directory})})
  expect(recoveredStore.hooks.rules!.submitted(0)).toHaveLength(1)
  expect(recoveredStore.hooks.rules!.active()).toBe(true)
  await runner.poll()
  expect(dispatch).not.toHaveBeenCalled()
  expect(reconcile).toHaveBeenCalledOnce()
  expect(resumeWaiting).not.toHaveBeenCalled()
  const receipt = recoveredStore.hooks.rules!.execution(batch.id)!
  expect(receipt).toMatchObject({status:'unknown',threadId:'thread-1',agentSessionId:'agent-1'})
  const receiptRow = recoveredStore.hooks.rules!.submitted(0).find(item => item.id===batch.id)!
  expect(receiptRow).toMatchObject({id:batch.id,status:'unknown'})
  expect(receiptRow).toHaveProperty('submission',batch.submission)

  await reopened.call('context.source',{source,enabled:true,retention:'full'},person)
  expect((await reopened.call('context.sources',{source},person)).sources[0]).toMatchObject({
    enabled:true,retention:'full',issue:null
  })
  await reopened.call('context.collect',{source},person)
  expect((await reopened.call('context.history',{source},person)).events.map(item=>item.id)).toEqual(['before','hook','after'])
  collect.mockRejectedValueOnce(Error('synthetic collection failure'))
  expect((await reopened.call('context.collect',{source},person)).issue).toMatch(/unconfirmed|retry/i)
  runner.close()
  reopened.close()
})
