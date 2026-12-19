import { appendFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync, StatementSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, it, vi } from 'vitest'
import { AgentMuxFileAgentSessionStore, AgentMuxMemoryAgentSessionStore } from '../src/agent-session-store.js'
import { AgentMuxClient } from '../src/client.js'
import { agentPromptCondition } from '../src/agent-prompt-condition.js'
import type { AgentMuxAgentSessionRegistry } from '../src/agent-session-registry.js'
import { beginCapturedStream, capturedHistorySchema, commitCapturedMutation, readyCapturedStream } from '../src/captured-history.js'
import { readDirectoryRows } from '../src/session-directory-store.js'
import { parseRpcAgentSession } from '../src/agent-session-codec.js'
import { advanceAgentActivityCommit, agentActivityTimelineItem } from '../src/agent-activity-state.js'
import type { AgentActivityCommit, AgentActivityObservation, AgentMuxStoredAgentSession, AgentStatus, AgentTimelineItem } from '../src/types.js'
import { capturedStorageSession } from './helpers/captured-history-fixture.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'
import { retiredReopenFixture } from './fixtures/retired-reopen.js'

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

function activityOwner(client: AgentMuxClient) {
  return client as unknown as {
    registry: AgentMuxAgentSessionRegistry
    persistSemanticStatus(id: string, run: AgentMuxStoredAgentSession['run'], status: AgentStatus): Promise<AgentMuxStoredAgentSession>
  }
}

it('consumes the first prompt against a semantic-only delivery without claiming a history acknowledgement', async () => {
  const agentSessionId = 'semantic-only'
  const fixture = await rpcOwnerFixture([agentSessionId])
  const { client, store, inner } = fixture
  try {
    const original = (await store.readMetadata(agentSessionId))!
    const completed = original.createdAt + 1
    await store.compareAndSwap(original, { ...original, updatedAt: completed + 1,
      semanticStatus: { source: 'native-hook', state: 'done', stateEnteredAt: completed, observedAt: completed + 1 } })
    await inner.registry.load(original.hostId)
    const before = client.agentSession(agentSessionId)
    expect(before).toMatchObject({ retainedTaskCompletedAt: completed, retainedTaskIdle: true })
    await client.submitAgentPrompt({ ...agentPromptCondition(before), agentSessionId, operationId: 'first-input', prompt: 'Continue' })
    const reader = new AgentMuxFileAgentSessionStore(join(fixture.root, 'sessions.json'))
    const saved = (await reader.readMetadata(agentSessionId))!
    expect(saved.semanticStatus?.idleEvidenceConsumed).toBe(true)
    expect(saved.semanticStatus?.stateEnteredAt).toBeUndefined()
    expect(saved.activityCommit).toMatchObject({ latestCommitted: false, latest: {
      source: 'native-hook', activityState: { run: original.run, state: 'done', stateEnteredAt: completed } } })
    expect((await reader.loadTimeline(agentSessionId)).items.filter(item => item.activityState)).toEqual([])
    const times = { retainedTaskCompletedAt: completed, retainedTaskActivityAt: completed }
    expect(await reader.readSessionDirectory(original.hostId)).toMatchObject([times])
    expect(client.agentSession(agentSessionId)).toMatchObject(times)
    expect(client.agentSession(agentSessionId)).not.toHaveProperty('retainedTaskIdle')
    const working = Date.now()
    await activityOwner(client).persistSemanticStatus(agentSessionId, original.run, { source: 'acp', state: 'working', observedAt: working })
    expect(await reader.readSessionDirectory(original.hostId)).toMatchObject([{ ...times, retainedTaskActivityAt: working }])
    const accepted = (await reader.readMetadata(agentSessionId))!.activityCommit!
    expect(accepted.latestCommitted).toBe(true)
    expect(accepted.pending).toBeUndefined()
    expect((await reader.loadTimeline(agentSessionId)).items.filter(item => item.activityState).map(item => item.id))
      .toEqual([saved.activityCommit!.latest.id, accepted.latest.id])
  } finally {
    await fixture.close()
    vi.restoreAllMocks()
  }
})

it.each(['File', 'Memory'] as const)('%s keeps only timed semantic-only deliveries across work, resume and stop', async kind => {
  const root = await mkdtemp(join(tmpdir(), 'amux-semantic-only-'))
  const path = join(root, 'sessions.sqlite')
  const store = kind === 'File' ? new AgentMuxFileAgentSessionStore(path) : new AgentMuxMemoryAgentSessionStore()
  const client = new AgentMuxClient({ store })
  try {
    const owner = activityOwner(client)
    const reader = () => kind === 'File' ? new AgentMuxFileAgentSessionStore(path) : store
    for (const action of ['work', 'resume', 'stop']) {
      for (const timed of [true, false]) {
        const session = capturedStorageSession(root, `${action}-${timed}`)
        const { agentSessionId, hostId, run } = session
        const completed = session.createdAt + 1, working = completed + 2
        await store.compareAndSwap(null, { ...session, updatedAt: completed + 1, semanticStatus: {
          source: 'native-transcript', state: 'done', observedAt: completed + 1, ...(timed ? { stateEnteredAt: completed } : {}) } })
        await owner.registry.load(hostId)
        expect(client.agentSession(agentSessionId).retainedTaskCompletedAt).toBe(timed ? completed : undefined)
        if (action === 'work') {
          await owner.persistSemanticStatus(agentSessionId, run, { source: 'acp', state: 'working', observedAt: working })
          expect((await reader().loadTimeline(agentSessionId)).items.map(item => item.activityState))
            .toEqual([{ run, state: 'working', stateEnteredAt: working }])
        } else if (action === 'resume') {
          const reservation = await owner.registry.reserveExisting('resume', agentSessionId, run, agentSessionId)
          const resumed = await owner.registry.commitLifecycle(reservation, { ...session, run: { runId: `next-${agentSessionId}` },
            retiredRuns: [run], updatedAt: working })
          expect(resumed?.semanticStatus).toBeUndefined()
          expect(resumed?.activityCommit?.latestCommitted).not.toBe(true)
        } else {
          const reservation = await owner.registry.reserveExisting('stop', agentSessionId, run, agentSessionId,
            { daemonInstance: 'directory-owner', operationKey: agentSessionId, runId: run.runId })
          await owner.registry.commitLifecycle(reservation, null)
          expect((await reader().readRetiredAgentSession(agentSessionId))?.activityCommit?.latestCommitted).not.toBe(true)
        }
        const expected = { ...(timed ? { retainedTaskCompletedAt: completed, retainedTaskActivityAt: completed } : {}),
          ...(action === 'work' ? { retainedTaskActivityAt: working } : {}) }
        const row = (await reader().readSessionDirectory(hostId)).find(entry => entry.agentSessionId === agentSessionId)
        expect.soft(row, agentSessionId).toStrictEqual({ ...directoryIdentity(session), state: action === 'stop' ? 'retired' : 'active', ...expected })
        if (action !== 'stop') {
          const projected = client.agentSession(agentSessionId)
          expect.soft(projected.retainedTaskCompletedAt, agentSessionId).toBe(timed ? completed : undefined)
          expect(projected.retainedTaskIdle).toBeUndefined()
        }
      }
    }
  } finally {
    await client.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

it.each(['File', 'Memory'] as const)('%s keeps a newer semantic completion when Working replaces the old commit', async kind => {
  const root = await mkdtemp(join(tmpdir(), 'amux-directory-semantic-'))
  const path = join(root, 'sessions.sqlite')
  const store = kind === 'File' ? new AgentMuxFileAgentSessionStore(path) : new AgentMuxMemoryAgentSessionStore()
  const client = new AgentMuxClient({ store })
  try {
    const { session } = priorRunSession(root)
    const { agentSessionId, hostId, run } = session
    const original = session.activityCommit.latest
    const latest = { ...original, source: 'native-hook' as const, activityState: { ...original.activityState, run } }
    const completed = latest.createdAt + 1, working = completed + 2
    await store.compareAndSwap(null, { ...session, activityCommit: { latest, latestCommitted: true },
      semanticStatus: { source: 'native-hook', state: 'done', stateEnteredAt: completed, observedAt: completed + 1 } })
    const owner = activityOwner(client)
    await owner.registry.load(hostId)
    expect(await client.sessionDirectory(hostId)).toMatchObject([{ retainedTaskCompletedAt: completed }])
    await owner.persistSemanticStatus(agentSessionId, run, { source: 'acp', state: 'working', observedAt: working })
    const reader = kind === 'File' ? new AgentMuxFileAgentSessionStore(path) : store
    expect(await reader.readSessionDirectory(hostId)).toStrictEqual([
      { ...directoryIdentity(session), state: 'active', retainedTaskActivityAt: working, retainedTaskCompletedAt: completed }
    ])
    const saved = owner.registry.get(agentSessionId)
    expect(saved.activityCommit).toEqual((await reader.readMetadata(agentSessionId))?.activityCommit)
    expect(saved.activityCommit?.priorTasks).toMatchObject([{ source: 'native-hook', activityState: { run, state: 'done', stateEnteredAt: completed } }])
    expect((await reader.loadTimeline(agentSessionId)).items.map(item => item.activityState)).toEqual([saved.activityCommit!.latest.activityState])
  } finally {
    await client.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

it.each(['File', 'Memory'] as const)('%s retains in-turn progress separately from entry and completion after resume', async kind => {
  const root = await mkdtemp(join(tmpdir(), 'amux-directory-progress-'))
  const path = join(root, 'sessions.sqlite')
  const store = kind === 'File' ? new AgentMuxFileAgentSessionStore(path) : new AgentMuxMemoryAgentSessionStore()
  const client = new AgentMuxClient({ store })
  try {
    const { session, at } = priorRunSession(root)
    const { agentSessionId, hostId, run } = session
    const entry = at + 1, progress = at + 2
    const commit = advanceAgentActivityCommit(session.activityCommit, { id: 'started', source: 'native-transcript',
      createdAt: entry, activityState: { run, state: 'working', stateEnteredAt: entry } })
    const active = { ...session, activityCommit: { ...commit, latestCommitted: true } }
    await store.compareAndSwap(null, { ...active, semanticStatus: { source: 'native-transcript', nativeTurnId: 'first',
      state: 'working', stateEnteredAt: entry, observedAt: progress } })
    const { registry } = activityOwner(client)
    await registry.load(hostId)
    const expected = { retainedTaskActivityAt: progress, retainedTaskCompletedAt: at }
    expect(client.agentSession(agentSessionId)).toMatchObject(expected)
    const publicSession = { ...client.agentSession(agentSessionId), taskHistoryRunId: run.runId }
    expect(parseRpcAgentSession(publicSession)).toMatchObject({ ...expected, taskHistoryRunId: run.runId })
    expect(() => parseRpcAgentSession({ ...publicSession, taskHistoryRunId: 'foreign' })).toThrow()
    expect(() => parseRpcAgentSession({ ...publicSession, retainedTaskActivityAt: -1 })).toThrow()
    expect(() => parseRpcAgentSession({ ...publicSession, retainedTaskCompletedAt: 'unconfirmed' })).toThrow()
    const reservation = await registry.reserveExisting('resume', agentSessionId, run, 'resume-progress')
    const resumed = await registry.commitLifecycle(reservation, { ...active, run: { runId: 'resumed' },
      retiredRuns: [...session.retiredRuns, run], updatedAt: session.updatedAt + 1 })
    const reader = kind === 'File' ? new AgentMuxFileAgentSessionStore(path) : store
    expect(await reader.readSessionDirectory(hostId)).toMatchObject([expected])
    expect(resumed?.activityCommit?.latest.activityState).toEqual(commit.latest.activityState)
    expect(resumed?.semanticStatus).toBeUndefined()
    expect(client.agentSession(agentSessionId)).not.toHaveProperty('retainedTaskIdle')
    await registry.load(hostId)
    expect(client.agentSession(agentSessionId)).toMatchObject(expected)
  } finally {
    await client.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

it.each(['resume', 'stop'] as const)('retains progress without a known state entry across %s', async action => {
  const root = await mkdtemp(join(tmpdir(), 'amux-directory-progress-'))
  const path = join(root, 'sessions.sqlite')
  const store = new AgentMuxFileAgentSessionStore(path)
  const client = new AgentMuxClient({ store })
  try {
    const { session, at } = priorRunSession(root)
    const { agentSessionId, hostId, run } = session
    const commit = advanceAgentActivityCommit(session.activityCommit, { id: 'untimed', source: 'native-transcript',
      createdAt: 0, activityState: { run, state: 'working' } })
    const active = { ...session, activityCommit: { ...commit, latestCommitted: true } }
    await store.compareAndSwap(null, { ...active, semanticStatus: { source: 'native-transcript', nativeTurnId: 'first',
      state: 'working', observedAt: at + 2 } })
    const { registry } = activityOwner(client)
    await registry.load(hostId)
    const expected = { retainedTaskActivityAt: at + 2, retainedTaskCompletedAt: at }
    expect(client.agentSession(agentSessionId)).toMatchObject(expected)
    if (action === 'resume') {
      const reservation = await registry.reserveExisting('resume', agentSessionId, run, 'resume-progress')
      await registry.commitLifecycle(reservation, { ...active, run: { runId: 'resumed' },
        retiredRuns: [...session.retiredRuns, run], updatedAt: session.updatedAt + 1 })
    } else {
      const stop = await registry.reserveExisting('stop', agentSessionId, run, 'stop-progress',
        { daemonInstance: 'directory-owner', operationKey: 'stop-progress', runId: run.runId })
      await registry.commitLifecycle(stop, null)
    }
    const reader = new AgentMuxFileAgentSessionStore(path)
    expect(await reader.readSessionDirectory(hostId)).toMatchObject([{ ...expected, state: action === 'stop' ? 'retired' : 'active' }])
  } finally {
    await client.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

it.each(['File', 'Memory'] as const)('%s retains a superseded semantic time through resume without reviving the old state', async kind => {
  const root = await mkdtemp(join(tmpdir(), 'amux-directory-resume-'))
  const path = join(root, 'sessions.sqlite')
  const store = kind === 'File' ? new AgentMuxFileAgentSessionStore(path) : new AgentMuxMemoryAgentSessionStore()
  const client = new AgentMuxClient({ store })
  try {
    const { session, at } = priorRunSession(root)
    const { agentSessionId, hostId, run } = session
    const completed = at + 1
    await store.compareAndSwap(null, { ...session,
      semanticStatus: { source: 'native-transcript', state: 'done', stateEnteredAt: completed, observedAt: completed + 1 } })
    const { registry } = activityOwner(client)
    await registry.load(hostId)
    const reservation = await registry.reserveExisting('resume', agentSessionId, run, 'resume-original')
    const resumed = await registry.commitLifecycle(reservation, { ...session, run: { runId: 'new-run' },
      retiredRuns: [...session.retiredRuns, run], updatedAt: session.updatedAt + 1 })
    const reader = kind === 'File' ? new AgentMuxFileAgentSessionStore(path) : store
    expect(resumed?.semanticStatus).toBeUndefined()
    expect(resumed?.activityCommit).toEqual((await reader.readMetadata(agentSessionId))?.activityCommit)
    expect(await reader.readSessionDirectory(hostId)).toStrictEqual([
      { ...directoryIdentity(session), state: 'active', retainedTaskActivityAt: completed, retainedTaskCompletedAt: completed }
    ])
    await activityOwner(client).persistSemanticStatus(agentSessionId, resumed!.run, { source: 'acp', state: 'working', observedAt: completed + 2 })
    expect(await client.sessionDirectory(hostId)).toMatchObject([{ retainedTaskCompletedAt: completed }])
    const stop = await registry.reserveExisting('stop', agentSessionId, resumed!.run, 'stop-original',
      { daemonInstance: 'directory-owner', operationKey: 'stop-original', runId: resumed!.run.runId })
    await registry.commitLifecycle(stop, null)
    expect(await reader.readSessionDirectory(hostId)).toMatchObject([
      { state: 'retired', retainedTaskActivityAt: completed + 2, retainedTaskCompletedAt: completed }
    ])
  } finally {
    await client.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

it.each([true, false])('does not adopt the old transcript end on explicit reopen with predecessor available=%s', async available => {
  const fixture = await retiredReopenFixture('codex')
  const { client, old, store, path } = fixture
  try {
    const { agentSessionId, hostId } = old
    const event = (type: string, turn: string, at: number) => JSON.stringify({ type: 'event_msg', timestamp: new Date(at).toISOString(),
      payload: { type, turn_id: turn, thread_id: old.nativeHandle!.sessionId } }) + '\n'
    await appendFile(path, event('task_complete', 'original-turn', old.createdAt + 1))
    const provider = client.providers.get(old.providerId)
    const read = vi.spyOn(provider as Required<Pick<typeof provider, 'readPromptExecutionEvidence'>>, 'readPromptExecutionEvidence')
    if (!available) read.mockRejectedValueOnce(new Error('Original transcript temporarily unavailable'))
    const observations = vi.spyOn(client as unknown as { ensureNativeStatusObservation(...args: unknown[]): Promise<boolean> }, 'ensureNativeStatusObservation')
    const reopened = await client.reopenAgent(fixture.input)
    await client.statusAgent(agentSessionId)
    expect(await observations.mock.results.at(-1)?.value).toBe(true)
    const current = client.agentSession(agentSessionId)
    expect.soft(current.semanticStatus).toBeUndefined()
    expect.soft(current.retainedTaskIdle).toBeUndefined()
    expect.soft(current.retainedTaskCompletedAt).toBeUndefined()
    expect.soft((await store.readMetadata(agentSessionId))?.nativeTurnEnds).toBeUndefined()
    expect.soft((await client.sessionDirectory(hostId))[0]?.retainedTaskCompletedAt).toBeUndefined()
    expect.soft(read).toHaveBeenCalledOnce()
    if (available) expect.soft(reopened.nativePromptPredecessor).toMatchObject({ run: reopened.run, previousRun: old.run })
    else expect(reopened.nativePromptPredecessor).toBeUndefined()
    const at = Date.now()
    await appendFile(path, event('task_started', 'fresh-turn', at - 1) + event('task_complete', 'fresh-turn', at))
    await vi.waitFor(() => expect(client.agentSession(agentSessionId)).toMatchObject({
      run: reopened.run, semanticStatus: { state: 'done', nativeTurnId: 'fresh-turn' }, retainedTaskCompletedAt: at, retainedTaskIdle: true
    }))
    expect((await store.readMetadata(agentSessionId))?.nativeStatusPosition).toMatchObject({
      nativeTurnId: 'fresh-turn', sourcePosition: { sourceId: expect.any(String), offset: expect.any(Number) }
    })
    expect(fixture.starts).toHaveLength(1)
  } finally {
    await fixture.close()
    vi.restoreAllMocks()
  }
})

it('keeps an intermediate Run completion after repeated resume, stop and explicit reopen', async () => {
  const fixture = await retiredReopenFixture('claude', 1, 'creation-run')
  const { client, inner, old, storePath } = fixture
  try {
    const { agentSessionId, hostId } = old
    const owner = activityOwner(client)
    const ended = new Set<string>()
    const status = inner.kernel.status
    inner.kernel.status = async (id: string) => ended.has(id) ? fixture.run(id, false) : status(id)
    const identity = inner.kernel.identity()
    inner.kernel.creationRuntimeIdentity = () => ({ runtimeId: 'fixture-runtime', instanceId: identity.daemonInstanceId,
      buildIdentity: identity.buildIdentity, protocolVersion: identity.protocolVersion })
    inner.kernel.startPrepared = (request: object, operationKey: string) => inner.kernel.start({ ...request, operationKey })
    const createBinding = inner.hookServer.createBinding
    inner.hookServer.createBinding = (_id: string, _provider: string, bindingId: string) => ({ ...createBinding(), bindingId })
    const first = await client.reopenAgent(fixture.input)
    const earlier = Date.now() - 100
    await owner.persistSemanticStatus(agentSessionId, first.run, { source: 'acp', state: 'done', observedAt: earlier })
    expect(client.agentSession(agentSessionId).retainedTaskCompletedAt).toBe(earlier)
    await owner.registry.update(agentSessionId, first.run, session => ({ ...session,
      nativeSourceObservation: { state: 'ambiguous', run: first.run, reason: 'multiple main sources', observedAt: session.updatedAt } }))
    expect(client.agentSession(agentSessionId).retainedTaskCompletedAt).toBeUndefined()
    ended.add(first.run.runId)
    const middle = await client.resumeAgent({ agentSessionId, operationId: 'middle-resume', prompt: 'Continue the original task' })
    expect(middle.nativeSourceObservation).toBeUndefined()
    expect(middle.retiredRuns).toContainEqual(first.run)
    expect.soft(middle.retainedTaskCompletedAt, 'resume return').toBeUndefined()
    expect.soft(client.agentSession(agentSessionId).retainedTaskCompletedAt, 'committed session').toBeUndefined()
    expect.soft((await new AgentMuxFileAgentSessionStore(storePath).readSessionDirectory(hostId))[0]?.retainedTaskCompletedAt,
      'cold directory').toBeUndefined()
    const completed = Date.now() - 2
    await owner.persistSemanticStatus(agentSessionId, middle.run, { source: 'native-transcript', state: 'done',
      stateEnteredAt: completed, observedAt: completed + 1 })
    ended.add(middle.run.runId)
    const last = await client.resumeAgent({ agentSessionId, operationId: 'last-resume', prompt: 'Start another task' })
    const working = Date.now()
    await owner.persistSemanticStatus(agentSessionId, last.run, { source: 'acp', state: 'working', observedAt: working })
    const times = { retainedTaskCompletedAt: completed, retainedTaskActivityAt: working }
    const read = () => new AgentMuxFileAgentSessionStore(storePath).readSessionDirectory(hostId)
    expect(await read()).toMatchObject([{ agentSessionId, state: 'active', ...times }])
    ended.add(last.run.runId)
    await client.stopAgent(agentSessionId, last.run, { operationId: 'close-original' })
    const retired = (await fixture.store.readRetiredAgentSession(agentSessionId))!
    expect(await read()).toMatchObject([{ agentSessionId, state: 'retired', ...times }])
    const reopened = await client.reopenAgent({ agentSessionId, operationId: 'continue-original', expectedRetiredAt: retired.observedAt })
    expect(reopened).toMatchObject({ agentSessionId, hostId, nativeHandle: old.nativeHandle, reopenedFrom: { run: last.run }, ...times })
    expect(reopened.semanticStatus).toBeUndefined()
    expect(reopened.retiredRuns).not.toContainEqual(middle.run)
    expect(await fixture.store.loadRetiredRuns()).toContainEqual(middle.run)
    expect(await read()).toMatchObject([{ agentSessionId, state: 'active', ...times }])
    const saved = owner.registry.get(agentSessionId)
    expect(saved.activityCommit?.priorTasks).toContainEqual(
      expect.objectContaining({ activityState: expect.objectContaining({ run: middle.run, stateEnteredAt: completed }) }))
    for (const change of [{ agentSessionId: 'other-session' }, { hostId: 'other-host' },
      { reopenedFrom: { ...saved.reopenedFrom!, run: first.run } }]) {
      const other = new AgentMuxMemoryAgentSessionStore()
      const copy = { ...capturedStorageSession(fixture.root, agentSessionId), run: reopened.run, retiredRuns: [last.run],
        activityCommit: saved.activityCommit!, reopenedFrom: saved.reopenedFrom!, ...change }
      await other.compareAndSwap(null, copy)
      expect((await other.readSessionDirectory(copy.hostId))[0]?.retainedTaskCompletedAt).toBeUndefined()
    }
    await owner.persistSemanticStatus(agentSessionId, reopened.run, { source: 'acp', state: 'working', observedAt: working + 1 })
    expect(await client.sessionDirectory(hostId)).toMatchObject([{ ...times, retainedTaskActivityAt: working + 1 }])
  } finally {
    await fixture.close()
    vi.restoreAllMocks()
  }
})

it.each(['changed', 'ambiguous', 'unknown'] as const)('qualifies pending activity after resume with source state %s', async state => {
  const store = new AgentMuxMemoryAgentSessionStore()
  const client = new AgentMuxClient({ store })
  try {
    const { session, at } = priorRunSession(tmpdir())
    const { agentSessionId, hostId, run } = session
    const pending = { ...session.activityCommit.latest, id: 'pending-end', activityState: { ...session.activityCommit.latest.activityState, run } }
    const latest = { id: 'boundary', source: 'run-process', createdAt: at + 20,
      activityState: { run, boundary: 'lost', previousObservationId: pending.id } } as const
    const activityCommit = { latest, latestCommitted: false, pending, priorTasks: [session.activityCommit.latest] }
    await store.compareAndSwap(null, { ...session, activityCommit,
      nativeSourceObservation: { state, run, reason: 'native observation', observedAt: at + 30 },
      ...(state === 'changed' ? { observedNativeHandle: { kind: 'provider', providerId: session.providerId, sessionId: 'other' } } : {}) })
    const { registry } = activityOwner(client)
    const expected = state === 'unknown' ? at : undefined
    const read = async () => (await client.sessionDirectory(hostId))[0]!
    await registry.load(hostId)
    expect((await read()).retainedTaskCompletedAt).toBe(expected)
    const reservation = await registry.reserveExisting('resume', agentSessionId, run, 'resume-source')
    const nextRun = { runId: 'next' }
    await registry.commitLifecycle(reservation, { ...session, activityCommit, run: nextRun,
      retiredRuns: [...session.retiredRuns, run], updatedAt: session.updatedAt + 1 })
    expect(registry.get(agentSessionId).activityCommit).toMatchObject({ pending, latest, latestCommitted: false })
    expect(client.agentSession(agentSessionId).retainedTaskCompletedAt).toBe(expected)
    expect((await read()).retainedTaskCompletedAt).toBe(expected)
    const working = at + 50
    await registry.update(agentSessionId, nextRun, current => ({ ...current,
      activityCommit: advanceAgentActivityCommit(current.activityCommit, { id: 'current', source: 'acp', createdAt: working,
        activityState: { run: nextRun, state: 'working', stateEnteredAt: working } }) }))
    expect((await read()).retainedTaskActivityAt).toBe(working)
    expect((await read()).retainedTaskCompletedAt).toBe(expected)
    const current = registry.get(agentSessionId)
    expect(current.activityCommit?.pending).toEqual(pending)
    const repeat = await registry.reserveExisting('resume', agentSessionId, nextRun, 'repeat-resume')
    const lastRun = { runId: 'last' }
    await registry.commitLifecycle(repeat, { ...current, run: lastRun, retiredRuns: [...current.retiredRuns, nextRun],
      updatedAt: current.updatedAt + 1 })
    expect((await read()).retainedTaskActivityAt).toBe(working)
    expect((await read()).retainedTaskCompletedAt).toBe(expected)
    await activityOwner(client).persistSemanticStatus(agentSessionId, lastRun, { source: 'acp', state: 'done', observedAt: working + 1 })
    expect((await read()).retainedTaskCompletedAt).toBe(working + 1)
  } finally { await client.dispose() }
})

it('keeps a conflicting source unconfirmed when the original Session is stopped', async () => {
  const store = new AgentMuxMemoryAgentSessionStore()
  const { session, at } = priorRunSession(tmpdir())
  const { agentSessionId, hostId, run } = session
  const latest = { ...session.activityCommit.latest, activityState: { ...session.activityCommit.latest.activityState, run } }
  await store.compareAndSwap(null, { ...session, activityCommit: { latest, latestCommitted: true },
    nativeSourceObservation: { state: 'ambiguous', run, reason: 'multiple native sources', observedAt: at } })
  const row = directoryIdentity(session)
  expect(await store.readSessionDirectory(hostId)).toStrictEqual([{ ...row, state: 'active' }])
  const reservation = { kind: 'stop' as const, agentSessionId, expectedRun: run, reservationId: 'stop-conflict',
    ownerId: 'directory-owner', ownerPid: process.pid, expiresAt: Date.now() + 60_000, operationId: 'stop-conflict',
    stopOperation: { daemonInstance: 'directory-owner', operationKey: 'stop-conflict', runId: run.runId } }
  await store.reserveLifecycle(reservation)
  await store.commitLifecycle(reservation, null)
  expect(await store.readSessionDirectory(hostId)).toStrictEqual([{ ...row, state: 'retired' }])
  expect((await store.readRetiredAgentSession(agentSessionId))?.activityCommit?.latest).toEqual(latest)
})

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

it.each(['advance', 'acknowledgement'])('retries on %s after the captured stream finishes preparing', async trigger => {
  const root = await mkdtemp(join(tmpdir(), 'amux-directory-preparing-'))
  try {
    const path = join(root, 'sessions.sqlite')
    const store = new AgentMuxFileAgentSessionStore(path)
    const { session, at } = priorRunSession(root)
    const { agentSessionId, hostId, run } = session
    const done = session.activityCommit.latest
    const boundary = { id: 'lost', source: 'run-process', createdAt: at + 1,
      activityState: { run, boundary: 'lost', previousObservationId: done.id } } as const
    const legacy = { ...session, activityCommit: { latest: boundary, latestCommitted: true } }
    await store.compareAndSwap(null, legacy)
    const db = new DatabaseSync(path)
    try {
      db.exec(capturedHistorySchema)
      beginCapturedStream(db, agentSessionId, null)
      const tail = commitCapturedMutation(db, { type: 'append', agentSessionId, item: agentActivityTimelineItem(agentSessionId, done) }, true)
      const advance = async (state: 'working' | 'waiting', entered: number) => {
        const current = (await store.readMetadata(agentSessionId))!
        const next = { ...current, activityCommit: advanceAgentActivityCommit(current.activityCommit, {
          id: state, source: 'acp', createdAt: entered, activityState: { run, state, stateEnteredAt: entered } }) }
        const published = vi.fn()
        await store.compareAndSwapMetadata(current, next, undefined, undefined, undefined, published)
        expect(published).toHaveBeenCalledWith(await store.readMetadata(agentSessionId))
      }
      const read = () => new AgentMuxFileAgentSessionStore(path).readSessionDirectory(hostId)
      const row = { ...directoryIdentity(session), state: 'active', retainedTaskActivityAt: at + 2 }
      await advance('working', at + 2)
      expect(await read()).toStrictEqual([row])
      readyCapturedStream(db, agentSessionId, null, tail.revision, [])
      expect(await read()).toStrictEqual([{ ...row, retainedTaskCompletedAt: at }])
      if (trigger === 'acknowledgement') {
        const current = (await store.readMetadata(agentSessionId))!
        const commit = current.activityCommit!
        await store.applyTimelineMutation({ type: 'append', agentSessionId, item: agentActivityTimelineItem(agentSessionId, commit.latest) })
        await store.compareAndSwapMetadata(current, { ...current, activityCommit: { ...commit, latestCommitted: true } },
          undefined, undefined, undefined, vi.fn())
      } else await advance('waiting', at + 3)
      expect((await store.readMetadata(agentSessionId))?.activityCommit?.priorTasks).toContainEqual(done)
      db.exec("UPDATE captured_streams SET state='preparing'")
      expect(await read()).toStrictEqual([{ ...row, retainedTaskActivityAt: trigger === 'advance' ? at + 3 : at + 2, retainedTaskCompletedAt: at }])
    } finally { db.close() }
  } finally { await rm(root, { recursive: true, force: true }) }
})

it.each([20, 201])('caps legacy directory reads and checks at most one writer window across %i boundaries', async count => {
  const root = await mkdtemp(join(tmpdir(), 'amux-directory-cost-'))
  try {
    const path = join(root, 'sessions.sqlite')
    const store = new AgentMuxFileAgentSessionStore(path)
    const { session, at } = priorRunSession(root)
    const { agentSessionId, run } = session
    const done = session.activityCommit.latest
    const observations: AgentActivityObservation[] = [done]
    for (let index = 1; index <= count; index++) observations.push({
      id: 'boundary-' + index, source: 'run-process', createdAt: at + index + 10, activityState: { run,
        boundary: index % 2 ? 'lost' : 'restored', previousObservationId: observations.at(-1)!.id }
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
      const predecessors = observations.slice(0, -1).reverse().map(item => item.id)
      expect([...reads]).toEqual(predecessors.slice(0, 4))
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
      const lookup = vi.spyOn(StatementSync.prototype, 'get')
      try {
        await write()
        const loaded = lookup.mock.results.flatMap(result => {
          const body = result.type === 'return' ? result.value?.body : undefined
          return typeof body === 'string' ? [JSON.parse(body).id] : []
        })
        expect(loaded).toEqual(predecessors.slice(0, 200))
      } finally { lookup.mockRestore() }
      expect(published).toHaveBeenCalledWith(await store.readMetadata(agentSessionId))
      expect(read()).toStrictEqual([{ ...row, retainedTaskActivityAt: at + 200, ...(count <= 200 ? { retainedTaskCompletedAt: at } : {}) }])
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
