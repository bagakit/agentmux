import { execFileSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { WorkbenchUserStateStore } from '../src/main/workbench-user-state'
import { surveyDeriveRecordKey, surveyTaskTitle, type SurveyDeriveHistoryChange, type SurveyDeriveRecord } from '../src/shared/survey-derive-history'
import { testWorkbenchUserState } from './helpers/workbench-user-state-fixture'

const profile = 'dRft35RmB27a', other = 'da0b33be-b86e-44ab-a53e-165768c139cb'
const task: SurveyDeriveRecord = {
  target: { hostId: 'host', runtimeId: 'runtime', sessionId: 'agent', presentationSessionId: 'view' },
  operationId: 'original', runId: 'run', createdAt: 10, label: 'Compare', agentName: 'Reviewer',
  citations: true, pageCount: 2, promptHash: 'c'.repeat(64), materialStart: 33, materialLength: 79
}
const add = (record = task) => ({ kind: 'add' as const, record })
const remove = (record = task) => ({ kind: 'remove' as const, key: surveyDeriveRecordKey(record) })
const root = JSON.stringify({ version: 1, state: { agentSteerQueues: {
  view: [{ operationId: task.operationId, text: 'Private input belongs only to this queue.' }]
} } })

function reopenHistory(path: string) {
  return JSON.parse(execFileSync(process.execPath, ['--import', resolve('packages/core/scripts/helpers/core-source-loader.mjs'),
    '--input-type=module', '-e', `
      import { WorkbenchUserStateStore } from './apps/desktop/src/main/workbench-user-state.ts'
      const store = new WorkbenchUserStateStore(process.argv[1])
      const rows = await Promise.all(process.argv.slice(2).map(id => store.surveyDeriveHistory(id)))
      process.stdout.write(JSON.stringify(rows))
    `, '--', path, profile, other], { encoding: 'utf8' }))
}

it('recovers each Profile out of process, preserving the input queue through explicit removal and root edits', async () => {
  const store = testWorkbenchUserState()
  await store.write(root)
  const another = { ...task, operationId: 'another' }
  await store.surveyDeriveHistory(profile, add())
  await store.surveyDeriveHistory(other, add(another))
  expect(JSON.parse((await store.read())!)).toEqual(JSON.parse(root))
  await store.write(root)
  const restored = reopenHistory(store.path)
  expect(restored).toEqual([[task], [another]])
  const next = new WorkbenchUserStateStore(store.path)
  expect(await next.surveyDeriveHistory(profile, remove())).toEqual([])
  expect(await next.surveyDeriveHistory(other, remove())).toEqual([another])
  expect(await store.surveyDeriveHistory(profile)).toEqual([])
  expect(JSON.parse((await store.read())!)).toEqual(JSON.parse(root))
})

it('does not adopt another process’s root revision when editing the private history', async () => {
  const store = testWorkbenchUserState()
  await store.write(root)
  const competing = new WorkbenchUserStateStore(store.path)
  await competing.read()
  const newer = JSON.stringify({ version: 1, state: { agentComposerDrafts: { agent: 'Newer draft' } } })
  await competing.write(newer)
  expect(await store.surveyDeriveHistory(profile, add())).toEqual([task])
  await expect(store.write(root)).rejects.toMatchObject({ code: 'WORKBENCH_USER_DATABASE_CHANGED' })
  expect(JSON.parse((await competing.read())!)).toEqual(JSON.parse(newer))
})

it('preserves same-text submissions and disambiguates the full target on add, retry, and removal', async () => {
  const store = testWorkbenchUserState(), second = new WorkbenchUserStateStore(store.path)
  const entries = [task, ...['hostId', 'runtimeId', 'sessionId', 'presentationSessionId'].map(field =>
    ({ ...task, target: { ...task.target, [field]: 'other' } })), { ...task, operationId: 'other' }]
  await store.surveyDeriveHistory(profile, add())
  await Promise.all(entries.slice(1).map((entry, i) => (i % 2 ? store : second).surveyDeriveHistory(profile, add(entry))))
  expect(await store.surveyDeriveHistory(profile, add({ ...task, createdAt: 300 }))).toEqual(expect.arrayContaining(entries))
  for (const changed of [{ promptHash: 'b'.repeat(64) }, { runId: 'replacement' }]) {
    await expect(second.surveyDeriveHistory(profile, add({ ...task, ...changed }))).rejects.toThrow('different input')
  }
  const saved = await second.surveyDeriveHistory(profile, remove())
  expect(saved).toHaveLength(entries.length - 1)
  expect(saved).toEqual(expect.arrayContaining(entries.slice(1)))
  expect(await second.surveyDeriveHistory(profile, remove())).toEqual(saved)
})

it('keeps the 50 most recent tasks, including ties, without changing an unrelated Profile', async () => {
  const store = testWorkbenchUserState()
  await store.surveyDeriveHistory(other, add())
  const additions = Array.from({ length: 51 }, (_, i) => ({ ...task, operationId: String(i), createdAt: i }))
  const inserted = await Promise.all(additions.slice(0, 2).map(entry => store.surveyDeriveHistory(profile, add(entry))))
  expect(inserted[1]).toEqual([additions[1], additions[0]])
  await Promise.all(additions.slice(2).map(entry => store.surveyDeriveHistory(profile, add(entry))))
  const tied = { ...task, createdAt: 50 }, expected = [tied, ...additions.slice(2).reverse()]
  expect(await store.surveyDeriveHistory(profile, add(tied))).toEqual(expected)
  expect(await store.surveyDeriveHistory(profile, add(additions[0]))).toEqual(expected)
  expect(await store.surveyDeriveHistory(other)).toEqual([task])
})

it('rejects malformed references and extra data before creating a database', async () => {
  const store = testWorkbenchUserState()
  for (const profileId of ['', 'default', 'profile:' + profile, 'unconfirmed']) {
    await expect(store.surveyDeriveHistory(profileId, add())).rejects.toThrow('Profile')
  }
  for (const edit of [
    { ...add(), body: 'foreign' }, { kind: 'remove', key: task.operationId }, { ...remove(), url: 'foreign' },
    ...[{ prompt: 'foreign' }, { sources: [] }, { target: { ...task.target, url: 'foreign' } }, { runId: '' }, { operationId: '' },
      { pageCount: 0 }, { pageCount: 0.5 }, { materialStart: 0 }, { materialLength: 0 }, { materialStart: Number.MAX_SAFE_INTEGER },
      { promptHash: 'INVALID' }, { createdAt: Number.NaN }, { createdAt: Number.MAX_SAFE_INTEGER }].map(fields => add({ ...task, ...fields }))
  ]) await expect(store.surveyDeriveHistory(profile, edit as SurveyDeriveHistoryChange)).rejects.toThrow('Invalid Derive')
  expect(await store.surveyDeriveHistory(profile, remove())).toEqual([])
  expect(await store.read()).toBeNull()
})

it('refuses to replace corrupt, duplicated or cross-Profile rows, even on removal', async () => {
  const store = testWorkbenchUserState()
  await store.surveyDeriveHistory(profile, add())
  const db = new DatabaseSync(store.databasePath)
  try {
    for (const broken of ['null', 'sensitive-material', JSON.stringify({ profileId: other, records: [task] }),
      JSON.stringify({ profileId: profile, records: [task, task] }),
      JSON.stringify({ profileId: profile, records: [{ ...task, excerpt: 'foreign' }] })]) {
      db.prepare("UPDATE document_rows SET body = ? WHERE scope = 'surveyDeriveHistory'").run(broken)
      await expect(store.surveyDeriveHistory(profile)).rejects.toThrow('retained')
      await expect(store.surveyDeriveHistory(profile, add())).rejects.toThrow()
      await expect(store.surveyDeriveHistory(profile, remove())).rejects.toThrow()
      expect(db.prepare("SELECT body FROM document_rows WHERE scope = 'surveyDeriveHistory'").get()?.body).toBe(broken)
    }
  } finally { db.close() }
  expect(await store.surveyDeriveHistory(other, add())).toEqual([task])
})

it('commits history and backup revision together, retaining the original row on failure', async () => {
  const store = testWorkbenchUserState()
  const capture = async (name: string) => {
    const directory = join(dirname(store.path), name)
    await mkdir(directory)
    const result = await store.recoverySource().capture(directory)
    expect(result.gaps).toEqual([])
    return result.members[0]!.revision
  }
  await store.write(root)
  const before = await capture('before')
  await store.surveyDeriveHistory(profile, add())
  const saved = await capture('saved')
  expect(saved).not.toBe(before)
  await store.surveyDeriveHistory(profile, add())
  expect(await capture('retry')).toBe(saved)
  const db = new DatabaseSync(store.databasePath)
  try {
    db.exec("CREATE TRIGGER fail BEFORE UPDATE ON document_rows WHEN old.scope = 'recoveryRevisions' BEGIN SELECT RAISE(ABORT, 'blocked'); END")
    await expect(store.surveyDeriveHistory(profile, remove())).rejects.toThrow('blocked')
    expect(await store.surveyDeriveHistory(profile)).toEqual([task])
    db.exec('DROP TRIGGER fail')
  } finally { db.close() }
  expect(await store.surveyDeriveHistory(profile, remove())).toEqual([])
  expect(await capture('removed')).not.toBe(saved)
})

it('keeps reads and writes local to one Profile as unrelated history grows', async () => {
  const store = testWorkbenchUserState()
  await store.surveyDeriveHistory(profile, add())
  async function sample() {
    const prepare = DatabaseSync.prototype.prepare
    const cost = { rows: 0, bytes: 0, writes: 0 }
    const observer = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function(this: DatabaseSync, sql) {
      const stmt = prepare.call(this, sql)
      function observe(row: unknown) {
        if (row) { cost.rows++; cost.bytes += Buffer.byteLength(JSON.stringify(row)) }
      }
      stmt.get = new Proxy(stmt.get, { apply(target, self, args) {
        const row = Reflect.apply(target, self, args)
        observe(row)
        return row
      } })
      stmt.all = new Proxy(stmt.all, { apply(target, self, args) {
        const rows = Reflect.apply(target, self, args)
        rows.forEach(observe)
        return rows
      } })
      stmt.run = new Proxy(stmt.run, { apply(target, self, args) {
        const result = Reflect.apply(target, self, args)
        cost.writes += Number(result.changes)
        return result
      } })
      return stmt
    })
    try {
      expect(await store.surveyDeriveHistory(profile)).toEqual([task])
      expect(await store.surveyDeriveHistory(profile, remove())).toEqual([])
      return cost
    } finally { observer.mockRestore() }
  }
  const base = await sample()
  expect(base.writes).toBe(2)
  expect(base.rows).toBeGreaterThan(1)
  await store.surveyDeriveHistory(profile, add())
  const db = new DatabaseSync(store.databasePath)
  try {
    const insert = db.prepare("INSERT INTO document_rows VALUES ('surveyDeriveHistory', ?, ?)")
    db.exec('BEGIN')
    for (let i = 0; i < 1000; i++) insert.run(String(i), 'x'.repeat(1024))
    db.exec('COMMIT')
  } finally { db.close() }
  expect(await sample()).toEqual(base)
})

it('renames the original task across processes without replacing its action, environment, input or order', async () => {
  const store = testWorkbenchUserState()
  await store.write(root)
  const newest = { ...task, operationId: 'newer', createdAt: task.createdAt + 1 }
  const original = { ...task, title: 'First draft name' }
  await store.surveyDeriveHistory(profile, add({ ...task, title: '  First draft name  ' }))
  await store.surveyDeriveHistory(profile, add(newest))
  await store.surveyDeriveHistory(other, add())
  const rename = { kind: 'rename' as const, expected: original, title: '  结果  🧭  ' }
  const named = { ...task, title: '结果  🧭' }
  expect(await store.surveyDeriveHistory(profile, rename)).toEqual([newest, named])
  expect(reopenHistory(store.path)).toEqual([[newest, named], [task]])
  expect(await store.surveyDeriveHistory(other)).toEqual([task])
  expect(await store.surveyDeriveHistory(profile, { kind: 'rename', expected: named, title: '   ' })).toEqual([newest, task])
  expect(JSON.parse((await store.read())!)).toEqual(JSON.parse(root))
})

it('rejects stale renames without reviving removed tasks and accepts a lost receipt retry', async () => {
  const store = testWorkbenchUserState(), second = new WorkbenchUserStateStore(store.path)
  const edit = { kind: 'rename' as const, expected: task, title: 'Kept' }
  expect(await store.surveyDeriveHistory(profile, edit)).toEqual([])
  expect(await store.read()).toBeNull()
  await store.surveyDeriveHistory(profile, add())
  const named = { ...task, title: 'Kept' }
  for (const mismatch of [
    { ...task, createdAt: 11 }, { ...task, agentName: 'Someone else' }, { ...task, label: 'Another action' },
    { ...task, runId: 'other' }, { ...task, citations: false }, { ...task, materialStart: 3 },
    { ...task, pageCount: 4 }, { ...task, materialLength: 20 }, { ...task, target: { ...task.target, hostId: 'foreign' } }
  ]) expect(await second.surveyDeriveHistory(profile, { ...edit, expected: mismatch })).toEqual([task])
  expect(await second.surveyDeriveHistory(profile, edit)).toEqual([named])
  expect(await store.surveyDeriveHistory(profile, edit)).toEqual([named])
  expect(await store.surveyDeriveHistory(profile, { ...edit, title: 'Stale' })).toEqual([named])
  expect(await second.surveyDeriveHistory(profile, add({ ...task, title: 'Stale' }))).toEqual([named])
  await second.surveyDeriveHistory(profile, remove())
  expect(await store.surveyDeriveHistory(profile, { ...edit, expected: named, title: 'Stale' })).toEqual([])
  const replacement = { ...task, promptHash: 'e'.repeat(64) }
  await second.surveyDeriveHistory(profile, add(replacement))
  expect(await store.surveyDeriveHistory(profile, edit)).toEqual([replacement])
  expect(await store.surveyDeriveHistory(other, edit)).toEqual([])
})

it('validates only the single-line user title and rolls back a failed rename without losing the original review', async () => {
  const store = testWorkbenchUserState()
  await store.surveyDeriveHistory(profile, add())
  const edit = { kind: 'rename' as const, expected: task, title: 's'.repeat(100) }
  expect(surveyTaskTitle('  ' + edit.title + '  ')).toBe(edit.title)
  expect(surveyTaskTitle('   ')).toBe('')
  for (const title of ['bad\nline', 'bad\rline', 'bad\0line', 'bad\u2028line', 'bad\u2029line', 's'.repeat(101)]) {
    expect(surveyTaskTitle(title)).toBeUndefined()
    await expect(store.surveyDeriveHistory(profile, { ...edit, title })).rejects.toThrow('Invalid Derive')
    await expect(store.surveyDeriveHistory(profile, add({ ...task, title }))).rejects.toThrow('Invalid Derive')
  }
  const db = new DatabaseSync(store.databasePath)
  try {
    db.exec("CREATE TRIGGER blocked BEFORE UPDATE ON document_rows WHEN old.scope = 'recoveryRevisions' BEGIN SELECT RAISE(ABORT, 'blocked'); END")
    await expect(store.surveyDeriveHistory(profile, edit)).rejects.toThrow('blocked')
    expect(await store.surveyDeriveHistory(profile)).toEqual([task])
    db.exec('DROP TRIGGER blocked')
    const saved = await store.surveyDeriveHistory(profile, edit)
    expect(saved).toEqual([{ ...task, title: edit.title }])
    db.exec("CREATE TRIGGER repeated BEFORE UPDATE ON document_rows BEGIN SELECT RAISE(ABORT, 'repeated'); END")
    expect(await store.surveyDeriveHistory(profile, edit)).toEqual(saved)
  } finally { db.close() }
})
