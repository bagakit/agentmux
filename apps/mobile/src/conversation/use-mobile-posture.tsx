import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AgentMuxAgentSession, AgentPostureControl, PostureReceipt } from '@agentmux/core'
import { postureChoice, postureControlDigest, postureReceiptMatches, type PostureChoice } from '@agentmux/core/agent-posture'
import { mintObjectId } from '@agentmux/core/object-id'
import { NoticeDetails } from '@agentmux/client-ui/components/Notice'
import { MobileNotice } from '../notices/MobileNotice'
import { getDeviceWorkface } from '../recovery/device-workface'
import { mobilePostureIntentKey, mobilePostureSelectionKey, type MobilePostureIntent } from '../recovery/posture-intents'
import { errorMessage } from './delivery'
import { mobileCapability, type MobileConversationClient } from './mobile-conversation-client'

const inFlight = new WeakMap<MobileConversationClient, Set<string>>()
type Query = {
  intent: MobilePostureIntent
  recordId: string | null
  label: string
  issue?: string | undefined
  cleanup?: { summary: string; details: string }
  checking?: boolean
}
type Failure = { key: string; operationId: string | undefined; summary: string; details: string }
type Feedback = { queries: Query[]; failures: Failure[]; correction?: { previousDigest: string; control: AgentPostureControl | null } }

function originalLabel({ request }: MobilePostureIntent, control: AgentPostureControl | undefined) {
  return control && postureControlDigest(control) === request.expectedControlDigest
    ? control.modes.find(mode => mode.id === request.modeId)?.label ?? request.modeId : request.modeId
}

/** A new selection may discover an existing intent under the device lock. A displayed
 * check never enters this path, even if a different page has since cleared the intent. */
async function prepare(client: MobileConversationClient, runtimeId: string, session: AgentMuxAgentSession, choice: PostureChoice) {
  const { agentSessionId, run, providerId } = session
  const original = mobileCapability(client, 'agentSession')(agentSessionId)
  if (original.agentSessionId !== agentSessionId || original.run.runId !== run.runId || original.providerId !== providerId) {
    throw new Error('对话已变化，没有切换模式。')
  }
  const device = getDeviceWorkface()
  const { intents, recordId } = device.snapshotPostureIntents(runtimeId, agentSessionId, run.runId, providerId)
  const saved = intents.find(({ request }) => request.controlId === choice.controlId && request.modeId === choice.modeId)
  if (saved) return { query: { intent: saved, recordId }, apply: false }
  mobileCapability(client, 'setAgentPosture')
  const declaration = await mobileCapability(client, 'inspectAgentPosture')({ hostId: 'local', agentSessionId, expectedRun: { ...run } })
  if (declaration.kind !== 'declaration') throw new Error('尚未读取到原对话的模式选项。')
  const request = {
    target: { hostId: 'local', runtimeId: declaration.target.runtimeId, agentSessionId, expectedRun: run, providerId },
    operationId: mintObjectId(), controlId: choice.controlId, modeId: choice.modeId, expectedControlDigest: choice.expectedControlDigest
  }
  const query = await device.retainPostureIntent({ runtimeId, request }, recordId)
  return { query, apply: query.intent.request.operationId === request.operationId }
}

export function useMobilePosture(client: MobileConversationClient | null, session: AgentMuxAgentSession | null,
  runtimeId: string | undefined, catalog: AgentPostureControl | undefined) {
  const agentSessionId = session?.agentSessionId, runId = session?.run.runId, providerId = session?.providerId
  const scope = useMemo(() => ({ client, runtimeId, agentSessionId, runId, providerId }), [client, runtimeId, agentSessionId, runId, providerId])
  const [feedback, setFeedback] = useState<Feedback>({ queries: [], failures: [] })
  const active = useRef<typeof scope | null>(null)
  useLayoutEffect(() => {
    active.current = scope
    const { runtimeId, agentSessionId, runId, providerId } = scope
    const saved = runtimeId && agentSessionId && runId && providerId
      ? getDeviceWorkface().snapshotPostureIntents(runtimeId, agentSessionId, runId, providerId) : null
    const queries = saved ? saved.intents.map(intent => ({ intent, recordId: saved.recordId, label: originalLabel(intent, catalog) })) : []
    setFeedback(previous => queries.length || previous.queries.length || previous.correction || previous.failures.length
      ? { queries, failures: [] } : previous)
    return () => { active.current = null }
  }, [scope])
  const { queries, correction, failures } = feedback
  const corrected = correction && catalog && postureControlDigest(catalog) === correction.previousDigest ? correction : null
  const control = corrected ? corrected.control ?? undefined : catalog

  async function perform(selection: Query | PostureChoice) {
    if (!client || !session || !agentSessionId || !runId || !providerId || active.current !== scope) return
    const check = 'intent' in selection
    const key = check ? mobilePostureIntentKey(selection.intent)
      : mobilePostureSelectionKey(runtimeId ?? '', 'local', agentSessionId, runId, selection)
    let pending = inFlight.get(client)
    if (!pending) { pending = new Set(); inFlight.set(client, pending) }
    if (pending.has(key)) return
    pending.add(key)
    let query: Query | undefined = check ? selection : undefined
    let apply = false
    function publish(message: string | null, retained?: Query, correction?: Feedback['correction']) {
      // Returning to the same Session/Run can create a new React scope while this request is in flight.
      const current = active.current
      if (!current || current.client !== client || current.runtimeId !== runtimeId || current.agentSessionId !== agentSessionId ||
          current.runId !== runId || current.providerId !== providerId) return
      const operationId = query?.intent.request.operationId
      const label = query?.label ?? (check ? selection.label : control?.modes.find(mode => mode.id === selection.modeId)?.label ?? selection.modeId)
      setFeedback(previous => {
        const rest = previous.queries.filter(item => item.intent.request.operationId !== operationId)
        const failures = previous.failures.filter(item => item.key !== key)
        if (message) failures.unshift({ key, operationId, summary: `「${label}」${operationId ? '未应用' : '未切换'}`, details: message })
        return { ...previous, failures, queries: retained ? [retained, ...rest] : rest, ...(correction ? { correction } : {}) }
      })
    }
    async function forget({ intent, recordId }: Query) {
      try { await getDeviceWorkface().forgetPostureIntent(intent.request.operationId, recordId); return '' }
      catch (error) { return `本机查询记录清理尚未确认。${errorMessage(error)} 恢复设备存储后，点「核对」重试清理。` }
    }
    try {
      if (!runtimeId || client.runtimeOwnerIdentity?.()?.runtimeId !== runtimeId) throw new Error('原 Mac 连接已变化，请在原对话核对。')
      const prepared = check ? { query: selection, apply: false } : await prepare(client, runtimeId, session, selection)
      query = check ? selection : { ...prepared.query, label: originalLabel(prepared.query.intent, control) }
      apply = prepared.apply
      const { request } = query.intent
      const { operationId, target } = request
      if (client.runtimeOwnerIdentity?.()?.runtimeId !== query.intent.runtimeId || target.agentSessionId !== agentSessionId ||
          target.expectedRun.runId !== runId || target.providerId !== providerId) throw new Error('目标已变化，请在原对话核对。')
      let receipt: PostureReceipt | null
      if (apply) receipt = await mobileCapability(client, 'setAgentPosture')(request)
      else {
        if (check) setFeedback(previous => ({ ...previous, queries: previous.queries.map(item =>
          item === selection ? { ...item, checking: true } : item) }))
        const result = await mobileCapability(client, 'inspectAgentPosture')({ hostId: target.hostId, agentSessionId: target.agentSessionId, operationId })
        receipt = result.kind === 'operation' ? result.operation : null
      }
      if (!receipt) throw new Error('尚未收到原回执。')
      if (receipt.target.runtimeId !== target.runtimeId || !postureReceiptMatches(receipt, operationId, target.agentSessionId,
        target.expectedRun.runId, { ...request, providerId: target.providerId })) throw new Error('返回了另一项操作的回执。请查询原回执。')
      if (receipt.phase !== 'settled' || receipt.diskDurability !== 'confirmed' || receipt.outcome === 'unknown') {
        publish(null, { ...query, issue: receipt.issue })
        return
      }
      const cleanup = await forget(query)
      const result = receipt.outcome === 'applied' ? (cleanup ? `Mac 已确认收到原姿态输入（${operationId}）。` : null)
        : `Mac 确认原姿态操作 ${operationId} 未应用。${receipt.issue ?? ''}`
      if (cleanup) publish(null, { ...query, cleanup: { summary: receipt.outcome === 'applied' ? '已接收，记录待清理' : '未应用，记录待清理',
        details: result + cleanup } })
      else publish(result)
    } catch (error) {
      if (apply && query && error instanceof Error && 'code' in error && error.code === 'STALE_POSTURE_CONTROL') {
        const cleanup = await forget(query)
        const latest = await mobileCapability(client, 'inspectAgentPosture')({ hostId: 'local', agentSessionId, expectedRun: session.run }).catch(() => null)
        const refresh = latest?.kind === 'declaration' && latest.target.agentSessionId === agentSessionId &&
          latest.target.providerId === providerId && latest.target.expectedRun.runId === runId
          ? { previousDigest: corrected?.previousDigest ?? query.intent.request.expectedControlDigest, control: latest.control } : undefined
        const refusal = `Mac 拒绝了原姿态操作 ${query.intent.request.operationId}。` + (refresh
          ? '原 Provider 的权限选项已更新。' : '原 Provider 的权限选项已变化，当前选项未能读取。')
        if (cleanup) publish(null, { ...query, cleanup: { summary: '已拒绝，记录待清理', details: refusal + cleanup } }, refresh)
        else publish(refusal + (refresh ? '请从当前选项重新选择。' : ''), undefined, refresh)
      } else if (query) publish(null, { ...query, issue: errorMessage(error) })
      else publish(`姿态操作未发起：${errorMessage(error)}`)
    } finally { pending.delete(key) }
  }

  function actionFor(modeId: string) {
    const query = queries.find(({ intent: { request } }) => request.controlId === control?.id && request.modeId === modeId)
    const staleDeclaration = !!query && !!control && postureControlDigest(control) !== query.intent.request.expectedControlDigest
    return { operationId: query?.intent.request.operationId, originalLabel: query?.label, staleDeclaration, select() {
      if (query) void perform(query)
      else if (control && providerId) void perform(postureChoice(providerId, control, modeId))
    } }
  }
  const details = (query: Query) => query.cleanup?.details ?? `操作 ${query.intent.request.operationId} 尚未确认。${query.issue ?? ''}`
  const check = (query: Query) => <button key={query.intent.request.operationId} type="button" className="mobile-text-button"
    aria-label={`核对「${query.label}」`} disabled={query.checking} onClick={() => { void perform(query) }}>{query.checking ? '核对中' : '核对'}</button>
  const [first, ...others] = queries
  return { control, actionFor, feedback: <>
    {first && <MobileNotice kind="feedback" className="mobile-posture-result" identity={queries.map(q => q.intent.request.operationId)}>
      <NoticeDetails summary={`「${first.label}」${first.cleanup?.summary ?? '切换待确认'}${others.length ? ' · 另 ' + others.length + ' 项' : ''}`}>
        {details(first)}
        {others.map(item => <div key={item.intent.request.operationId}><strong>「{item.label}」</strong>{details(item)}{check(item)}</div>)}
      </NoticeDetails>
      {check(first)}
    </MobileNotice>}
    {failures.map(item => <MobileNotice key={item.key} kind="feedback" identity={[item.key, item.operationId, item.details]}>
      <NoticeDetails summary={item.summary}>{item.details}</NoticeDetails>
    </MobileNotice>)}
  </> }
}
