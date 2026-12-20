import { useEffect, useMemo, useRef, useState } from 'react'
import { mobileCapability, type MobileConversationClient } from './mobile-conversation-client'
import type { AgentMuxAgentSession, AgentMuxInteractionOperationIntent, AgentMuxInteractionOperationReceipt, AgentMuxInteractionRequest, AgentMuxInteractionResponse } from '@agentmux/core'
import { agentInteractionActiveRequest, agentInteractionResponseUnavailableReason, agentInteractionOperationReceiptMatches, agentInteractionRequestsMatch } from '@agentmux/core/agent-interaction-state'
import { interactionReceiptPhase } from '@agentmux/client-ui/interaction-receipt-presentation'
import { deliveryOutcome, errorMessage } from './delivery'
import { recordQuestionFailure } from './mobile-delivery-diagnostics'
import type { createLocalDrafts, ResponseAttempt } from './local-drafts'
import { useMobileWebUpdatePendingAction } from '../mobile-web/update-safety'
import { getDeviceWorkface } from '../recovery/device-workface'

type MobileInteractionControllerOptions = {
  local: ReturnType<typeof createLocalDrafts>
  client: MobileConversationClient | null
  agentSessionId: string | null
  session: AgentMuxAgentSession | null
  available: boolean
}

/** Focus and conversation share a page owner. An outstanding read has no durable delivery state. */
const pendingByPage = new WeakMap<MobileInteractionControllerOptions['local'], Map<string, Promise<unknown>>>()

// Two surfaces may display the same frozen response. Only an inspection on
// the same connection may share its pending read. No result is cached here.
const inspections = new WeakMap<ResponseAttempt, { client: MobileConversationClient; read: Promise<void> }>()

export function mobileInteractionRequestKey(session: string, host: string, runtime: string | null | undefined, run: string, request: string): string {
  return JSON.stringify([session, host, runtime, run, request])
}

/** A Focus link pins what the user saw. Only the observed live request can answer. */
export type MobileFocusRequest = { key: string; request: AgentMuxInteractionRequest; hostId: string; runtimeId: string } | { key: null; request?: undefined }
export function isMobileFocusRequest(origin: MobileFocusRequest, key: string | null, request?: AgentMuxInteractionRequest): boolean {
  return origin.key !== null && origin.key === key && Boolean(request && agentInteractionRequestsMatch(origin.request, request))
}

function permissionRestriction(client: MobileConversationClient | null, request?: AgentMuxInteractionRequest) {
  return client?.questionOnlyInteractions && request?.kind === 'permission'
    ? '此成员连接只能回答问题。请在原执行端处理权限请求。' : undefined
}

/** Synchronous request operations keep their original Core identity independently of prompt and async-question input. */
export function useMobileInteractionController({ local, client, agentSessionId, session, available }: MobileInteractionControllerOptions) {
  const responses = useMemo(() => ({ current: local.responses }), [local])
  const protectUpdate = useMobileWebUpdatePendingAction()
  const operations = useMemo(() => {
    const page = pendingByPage.get(local) ?? new Map<string, Promise<unknown>>()
    pendingByPage.set(local, page)
    return page
  }, [local])
  const [, redraw] = useState(0)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const pending = session?.pendingInteraction
  const request: AgentMuxInteractionRequest | undefined = agentInteractionActiveRequest(pending)
  const requestRun = request?.evidence?.run ?? session?.run
  const runtimeId = client?.runtimeOwnerIdentity?.()?.runtimeId
  const responseUnavailableReason = pending && (permissionRestriction(client, request) ?? agentInteractionResponseUnavailableReason(pending) ??
    (!runtimeId ? '尚未确认原执行端，请重新读取。' : !client?.respondAgentInteraction ? '原执行端尚未提供这项答复操作，可在原终端查看。' : undefined))
  const requestKey = session && request && requestRun
    ? mobileInteractionRequestKey(session.agentSessionId, session.hostId, runtimeId, requestRun.runId, request.id) : null
  const operation = requestKey ? operations.get(requestKey) : undefined
  useEffect(() => {
    if (!operation) return
    let live = true
    const settled = () => { if (live) redraw(value => value + 1) }
    void operation.then(settled, settled)
    return () => { live = false }
  }, [operation])
  const responseOwnerMatches = (attempt: ResponseAttempt) => Boolean(attempt.original && session && runtimeId &&
    attempt.original.input.agentSessionId === session.agentSessionId && attempt.original.hostId === session.hostId &&
    attempt.original.runtimeId === runtimeId)
  const currentEntry = () => [...responses.current.forSession(agentSessionId ?? '')].reverse().find(([, attempt]) =>
    responseOwnerMatches(attempt) && request && attempt.original!.input.expectedRun.runId === requestRun?.runId &&
    agentInteractionRequestsMatch(attempt.original!.input.expectedRequest, request))
  const responseEntry = currentEntry()
  const responseAttempt = responseEntry?.[1]
  const responseDisabled = !available || Boolean(operation) || request?.agentSessionId !== session?.agentSessionId
    || requestRun?.runId !== session?.run.runId || Boolean(responseUnavailableReason)
    || responseAttempt?.phase === 'unknown' || responseAttempt?.phase === 'sending' || responseAttempt?.phase === 'confirmed'
  async function respond(response: AgentMuxInteractionResponse, intent: AgentMuxInteractionOperationIntent): Promise<void | AgentMuxInteractionOperationReceipt> {
    if (!requestKey || responseDisabled || operations.has(requestKey) || currentEntry()?.[1] !== responseAttempt) return
    const action = protectUpdate('正在核对并发送答复，请稍等再更新网页。', () => submit(response, intent))
    operations.set(requestKey, action)
    redraw(value => value + 1)
    try { return await action } finally {
      operations.delete(requestKey)
      if (mounted.current) redraw(value => value + 1)
    }
  }
  async function submit(response: AgentMuxInteractionResponse, intent: AgentMuxInteractionOperationIntent): Promise<void | AgentMuxInteractionOperationReceipt> {
    if (!client || !session || !runtimeId || !request || !requestRun || !requestKey || responseDisabled) return
    const previous = responseAttempt
    if (previous?.phase === 'sending' || previous?.phase === 'unknown' || previous?.phase === 'confirmed') return
    // A remounted Card has no operation ref. An unchanged refused answer still
    // belongs to the device's original operation, including an unknown source.
    const priorInput = previous?.original?.input
    const input = priorInput && JSON.stringify(priorInput.response) === JSON.stringify(response)
      ? structuredClone(priorInput)
      : structuredClone({ agentSessionId: session.agentSessionId, expectedRun: requestRun, response, ...intent })
    const originalKey = JSON.stringify([session.agentSessionId, requestRun.runId, request.id, input.operationId])
    const original: ResponseAttempt = { phase: 'sending', message: '正在发送答复…', original: {
      input,
      hostId: session.hostId, runtimeId } }
    const device = getDeviceWorkface(), recordId = device.recordIdentity()
    const stillOriginal = () => device.recordIdentity() === recordId && currentEntry()?.[1] === previous &&
      (!previous || previous.phase === 'rejected')
    const startedAt = Date.now()
    function report(stage: 'preflight' | 'rejected' | 'unknown') {
      if (response.kind === 'question') recordQuestionFailure(local.diagnostics, client, `question.sync.${stage}`,
        { startedAt, runtimeId, agentSessionId: input.agentSessionId, hostId: original.original!.hostId,
          expectedRun: input.expectedRun, operationId: input.operationId })
    }
    let dispatched = false
    try {
      const target = await mobileCapability(client, 'readAgentSession')(input.agentSessionId)
      const current = agentInteractionActiveRequest(target?.pendingInteraction)
      if (!stillOriginal()) throw new Error('设备记录或原答复已变化，请重新核对。')
      if (target?.agentSessionId !== input.agentSessionId || target.hostId !== original.original!.hostId ||
          client.runtimeOwnerIdentity?.()?.runtimeId !== runtimeId || target.run.runId !== input.expectedRun.runId ||
          !target.pendingInteraction || !current || !agentInteractionRequestsMatch(current, input.expectedRequest) ||
          agentInteractionResponseUnavailableReason(target.pendingInteraction)) {
        throw new Error('无法确认原执行端仍在等待这条答复，请重新读取对话。')
      }
      const restriction = permissionRestriction(client, current)
      if (restriction) throw new Error(restriction)
      responses.current.set(originalKey, original)
      if (mounted.current) redraw(value => value + 1)
      const retained = await local.saveReply('responses', originalKey)
      if (!retained) throw new Error(local.saveIssue ?? '设备尚未确认保存答复，请核对记录后重试。')
      if (device.recordIdentity() !== recordId || responses.current.get(originalKey) !== original ||
          client.runtimeOwnerIdentity?.()?.runtimeId !== runtimeId) throw new Error('设备记录或原答复已变化，请重新核对。')
      if (original.phase === 'confirmed') return original.receipt
      const send = mobileCapability(client, 'respondAgentInteraction')
      dispatched = true
      const receipt = await send(input)
      if (responses.current.get(originalKey) !== original) return
      adoptResponseReceipt(original, receipt)
      if (original.phase === 'unknown') report('unknown')
      return original.receipt
    } catch (error) {
      // Keep a refused choice retryable only on its original page and record.
      if (!dispatched && stillOriginal()) responses.current.set(originalKey, original)
      if (responses.current.get(originalKey) !== original) throw error
      // A read can confirm this operation before its original transport fails.
      if (original.phase === 'confirmed') return original.receipt
      original.phase = dispatched ? deliveryOutcome(error, 'interaction') : 'rejected'
      report(dispatched ? original.phase : 'preflight')
      original.message = original.phase === 'unknown'
        ? `还没确认答复是否送达，不会重复发送。可以打开对话查看。${errorMessage(error)}`
        : `${dispatched ? 'Core 已拒绝答复。' : '这次没有发送答复。'}${errorMessage(error)}`
      throw error
    } finally {
      // The page owns this attempt beyond the ticket's lifetime. Only painting depends on its view.
      if (responses.current.get(originalKey) === original) void local.saveReply('responses', originalKey).then(() => { if (mounted.current) redraw(value => value + 1) })
    }
  }
  function adoptResponseReceipt(attempt: ResponseAttempt, receipt: AgentMuxInteractionOperationReceipt) {
    const input = attempt.original!.input
    if (!agentInteractionOperationReceiptMatches(input, receipt)) throw new Error('确认结果不属于这条答复，没有采用。')
    const phase = interactionReceiptPhase(receipt)
    if (interactionReceiptPhase(attempt.receipt) === 'completed') return
    // The device retains the confirmed phase across a reload, not the live receipt.
    if (attempt.phase === 'confirmed' && (phase === 'saved' || phase === 'unknown')) return
    attempt.receipt = receipt
    attempt.phase = phase === 'unknown' || phase === 'saved' ? 'unknown' : 'confirmed'
    attempt.message = phase === 'completed' ? '这个请求已完成。'
      : phase === 'saved' ? '答复已保存，送达待确认'
      : phase === 'unknown' ? '还没确认答复是否送达' : '答复已送达，Agent 是否采用待查看。'
  }
  async function inspectResponse(key: string, attempt: ResponseAttempt) {
    if (!client || !attempt.original || responses.current.get(key) !== attempt) return
    const original = attempt.original
    const sameOwner = () => responseOwnerMatches(attempt) && client.runtimeOwnerIdentity?.()?.runtimeId === original.runtimeId
    if (!sameOwner()) {
      attempt.message = (attempt.phase === 'confirmed' ? '答复已送达。' : '') + '当前连接的不是这条答复所在的 Mac。'
      redraw(value => value + 1)
      return
    }
    const pending = inspections.get(attempt)
    const read = pending?.client === client ? pending.read : readResponse(client, key, attempt, original, sameOwner)
    if (read !== pending?.read) inspections.set(attempt, { client, read })
    try { await read } finally {
      if (inspections.get(attempt)?.read === read) inspections.delete(attempt)
      if (mounted.current) redraw(value => value + 1)
    }
  }
  async function readResponse(source: MobileConversationClient, key: string, attempt: ResponseAttempt,
    original: NonNullable<ResponseAttempt['original']>, sameOwner: () => boolean) {
    const current = () => responses.current.get(key) === attempt && sameOwner()
    try {
      // The original operation remains readable after its request or Run ends.
      const { agentSessionId, operationId } = original.input
      const receipt = await mobileCapability(source, 'inspectAgentInteractionOperation')({ agentSessionId, operationId })
      if (!current()) return
      const previous = attempt.phase
      if (receipt) adoptResponseReceipt(attempt, receipt)
      else if (!attempt.receipt && attempt.phase === 'unknown') attempt.message = '还没查到确认结果，答复是否送达仍未知。'
      if (attempt.phase !== previous) await local.saveReply('responses', key)
    } catch (error) {
      if (current() && interactionReceiptPhase(attempt.receipt) !== 'completed') {
        attempt.message = (attempt.phase === 'confirmed' ? '答复已送达，最新进展查询失败。' : '没有查到答复结果。') + errorMessage(error)
      }
      throw error
    }
  }
  const retainedResponses = [...responses.current.forSession(agentSessionId ?? '')].filter(([key, attempt]) =>
    responseOwnerMatches(attempt) && key !== responseEntry?.[0])
  const unidentifiedResponses = [...responses.current.forSession(agentSessionId ?? '')].filter(([, attempt]) => !attempt.original)
  return { request, requestKey, runtimeId, responseUnavailableReason, responseEntry, responseAttempt, responseDisabled,
    respond, inspectResponse, retainedResponses, unidentifiedResponses }
}
