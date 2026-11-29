import { createCrashSession } from './packed-crash-session.mjs'
import {
  AgentMuxFileAgentSessionStore,
  agentPromptCondition,
  connectLocalAgentMux
} from '@agentmux/core'

const crashPoint = process.env.AGENTMUX_PROMPT_CRASH_POINT ?? 'after-store-ack'
if (crashPoint !== 'after-store-ack' && crashPoint !== 'submit-before-store-ack') {
  throw new Error(`Unknown prompt crash point: ${crashPoint}`)
}
// 提交路径上只剩一次 CAS：payload 受据不再单独整写，随 submit 受据一次落盘
// （client.ts:2776-2781 提前 return，:2799-2800 一次翻两个受据）。所以真实崩溃窗口只有两个
// ——那次 CAS 落盘之前、之后。原来还有个 before-store-ack 挂在「payload 已 ack、submit 还没」
// 这个中间态上，该态已不存在，用 compareAndSwap 拦截器再也拦不到，已连同断言一并删除。
const beforeSubmitStoreAck = crashPoint === 'submit-before-store-ack'
const agentSessionId = beforeSubmitStoreAck
  ? 'codex-prompt-before-submit-ack-crash'
  : 'codex-prompt-crash'
const submissionId = `packed-${agentSessionId}-operation`

const crash = async (next, submission, phase) => {
  const type = phase === 'submit'
    ? 'prompt-submit-applied-before-store-ack'
    : 'prompt-payload-acknowledged-before-submit'
  const exitCode = phase === 'submit' ? 93 : 91
  await new Promise(() => {
    process.stdout.write(`${JSON.stringify({
      type,
      agentSessionId: next.agentSessionId,
      runId: next.run.runId,
      operationId: submission.submissionId,
      promptCondition,
      payloadRange: submission.payload.inputByteRange,
      submitRange: submission.submit.inputByteRange
    })}\n`, () => process.exit(exitCode))
  })
}

let crashArmed = false
class CrashAtPromptAck extends AgentMuxFileAgentSessionStore {
  async compareAndSwapMetadata(expected, next, ...args) {
    const submission = next?.terminalPromptSubmission
    // 唯一那次受据 CAS：两个受据在同一个 next 里一起从 false 翻成 true。
    const acknowledgement = (
      crashArmed &&
      submission?.submissionId === submissionId &&
      !expected?.terminalPromptSubmission?.submit.acknowledged &&
      submission.submit.acknowledged
    )
    if (acknowledgement && beforeSubmitStoreAck) {
      await crash(next, submission, 'submit')
    }
    const result = await super.compareAndSwapMetadata(expected, next, ...args)
    if (acknowledgement && !beforeSubmitStoreAck) {
      await crash(next, submission, 'payload')
    }
    return result
  }
}

const client = await connectLocalAgentMux({ store: new CrashAtPromptAck() })
const session = await createCrashSession(client, {
  agentSessionId,
  createOperationId: `packed-${agentSessionId}-create`,
  env: {
    AGENTMUX_FAKE_INTERRUPT_AFTER_STOP: '1',
    AGENTMUX_FAKE_READY_MODE: 'stop-after-payload'
  }
})
for (let attempt = 0; attempt < 400; attempt += 1) {
  const replay = await client.readRunReplay(session.run, 0)
  if (replay.replay.some((event) => event.data.includes('codex-controlled-ready-pending'))) break
  if (attempt === 399) throw new Error('Timed out waiting for controlled initial composer')
  await new Promise((resolve) => setTimeout(resolve, 20))
}
await client.writeAgent({ agentSessionId: session.agentSessionId, expectedRun: client.agentSession(session.agentSessionId).run, data: '\u001d', source: 'user' })
if (client.agentSession(session.agentSessionId).terminalPromptReadiness?.readyThroughByte === undefined) {
  await new Promise((resolve) => {
    const unsubscribe = client.onEvent((event) => {
      if (
        event.type === 'agent-session' &&
        event.session.agentSessionId === session.agentSessionId &&
        event.session.terminalPromptReadiness?.readyThroughByte !== undefined
      ) {
        unsubscribe()
        resolve()
      }
    })
    if (
      client.agentSession(session.agentSessionId)
        .terminalPromptReadiness?.readyThroughByte !== undefined
    ) {
      unsubscribe()
      resolve()
    }
  })
}
const promptCondition = agentPromptCondition(client.agentSession(session.agentSessionId))
crashArmed = true
await client.submitAgentPrompt({
  ...promptCondition,
  agentSessionId: session.agentSessionId,
  operationId: submissionId,
  prompt: 'crash-between-phases',
  allowUncertainTurn: true
})
throw new Error('Prompt submission unexpectedly survived the crash checkpoint')
