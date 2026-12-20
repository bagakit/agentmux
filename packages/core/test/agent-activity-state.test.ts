import { afterEach, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import type { AgentMuxAgentSessionRegistry } from '../src/agent-session-registry.js'
import { projectAgentTimelineTimes } from '../src/agent-time.js'
import { decideContinuousProgress } from '../src/continuous-progress.js'
import { nativeTurnEndFixture } from './fixtures/native-turn-end.js'
import type { AgentMuxAgentSession } from '../src/types.js'

const agentSessionId = 'recipient'
const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const close of cleanups.splice(0)) await close()
  vi.restoreAllMocks()
})

async function activityFixture() {
  const fixture = await nativeTurnEndFixture()
  cleanups.push(fixture.close)
  const sessions: AgentMuxAgentSession[] = []
  fixture.client.onEvent(event => {
    if (event.type === 'agent-session' && event.session.agentSessionId === agentSessionId) sessions.push(event.session)
  })
  const read = () => fixture.client.agentSession(agentSessionId)
  const stored = async () => (await fixture.store.readMetadata(agentSessionId))!
  const directory = async () => (await fixture.client.sessionDirectory('local')).find(entry => entry.agentSessionId === agentSessionId)!
  const timeline = () => fixture.client.sessionTimeline(agentSessionId)
  const reconnect = async () => {
    const count = fixture.observers.length
    fixture.client.disconnect()
    await fixture.client.connectRuntime()
    await fixture.client.statusAgent(agentSessionId)
    await expect.poll(() => fixture.observers.length).toBeGreaterThan(count)
  }
  return { ...fixture, read, stored, directory, timeline, sessions, reconnect }
}

it.each([true, false])('keeps the native event time distinct from observation with initial snapshot %s', async initial => {
  const fixture = await activityFixture()
  const observed = Date.now()
  const nativeObservedAt = observed - 60_000
  await fixture.observe({ state: 'done', recordId: 'first-end', nativeTurnId: 'first', nativeObservedAt,
    ...(initial ? { initialSnapshot: true } : {}) })
  const saved = await fixture.stored()
  expect(saved.nativeTurnEnds?.turns.first?.nativeObservedAt).toBe(nativeObservedAt)
  if (initial) expect(saved.semanticStatus?.observedAt).toBe(nativeObservedAt)
  else expect(saved.semanticStatus!.observedAt).toBeGreaterThanOrEqual(observed)
  expect(saved.semanticStatus?.stateEnteredAt).toBe(nativeObservedAt)
  expect(await fixture.directory()).toMatchObject({ retainedTaskActivityAt: nativeObservedAt, retainedTaskCompletedAt: nativeObservedAt })
  const timeline = await fixture.timeline()
  expect(timeline.items.filter(item => item.activityState)).toMatchObject([
    { createdAt: nativeObservedAt, activityState: { state: 'done', stateEnteredAt: nativeObservedAt } }
  ])
  expect(projectAgentTimelineTimes(saved, timeline)).toMatchObject({ lastActivityAt: nativeObservedAt, lastCompletedAt: nativeObservedAt })
})

it.each([undefined, 0, -1, NaN, Infinity, 0.5, Number.MAX_SAFE_INTEGER])('keeps the exact untimed end without claiming a delivery at %s', async nativeObservedAt => {
  const fixture = await activityFixture()
  await fixture.observe({ state: 'done', recordId: 'untimed', nativeTurnId: 'original',
    ...(nativeObservedAt === undefined ? {} : { nativeObservedAt }) })
  const saved = await fixture.stored()
  expect(saved.nativeTurnEnds?.turns.original).toMatchObject({ recordId: 'untimed' })
  expect(saved.semanticStatus).toMatchObject({ state: 'done', nativeTurnId: 'original' })
  expect(saved.semanticStatus?.stateEnteredAt).toBeUndefined()
  expect((await fixture.directory()).retainedTaskCompletedAt).toBeUndefined()
  expect(projectAgentTimelineTimes(saved, await fixture.timeline()).lastCompletedAt).toBeUndefined()
  await fixture.observe({ state: 'done', recordId: 'duplicate', nativeTurnId: 'original', nativeObservedAt: Date.now() })
  expect((await fixture.stored()).semanticStatus).toEqual(saved.semanticStatus)
  expect((await fixture.directory()).retainedTaskCompletedAt).toBeUndefined()
})

it.each([true, false])('advances consecutive native completions once per turn with initial snapshot %s', async initial => {
  const fixture = await activityFixture()
  const first = Date.now() - 60_000, second = first + 1_000
  const finish = (turn: string, nativeObservedAt: number, recordId = turn) =>
    fixture.observe({ state: 'done', recordId, nativeTurnId: turn, nativeObservedAt, ...(initial ? { initialSnapshot: true } : {}) })
  await finish('first', first)
  await finish('second', second)
  const accepted = await fixture.stored()
  expect(accepted.nativeTurnEnds?.turns.second?.nativeObservedAt).toBe(second)
  expect(accepted.semanticStatus).toMatchObject({ nativeTurnId: 'second', stateEnteredAt: second })
  expect((await fixture.directory()).retainedTaskCompletedAt).toBe(second)
  const writes = vi.spyOn(fixture.store, 'compareAndSwapMetadata')
  await finish('second', second + 1, 'second-again')
  await finish('first', second + 2, 'late-first')
  await finish('first', first)
  expect((await fixture.stored()).semanticStatus).toEqual(accepted.semanticStatus)
  expect(fixture.read().semanticStatus).toEqual(accepted.semanticStatus)
  expect(writes).not.toHaveBeenCalled()
  expect((await fixture.directory()).retainedTaskCompletedAt).toBe(second)
  expect((await fixture.timeline()).items.filter(item => item.activityState).map(item => item.createdAt)).toEqual([first, second])
})

it.each(['working', 'done'] as const)('keeps a queued %s turn confirmed through an immediate older replay', async state => {
  const fixture = await activityFixture()
  const nativeObservedAt = Date.now() - 1
  const previous = { state: 'done' as const, recordId: 'first-end', nativeTurnId: 'first', nativeObservedAt }
  await fixture.observe(previous)
  const report = fixture.observers.at(-1)!
  report({ state, recordId: 'second', nativeTurnId: 'second', nativeObservedAt, turnModelId: 'current' })
  report(previous)
  expect(fixture.read().semanticStatus?.state).toBe('running')
  await fixture.settle()
  const saved = await fixture.stored()
  expect(saved.semanticStatus).toMatchObject({ state, nativeTurnId: 'second' })
  expect(fixture.read().semanticStatus).toEqual(saved.semanticStatus)
  expect(fixture.sessions.at(-1)?.semanticStatus).toEqual(saved.semanticStatus)
  expect(fixture.read().nativeTurnModel).toMatchObject({ nativeTurnId: 'second', id: 'current' })
  expect((await fixture.timeline()).items.filter(item => item.activityState)).toHaveLength(2)
})

it('does not let a queued older replay confirm a turn across an unknown observation', async () => {
  const fixture = await activityFixture()
  const previous = { state: 'done' as const, recordId: 'first-end', nativeTurnId: 'first' }
  const current = { state: 'done' as const, recordId: 'second-end', nativeTurnId: 'second' }
  await fixture.observe(previous)
  const report = fixture.observers.at(-1)!
  report(current)
  report({ state: 'unknown', recordId: 'unknown', nativeTurnId: 'second' })
  report(previous)
  await fixture.settle()
  expect((await fixture.stored()).semanticStatus).toMatchObject({ state: 'done', nativeTurnId: 'second' })
  expect(fixture.read().semanticStatus?.state).toBe('running')
  report(current)
  report(previous)
  await fixture.settle()
  expect(fixture.read().semanticStatus).toMatchObject({ state: 'done', nativeTurnId: 'second' })
})

it('uses the turn identity even for equal or missing clocks and keeps the last proven completion', async () => {
  const fixture = await activityFixture()
  const at = Date.now() - 1
  for (const turn of ['first', 'second', 'untimed']) {
    await fixture.observe({ state: 'done', recordId: turn, nativeTurnId: turn, initialSnapshot: true,
      ...(turn === 'untimed' ? {} : { nativeObservedAt: at }) })
  }
  const saved = await fixture.stored()
  expect(saved.semanticStatus?.nativeTurnId).toBe('untimed')
  expect(saved.semanticStatus?.stateEnteredAt).toBeUndefined()
  expect((await fixture.directory()).retainedTaskCompletedAt).toBe(at)
  const records = (await fixture.timeline()).items.filter(item => item.activityState)
  expect(records.map(item => item.activityState && 'state' in item.activityState && item.activityState.stateEnteredAt))
    .toEqual([at, at, undefined])
})

it('retains a delayed original end without replacing the newer turn or its live model', async () => {
  const fixture = await activityFixture()
  const at = Date.now() - 1
  await fixture.observe({ state: 'working', recordId: 'new-start', nativeTurnId: 'new', nativeObservedAt: at, turnModelId: 'current' })
  const current = fixture.read()
  await fixture.observe({ state: 'done', recordId: 'old-end', nativeTurnId: 'old', nativeObservedAt: at - 1, turnModelId: 'earlier' })
  const saved = await fixture.stored()
  expect(saved.nativeTurnEnds?.turns.old?.recordId).toBe('old-end')
  expect(saved.semanticStatus).toEqual(current.semanticStatus)
  expect(fixture.read().nativeTurnModel).toEqual(current.nativeTurnModel)
  expect(fixture.read().semanticStatus).toEqual(current.semanticStatus)
  expect((await fixture.directory()).retainedTaskCompletedAt).toBeUndefined()
})

it('stores working order outside the original turn ends in both active and prepared records', async () => {
  const fixture = await activityFixture()
  await fixture.observe({ state: 'working', recordId: 'start', nativeTurnId: 'active', sequence: 11, nativeObservedAt: Date.now() })
  const session = await fixture.stored()
  const registry = fixture.inner.registry as AgentMuxAgentSessionRegistry
  const original = await registry.reserveExisting('resume', agentSessionId, session.run, 'prepare-original')
  const pending = await registry.prepareResume(original, session)
  const db = new DatabaseSync(fixture.store.path, { readOnly: true })
  try {
    const rows = db.prepare(`SELECT json AS metadata FROM sessions WHERE id=?
      UNION ALL SELECT json_extract(json,'$.preparedSession') FROM reservations WHERE id=?`).all(agentSessionId, agentSessionId)
    expect(rows).toHaveLength(2)
    const snapshots = rows.map(row => JSON.parse(String(row.metadata)))
    for (const stored of snapshots)
      expect(stored.nativeTurnEnds).toEqual({ run: session.run, providerId: session.providerId, nativeHandle: session.nativeHandle, turns: {} })
    for (const stored of snapshots)
      expect(stored.nativeStatusPosition).toMatchObject({ nativeTurnId: 'active', sequence: 11 })
    expect(fixture.read()).not.toHaveProperty('nativeStatusPosition')
    expect((await fixture.store.readLifecycleReservation(agentSessionId))).toEqual(pending)
  } finally {
    db.close()
    await registry.releaseLifecycle(pending)
  }
})

it('keeps the working turn across an older sequenced end on a new reader', async () => {
  const fixture = await activityFixture()
  const at = Date.now() - 1_000
  const working = { state: 'working' as const, recordId: 'new-start', nativeTurnId: 'new', sequence: 11, nativeObservedAt: at }
  await fixture.observe(working)
  const original = (await fixture.stored()).semanticStatus
  await fixture.reconnect()
  await fixture.observe({ state: 'done', recordId: 'old-end', nativeTurnId: 'old', sequence: 10,
    nativeObservedAt: at + 1, initialSnapshot: true })
  const saved = await fixture.stored()
  expect(saved.nativeTurnEnds?.turns.old).toMatchObject({ recordId: 'old-end', sequence: 10 })
  expect(saved.semanticStatus).toEqual(original)
  const { session, observation, run } = await fixture.client.statusAgent(agentSessionId)
  expect(session.retainedTaskIdle).toBeUndefined()
  expect(decideContinuousProgress({ session, observation, inputByte: run.acceptedInputBytes, tickId: 'next', now: Date.now() }))
    .toMatchObject({ kind: 'skip' })
  expect((await fixture.directory()).retainedTaskCompletedAt).toBeUndefined()
  await fixture.observe(working)
  expect(fixture.read().semanticStatus).toEqual(original)
  await fixture.observe({ state: 'done', recordId: 'new-end', nativeTurnId: 'new', sequence: 12, nativeObservedAt: at - 1 })
  expect(fixture.read()).toMatchObject({ retainedTaskIdle: true, retainedTaskCompletedAt: at - 1,
    semanticStatus: { state: 'done', nativeTurnId: 'new' } })
})

it('reports live work after a clock reversal without reusing the prior idle for automatic input', async () => {
  const fixture = await activityFixture()
  const at = Date.now() - 1_000
  const previous = { state: 'done' as const, recordId: 'first-end', nativeTurnId: 'first', nativeObservedAt: at }
  await fixture.observe(previous)
  await fixture.observe({ state: 'working', recordId: 'second-start', nativeTurnId: 'second', nativeObservedAt: at - 1, turnModelId: 'current' })
  const { session, observation, run } = await fixture.client.statusAgent(agentSessionId)
  expect(decideContinuousProgress({ session, observation, inputByte: run.acceptedInputBytes, tickId: 'next', now: Date.now() }))
    .toEqual({ kind: 'skip', reason: 'working' })
  expect(observation.semantic).toBe('active')
  expect(session).toMatchObject({ semanticStatus: { state: 'working', nativeTurnId: 'second' },
    nativeTurnModel: { id: 'current' }, retainedTaskCompletedAt: at })
  expect(session.retainedTaskIdle).toBeUndefined()
  await fixture.observe(previous)
  expect(fixture.read().semanticStatus).toEqual(session.semanticStatus)
  await fixture.observe({ state: 'done', recordId: 'second-end', nativeTurnId: 'second', nativeObservedAt: at + 1 })
  expect(fixture.read()).toMatchObject({ retainedTaskIdle: true, retainedTaskCompletedAt: at + 1 })
})

it('does not reconfirm idle from an unseen end ordered only by its clock', async () => {
  const fixture = await activityFixture()
  const at = Date.now() - 1
  await fixture.observe({ state: 'done', recordId: 'first-end', nativeTurnId: 'first', nativeObservedAt: at })
  await fixture.observe({ state: 'done', recordId: 'other-end', nativeTurnId: 'other', nativeObservedAt: at - 1 })
  expect((await fixture.stored()).nativeTurnEnds?.turns.other?.recordId).toBe('other-end')
  expect((await fixture.client.statusAgent(agentSessionId)).observation.semantic).toBe('unknown')
  expect(fixture.sessions.at(-1)?.semanticStatus?.state).toBe('running')
  await fixture.observe({ state: 'working', recordId: 'next-start', nativeTurnId: 'next', nativeObservedAt: at })
  expect(fixture.read().semanticStatus).toMatchObject({ state: 'working', nativeTurnId: 'next' })
})

it.each([true, false])('adopts the exact newer sequenced end on reconnect with original time known %s', async timed => {
  const fixture = await activityFixture()
  const at = Date.now() - 1_000
  const first = { state: 'done' as const, recordId: 'first-end', nativeTurnId: 'first', nativeObservedAt: at, sequence: 1 }
  const second = { state: 'done' as const, recordId: 'second-end', nativeTurnId: 'second', sequence: 2,
    ...(timed ? { nativeObservedAt: at + 1 } : {}) }
  await fixture.observe(first)
  await fixture.change(current => ({ ...current, nativeSourceObservation: {
    state: 'unknown', run: current.run, observedAt: current.updatedAt, reason: 'current-main-unconfirmed' } }))
  await fixture.observe(second)
  const retained = await fixture.stored()
  expect(retained.nativeTurnEnds?.turns.second).toMatchObject({ recordId: second.recordId, sequence: second.sequence })
  expect(retained.semanticStatus?.nativeTurnId).toBe(first.nativeTurnId)
  await fixture.change(({ nativeSourceObservation: _unconfirmed, ...current }) => current)
  await fixture.reconnect()
  await fixture.observe({ ...second, nativeObservedAt: at + 1, initialSnapshot: true })
  const saved = await fixture.stored()
  expect(saved.semanticStatus).toMatchObject({ state: 'done', nativeTurnId: second.nativeTurnId })
  expect(saved.semanticStatus?.stateEnteredAt).toBe(second.nativeObservedAt)
  expect(saved.nativeTurnEnds).toEqual(retained.nativeTurnEnds)
  expect(fixture.read().semanticStatus).toEqual(saved.semanticStatus)
  expect((await fixture.directory()).retainedTaskCompletedAt).toBe(second.nativeObservedAt ?? at)
  await fixture.reconnect()
  await fixture.observe({ ...first, initialSnapshot: true })
  expect((await fixture.stored()).semanticStatus).toEqual(saved.semanticStatus)
  expect(fixture.read().semanticStatus?.state).toBe('running')
  await fixture.observe(second)
  expect(fixture.read().semanticStatus).toEqual(saved.semanticStatus)
  expect((await fixture.timeline()).items.filter(item => item.activityState)).toHaveLength(2)
})

it.each(['same', 'other', 'missing', 'earlier', 'invalid'] as const)('requires the same original stream for a retained end without an ordinal (%s)', async origin => {
  const fixture = await activityFixture()
  const at = Date.now() - 1_000
  const first = { state: 'done' as const, nativeTurnId: 'first', recordId: 'first-end', nativeObservedAt: at,
    sourcePosition: { sourceId: 'original', offset: 100 } }
  const offset = origin === 'earlier' ? 50 : origin === 'invalid' ? Infinity : 200
  const second = { state: 'done' as const, nativeTurnId: 'second', recordId: 'second-end', nativeObservedAt: at + 1,
    ...(origin === 'missing' ? {} : { sourcePosition: { sourceId: origin === 'other' ? 'different' : 'original', offset } }) }
  await fixture.observe(first)
  await fixture.change(current => ({ ...current, nativeSourceObservation: {
    state: 'unknown', run: current.run, observedAt: current.updatedAt, reason: 'current-main-unconfirmed' } }))
  await fixture.observe(second)
  expect((await fixture.stored()).nativeTurnEnds?.turns.second?.recordId).toBe(second.recordId)
  await fixture.change(({ nativeSourceObservation: _unconfirmed, ...current }) => current)
  await fixture.reconnect()
  await fixture.observe({ ...second, initialSnapshot: true })
  const confirmed = origin === 'same'
  expect(fixture.read().semanticStatus?.state).toBe(confirmed ? 'done' : 'running')
  expect((await fixture.directory()).retainedTaskCompletedAt).toBe(confirmed ? at + 1 : at)
  expect((await fixture.stored()).semanticStatus?.nativeTurnId).toBe(confirmed ? 'second' : 'first')
  expect(fixture.read()).not.toHaveProperty('nativeStatusPosition')
  if (origin === 'other') {
    await fixture.observe({ state: 'working', nativeTurnId: 'fresh', recordId: 'fresh-start', nativeObservedAt: at + 2,
      sourcePosition: { sourceId: 'different', offset: 240 } })
    expect(fixture.read().semanticStatus).toMatchObject({ state: 'working', nativeTurnId: 'fresh' })
  }
})

it.each(['working', 'done'] as const)('binds a legacy %s position only on an exact record replay', async state => {
  const fixture = await activityFixture()
  const at = Date.now() - 1_000
  const original = { state, nativeTurnId: 'original', recordId: 'original-record', nativeObservedAt: at,
    ...(state === 'done' ? { endReason: 'completed' as const } : {}) }
  await fixture.observe({ ...original, sequence: 101 })
  const accepted = await fixture.stored()
  const sourcePosition = { sourceId: 'stream', offset: 100 }
  await fixture.reconnect()
  await fixture.observe({ ...original, initialSnapshot: true, recordId: 'other-record', sourcePosition })
  if (state === 'done') expect((await fixture.client.statusAgent(agentSessionId)).observation.semantic).toBe('unknown')
  expect((await fixture.stored()).nativeStatusPosition?.sourcePosition).toBeUndefined()
  expect((await fixture.directory()).retainedTaskCompletedAt).toBe(state === 'done' ? at : undefined)

  await fixture.reconnect()
  await fixture.observe({ ...original, initialSnapshot: true, sourcePosition })
  const { session, observation } = await fixture.client.statusAgent(agentSessionId)
  expect(observation.semantic).toBe(state === 'done' ? 'idle' : 'active')
  expect(session.semanticStatus).toEqual(accepted.semanticStatus)
  expect(session.retainedTaskActivityAt).toBe(at)
  expect(session.retainedTaskCompletedAt).toBe(state === 'done' ? at : undefined)
  expect((await fixture.stored()).nativeStatusPosition).toEqual({ nativeTurnId: 'original', sourcePosition })

  await fixture.observe({ state: 'done', nativeTurnId: 'next', recordId: 'next-end', nativeObservedAt: at + 1,
    sequence: 1, sourcePosition: { sourceId: 'stream', offset: 120 } })
  expect(fixture.read()).toMatchObject({ semanticStatus: { state: 'done', nativeTurnId: 'next' }, retainedTaskCompletedAt: at + 1 })
})

it('checks the original byte order independently of native ordinals', async () => {
  const fixture = await activityFixture()
  const at = Date.now() - 1_000
  await fixture.observe({ state: 'working', nativeTurnId: 'first', recordId: 'start', sequence: 2, nativeObservedAt: at,
    sourcePosition: { sourceId: 'original', offset: 100 } })
  await fixture.reconnect()
  await fixture.observe({ state: 'done', nativeTurnId: 'other', recordId: 'other-end', sequence: 3, nativeObservedAt: at + 1,
    initialSnapshot: true, sourcePosition: { sourceId: 'original', offset: 50 } })
  expect(fixture.read().semanticStatus?.state).toBe('running')
  expect(fixture.read().retainedTaskIdle).toBeUndefined()
  expect((await fixture.directory()).retainedTaskCompletedAt).toBeUndefined()
  await fixture.observe({ state: 'done', nativeTurnId: 'first', recordId: 'end', sequence: 4, nativeObservedAt: at + 2,
    sourcePosition: { sourceId: 'original', offset: 120 } })
  expect(fixture.read().retainedTaskCompletedAt).toBe(at + 2)
  await fixture.reconnect()
  await fixture.observe({ state: 'working', nativeTurnId: 'first', recordId: 'start', nativeObservedAt: at + 3,
    initialSnapshot: true, sourcePosition: { sourceId: 'original', offset: 100 } })
  expect((await fixture.stored()).semanticStatus?.state).toBe('done')
  expect(fixture.read().semanticStatus?.state).toBe('running')
})

it('rejects an older snapshot and a renumbered replay while retaining the exact original ends', async () => {
  const fixture = await activityFixture()
  const at = Date.now() - 1_000
  const first = { state: 'done' as const, recordId: 'first-end', nativeTurnId: 'first', nativeObservedAt: at, sequence: 1 }
  const current = { ...first, recordId: 'current-end', nativeTurnId: 'current', nativeObservedAt: at + 1, sequence: 3 }
  await fixture.observe(first)
  await fixture.observe(current)
  const confirmed = await fixture.stored()
  await fixture.reconnect()
  await fixture.observe({ ...first, recordId: 'missed-end', nativeTurnId: 'missed', nativeObservedAt: at + 2, sequence: 2, initialSnapshot: true })
  const saved = await fixture.stored()
  expect(saved.nativeTurnEnds?.turns.missed).toMatchObject({ recordId: 'missed-end', sequence: 2 })
  expect(saved.semanticStatus).toEqual(confirmed.semanticStatus)
  expect(fixture.read().semanticStatus?.state).toBe('running')
  await fixture.observe(current)
  expect(fixture.read().semanticStatus).toEqual(confirmed.semanticStatus)
  await fixture.observe({ ...first, recordId: 'another-receipt', nativeObservedAt: at + 3, sequence: 4 })
  expect((await fixture.stored()).nativeTurnEnds).toEqual(saved.nativeTurnEnds)
  expect((await fixture.stored()).semanticStatus).toEqual(confirmed.semanticStatus)
  expect((await fixture.client.statusAgent(agentSessionId)).observation.semantic).toBe('unknown')
  await fixture.reconnect()
  await fixture.observe({ state: 'working', recordId: 'next-start', nativeTurnId: 'next', nativeObservedAt: at, sequence: 5, initialSnapshot: true })
  expect(fixture.read().semanticStatus).toMatchObject({ state: 'working', nativeTurnId: 'next', observedAt: at })
})

it.each([true, false])('preserves progress through an earlier replacement clock with a known entry %s', async timed => {
  const fixture = await activityFixture()
  const at = Date.now() - 1_000
  await fixture.observe({ state: 'working', nativeTurnId: 'first', recordId: 'start', sequence: 1,
    ...(timed ? { nativeObservedAt: at } : {}) })
  await fixture.observe({ state: 'working', nativeTurnId: 'first', recordId: 'item', sequence: 2, nativeObservedAt: at + 20 })
  expect(fixture.read().semanticStatus?.stateEnteredAt).toBe(timed ? at : undefined)
  expect(fixture.read().retainedTaskActivityAt).toBe(at + 20)
  await fixture.observe({ state: 'working', nativeTurnId: 'next', recordId: 'next-start', sequence: 3, nativeObservedAt: at + 10 })
  expect(fixture.read().semanticStatus).toMatchObject({ state: 'working', nativeTurnId: 'next', observedAt: at + 10 })
  expect(fixture.read().retainedTaskActivityAt).toBe(at + 20)
  await fixture.observe({ state: 'done', nativeTurnId: 'next', recordId: 'next-end', sequence: 4 })
  expect((await fixture.directory()).retainedTaskActivityAt).toBe(at + 20)
  expect(fixture.read().retainedTaskCompletedAt).toBeUndefined()
  expect((await fixture.timeline()).items.filter(item => item.activityState)).toHaveLength(2)
})

it('projects the previous completion through new work, reads and events without loading history', async () => {
  const fixture = await activityFixture()
  const completed = Date.now() - 60_000, working = completed + 1, progress = working + 1
  await fixture.observe({ state: 'done', recordId: 'done', nativeTurnId: 'original', nativeObservedAt: completed })
  const history = vi.spyOn(fixture.store, 'loadTimeline')
  const directory = vi.spyOn(fixture.store, 'readSessionDirectory')
  await fixture.observe({ state: 'working', recordId: 'start', nativeTurnId: 'next', nativeObservedAt: working })
  const prior = (await fixture.stored()).activityCommit
  await fixture.observe({ state: 'working', recordId: 'progress', nativeTurnId: 'next', nativeObservedAt: progress })
  const expected = { retainedTaskActivityAt: progress, retainedTaskCompletedAt: completed }
  expect(fixture.sessions.at(-1)).toMatchObject(expected)
  expect(fixture.read()).toMatchObject({ ...expected, semanticStatus: { state: 'working', stateEnteredAt: working, observedAt: progress } })
  expect(fixture.read()).not.toHaveProperty('retainedTaskIdle')
  expect(fixture.read()).not.toHaveProperty('activityCommit')
  expect(fixture.client.agentSessions()).toMatchObject([expected])
  expect((await fixture.client.statusAgent(agentSessionId)).session).toMatchObject(expected)
  expect((await fixture.stored()).activityCommit).toEqual(prior)
  expect(await fixture.stored()).not.toHaveProperty('retainedTaskCompletedAt')
  expect(history).not.toHaveBeenCalled()
  expect(directory).not.toHaveBeenCalled()
  expect(await fixture.directory()).toMatchObject(expected)
})

it.each(['changed', 'ambiguous', 'unknown'] as const)('qualifies retained evidence against the original source on %s', async state => {
  const fixture = await activityFixture()
  const nativeObservedAt = Date.now() - 1
  await fixture.observe({ state: 'done', recordId: 'original', nativeTurnId: 'original', nativeObservedAt })
  expect(fixture.read().retainedTaskCompletedAt).toBe(nativeObservedAt)
  await fixture.change(current => {
    const observedAt = current.updatedAt + 1
    return { ...current, updatedAt: observedAt,
      nativeSourceObservation: { run: current.run, observedAt, state, reason: 'current-main-unconfirmed' },
      ...(state === 'changed' ? { observedNativeHandle: { kind: 'provider' as const, providerId: current.providerId, sessionId: 'other' } } : {}) }
  })
  const expected = state === 'unknown' ? nativeObservedAt : undefined
  const projected = fixture.read()
  expect(projected.retainedTaskCompletedAt).toBe(expected)
  expect(projected.retainedTaskActivityAt).toBe(expected)
  expect((await fixture.directory()).retainedTaskCompletedAt).toBe(expected)
  expect(projected.nativeHandle).toEqual((await fixture.stored()).nativeHandle)
})
