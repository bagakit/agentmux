import { describe, expect, it } from 'vitest'
import { projectAgentTimelineTimes } from '../src/agent-time.js'
import type { AgentTimelineItem } from '../src/types.js'

const target = { hostId: 'test-host', agentSessionId: 'original' }
const now = 10_000
const item = (id: string, fields: Partial<AgentTimelineItem> = {}): AgentTimelineItem => ({
  id, agentSessionId: target.agentSessionId, source: 'native-hook', kind: 'assistant_message',
  status: 'complete', title: id, createdAt: 100, updatedAt: 9_000, ...fields
})
const read = (items: AgentTimelineItem[], sourceHostId = target.hostId) =>
  projectAgentTimelineTimes(target, { agentSessionId: target.agentSessionId, sourceHostId, items }, undefined, now)

describe('Agent time evidence', () => {
  it('keeps the original native times across journal updates, original timestamps out of order and duplicates', () => {
    const reply = item('reply', { source: 'native-transcript', createdAt: 400 })
    const tool = item('tool', { kind: 'tool_call', source: 'acp', createdAt: 700 })
    const prompt = item('prompt', { kind: 'user_message', authorHuman: true, source: 'native-hook', createdAt: 500 })
    const records = [tool, reply, prompt, { ...reply, updatedAt: now }, tool]
    expect(read(records)).toEqual({ lastActivityAt: 700, lastHumanInputAt: 500 })
  })

  it('keeps a confirmed manual submission as interaction and ignores receipt age and unattended inputs', () => {
    const manual = item('manual', { kind: 'user_message', source: 'user', authorHuman: true, status: 'recorded',
      inputSubmission: { status: 'terminal-confirmed', observation: 'closed' }, createdAt: 300 })
    expect(read([
      manual, { ...manual, id: 'queued', createdAt: 950, inputSubmission: { status: 'waiting', observation: 'owned' } },
      item('agent-input', { kind: 'user_message', source: 'user', authorAgentSessionId: 'another-agent', createdAt: 950 }),
      item('automatic-context', { source: 'agentmux', kind: 'system_message', createdAt: 950 })
    ])).toEqual({ lastActivityAt: null, lastHumanInputAt: 300 })
  })

  it('uses accepted task state entry and ignores recovery and repeated observations', () => {
    const run = { runId: 'restored-run' }
    const result = projectAgentTimelineTimes(target, { ...target, items: [
      item('restored', { kind: 'lifecycle', source: 'native-hook', activityState: { run, boundary: 'restored' }, createdAt: 900 }),
      item('heartbeat', { kind: 'lifecycle', source: 'native-hook', activityState: { run, state: 'working' }, createdAt: 900 }),
      item('work', { kind: 'lifecycle', source: 'native-hook', activityState: { run, state: 'working', stateEnteredAt: 250 }, createdAt: 900 }),
      item('terminal', { source: 'terminal-output', createdAt: 900 }),
      item('system', { kind: 'system_message', createdAt: 900 })
    ] }, { state: 'running', source: 'native-rpc', stateEnteredAt: 900 }, now)
    expect(result.lastActivityAt).toBe(250)
  })

  it('counts the original transcript progress clock only for its working turn', () => {
    const progress = { state: 'working', source: 'native-transcript', nativeTurnId: 'turn', stateEnteredAt: now - 4, observedAt: now - 1 } as const
    expect(projectAgentTimelineTimes(target, undefined, progress, now).lastActivityAt).toBe(progress.observedAt)
    for (const source of ['native-hook', 'native-rpc', 'acp'] as const)
      expect(projectAgentTimelineTimes(target, undefined, { ...progress, source }, now).lastActivityAt).toBe(progress.stateEnteredAt)
    for (const status of [{ ...progress, nativeTurnId: undefined }, { ...progress, observedAt: now + 1 }])
      expect(projectAgentTimelineTimes(target, undefined, status, now).lastActivityAt).toBe(progress.stateEnteredAt)
    expect(projectAgentTimelineTimes(target, undefined, { ...progress, state: 'done', stateEnteredAt: undefined }, now))
      .toStrictEqual({ lastActivityAt: null, lastHumanInputAt: undefined })
  })

  it('reports only eligible future task evidence to cached readers', () => {
    const times: number[] = []
    const activity = { state: 'working', source: 'native-hook', aggregateActivityAt: now + 3 } as const
    const items = [
      item('event', { createdAt: now + 2 }),
      item('state', { kind: 'lifecycle', activityState: {
        run: { runId: 'original' }, state: 'working', stateEnteredAt: now + 1
      } }),
      item('other', { agentSessionId: 'foreign', createdAt: now + 4 }),
      item('output', { source: 'terminal-output', createdAt: now + 5 }),
      item('invalid', { createdAt: Infinity }),
      item('edit', { updatedAt: now + 6 })
    ]
    expect(projectAgentTimelineTimes(target, { ...target, items }, activity, now, at => times.push(at)).lastActivityAt).toBe(100)
    expect(times.sort((a, b) => a - b)).toEqual([now + 1, now + 2, now + 3])
    for (const at of times) expect(projectAgentTimelineTimes(target, { ...target, items }, activity, at).lastActivityAt).toBe(at)
  })

  it('rejects other subjects and invalid times while retaining confirmed state evidence', () => {
    const foreign = item('foreign', { agentSessionId: 'other', createdAt: 950 })
    expect(read([foreign, item('future', { createdAt: now + 1 }), item('unknown', { createdAt: 0 })]).lastActivityAt).toBeNull()
    expect(read([item('wrong-host', { createdAt: 950 })], 'other-host').lastActivityAt).toBeNull()
    expect(projectAgentTimelineTimes(target, undefined, { state: 'working', source: 'native-rpc', stateEnteredAt: 250, aggregateActivityAt: 400 }, now).lastActivityAt).toBe(400)
  })
})

it('keeps the last confirmed completion independent of fresh work, recovery and foreign records', () => {
  const run = { runId: 'first' }
  const done = item('done', { kind: 'lifecycle', source: 'native-transcript', activityState: { run, state: 'done', stateEnteredAt: 250 } })
  const records = [done, { ...done, agentSessionId: 'other', activityState: { run, state: 'done' as const, stateEnteredAt: 950 } },
    item('restored', { kind: 'lifecycle', activityState: { run, boundary: 'restored' }, createdAt: 900 }),
    item('reply', { createdAt: 800 }), item('system', { kind: 'lifecycle', source: 'agentmux', activityState: { run, state: 'done', stateEnteredAt: 900 } })]
  expect(read(records)).toMatchObject({ lastActivityAt: 800, lastCompletedAt: 250 })
  expect(read(records, 'other-host').lastCompletedAt).toBeUndefined()
  expect(projectAgentTimelineTimes(target, undefined, { state: 'done', source: 'native-rpc', stateEnteredAt: 350, aggregateActivityAt: 900 }, now))
    .toMatchObject({ lastActivityAt: 900, lastCompletedAt: 350 })
  expect(projectAgentTimelineTimes(target, undefined, { state: 'done', source: 'native-hook', stateEnteredAt: now + 2 }, now).lastCompletedAt).toBeUndefined()
})
