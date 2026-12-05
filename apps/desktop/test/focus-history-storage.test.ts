// @vitest-environment happy-dom
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import { workbenchUserDatabasePath } from '../src/main/workbench-user-database'
import { WorkbenchUserStateStore } from '../src/main/workbench-user-state'
import { EMPTY_AGENT_FOCUS, focusExecution, restoreAgentFocus } from '../src/renderer/src/lib/agent-focus'
import { editComposerDraft } from '../src/renderer/src/lib/composer-draft-edits'
import { focusTimeSegments } from '../src/renderer/src/lib/focus-time-window'
import { createWorkbenchUserDocument, WORKBENCH_USER_STATE_KEY as key } from '../src/renderer/src/lib/workbench-user-storage'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'focus-storage-'))
  roots.push(root)
  const path = join(root, 'workbench.json'), database = workbenchUserDatabasePath(path)
  await new WorkbenchUserStateStore(path).write(JSON.stringify({ state: {}, version: 1 }))
  const db = new DatabaseSync(database)
  try {
    db.exec('CREATE TABLE changes (action TEXT, scope TEXT, name TEXT)')
    for (const action of ['INSERT', 'UPDATE', 'DELETE']) {
      const row = action === 'DELETE' ? 'OLD' : 'NEW'
      db.exec(`CREATE TRIGGER log_${action} AFTER ${action} ON document_rows
        BEGIN INSERT INTO changes VALUES ('${action}', ${row}.scope, ${row}.name); END`)
    }
  } finally { db.close() }
  const owner = new WorkbenchUserStateStore(path), writer = {}, submissions: string[] = []
  let loseReply = false
  const document = createWorkbenchUserDocument({
    readWorkbenchState: () => owner.read(),
    importWorkbenchState: value => owner.importIfAbsent(value),
    writeWorkbenchState: async (value, discoverDraftRows) => {
      const writeRevision = submissions.push(value)
      const receipt = await owner.writeFromRenderer(writer, { value, writeRevision, ...(discoverDraftRows ? { discoverDraftRows } : {}) }, () => true)
      if (loseReply) { loseReply = false; throw new Error('Detached after native commit') }
      return receipt
    }
  }, () => localStorage)
  await document.hydrate()
  return {
    database, submissions, owner, document,
    loseNextReply() { loseReply = true },
    async save(state: object) {
      document.persistent.storage.setItem(key, { state, version: 1 })
      await document.persistent.flush()
    },
    async reopen() { return JSON.parse((await new WorkbenchUserStateStore(path).read())!).state }
  }
}

it('gives the last visit at a shared instant the next interval before and after native reopen', async () => {
  const f = await fixture()
  let focus = focusExecution(EMPTY_AGENT_FOCUS, 'a', 10)
  focus = focusExecution(focus, 'b', 10)
  focus = focusExecution(focus, 'c', 20)
  await f.save({ agentFocus: focus })
  for (const current of [focus, restoreAgentFocus((await f.reopen()).agentFocus)]) {
    const history = current.execution.history
    const tracks = focusTimeSegments(history, { start: 0, end: 25 }, 25)
    expect(tracks.get('a')).toMatchObject([{ focusedAt: 10, end: 10, width: 0 }])
    expect(tracks.get('b')).toMatchObject([{ focusedAt: 10, end: 20, width: 40 }])
    const clipped = focusTimeSegments(history, { start: 12, end: 18 }, 25)
    expect([...clipped.keys()]).toEqual(['b'])
    expect(clipped.get('b')).toMatchObject([{ focusedAt: 10, end: 20, left: 0, width: 100 }])
    expect(history.map(entry => entry.sessionId)).toEqual(['c', 'b', 'a'])
  }
})

function inspect(path: string) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return {
      changes: db.prepare('SELECT action, scope, name FROM changes ORDER BY rowid').all(),
      pageSize: Number(db.prepare('PRAGMA page_size').get()!.page_size),
      journal: db.prepare('PRAGMA journal_mode').get()!.journal_mode,
      metadataBytes: db.prepare('SELECT length(content_digest) + length(incarnation) AS size FROM metadata').get()!.size
    }
  } finally { db.close() }
}

it('keeps one confirmed draft edit independent of unrelated Focus history across IPC and SQLite', async () => {
  const samples = []
  for (const count of [0, 100, 1500]) {
    const f = await fixture()
    const identity = { name: 'Retained original', kind: 'agent', hostId: 'work', workspacePath: 'project', providerId: null }
    const history = Array.from({ length: count }, (_, i) => ({ sessionId: String(i), focusedAt: count - i, identity }))
    const agentFocus = restoreAgentFocus({ execution: { sessionId: '0', history } })
    expect(agentFocus.execution.history).toHaveLength(count)
    const drafts = { original: 'a' }
    await f.save({ agentFocus, agentComposerDrafts: drafts })
    const baseline = inspect(f.database), before = await readFile(f.database)
    await f.save({ agentFocus, agentComposerDrafts: editComposerDraft(drafts, 'original', 'b') })
    const current = inspect(f.database), after = await readFile(f.database)
    expect(f.submissions).toHaveLength(2)
    expect(current.journal).toBe('delete')
    expect(current.changes.slice(baseline.changes.length)).toEqual([
      { action: 'UPDATE', scope: 'agentComposerDrafts', name: 'original' }
    ])
    const reopened = await f.reopen()
    expect(reopened.agentFocus).toEqual(agentFocus)
    expect(reopened.agentComposerDrafts).toEqual({ original: 'b' })
    expect(after.length).toBe(before.length)
    let changedPages = 0
    for (let offset = 0; offset < before.length; offset += current.pageSize) {
      if (!before.subarray(offset, offset + current.pageSize).equals(after.subarray(offset, offset + current.pageSize))) changedPages++
    }
    expect(changedPages).toBeGreaterThan(0)
    samples.push({ wireBytes: Buffer.byteLength(f.submissions[1]!), changedPages, metadataBytes: current.metadataBytes })
  }
  expect(samples).toEqual([samples[0], samples[0], samples[0]])
})

it('resubmits the full current focus after an unobserved commit, even when the user restored an earlier value', async () => {
  const f = await fixture()
  const prior = focusExecution(EMPTY_AGENT_FOCUS, 'prior', 1)
  const current = focusExecution(prior, 'current', 2)
  await f.save({ agentFocus: prior })
  f.loseNextReply()
  await expect(f.save({ agentFocus: current })).rejects.toThrow('Detached after native commit')
  expect((await f.reopen()).agentFocus).toEqual(current)
  expect(f.document.persistent.pending()).toBe(true)
  await f.save({ agentFocus: prior, agentComposerDrafts: { restored: 'kept' } })
  expect(JSON.parse(f.submissions.at(-1)!).state.agentFocus).toEqual(prior)
  expect((await f.reopen()).agentFocus).toEqual(prior)
  await f.document.persistent.storage.removeItem(key)
  expect((await f.reopen()).agentFocus).toBeUndefined()
})

it('retains the exact confirmed Focus row only against the matching document revision', async () => {
  const f = await fixture()
  const focus = focusExecution(EMPTY_AGENT_FOCUS, 'saved', 1)
  await f.save({ agentFocus: focus, unrelated: 'remove me' })
  const agentFocusBase = f.document.confirmedProjectionDigest()
  expect(agentFocusBase).toBeTruthy()
  const save = (state: object, base: string | null, clear?: true) =>
    f.owner.write(JSON.stringify({ state, version: 1, inputQueueDelta: { changes: [], agentFocusBase: base, clear } }))
  const receipt = await save({ draft: 'valid' }, agentFocusBase)
  expect(receipt.diskDurability).toBe('confirmed')
  expect(await f.reopen()).toEqual({ agentFocus: focus, draft: 'valid' })
  await expect(save({ draft: 'stale' }, agentFocusBase)).rejects.toMatchObject({ code: 'WORKBENCH_USER_STATE_INVALID' })
  const latest = receipt.contentDigest
  await expect(save({ agentFocus: EMPTY_AGENT_FOCUS }, latest)).rejects.toMatchObject({ code: 'WORKBENCH_USER_STATE_INVALID' })
  await expect(save({}, latest, true)).rejects.toMatchObject({ code: 'WORKBENCH_USER_STATE_INVALID' })
  expect(await f.reopen()).toEqual({ agentFocus: focus, draft: 'valid' })
  await f.owner.flushDiagnostics()
})
