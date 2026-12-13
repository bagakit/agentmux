// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { AgentMuxContinuityLaunchInput } from '@agentmux/core/agent-session-recovery'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { useAppStore } from '../src/renderer/src/store'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { fixtureEpoch as _historyFixtureEpoch } from '../../../test/fixture-values.mjs'

const dom = composerDOM()
it.each(['launch-carried', 'not-applied', 'unknown'] as const)('shows the original %s carrier through the real mailbox consumer', async state => {
  const session = composerSession(), submissionId = 'original-resume-input'
  const input = { submissionId, prompt: 'Original native launch input', authorHuman: true, sourceChannel: 'message-tool' as const }
  const receipt: AgentMuxContinuityLaunchInput = { input, prompt: input.prompt, digest: 'fixture-source-digest',
    message: { userContent: input.prompt, authorHuman: true, sourceChannel: input.sourceChannel }, delivery: 'launch',
    lifecycleOperationId: 'original-launch', state, ...(state === 'launch-carried' ? {
      key: { kind: 'prompt', agentSessionId: session.id, expectedRun: session.control.run, submissionId },
      receipt: { kind: 'runtime-launch', operationId: 'original-launch', run: session.control.run, observedAt: _historyFixtureEpoch(0, 0, 1) }
    } : {}) }
  useAppStore.setState({ sessions: [session], loading: false, agentSteerQueues: { [session.id]: [{ operationId: submissionId,
    text: input.prompt, status: 'deferred', promptCondition: null, inputIntakeStarted: true,
    resumeInputIntent: { control: { ...session.control, run: { runId: 'original-ended-run' } }, input }, resumeInputReceipt: receipt,
    ...(state === 'launch-carried' ? { archived: true as const } : {}),
    ...(state === 'not-applied' ? { errorCode: 'AGENT_PROMPT_CONDITION_CHANGED' } : {}) }] } })
  await dom.render(<AgentSessionComposer sessionId={session.id} />)
  const mailbox = dom.container.querySelector<HTMLElement>('.composer-mailbox')!
  const event = new Event('toggle'); Object.defineProperty(event, 'newState', { value: 'open' })
  await act(async () => mailbox.dispatchEvent(event))
  await dom.click('[role="tab"][id$="-user-tab"]')
  const selector = '[data-operation-id="original-resume-input"]'
  const record = mailbox.querySelector<HTMLElement>(selector)!
  expect(record).not.toBeNull()
  const expected = state === 'launch-carried' ? '随恢复启动提交' : state === 'not-applied' ? '恢复对话时消息未发出' : '发送结果待核实'
  expect(record.textContent).toContain(expected)
  await dom.click(selector + ' [data-record-key]')
  const row = mailbox.querySelector<HTMLElement>(selector + ' .composer-mailbox__detail')!
  expect(row).not.toBeNull()
  await dom.click('.composer-mailbox__detail .message-delivery-disclosure > summary')
  await vi.waitFor(async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(row.querySelector('.message-delivery-disclosure__body')).not.toBeNull()
  })
  if (state === 'launch-carried') {
    expect(row.textContent).toContain('Runtime 已确认')
    expect(row.textContent).toContain('CLI 是否采用')
    expect(row.querySelector<HTMLButtonElement>('[aria-label="恢复为待发"]')?.disabled).toBe(true)
    expect(row.textContent).not.toContain('发送结果待核实')
  } else if (state === 'not-applied') {
    expect(row.textContent).toContain('恢复对话时消息未发出')
    expect(row.textContent).toContain('原文已保留')
    expect(row.textContent).toContain('追加原文并归档原记录')
    expect(row.textContent).toContain('不会自动发送')
    expect(row.querySelector('[aria-label="移至草稿"]')).not.toBeNull()
    expect(row.querySelector('[aria-label="Send queued message"]')).toBeNull()
    expect(row.textContent).not.toContain('发送结果待核实')
  }
  expect(dom.draft()).toBe('Keep my draft')
})
