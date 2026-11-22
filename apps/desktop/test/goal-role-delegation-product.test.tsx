// @vitest-environment happy-dom
import { createElement } from 'react'
import { expect, it } from 'vitest'
import { AGENTMUX_GOAL_SKILL_ENTRY } from '@agentmux/core/goal-role-guidance'
import { fixture, mount, container, evidence } from './helpers/goal-responsibility-product'
import { GoalDelegationWork } from '../src/renderer/src/components/GoalDelegationWork'
import { useAppStore } from '../src/renderer/src/store'

it('actual compiled delegation preserves the original authenticated Core source and readable executor role through the mounted consumer', async () => {
  const f = await fixture(), returned = await f.delegate('worker-a')
  const goal = (await f.demands.get('goal'))!, original = goal.delegations![0]!
  const source = await f.client.readMessage({ operationId: original.operationId })
  expect(returned).toMatchObject({ ok: true, operation: 'goal.delegate' })
  expect(source!.envelope).toMatchObject({ operationId: 'delegate-worker-a', messageId: 'source-worker-a',
    senderSessionId: 'owner', senderRunId: 'owner-run', recipientSessionId: 'worker-a', recipientRunId: 'worker-a-run', threadId: 'thread-worker-a' })
  expect(source!.envelope.body).toBe(original.text)
  expect(original.requestText).toBe('Original task for worker-a')
  expect(original.text.startsWith(original.requestText! + '\n\n')).toBe(true)
  const marker = '[AgentMux delegation]\n', offset = source!.envelope.body.lastIndexOf(marker)
  expect(offset).toBeGreaterThan(0)
  const guidance = source!.envelope.body.slice(offset + marker.length)
  expect(guidance).toContain('You are the executor for Goal goal.')
  expect(guidance).toContain('message read --message-id source-worker-a')
  expect(guidance).toContain('amux goal report --input FILE')
  expect(guidance).not.toMatch(/agentmux\.goal-delegation\.v1|worker-a-run|thread-worker-a/u)
  expect(guidance.split(AGENTMUX_GOAL_SKILL_ENTRY)).toHaveLength(2)
  expect(source!.envelope.application).toMatchObject({ schema: 'agentmux.goal-delegation.v1',
    data: { goalId: 'goal', delegationOperationId: original.operationId, alignmentRevision: original.alignmentRevision } })
  expect(f.nativeInputs).toMatchObject([{ operationId: original.operationId, messageId: original.sourceMessageId, recipient: 'worker-a', body: original.text }])
  await f.publish(); await mount(createElement(GoalDelegationWork, { demand: useAppStore.getState().demands.goal! }))
  expect(useAppStore.getState().demands.goal!.responsibility!.executions[0]).toMatchObject({
    binding: 'unconfirmed', phase: 'unknown', basis: { inputSubmissionId: null },
    execution: { operationId: original.operationId, agentSessionId: 'worker-a', runId: 'worker-a-run' } })
  expect(container.querySelector('[data-goal-responsibility="goal"]')!.textContent).toContain('worker-a')
  expect(f.stop).not.toHaveBeenCalled()
  await evidence('original-delegation-core-source-canonical-executor-role', { ...await f.proof(), originalCoreMessage: source }, 'patrol')
}, 30_000)
