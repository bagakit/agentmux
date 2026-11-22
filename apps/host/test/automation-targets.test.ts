
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { AutomationQueue } from '@agentmux/cadence'
import { ContinuousProgressLoopManager } from '../src/continuous-progress-loop-manager.js'
import { ContinuousProgressLoopStore } from '../src/continuous-progress-loop-store.js'

it('executes unrelated Mote schedules while their neighbor is held', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'amux-target-'))
  const now = 10_000
  const manager = new ContinuousProgressLoopManager(new ContinuousProgressLoopStore(join(directory, 'loops.json')), async () => 'sent', () => now)
  let release!: () => void
  let reachedSecond!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  const secondEntered = new Promise<void>(resolve => { reachedSecond = resolve })
  const dispatch = vi.fn(async (work: { mote: { spaceId: string } }, _body, tick) => {
    if (work.mote.spaceId === 'mote-a') await hold
    else reachedSecond()
    return { conversationId: work.mote.spaceId, messageId: tick.operationId }
  })
  manager.setMoteScheduleThreads({
    resource: async work => ({ path: join(directory, work.mote.spaceId), executors: () => [] }),
    dispatch,
    hasUnpreparedOccurrence: () => false, reportingInput: async () => null,
    readHistory: async () => ({ coverage: 'recorded-inputs', entries: [], nextCursor: null })
  })
  let running: Promise<void> | undefined
  try {
    await manager.start()
    for (const id of ['mote-a', 'mote-b']) {
      const workspacePath = join(directory, id)
      await manager.call('schedule.create', {
        operationId: id, afterMs: 60_000, prompt: 'scheduled work',
        mote: { target: { spaceId: id, zoneId: id + '-zone', expectedResource: { hostId: 'local', workspaceId: id, workspacePath } } }
      }, { principal: { kind: 'user', id: 'person' } })
    }
    running = manager.check(now + 60_000)
    await Promise.race([secondEntered, new Promise(resolve => setTimeout(resolve, 300))])
    expect(dispatch.mock.calls.map(([work]) => work.mote.spaceId)).toEqual(['mote-a', 'mote-b'])
  } finally {
    release()
    await running?.catch(() => {});
    await manager.stop()
    await rm(directory, { recursive: true, force: true })
  }
})

it('serializes one destination across a cancelled waiter and lets other destinations run', async () => {
  const queue = new AutomationQueue(), calls: string[] = []
  const head = Promise.withResolvers<void>(), wait = new AbortController()
  const scope = ['session', 'one'] as const
  const first = queue.enqueue(scope, async () => { calls.push('first'); await head.promise })
  const second = queue.enqueue(scope, async () => { calls.push('cancelled') }, wait.signal)
  const third = queue.enqueue(scope, async () => { calls.push('third') })
  try {
    await queue.enqueue(['session', 'two'], async () => { calls.push('other') })
    wait.abort()
    await second
    expect(calls).toEqual(['first', 'other'])
  } finally { head.resolve(); await Promise.all([first, second, third]) }
  expect(calls).toEqual(['first', 'other', 'third'])
})
