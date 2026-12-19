import { useEffect, useRef, useState } from 'react'
import type { AgentInputSubmissionReceipt, AgentInputWaitRef, AgentInputWaitStopReceipt, AgentPromptInputKey } from '@agentmux/core'
import { agentPromptInputId } from '@agentmux/core/prompt-condition'
import { canWakeOwnedInput, originalInputAcceptance, originalInputCanRejoin, originalInputIsInspectionOnly, projectInputReceipt } from '@agentmux/core/input-receipt-projection'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import { api } from '../lib/api'
import { originalInputExplanation } from '../lib/original-input-presentation'
import { sourceMemberInputRoute } from '../lib/source-member-tools'
import type { SpaceMountMemberTarget } from '../../../shared/space-mount'

type Props = { hostId: string; member?: SpaceMountMemberTarget | null | undefined; receipt: AgentInputSubmissionReceipt; onRefresh?: (() => void | Promise<unknown>) | undefined; showReceipt?: boolean; nativeAdmitted?: boolean | undefined }
const inputKey = (key: AgentPromptInputKey) => [key.kind, key.agentSessionId, key.expectedRun.runId, agentPromptInputId(key)]
const referenceKey = (ref: AgentInputWaitRef) => JSON.stringify([...inputKey(ref.key), ref.waitGeneration])
const stopMessages: Record<AgentInputWaitStopReceipt['outcome'], string> = {
  'stopped-before-dispatch': '已停止这次等待，原消息保留。',
  'observation-stopped': '已停止等待观察；原输入可能已派发，未撤回。',
  'already-settled': '原输入已结束等待；请检查原输入结果。',
  'stale-generation': '等待批次已变化；未停止新的等待。重新打开详情查看当前等待。'
}

// Parent refreshes and explicit checks can complete in either order. Only Core can
// order these observations, including two reads of the same waiting generation.
function observe(previous: AgentInputSubmissionReceipt, next: AgentInputSubmissionReceipt) {
  try { return { value: projectInputReceipt(previous, next), conflict: false } }
  catch { return { value: previous, conflict: true } }
}

/** The original Core journal owns waiting and its recovery. A repeated explicit click uses the same original action identity. */
export function OriginalInputWaitingControl(props: Props) {
  const member = props.member, target = member?.target
  const owner = member && target ? [member.hostId, target.reference.runtimeId, target.reference.spaceId, target.regionId,
    target.runtimeId, target.agentSessionId, target.expectedAdmission?.kind, target.expectedAdmission?.operationId]
    : member === null ? null : props.hostId
  const identity = JSON.stringify([owner, ...inputKey(props.receipt.ref.key)])
  return <OriginalWaiting key={identity} owner={owner} {...props} />
}

function OriginalWaiting({ hostId, member, owner, receipt, onRefresh, showReceipt = false, nativeAdmitted }: Props & { owner: string | (string | undefined)[] | null }) {
  // A newer parent observation cannot retarget an open original action or discard its in-flight ACK.
  const [ref] = useState(() => receipt.ref)
  const [cancelOperationId] = useState(() => `desktop-input-stop-v1:${bytesToHex(sha256(utf8ToBytes(JSON.stringify([owner, ...inputKey(ref.key), ref.waitGeneration]))))}`)
  const alive = useRef(true), running = useRef(false)
  const [busy, setBusy] = useState<'stop' | 'check' | 'rejoin' | null>(null)
  const [ack, setAck] = useState<AgentInputWaitStopReceipt | null>(null)
  const [rejoined, setRejoined] = useState(false)
  const [rejoinUnconfirmed, setRejoinUnconfirmed] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [checked, setChecked] = useState<'read' | 'missing' | null>(null)
  const [latest, setLatest] = useState({ source: receipt, value: receipt, conflict: false })
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  if (latest.source !== receipt) setLatest({ source: receipt, ...observe(latest.value, receipt) })
  function record(result: AgentInputSubmissionReceipt | null) {
    setChecked(result ? 'read' : 'missing')
    if (result) setLatest(current => ({ source: current.source, ...observe(current.value, result) }))
  }
  const { value: observed, conflict } = latest
  const changed = referenceKey(observed.ref) !== referenceKey(ref)
  const accepted = originalInputAcceptance(observed, nativeAdmitted)
  const inspectOnly = !accepted && !changed && originalInputIsInspectionOnly(observed)
  const enabled = !conflict && !accepted && !changed && observed.status === 'waiting' && observed.control.state === 'enabled'
  const needsRejoin = !conflict && !accepted && !changed && (originalInputCanRejoin(observed) || canWakeOwnedInput(observed))
  const handoff = observed.continuation === 'continue-handoff'
  const retry = observed.status === 'not-applied'
  const actionLabel = retry ? (showReceipt ? 'Retry original message' : '重试原消息')
    : showReceipt ? 'Resume saved input' : handoff ? '继续原投递' : '接回这次等待'

  async function refresh() {
    try { await onRefresh?.() }
    catch { if (alive.current) setError('刷新未确认；已收到的操作回执保留。') }
  }
  async function run(action: 'stop' | 'check' | 'rejoin') {
    if (running.current) return
    running.current = true; setBusy(action); setError(null)
    try {
      if (member === null) throw new Error('原成员授权未确认，请刷新原成员后再核对。')
      const control = member ? sourceMemberInputRoute(member, ref.key)
        : { kind: 'agent' as const, hostId, agentSessionId: ref.key.agentSessionId, run: ref.key.expectedRun }
      if (action === 'stop') {
        const result = await api.sessions.stopInputWaiting(control, ref, cancelOperationId)
        if (!alive.current) return
        if (referenceKey(result.ref) !== referenceKey(ref) || result.cancelOperationId !== cancelOperationId) {
          throw new Error('停止回执与原请求不匹配。')
        }
        setAck(result)
      } else if (action === 'rejoin') {
        const result = retry ? await api.sessions.rejoinInputWaiting(control, ref) : await api.sessions.rejoinInputWaiting(control, ref, "wake-only")
        if (!alive.current) return
        if (JSON.stringify(inputKey(result.key)) !== JSON.stringify(inputKey(ref.key))) throw new Error('接回回执与原输入不匹配。')
        record(result); setRejoined(true); setRejoinUnconfirmed(false)
      } else {
        // The original journal may be the only remaining surface for this input.
        // Ask for adoption evidence only on the explicit check of that exact key.
        const result = inspectOnly ? await api.sessions.inspectInput(control, ref.key, true) : await api.sessions.inspectInput(control, ref.key)
        if (!alive.current) return
        if (result && JSON.stringify(inputKey(result.key)) !== JSON.stringify(inputKey(ref.key))) {
          throw new Error('检查结果与原输入不匹配。')
        }
        record(result)
        if (result) setRejoinUnconfirmed(false)
      }
      if (alive.current) await refresh()
    } catch (failure) {
      if (alive.current) {
        if (action === 'rejoin') setRejoinUnconfirmed(true)
        setError(`${action === 'stop' ? '停止结果未确认；保留原请求，可检查后再次明确停止。' : action === 'rejoin' ? '接回结果未确认；原输入保留，请先检查原输入。' : '本次检查未确认；保留原记录。'} ${failure instanceof Error ? failure.message : String(failure)}`)
      }
    } finally {
      if (alive.current) { running.current = false; setBusy(null) }
    }
  }

  if (!showReceipt && !enabled && !needsRejoin && !inspectOnly && observed.status !== 'launch-carried' && !changed && !conflict && !ack && !checked && !error && !busy) return null
  const explanation = showReceipt ? originalInputExplanation(accepted ? 'admitted' : observed.status, observed.control.waiting) : null
  const known = accepted ? '原输入已被 Agent 接收。'
    : observed.status === 'stopped' ? '原输入已停止等待。'
    : observed.status === 'launch-carried' ? '恢复启动已携带消息，Agent 是否接收未确认。不会重新发送这条消息。'
    : observed.status === 'terminal-confirmed' ? '原输入已写入终端；Agent 是否接收仍未确认。'
    : observed.status === 'not-applied' ? '原输入未应用。' : null
  const observation = checked === 'missing'
    ? known ? showReceipt || changed ? '本次未读到回执，已保留此前的记录。' : `本次未读到回执。此前记录显示，${known}`
      : '未读到原输入回执，本次检查结果仍未确认。'
    : !showReceipt && !changed && (checked || observed.status === 'launch-carried')
      ? known ?? (observed.status === 'waiting' ? '原输入仍在等待。' : '原输入结果未确认。') : null
  return <section className="original-input-waiting" aria-label="原输入等待操作" data-original-input-waiting data-show-receipt={showReceipt || undefined}>
    {explanation ? <><strong>{explanation.title}</strong><small>{explanation.detail}</small></> : null}
    <div className="original-input-waiting__actions">
      {needsRejoin && !ack ? <button className={showReceipt ? 'primary-button' : 'small-button'} type="button" data-input-wait-action="rejoin" disabled={busy !== null || rejoinUnconfirmed} onClick={() => void run('rejoin')}>{actionLabel}</button> : null}
      <button className="small-button" type="button" data-input-wait-action="check" disabled={busy !== null} onClick={() => void run('check')}>{showReceipt ? busy === 'check' ? 'Checking…' : 'Check input result' : busy === 'check' ? '正在检查…' : inspectOnly ? '核对原投递' : '检查原输入'}</button>
      {enabled && !ack ? <button className={showReceipt ? 'original-input-waiting__quiet' : 'small-button'} type="button" data-input-wait-action="stop" disabled={busy !== null} onClick={() => void run('stop')}>{showReceipt ? 'Stop waiting' : '停止这次等待'}</button> : null}
    </div>
    {busy === 'stop' ? <p role="status">正在停止这次等待…</p> : null}
    {busy === 'rejoin' ? <p role="status">{retry ? '正在重试原消息…' : '正在接回原输入等待…'}</p> : null}
    {needsRejoin && !showReceipt ? <p>{retry ? '这次投递未生效。重试会保留原消息和之前的回执。' : handoff ? '可继续已保存的原投递。Core 会先核对原输入的接纳记录。' : '原输入已保存，可以接回原来的等待。'}</p> : null}
    {rejoined ? <p role="status" data-input-rejoin-outcome>原输入的接回请求已有回执；这不代表 Agent 已接收。</p> : null}
    {ack ? <p role="status" data-input-stop-outcome={ack.outcome}>{ack.outcome === 'already-settled' && receipt.status === 'waiting'
      ? '上方等待状态是此前观测。原输入已结束等待；请检查原输入结果。' : stopMessages[ack.outcome]}</p> : null}
    {changed && ack?.outcome !== 'stale-generation' ? <p role="status" data-input-wait-generation>等待批次已变化；当前操作仍绑定原批次。重新打开详情可查看新的等待。</p> : null}
    {observation ? <p role="status" data-input-wait-observation>{observation}</p> : null}
    {conflict ? <p role="status" data-input-wait-error>原输入回执不一致，已保留上次结果。请检查原输入。</p> : null}
    {error ? <p role="status" data-input-wait-error>{error}</p> : null}
  </section>
}
