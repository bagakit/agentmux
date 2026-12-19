import { afterEach, expect, it, vi } from 'vitest'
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
