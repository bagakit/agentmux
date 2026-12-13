import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, it, vi } from 'vitest'
import { AgentMuxFileAgentSessionStore, AgentMuxMemoryAgentSessionStore } from '../src/agent-session-store.js'
import { beginCapturedStream, capturedHistorySchema, commitCapturedMutation, readyCapturedStream } from '../src/captured-history.js'
import { readDirectoryRows } from '../src/session-directory-store.js'
import { advanceAgentActivityCommit, agentActivityTimelineItem } from '../src/agent-activity-state.js'
import type { AgentActivityCommit, AgentActivityObservation, AgentMuxStoredAgentSession, AgentTimelineItem } from '../src/types.js'
import { capturedStorageSession } from './helpers/captured-history-fixture.js'

function message(session: AgentMuxStoredAgentSession, id: string, content: string, offset: number,
  kind: AgentTimelineItem['kind'] = 'user_message'): AgentTimelineItem {
  const time = session.createdAt + offset
  return { id, agentSessionId: session.agentSessionId, kind, source: kind === 'user_message' ? 'user' : 'native-hook',
    status: 'complete', title: 'Captured message label', content, createdAt: time, updatedAt: time }
}

function directoryIdentity({ agentSessionId, hostId, providerId, executorId, workspacePath }: AgentMuxStoredAgentSession) {
  return { agentSessionId, hostId, providerId, executorId, workspacePath }
}

it.each(['File', 'Memory'] as const)('%s Store lists one display row per original Session and follows its first input head', async kind => {
  const root = await mkdtemp(join(tmpdir(), 'amux-directory-'))
  try {
    const path = join(root, 'sessions.sqlite')
    const writer = kind === 'File' ? new AgentMuxFileAgentSessionStore(path) : new AgentMuxMemoryAgentSessionStore()
    const reopen = () => kind === 'File' ? new AgentMuxFileAgentSessionStore(path) : writer
    const active = capturedStorageSession(root, 'original-local')
    const noPrompt = capturedStorageSession(root, 'assistant-only')
    const remote = { ...capturedStorageSession(join(root, 'remote'), 'another-host-original'), hostId: 'another-host' }
    for (const session of [active, noPrompt, remote]) await writer.compareAndSwap(null, session)

    const first = message(active, 'same-original-message-id', `Original display title\n${'x'.repeat(64 * 1024)}`, 3)
    const append = (item: AgentTimelineItem) => writer.applyTimelineMutation({ type: 'append', agentSessionId: item.agentSessionId, item })
    await append(message(active, 'assistant-greeting', 'The assistant spoke first.', 1, 'assistant_message'))
    await append(first)
    await append(message(noPrompt, 'assistant-only', 'This is only an assistant response.', 1, 'assistant_message'))
    await append(message(remote, first.id, 'Other Host title\nOther Host body', 1))

    const rows = async () => [...await reopen().readSessionDirectory('local')].sort((left, right) => left.agentSessionId.localeCompare(right.agentSessionId))
    const activeRow = { ...directoryIdentity(active), state: 'active' }
    const noPromptRow = { ...directoryIdentity(noPrompt), state: 'active' }
    const remoteRow = { ...directoryIdentity(remote), state: 'active', promptTitle: 'Other Host title' }
    expect(await rows()).toStrictEqual([noPromptRow, { ...activeRow, promptTitle: 'Original display title' }])
    expect(await reopen().readSessionDirectory(remote.hostId)).toStrictEqual([remoteRow])
    expect(await reopen().readSessionDirectory('absent-host')).toStrictEqual([])

    const later = message(active, 'later-user-message', 'Backdated later message', 2)
    await append(later)
    await writer.applyTimelineMutation({ type: 'update', agentSessionId: active.agentSessionId, itemId: later.id,
      updatedAt: later.updatedAt + 5, content: 'Latest update from the later message' })
    expect(await rows()).toStrictEqual([noPromptRow, { ...activeRow, promptTitle: 'Original display title' }])

    const body = '  Revised   original title \nThe full revised private body is still recorded.'
    await writer.applyTimelineMutation({ type: 'update', agentSessionId: active.agentSessionId, itemId: first.id,
      updatedAt: first.updatedAt + 8, content: body })
    const updatedRow = { ...activeRow, promptTitle: 'Revised original title' }
    expect(await rows()).toStrictEqual([noPromptRow, updatedRow])
    expect(await rows()).toStrictEqual([noPromptRow, updatedRow])
    expect((await reopen().readCapturedHistory(active.agentSessionId, { recordId: first.id })).records.map(record => record.item))
      .toStrictEqual([{ ...first, content: body, updatedAt: first.updatedAt + 8 }])
    expect(await reopen().readMetadata(active.agentSessionId)).toStrictEqual(active)

    const reservation = { kind: 'stop' as const, reservationId: 'directory-stop', ownerId: 'directory-store-fixture', ownerPid: process.pid,
      agentSessionId: active.agentSessionId, expectedRun: active.run, operationId: 'directory-stop', expiresAt: Date.now() + 60_000,
      stopOperation: { daemonInstance: 'original-fixture-owner', operationKey: 'directory-stop', runId: active.run.runId } }
    await writer.reserveLifecycle(reservation)
    const retired = await writer.commitLifecycle(reservation, null)
    if (!retired) throw new Error('Fixture did not commit the original retirement')
    expect(await rows()).toStrictEqual([noPromptRow, { ...updatedRow, state: 'retired' }])
    const deletion = await writer.deleteRecord(retired, 'delete-original')
    expect(deletion.retirement.recordDeletion?.phase).toBe('pending')
    expect(await rows()).toStrictEqual([noPromptRow])
    expect(await reopen().readSessionDirectory(remote.hostId)).toStrictEqual([remoteRow])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it.each(['File', 'Memory'] as const)('%s Store withholds titles from private or unconfirmed first inputs', async kind => {
  const root = await mkdtemp(join(tmpdir(), 'amux-directory-content-'))
  try {
    const path = join(root, 'sessions.sqlite')
    const writer = kind === 'File' ? new AgentMuxFileAgentSessionStore(path) : new AgentMuxMemoryAgentSessionStore()
    const restricted = ['private', 'unconfirmed'] as const
    const sessions = restricted.map(contentEligibility => ({ session: capturedStorageSession(root, contentEligibility), contentEligibility }))
    for (const { session, contentEligibility } of sessions) {
      await writer.compareAndSwap(null, session)
      const first = { ...message(session, 'first', `Original ${contentEligibility} body`, 1), contentEligibility }
      await writer.applyTimelineMutation({ type: 'append', agentSessionId: session.agentSessionId, item: first })
      expect((await writer.readCapturedHistory(session.agentSessionId)).records.map(record => record.item)).toStrictEqual([first])
    }
    const reader = kind === 'File' ? new AgentMuxFileAgentSessionStore(path) : writer
    const rows = async (store: typeof reader) => (await store.readSessionDirectory('local'))
      .sort((left, right) => left.agentSessionId.localeCompare(right.agentSessionId))
    const expected = sessions.map(({ session }) => ({ ...directoryIdentity(session), state: 'active' }))
    expect(await rows(reader)).toStrictEqual(expected)
    if (kind === 'File') {
      const legacy = new DatabaseSync(path)
      try {
        legacy.exec("UPDATE captured_record_versions SET item_json=json_remove(item_json,'$.directoryPromptTitle')")
      } finally {
        legacy.close()
      }
      expect(await rows(new AgentMuxFileAgentSessionStore(path))).toStrictEqual(expected)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('reads only the committed first input while the same FileStore is writing a replacement', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amux-directory-commit-'))
  try {
    const store = new AgentMuxFileAgentSessionStore(join(root, 'sessions.sqlite'))
    const session = capturedStorageSession(root, 'first-input-commit')
    const first = message(session, 'first', 'Committed original title', 1)
    await store.compareAndSwap(null, session)
    await store.applyTimelineMutation({ type: 'append', agentSessionId: session.agentSessionId, item: first })

    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    const owner = store as unknown as { commit(signal?: AbortSignal, onAttempt?: () => void): Promise<void> }
    const commit = owner.commit.bind(owner)
    const latch = vi.spyOn(owner, 'commit').mockImplementationOnce(async (...args) => {
      entered.resolve()
      await release.promise
      await commit(...args)
    })
    const write = store.applyTimelineMutation({ type: 'update', agentSessionId: session.agentSessionId, itemId: first.id,
      updatedAt: first.updatedAt + 1, content: 'Replacement title' })
    const timeout = new AbortController()
    const row = { ...directoryIdentity(session), state: 'active' }
    try {
      await Promise.race([entered.promise, write])
      const read = await Promise.race([store.readSessionDirectory('local'), delay(3_000, 'blocked by writer', { signal: timeout.signal })])
      expect(read).toStrictEqual([{ ...row, promptTitle: first.content }])
    } finally {
      timeout.abort()
      release.resolve()
      latch.mockRestore()
      await write
    }
    expect(await store.readSessionDirectory('local')).toStrictEqual([{ ...row, promptTitle: 'Replacement title' }])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it.each(['missing', 'stale'] as const)('reads original FileStore heads with a %s title projection and leaves the original rows intact', async projection => {
  const root = await mkdtemp(join(tmpdir(), 'amux-directory-legacy-'))
  try {
    const path = join(root, 'sessions.sqlite')
    const original = capturedStorageSession(root, 'directory-legacy')
    const first = message(original, 'legacy-user-input', 'Original legacy input', 1)
    const titlePrefix = 'Retain the full original captured message body.'
    const updated = { ...first, content: `${titlePrefix} With more on this line.\n${'x'.repeat(64 * 1024)}`, updatedAt: first.updatedAt + 1 }
    await new AgentMuxFileAgentSessionStore(path).compareAndSwap(null, original)
    const fixture = new DatabaseSync(path)
    try {
      fixture.exec(capturedHistorySchema)
      beginCapturedStream(fixture, original.agentSessionId, null)
      const initial = commitCapturedMutation(fixture, { type: 'append', agentSessionId: original.agentSessionId, item: first }, true)
      const head = commitCapturedMutation(fixture, { type: 'upsert', agentSessionId: original.agentSessionId, item: updated }, true)
      readyCapturedStream(fixture, original.agentSessionId, null, head.revision, [])
      fixture.prepare("UPDATE captured_record_versions SET item_json=json_remove(item_json,'$.directoryPromptTitle') WHERE session_id=?")
        .run(original.agentSessionId)
      if (projection === 'stale') {
        expect(fixture.prepare("UPDATE captured_record_versions SET item_json=json_set(item_json,'$.directoryPromptTitle',?) WHERE session_id=? AND sequence=?")
          .run('Stale title from the older input version', original.agentSessionId, initial.position.sequence).changes).toBe(1)
      }
    } finally {
      fixture.close()
    }

    const bytes = () => {
      const db = new DatabaseSync(path, { readOnly: true })
      try {
        return {
          schema: db.prepare('SELECT type,name,sql FROM sqlite_schema ORDER BY name').all(),
          heads: db.prepare('SELECT * FROM captured_record_heads').all(),
          versions: db.prepare('SELECT * FROM captured_record_versions ORDER BY sequence').all(),
          streams: db.prepare('SELECT * FROM captured_streams').all()
        }
      } finally {
        db.close()
      }
    }
    const before = bytes()
    expect(before.heads).toHaveLength(1)
    expect(before.versions).toHaveLength(2)
    expect(JSON.parse(String(before.versions[0]!.item_json)).directoryPromptTitle)
      .toBe(projection === 'stale' ? 'Stale title from the older input version' : undefined)
    expect(JSON.parse(String(before.versions[1]!.item_json))).not.toHaveProperty('directoryPromptTitle')
    const reopened = new AgentMuxFileAgentSessionStore(path)
    expect(await reopened.readSessionDirectory('local')).toStrictEqual([
      { ...directoryIdentity(original), state: 'active', promptTitle: `${titlePrefix}…` }
    ])
    expect(bytes()).toStrictEqual(before)
    expect((await reopened.readCapturedHistory(original.agentSessionId, { afterSequence: 0 })).records)
      .toMatchObject([{ item: first }, { item: updated }])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

function priorRunSession(root: string) {
  const session = capturedStorageSession(root, 'resumed')
  const at = session.createdAt + 100
  const latest = { id: 'original-end', source: 'native-transcript', createdAt: at + 10,
    activityState: { run: session.run, state: 'done', stateEnteredAt: at } } as const
  return { session: { ...session, run: { runId: 'replacement' }, retiredRuns: [session.run], updatedAt: at + 100,
    activityCommit: { latest, latestCommitted: true } } satisfies AgentMuxStoredAgentSession, at }
}

it.each(['File', 'Memory'] as const)('%s reopens with original task times from the same Session and its retired Run, without claiming a current result', async kind => {
  const root = await mkdtemp(join(tmpdir(), 'amux-directory-clock-'))
  try {
    const path = join(root, 'sessions.sqlite')
    const store = kind === 'File' ? new AgentMuxFileAgentSessionStore(path) : new AgentMuxMemoryAgentSessionStore()
    const { session, at } = priorRunSession(root)
    const other = { ...capturedStorageSession(root, 'remote'), hostId: 'remote', updatedAt: at + 200,
      semanticStatus: { source: 'acp', state: 'working', stateEnteredAt: at + 50, observedAt: at + 70 } } as const
    await store.compareAndSwap(null, session)
    await store.compareAndSwap(null, other)
    const reopen = () => kind === 'File' ? new AgentMuxFileAgentSessionStore(path) : store
    const local = () => reopen().readSessionDirectory(session.hostId)
    const row = { ...directoryIdentity(session), state: 'active' }
    expect(await local()).toStrictEqual([{ ...row, retainedTaskActivityAt: at, retainedTaskCompletedAt: at }])
    expect((await reopen().readMetadata(session.agentSessionId))?.semanticStatus).toBeUndefined()
    expect(await reopen().readSessionDirectory(other.hostId)).toStrictEqual([
      { ...directoryIdentity(other), state: 'active', retainedTaskActivityAt: at + 50 }
    ])

    const boundary = { id: 'restore', source: 'run-process', createdAt: at + 100,
      activityState: { run: session.run, boundary: 'restored' } } as const
    const retry = { ...session, activityCommit: { pending: session.activityCommit.latest, latest: boundary, latestCommitted: false } }
    await store.compareAndSwap(session, retry)
    expect(await local()).toStrictEqual([{ ...row, retainedTaskActivityAt: at, retainedTaskCompletedAt: at }])
    const live = { ...retry, semanticStatus: { source: 'native-hook', state: 'waiting', stateEnteredAt: at + 75, observedAt: at + 80 } } as const
    await store.compareAndSwap(retry, live)
    expect(await local()).toStrictEqual([{ ...row, retainedTaskActivityAt: at + 75, retainedTaskCompletedAt: at }])
    const current = { ...live, activityCommit: { ...live.activityCommit, latest: {
      id: 'new-task', source: 'native-rpc', createdAt: at + 95,
      activityState: { run: session.run, state: 'working', stateEnteredAt: at + 90 }
    } } } as const
    await store.compareAndSwap(live, current)
    expect(await local()).toStrictEqual([{ ...row, retainedTaskActivityAt: at + 90, retainedTaskCompletedAt: at }])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('keeps directory clocks independent of history size and rejects uncertain activity metadata', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amux-directory-activity-'))
  try {
    const path = join(root, 'sessions.sqlite')
    const { session, at } = priorRunSession(root)
    const store = new AgentMuxFileAgentSessionStore(path)
    await store.compareAndSwap(null, session)
    const db = new DatabaseSync(path)
    try {
      const { agentSessionId } = session
      db.exec(capturedHistorySchema)
      db.exec('BEGIN')
      beginCapturedStream(db, agentSessionId, null)
      const append = (item: AgentTimelineItem) => commitCapturedMutation(db, { type: 'append', agentSessionId, item }, true)
      for (let i = 0; i < 64; i++) append({ ...message(session, 'other-' + i, '', i, 'lifecycle'),
        activityState: { run: session.run, state: 'done', stateEnteredAt: at + i } })
      const head = append(message(session, 'large-body', 'x'.repeat(64 * 1024), 100, 'assistant_message'))
      readyCapturedStream(db, agentSessionId, null, head.revision, [])
      db.exec('COMMIT')

      // Intercept reads of the actual indexed records, including the large body.
      const reads = new Set<string>()
      db.function('observe_directory_body', (id, body) => { reads.add(String(id)); return body })
      db.exec(`CREATE TEMP VIEW captured_record_versions AS SELECT session_id,epoch,sequence,record_id,
        observe_directory_body(record_id,item_json) AS item_json FROM main.captured_record_versions`)
      const row = { ...directoryIdentity(session), state: 'active' }
      const read = () => readDirectoryRows(db, session.hostId)
      expect(read()).toStrictEqual([{ ...row, retainedTaskActivityAt: at, retainedTaskCompletedAt: at }])
      const update = db.prepare('UPDATE sessions SET json=json_set(?, ?, json(?)) WHERE id=?')
      const original = db.prepare('SELECT json FROM sessions WHERE id=?').get(agentSessionId)!.json
      for (const [field, value] of [
        ['$.agentSessionId', 'foreign'],
        ['$.run', null],
        ['$.retiredRuns', [{ runId: 'unrelated' }]],
        ['$.retiredRuns', [{ ...session.retiredRuns[0], hostId: 'foreign' }]],
        ['$.activityCommit.latest.id', ''],
        ['$.activityCommit.latest.source', 'run-process'],
        ['$.activityCommit.latest.source', 'constructor'],
        ['$.activityCommit.pending', session.activityCommit.latest],
        ['$.activityCommit.latest.activityState.run', { ...session.retiredRuns[0], agentSessionId: 'foreign' }],
        ['$.activityCommit.latest.activityState.stateEnteredAt', Date.now() + 86_400_000],
        ['$.activityCommit.latest.activityState.stateEnteredAt', null],
        ['$.activityCommit.latest.activityState', { run: session.run, boundary: 'restored' }],
        ['$.activityCommit.latest.activityState', { run: session.run, state: 'running', stateEnteredAt: at }],
        ['$.activityCommit', 'damaged'],
        ['$.nativeSourceObservation', { state: 'changed', run: session.run }]
      ] as const) {
        update.run(original!, field, JSON.stringify(value), agentSessionId)
        expect(read(), field).toStrictEqual([row])
      }
      expect([...reads]).toEqual([])
    } finally {
      db.close()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it.each(['File', 'Memory'] as const)('%s follows only the original legacy boundary chain and preserves its delivery after a Run change', async kind => {
  const root = await mkdtemp(join(tmpdir(), 'amux-directory-legacy-task-'))
  try {
    const path = join(root, 'sessions.sqlite')
    const store = kind === 'File' ? new AgentMuxFileAgentSessionStore(path) : new AgentMuxMemoryAgentSessionStore()
    const { session, at } = priorRunSession(root)
    const { agentSessionId, run } = session
    const done = session.activityCommit.latest
    const lost = { id: 'lost', source: 'run-process', createdAt: at + 80,
      activityState: { run, boundary: 'lost', previousObservationId: done.id } } as const
    const restored = { id: 'restored', source: 'run-process', createdAt: at + 90,
      activityState: { run, boundary: 'restored', previousObservationId: lost.id } } as const
    const legacy = { ...session, activityCommit: { latest: restored, latestCommitted: true } }
    await store.compareAndSwap(null, legacy)
    for (const observation of [done, lost, restored, { ...done, id: 'unrelated', activityState: { ...done.activityState, stateEnteredAt: at + 99 } }])
      await store.applyTimelineMutation({ type: 'append', agentSessionId, item: agentActivityTimelineItem(agentSessionId, observation) })
    const read = () => (kind === 'File' ? new AgentMuxFileAgentSessionStore(path) : store).readSessionDirectory(session.hostId)
    const expected = { ...directoryIdentity(session), state: 'active', retainedTaskActivityAt: at, retainedTaskCompletedAt: at }
    expect(await read()).toStrictEqual([expected])
    expect(await store.readMetadata(agentSessionId)).toStrictEqual(legacy)
    const next = { ...legacy, activityCommit: advanceAgentActivityCommit(legacy.activityCommit, { id: 'next', source: 'native-hook',
      createdAt: at + 120, activityState: { run, state: 'working', stateEnteredAt: at + 110 } }) }
    const publish = vi.fn()
    Object.freeze(next.activityCommit.priorTasks)
    Object.freeze(next.activityCommit)
    Object.freeze(next)
    await store.compareAndSwapMetadata(legacy, next, undefined, undefined, undefined, publish)
    expect(publish).toHaveBeenCalledWith(await store.readMetadata(agentSessionId))
    expect(next.activityCommit.priorTasks).toEqual([])
    expect(await read()).toStrictEqual([{ ...expected, retainedTaskActivityAt: at + 110 }])
    expect((await store.readMetadata(agentSessionId))?.semanticStatus).toBeUndefined()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('caps legacy directory reads, upgrades only the next original write and never rereads the upgraded chain', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amux-directory-cost-'))
  try {
    const path = join(root, 'sessions.sqlite')
    const store = new AgentMuxFileAgentSessionStore(path)
    const { session, at } = priorRunSession(root)
    const { agentSessionId, run } = session
    const done = session.activityCommit.latest
    const observations: AgentActivityObservation[] = [done]
    for (let i = 1; i <= 20; i++) observations.push({
      id: 'boundary-' + i, source: 'run-process', createdAt: at + i + 10, activityState: { run,
        boundary: i % 2 ? 'lost' : 'restored', previousObservationId: observations.at(-1)!.id }
    })
    const legacy = { ...session, activityCommit: { latest: observations.at(-1)!, latestCommitted: true } }
    await store.compareAndSwap(null, legacy)
    const db = new DatabaseSync(path)
    try {
      db.exec(capturedHistorySchema)
      db.exec('BEGIN')
      beginCapturedStream(db, agentSessionId, null)
      for (const observation of observations)
        commitCapturedMutation(db, { type: 'append', agentSessionId, item: agentActivityTimelineItem(agentSessionId, observation) }, true)
      const last = commitCapturedMutation(db, { type: 'append', agentSessionId,
        item: message(session, 'large-reply', 'x'.repeat(64 * 1024), 150, 'assistant_message') }, true)
      readyCapturedStream(db, agentSessionId, null, last.revision, [])
      db.exec('COMMIT')
      const reads = new Set<string>()
      db.function('directory_read', (id, body) => { reads.add(String(id)); return body })
      db.exec(`CREATE TEMP VIEW captured_record_versions AS SELECT session_id,epoch,sequence,record_id,
        directory_read(record_id,item_json) AS item_json FROM main.captured_record_versions`)
      const read = () => readDirectoryRows(db, session.hostId)
      const row = { ...directoryIdentity(session), state: 'active' }
      expect(read()).toStrictEqual([row])
      expect([...reads]).toEqual(['boundary-19', 'boundary-18', 'boundary-17', 'boundary-16'])
      reads.clear()
      const update = { ...legacy, activityCommit: advanceAgentActivityCommit(legacy.activityCommit, {
        id: 'new-work', source: 'native-hook', createdAt: at + 250, activityState: { run, state: 'working', stateEnteredAt: at + 200 } }) }
      const fail = db.prepare('SELECT json FROM sessions WHERE id=?').get(agentSessionId)!.json
      db.exec("CREATE TRIGGER refuse_session_write BEFORE UPDATE ON sessions BEGIN SELECT RAISE(ABORT,'not saved'); END")
      const published = vi.fn()
      const write = () => store.compareAndSwapMetadata(legacy, update, undefined, undefined, undefined, published)
      await expect(write()).rejects.toThrow()
      expect(published).not.toHaveBeenCalled()
      expect(update.activityCommit.priorTasks).toEqual([])
      expect(db.prepare('SELECT json FROM sessions WHERE id=?').get(agentSessionId)!.json).toBe(fail)
      db.exec('DROP TRIGGER refuse_session_write')
      await write()
      expect(published).toHaveBeenCalledWith(await store.readMetadata(agentSessionId))
      expect(read()).toStrictEqual([{ ...row, retainedTaskActivityAt: at + 200, retainedTaskCompletedAt: at }])
      expect([...reads]).toEqual([])
    } finally { db.close() }
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('keeps only original task evidence through a long gap, dismissing conflicting sources and future timestamps', async () => {
  const { session, at } = priorRunSession(tmpdir())
  let commit: AgentActivityCommit = session.activityCommit
  for (let i = 0; i < 500; i++) commit = { ...advanceAgentActivityCommit(commit, {
    id: 'gap-' + i, source: 'run-process', createdAt: at + 1000 + i,
    activityState: { run: session.run, boundary: i % 2 ? 'restored' : 'lost' }
  }), latestCommitted: true }
  expect(commit.priorTasks).toEqual([session.activityCommit.latest])
  const store = new AgentMuxMemoryAgentSessionStore()
  const current = { ...session, activityCommit: commit }
  await store.compareAndSwap(null, current)
  const row = { ...directoryIdentity(current), state: 'active' }
  expect(await store.readSessionDirectory('local')).toStrictEqual([{ ...row, retainedTaskActivityAt: at, retainedTaskCompletedAt: at }])
  const invalid = { ...current, activityCommit: { ...commit, priorTasks: [{ ...session.activityCommit.latest, activityState: {
    ...session.activityCommit.latest.activityState, stateEnteredAt: Date.now() + 86_400_000 } }] } }
  await store.compareAndSwap(current, invalid)
  expect(await store.readSessionDirectory('local')).toStrictEqual([row])
})
