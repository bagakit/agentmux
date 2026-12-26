import { expect, it } from 'vitest'
import type { AgentObservation } from '@agentmux/core/agent-status'
import { agentPresentationState, type AgentPresentationFacts } from '../src/lib/agent-presentation'

const session: AgentPresentationFacts = { kind: 'agent', processState: 'running', status: { state: 'running' } }
const observation: AgentObservation = {
  process: 'running', semantic: 'unknown', readiness: 'unknown', source: 'native-hook', observedAt: 1, stale: false
}

it.each([
  ['active', 'Working', '工作中'],
  ['unknown', 'Activity not confirmed', '活动待确认'],
  ['idle', 'Idle', '空闲'],
  ['unsupported', 'Activity not reported', '未报告活动']
] as const)('localizes %s without changing the observed status', (semantic, en, zh) => {
  const current = { ...observation, semantic }
  const original = agentPresentationState(session, current, false)
  expect(original.stateLabel).toBe(en)
  expect(agentPresentationState(session, current, false, 'zh')).toEqual({ ...original, stateLabel: zh })
})

it('distinguishes expired activity, unavailable observations, and an exited agent', () => {
  const expired = { ...observation, stale: true, reason: 'activity-stale' as const }
  expect(agentPresentationState(session, expired, false, 'zh').stateLabel).toBe('活动信号已过期')
  expect(agentPresentationState({ ...session, runUnobserved: true }, undefined, false, 'zh').stateLabel).toBe('未观测到运行状态')
  const exited = { ...session, processState: 'exited', status: { state: 'exited' } } as const
  expect(agentPresentationState(exited, undefined, false, 'zh').stateLabel).toBe('已停止')
  expect(agentPresentationState(exited, undefined, false).stateLabel).toBe('Stopped')
})
