import type { AgentInputMoteSource, AgentMuxAgentSession } from '@agentmux/core'
import { mobileCapability, type MobileConversationClient } from './mobile-conversation-client'
import { agentPromptCondition, agentPromptNotApplied } from '@agentmux/core/prompt-condition'
import { nativeTargetSourceUnconfirmed } from '@agentmux/core/agent-status'
import { randomClientRequestId } from '@agentmux/core/relay-hosted'
import { questionReplyKey, submitQuestionReply,
  questionReplyState, type ConversationQuestionInput, type ConversationQuestionTarget, type QuestionReplyAttempt, type QuestionReplyState } from '@agentmux/client-ui/conversation-question-reply'
import type { createLocalDrafts } from './local-drafts'
import type { ConversationConflict } from '../recovery/device-workface'
import { addressParts } from '../recovery/device-draft-index'
import { recordQuestionFailure } from './mobile-delivery-diagnostics'

export type MobileQuestionReplyAttempt = QuestionReplyAttempt & { runtimeId: string | null; hostId: string }
type Local = ReturnType<typeof createLocalDrafts>
type QuestionOwner = { session: AgentMuxAgentSession | null | undefined; runtimeId: string | null | undefined }
type ReplyScope = { hostId: string | undefined; runtimeId: string | null | undefined }

/** The protocol record is only unique inside its execution owner. Keep the Session
 * first for the device's bounded per-Session index. */
export function mobileQuestionKey(sessionId: string, target: ConversationQuestionTarget, scope: ReplyScope): string {
  return JSON.stringify([sessionId, scope.runtimeId, scope.hostId, questionReplyKey(sessionId, target)])
}

function operationKey(local: Local, sessionId: string, target: ConversationQuestionTarget, scope: ReplyScope): string {
  const key = mobileQuestionKey(sessionId, target, scope)
  if (local.questions.has(key)) return key
  const legacyKey = questionReplyKey(sessionId, target)
  const legacy = local.questions.get(legacyKey)
  // Older drafts have no owner. Only a recorded, exact operation proves ownership.
  return scope.runtimeId && legacy?.runtimeId === scope.runtimeId && legacy.hostId === scope.hostId ? legacyKey : key
}

const notAppliedDiagnostic = { code: 'QUESTION_REPLY_NOT_APPLIED', message: '答复没有送达，可以重新发送。' }
export async function submitMobileQuestionReply(local: Local, sessionId: string, client: MobileConversationClient | null,
  input: ConversationQuestionInput, notify: () => void, owner: QuestionOwner, moteSource?: AgentInputMoteSource): Promise<void> {
  if (!client || owner.session?.agentSessionId !== sessionId) throw new Error('请重新读取原对话，答案仍保留在这台手机上。')
  const { hostId, run } = owner.session
  const key = operationKey(local, sessionId, input, { hostId, runtimeId: owner.runtimeId })
  const previous = local.questions.get(key)
  const startedAt = Date.now()
  let stage: 'preflight' | 'retain' | 'dispatch' | 'receipt' = 'preflight'
  let operationId: string | null = null
  try {
    const clicked = structuredClone({ ...input, ...(moteSource ? { moteSource } : {}) })
    const reply = mobileCapability(client, 'replySessionQuestion')
    // An authenticated point read can still supply the condition without a Session event stream.
    const session = await mobileCapability(client, 'readAgentSession')(sessionId)
    const runtimeId = client.runtimeOwnerIdentity?.()?.runtimeId ?? null
    if (local.questions.get(key) !== previous) throw new Error('另一个页面更新了这条答复，请核对记录。')
    if (session?.agentSessionId !== sessionId || session.hostId !== hostId || session.run.runId !== run.runId ||
        !owner.runtimeId || runtimeId !== owner.runtimeId || nativeTargetSourceUnconfirmed(session) ||
        session.nativeHandle?.kind !== 'provider' || session.nativeHandle.providerId !== clicked.source.providerId ||
        session.nativeHandle.sessionId !== clicked.source.nativeSessionId ||
        previous && (previous.hostId !== hostId || previous.runtimeId !== runtimeId ||
          previous.input.expectedRun.runId !== run.runId || questionReplyKey(sessionId, previous.input) !== questionReplyKey(sessionId, input))) {
      throw new Error('无法确认原问题的执行端和来源，请重新读取对话。原答复与草稿已保留。')
    }
    await submitQuestionReply<MobileQuestionReplyAttempt>({
      sessionId,
      get: () => local.questions.get(key),
      create: () => ({ phase: 'sending', runtimeId, hostId,
        input: { ...clicked, ...agentPromptCondition(session), operationId: randomClientRequestId() } }),
      retain: async (next, expected) => {
        if (next.phase === 'sending') {
          stage = 'retain'
          operationId = next.input.operationId
        }
        if (local.questions.get(key) !== expected) throw new Error('另一个页面更新了这条答复，请核对记录。')
        local.questions.set(key, next)
        notify()
        const saved = await local.saveReply('questions', key)
        notify()
        if (!saved || local.questions.get(key) !== next) throw new Error(local.saveIssue ?? '答复还没存到这台手机上，恢复设备存储后可以重试。')
        if (next.phase === 'sending' && runtimeId && runtimeId !== client.runtimeOwnerIdentity?.()?.runtimeId) {
          throw new Error('当前连接已变化，这次没有发送。请重新核对原对话。')
        }
      },
      submit: async frozen => {
        stage = 'dispatch'
        const receipt = await reply({ ...frozen, agentSessionId: sessionId, authorHuman: true, sourceChannel: 'question-reply' })
        stage = 'receipt'
        return receipt
      }
    })
  } catch (error) {
    recordQuestionFailure(local.diagnostics, client, `question.async.${stage}`,
      { startedAt, runtimeId: owner.runtimeId, agentSessionId: sessionId, hostId, expectedRun: run, operationId })
    throw error
  }
}
function originalReplyNotApplied(attempt: MobileQuestionReplyAttempt, sessionId: string, session?: AgentMuxAgentSession | null, runtimeId?: string | null): boolean {
  const fact = session && agentPromptNotApplied(session)
  return session?.agentSessionId === sessionId && session.hostId === attempt.hostId &&
    attempt.runtimeId !== null && attempt.runtimeId === runtimeId && fact?.submissionId === attempt.input.operationId &&
    fact.run.runId === attempt.input.expectedRun.runId
}
export function mobileQuestionReplyState(local: Local, sessionId: string, target: ConversationQuestionTarget, scope: ReplyScope): QuestionReplyState | undefined {
  const attempt = local.questions.get(operationKey(local, sessionId, target, scope))
  return scope.runtimeId && attempt?.runtimeId === scope.runtimeId && attempt.hostId === scope.hostId &&
    questionReplyKey(sessionId, attempt.input) === questionReplyKey(sessionId, target) ? questionReplyState(attempt) : undefined
}
export function mobileQuestionConflictVisible(item: ConversationConflict, sessionId: string, scope: ReplyScope): boolean {
  if (!scope.hostId || !scope.runtimeId || item.bucket !== 'questions' && item.bucket !== 'questionDrafts') return false
  if (item.bucket === 'questions') {
    const attempt = item.value as MobileQuestionReplyAttempt
    return attempt.runtimeId === scope.runtimeId && attempt.hostId === scope.hostId &&
      (item.key === mobileQuestionKey(sessionId, attempt.input, scope) || item.key === questionReplyKey(sessionId, attempt.input))
  }
  const parts = addressParts(item.key)
  if (parts?.length !== 4 || parts[0] !== sessionId || parts[1] !== scope.runtimeId || parts[2] !== scope.hostId) return false
  const target = addressParts(parts[3])
  return target?.length === 5 && target[0] === sessionId && target.every(value => typeof value === 'string' && value.length > 0)
}
export async function reconcileMobileQuestionReplies(local: Local, sessionId: string, session?: AgentMuxAgentSession | null, runtimeId?: string | null): Promise<boolean> {
  if (!session || !agentPromptNotApplied(session)) return false
  const saves: Promise<boolean>[] = []
  for (const [key, attempt] of local.questions.forSession(sessionId)) {
    if (attempt.phase !== 'unknown' || key !== mobileQuestionKey(sessionId, attempt.input, attempt) && key !== questionReplyKey(sessionId, attempt.input)) continue
    if (originalReplyNotApplied(attempt, sessionId, session, runtimeId)) {
      local.questions.set(key, { ...attempt, phase: 'rejected', diagnostic: notAppliedDiagnostic })
      saves.push(local.saveReply('questions', key))
    }
  }
  await Promise.all(saves)
  return saves.length > 0
}
