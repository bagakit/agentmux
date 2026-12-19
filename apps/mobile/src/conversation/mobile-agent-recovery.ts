import { mobileCapability, type MobileConversationClient } from './mobile-conversation-client'
import { randomClientRequestId } from '@agentmux/core/relay-hosted'
import { parseMoteDialogueResult, sameMoteMainEntrySource, unconfirmedMoteMainEntryOperation, type MoteDialogueRecoveryRequest } from '@agentmux/core/mote-dialogue'
import { sameMoteDefaultConversation } from '@agentmux/core/mote-preferences'
import { getDeviceWorkface } from '../recovery/device-workface'
import type { MobileAgentResumeIntent } from '../recovery/agent-resume-intents'

// In-flight coordination only. Durable Session, operation and phase facts stay with DeviceWorkface/Core.
const flights = new WeakMap<MobileConversationClient, Set<string>>()
const subscribers = new WeakMap<MobileConversationClient, Map<string, Set<() => void>>>()
export function subscribeMobileAgentRecovery(client: MobileConversationClient | null, agentSessionId: string, notify: () => void): () => void {
  if (!client) return () => {}
  let bySession = subscribers.get(client)
  if (!bySession) { bySession = new Map(); subscribers.set(client, bySession) }
  let listeners = bySession.get(agentSessionId)
  if (!listeners) { listeners = new Set(); bySession.set(agentSessionId, listeners) }
  listeners.add(notify)
  return () => { listeners.delete(notify); if (!listeners.size) bySession.delete(agentSessionId); if (!bySession.size) subscribers.delete(client) }
}
function notifyFlight(client: MobileConversationClient, agentSessionId: string) {
  for (const notify of subscribers.get(client)?.get(agentSessionId) ?? []) notify()
}
export function mobileAgentRecoveryBusy(client: MobileConversationClient | null, agentSessionId: string): boolean {
  return Boolean(client && flights.get(client)?.has(agentSessionId))
}
export function pendingMobileAgentRecovery(client: MobileConversationClient | null, agentSessionId: string): MobileAgentResumeIntent | undefined {
  const record = getDeviceWorkface().snapshot().record
  return record.agentResumes?.find(item => item.input.agentSessionId === agentSessionId && item.phase !== 'confirmed' && item.phase !== 'superseded' &&
    item.runtimeId === client?.runtimeOwnerIdentity?.()?.runtimeId && item.deviceHostId === (record.host?.hostId ?? null))
}
export type MobileAgentRecoveryRequest = {
  client: MobileConversationClient; agentSessionId: string; expectedHostId?: string
  main?: Pick<MoteDialogueRecoveryRequest, 'target' | 'reference'> & { expectedRoleRevision?: string | undefined }
  /** Opening an existing main Agent inspects any pending operation; only Continue may redispatch that same request. */
  mode?: 'open' | 'new' | 'inspect' | 'continue'
  isCurrent(): boolean; onNotice(message: string, technical?: string, operationId?: string): void
  /** A confirmed reattach or resume is a normal state. Callers that open a conversation stay quiet;
   *  explicit recovery actions keep the confirmation visible. Failures and unknowns always notify. */
  quietWhenConfirmed?: boolean
}
/** Called only by an explicit person action. Reading, mounting and reconnecting never enter here. */
export async function recoverMobileAgent({ client, agentSessionId, expectedHostId, main, mode = 'open', isCurrent, onNotice, quietWhenConfirmed = false }: MobileAgentRecoveryRequest): Promise<void> {
  if (!isCurrent()) return
  if (!client.forwardRpc) { onNotice('还不能读取 Mac 上的对话，重新连接后可以再核对。'); return }
  let flight = flights.get(client)
  if (!flight) { flight = new Set(); flights.set(client, flight) }
  if (flight.has(agentSessionId)) return
  flight.add(agentSessionId); notifyFlight(client, agentSessionId)
  const owner = getDeviceWorkface(), { recordId, host } = owner.snapshotIdentity()
  const runtime = client.runtimeOwnerIdentity?.()
  const scope = { runtimeId: runtime?.runtimeId, deviceHostId: host?.hostId ?? null }
  const unchanged = () => {
    if (!isCurrent()) return false
    const device = owner.snapshotIdentity(), current = client.runtimeOwnerIdentity?.()
    return device.recordId === recordId && (device.host?.hostId ?? null) === scope.deviceHostId &&
      current?.runtimeId === scope.runtimeId && (!main || current?.ownerInstanceId === runtime?.ownerInstanceId)
  }
  const pending = pendingMobileAgentRecovery(client, agentSessionId)
  const action = mode === 'open' ? pending ? 'inspect' : 'new' : mode
  let intent: MobileAgentResumeIntent | undefined = pending
  const notice = (message: string, technical?: string) => {
    if (!unchanged()) return
    if (technical) onNotice(message, technical, intent?.input.operationId)
    else onNotice(message)
  }
  const confirmedNotice = (message: string) => { if (!quietWhenConfirmed) notice(message) }
  try {
    if (!scope.runtimeId) throw new Error('还没确认 Mac 的身份。')
    const result = await client.forwardRpc('agent.inspect', { target: { kind: 'agent-session', agentSessionId } })
    if (!unchanged()) return
    if (result.session.agentSessionId !== agentSessionId) throw new Error('返回了另一个 Agent，没有恢复。')
    if (expectedHostId !== undefined && (result.routeHostId !== expectedHostId ||
      result.session.hostId !== 'local' && result.session.hostId !== expectedHostId)) throw new Error('这个 Agent 在另一台 Mac 上，没有恢复。')
    if (main && !pending) {
      const { target, reference } = main
      if (reference.sessionId !== agentSessionId || reference.hostId !== result.routeHostId) throw new Error('原主对话的执行位置已改变。')
      let expectedRoleRevision = main.expectedRoleRevision
      if (!expectedRoleRevision) {
        const query = { target, kind: 'main' as const, limit: 1 }
        const page = parseMoteDialogueResult('space.mote.dialogue.read', await client.forwardRpc('space.mote.dialogue.read', query), query)
        if (!unchanged()) return
        if (page.main.status !== 'ready' || !page.main.identity || !page.main.roleRevision ||
            !sameMoteDefaultConversation(page.main.current ?? undefined, reference)) throw new Error('原主角色还没确认，请重新打开主对话核对。')
        expectedRoleRevision = page.main.roleRevision
      }
      const source = { target, reference, expectedRoleRevision }
      const prior = result.session.continuity
      const pendingEntry = prior && unconfirmedMoteMainEntryOperation(prior) && prior.previousRun.runId === result.session.run.runId &&
        sameMoteMainEntrySource(prior.moteMainEntry, source) ? prior : undefined
      const request = { ...(pendingEntry?.moteMainEntry ?? source), expectedRun: result.session.run,
        operationId: pendingEntry?.operationId ?? randomClientRequestId() }
      const observe = async (method: 'space.mote.dialogue.recovery.inspect' | 'space.mote.dialogue.recovery.ensure') =>
        parseMoteDialogueResult(method, await client.forwardRpc!(method, request), request).operation
      let operation = await observe('space.mote.dialogue.recovery.inspect')
      if (!unchanged()) return
      if (!operation && !pendingEntry) operation = await observe('space.mote.dialogue.recovery.ensure')
      if (!operation || !sameMoteMainEntrySource(operation.moteMainEntry, request)) throw new Error('原主对话恢复回执尚未确认。')
      if (operation.kind !== 'resumed' && operation.kind !== 'reattachable') {
        notice('主对话还没恢复，可以重新打开核对原操作。', [operation.operationId, operation.reason, operation.error].filter(Boolean).join('\n'))
      }
      return
    }
    if (action === 'inspect') {
      if (!intent || intent.hostId !== result.session.hostId) throw new Error('还没确认恢复的目标。')
      const operation = result.session.continuityOperations?.[intent.input.operationId]
      if (!operation) { notice('Mac 还没确认这次恢复，可以稍后再核对。'); return }
      if (operation.operationId !== intent.input.operationId || operation.launchInput || operation.agentSessionId !== agentSessionId || operation.previousRun.runId !== intent.input.expectedRun.runId || operation.action === 'restart') throw new Error('恢复结果属于另一个目标，没有采用。')
      if (operation.kind === 'conflict' && result.session.run.runId !== intent.input.expectedRun.runId) {
        await owner.retainAgentResume({ ...intent, phase: 'superseded' }, recordId)
        if (unchanged()) { notice('这个 Agent 已被其他操作重新启动，不会自动重试。可以再恢复一次。') }
      } else if (operation.kind === 'resumed' || operation.kind === 'reattachable') {
        await owner.retainAgentResume({ ...intent, phase: 'confirmed' }, recordId)
        if (!unchanged()) return
        confirmedNotice(operation.kind === 'resumed' ? '恢复已开始，Agent 可以继续工作时会显示。' : '可以重新连回这个 Agent。')
      } else notice('恢复还没完成，可以核对结果或继续这次恢复。', `${operation.kind}\n${operation.error ?? operation.reason}`)
      return
    }
    if (intent && action === 'new') throw new Error('上一次恢复还没确认结果，不会再发起一次。')
    if (intent && intent.hostId !== result.session.hostId) throw new Error('恢复记录属于另一台 Mac，没有重新执行。')
    intent ??= { ...scope, runtimeId: scope.runtimeId, hostId: result.session.hostId, input: { agentSessionId, expectedRun: { ...result.session.run }, operationId: randomClientRequestId(), trigger: 'manual' }, phase: 'sending' }
    await owner.retainAgentResume(intent, recordId)
    if (!unchanged()) return
    const restored = await mobileCapability(client, 'ensureAgentContinuity')(intent.input)
    if (('session' in restored ? restored.session.agentSessionId !== agentSessionId || restored.session.hostId !== intent.hostId : restored.agentSessionId !== agentSessionId) || restored.previousRun.runId !== intent.input.expectedRun.runId) throw new Error('恢复结果属于另一个目标，可以核对后再试。')
    const confirmed = restored.kind === 'resumed' || restored.kind === 'reattachable'
    const superseded = restored.kind === 'conflict' && restored.reason === 'session-run-changed'
    await owner.retainAgentResume({ ...intent, phase: confirmed ? 'confirmed' : superseded ? 'superseded' : 'unknown' }, recordId)
    if (!unchanged()) return
    if (confirmed) confirmedNotice(restored.kind === 'resumed' ? '恢复已开始，Agent 可以继续工作时会显示。' : '可以重新连回这个 Agent。')
    else if (superseded) notice('这个 Agent 已被其他操作重新启动，不会自动重试。可以再恢复一次。')
    else notice('恢复还没完成，可以核对结果或继续这次恢复。', [restored.kind, 'error' in restored ? restored.error : null, 'reason' in restored ? restored.reason : null].filter(Boolean).join('\n'))
  } catch (error) {
    if (intent && action !== 'inspect') { try { await owner.retainAgentResume({ ...intent, phase: 'unknown' }, recordId) } catch { /* Replacement records never accept old receipts. */ } }
    if (unchanged()) notice('恢复未确认，可以稍后核对；仍可阅读对话。', error instanceof Error ? error.message : String(error))
  } finally { flight.delete(agentSessionId); if (!flight.size) flights.delete(client); notifyFlight(client, agentSessionId) }
}
