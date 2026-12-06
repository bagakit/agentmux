import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { takeoverRecipientExited } from '@agentmux/core/agent-takeover'
import { useShallow } from 'zustand/react/shallow'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { SemanticIcon, semanticIconComponent } from '@agentmux/client-ui/icons'
import { useVisibleWork } from '@agentmux/client-ui/use-visible-work'
import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom'
import { currentCoreSpatialGraph, useAppStore } from '../store'
import { useWorkbenchPresentationActive } from '../lib/workbench-presentation'
import { agentOperationKey, checkRetainedFork, continueSessionRestart, dismissAgentOperation, dismissTakeoverCardFeedback, inspectAgentOperation, type AgentOperationFeedback as Operation, type AgentOperationSubject } from '../lib/agent-operation-feedback'
import { observedForkChild } from '../lib/agent-current-fork'
import { stopSessionInBackground } from '../lib/session-stop-background'
import { canDismissTakeoverCardFeedback, isDurableTakeoverCancellation, isRetainedTakeoverRecord } from '../lib/agent-operation'
import { sourceActions } from '../lib/takeover-actions'
import { useAgentOperations } from '../lib/use-agent-operations'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import { ContentCopyButton } from '@agentmux/client-ui/components/ContentCopyButton'
import { NoticeDetails } from '@agentmux/client-ui/components/Notice'
import { useSessionStop } from './SessionStop'
import { Button } from '@agentmux/client-ui/components/Button'
import { cancelledTakeoverStopTarget, cancelTakeoverOperation, openCancelledTakeoverTarget, TakeoverCancellationOwnerUnconfirmed } from '../lib/session-takeover-cancellation'

const CheckIcon = semanticIconComponent('action.refresh')
const StopIcon = semanticIconComponent('action.stop')
const CloseIcon = semanticIconComponent('action.close')
const MoreIcon = semanticIconComponent('action.more')
const RestartIcon = semanticIconComponent('action.restart-session')
const titles = { stop: '停止', restart: '重启', 'source-close': '关闭视图', takeover: '接手', fork: 'Fork' }
// One original result can be read in a card and Header at once. Decoration in
// either projection must not remove the other projection's open reading surface.
const readers = new Map<string, Set<object>>()
const visibleFeedback = new Map<string, Set<object>>()
function trackFeedback(consumers: Map<string, Set<object>>, key: string, reader: object, active: boolean) {
  const held = consumers.get(key) ?? new Set<object>()
  if (active) { held.add(reader); consumers.set(key, held) }
  else { held.delete(reader); if (!held.size) consumers.delete(key) }
}
function dismissDecoration(operation: Operation) {
  if ((operation.phase === 'succeeded' || operation.kind === 'takeover' && operation.cancellation?.settlingFeedback) &&
      !readers.has(agentOperationKey(operation))) dismissAgentOperation(operation)
}
function dismissOffscreenDecoration(operation: Operation) {
  if (operation.kind === 'takeover' && operation.cancellation?.settlingFeedback && visibleFeedback.has(agentOperationKey(operation))) return
  dismissDecoration(operation)
}
function feedbackPhase(operation: Operation) {
  const cancellation = operation.kind === 'takeover' ? operation.cancellation : undefined
  if (!cancellation) return operation.phase
  if (cancellation.pending) return 'pending'
  return cancellation.result?.outcome === 'cancelled' ? 'cancelled' : cancellation.result?.outcome === 'created' ? 'partial' : 'unconfirmed'
}
function onlyClubPreparation(operation: Operation): boolean {
  return operation.kind === 'takeover' && !operation.takeoverSource.coreRequest &&
    operation.takeoverSource.clubPreparation?.operationId === operation.operationId
}
// The first input, recipient readiness and the two optional source receipts
// are independent. Display the original selection, never today's defaults.
function remainingHandoff(operation: Operation) {
  if (operation.kind !== 'takeover' || operation.cancellation) return
  // Restoring a request invalidates live progress, but retains the original delivery receipt.
  const historical = operation.phase === 'unconfirmed' &&
    (operation.report?.outcome === 'partial' || operation.report?.outcome === 'opened')
  if (!historical && operation.phase !== 'partial') return
  const { report, operationId, takeoverSource: { coreRequest } } = operation
  if (report?.requestId !== operationId || report.agent?.createOperationId !== operationId ||
      coreRequest?.operationId !== operationId || coreRequest.content.kind !== 'takeover-agent') return
  const source = report.agent.takeover?.source, recipient = report.agent.takeoverRecipient
  if (!source || takeoverRecipientExited(recipient)) return
  const selected = coreRequest.content.source
  const transfer = source.automationOperationId && source.automationOperationId === selected.automationOperationId && !report.automationTransfer
  const close = source.closeOperationId && source.closeOperationId === selected.closeOperationId && !report.sourceStop
  if (!transfer && !close) return
  const ready = recipient?.handoff === 'confirmed' && recipient.run.runId === report.agent.runId &&
    recipient.run.runId === report.agent.createdRun?.runId
  if (historical && !ready) return
  const actions = transfer ? close ? '转移 Automation 和关闭原会话' : '转移 Automation' : '关闭原会话'
  const next = transfer && close ? '待转移并关闭' : '待' + actions
  const delivered = historical ? '新 Agent 已收到交接。' : '新 Agent 已就绪。'
  const automatic = sourceActions(operation)
  return {
    ready,
    status: !ready ? '交接待确认' : historical ? '交接已送达 · 后续待核对' : '交接已送达 · ' + next,
    summary: !ready ? '新 Agent 已创建，尚未确认就绪。' + (automatic ? '确认后将自动' + actions + '。' : actions + '仍待确认。')
      : delivered + (automatic ? '系统会自动核对状态，按原选择' : '请核对') + actions + '，不会重发交接消息。',
    action: transfer && close ? '继续转移并关闭原会话' : '继续' + actions
  }
}

function label(operation: Operation) {
  if (operation.kind === 'takeover' && operation.cancellation) {
    const cancellation = operation.cancellation
    if (cancellation.pending) return '取消接手中'
    if (cancellation.result?.outcome === 'cancelled') return '已取消接手'
    if (cancellation.result?.outcome === 'created') return '接手 Agent 已创建'
    if (cancellation.dispatch === 'not-submitted') return '取消尚未提交'
    return '取消未确认'
  }
  if (onlyClubPreparation(operation)) {
    if (operation.phase === 'pending') return '正在准备 Mote'
    return operation.phase === 'partial' ? 'Mote 已建立' : 'Mote 准备待核对'
  }
  if (operation.phase === 'cancelled') return '已取消接手'
  if (operation.kind === 'source-close') {
    switch (operation.phase) {
      case 'pending': return '视图关闭中'
      case 'succeeded': return '视图已关闭'
      case 'partial': return '视图部分关闭'
      case 'failed': return '视图关闭失败'
      default: return '视图关闭待核对'
    }
  }
  if (operation.kind === 'takeover' && operation.takeoverSource.existingDelivery && operation.phase === 'succeeded') return '交接输入已送达'
  if (operation.phase === 'pending') return `${titles[operation.kind]}中`
  if (operation.phase === 'succeeded') return operation.kind === 'stop' ? '已停止' : operation.kind === 'restart' ? '已重启' : '已创建'
  if (operation.phase === 'partial') return `${titles[operation.kind]}部分完成`
  if (operation.phase === 'retired') return `${titles[operation.kind]}目标已关闭`
  return `${titles[operation.kind]}${operation.phase === 'failed' ? '失败' : '未确认'}`
}

/** Both the real card and Region header read these exact original references. */
type FeedbackProps = { subject: AgentOperationSubject; compact?: boolean | 'region' | 'focus-fork'; onCardDismiss?: (() => void) | undefined }

export function AgentOperationFeedback({ subject, compact = false, onCardDismiss }: FeedbackProps) {
  const originals = useAgentOperations(subject)
  return <OperationFeedback originals={originals} compact={compact} onCardDismiss={onCardDismiss} />
}

export function OperationFeedback({ originals, compact = false, excludeFork = false, onOpen, onCardDismiss }: Omit<FeedbackProps, 'subject'> & {
  originals: readonly Operation[]; excludeFork?: boolean; onOpen?: () => void
}) {
  const operations = useMemo(() => originals.filter(operation =>
    (compact === 'focus-fork' ? operation.kind === 'fork' : !excludeFork || operation.kind !== 'fork') &&
    (operation.kind !== 'fork' || operation.phase !== 'succeeded' || !operation.feedbackDismissed) &&
    !isRetainedTakeoverRecord(operation) &&
    (compact || operation.kind !== 'takeover' || !operation.cardFeedbackDismissed || !canDismissTakeoverCardFeedback(operation)) &&
    (operation.kind !== 'takeover' || !isDurableTakeoverCancellation(operation.cancellation?.result) || operation.cancellation?.settlingFeedback)), [originals, compact, excludeFork])
  const active = useWorkbenchPresentationActive()
  if (!operations.length) return null
  return <AgentOperationFeedbackBody operations={operations} compact={compact} active={active} onOpen={onOpen} onCardDismiss={onCardDismiss} />
}

export function SourceCloseFeedback({ active, placement }: { active: boolean; placement: 'focus-toolbar' | 'status-bar' }) {
  const operations = useAppStore(useShallow(state => Object.values(state.agentOperations).filter(operation => operation.kind === 'source-close')))
  if (!operations.length) return null
  return <div className={placement === 'focus-toolbar' ? 'focus-source-close-feedback' : 'status-source-close-feedback'} aria-label="原工作面关闭反馈">
    <AgentOperationFeedbackBody operations={operations} compact={placement === 'status-bar'} active={active} onCardDismiss={undefined} />
  </div>
}

type Presentation = { compact: NonNullable<FeedbackProps['compact']>; active: boolean; onCardDismiss: FeedbackProps['onCardDismiss']; onOpen?: (() => void) | undefined }
function AgentOperationFeedbackBody({ operations, compact, active, onOpen, onCardDismiss }: Presentation & { operations: Operation[] }) {
  const { ref, visible } = useVisibleWork<HTMLDivElement>(active)
  const decoration = useMemo(() => operations.find(operation => operation.phase === 'pending' && operation.kind === 'stop') ??
    operations.find(operation => operation.phase === 'pending') ?? operations.at(-1)!, [operations])
  const phase = (decoration.startedAt % 3200) / -1000
  return <div ref={ref} className={`agent-operation-feedback${compact ? ' agent-operation-feedback--compact' : ''}${compact === 'focus-fork' ? ' agent-operation-feedback--focus-fork' : ''}`}
    data-kind={decoration.kind} data-phase={feedbackPhase(decoration)} data-motion-active={visible && feedbackPhase(decoration) === 'pending'}
    style={{ '--operation-phase': `${phase}s` } as CSSProperties} onClick={event => event.stopPropagation()}>
    {operations.map(operation => <OperationFeedbackItem key={agentOperationKey(operation)} operation={operation} compact={compact} active={active} visible={visible} onOpen={onOpen} onCardDismiss={onCardDismiss} />)}
  </div>
}

function OperationFeedbackItem({ operation, compact, active, visible, onOpen, onCardDismiss }: Presentation & { operation: Operation; visible: boolean }) {
  const [open, setOpen] = useState(false)
  const [checking, setChecking] = useState(false)
  const [continuing, setContinuing] = useState(false)
  const [preparingCancel, setPreparingCancel] = useState(false)
  const [cancelIssue, setCancelIssue] = useState<Error | null>(null)
  const stop = useSessionStop(active)
  const reader = useRef({}), latest = useRef(operation)
  latest.current = operation
  const key = agentOperationKey(operation)
  const regionStatus = compact === 'region' && operation.kind !== 'takeover'
  const cancellation = operation.kind === 'takeover' ? operation.cancellation : undefined
  const created = cancellation?.result?.outcome === 'created'
  const projectedChildId = useAppStore(state => operation.kind === 'fork' && operation.phase !== 'retired' ?
    observedForkChild(state.sessions, operation.subject, operation.operationId, state.spatialRequests?.[operation.operationId], currentCoreSpatialGraph())?.control.agentSessionId : undefined)
  const takeover = operation.kind === 'takeover' ? operation : null
  const delivery = takeover?.takeoverSource.existingDelivery
  const request = takeover?.takeoverSource.coreRequest
  const report = takeover?.report
  const forkReport = operation.kind === 'fork' && operation.report?.requestId === operation.operationId ? operation.report : null
  const forkAgent = forkReport?.agent
  const forkChildId = (forkAgent?.createOperationId === operation.operationId && forkAgent.runId !== null &&
    !forkAgent.retirement && forkReport?.outcome !== 'retired') ? forkAgent.agentSessionId
    : operation.kind === 'fork' && operation.phase !== 'retired' ? operation.confirmedForkChildId ?? projectedChildId : undefined
  const resultAgentId = operation.report?.agent?.agentSessionId ?? (operation.kind === 'fork' ? operation.confirmedForkChildId ?? forkChildId : undefined)
  const phase = forkChildId && operation.phase === 'unconfirmed' ? 'partial' : feedbackPhase(operation)
  const focusFork = compact === 'focus-fork'
  const recordedCreation = report?.requestId === operation.operationId && (report.outcome === 'opened' || report.outcome === 'partial' || report.outcome === 'retired')
    ? report.agent : null
  const recordedRetirement = report?.requestId === operation.operationId && report.outcome === 'retired'
  const hasRequest = request?.operationId === operation.operationId && request?.content.kind === 'takeover-agent'
  const clubPreparation = onlyClubPreparation(operation)
  const dismissLabel = clubPreparation ? '关闭晋升提示' : '关闭接手提示'
  const canCancel = hasRequest && !['succeeded', 'retired', 'cancelled'].includes(operation.phase) &&
    (!cancellation || cancellation.dispatch === 'not-submitted')
  const retainedOnly = Boolean(takeover && !delivery && !hasRequest && !cancellation && ['unconfirmed', 'failed', 'partial'].includes(phase))
  const cancelPreparationIssue = canCancel && !cancellation ? cancelIssue : null
  const cancelPreparationReason = cancelPreparationIssue instanceof TakeoverCancellationOwnerUnconfirmed
    ? '未能确认原工作区。' : '未能准备取消请求。'
  const showSaveGap = cancellation?.result?.outcome !== 'unconfirmed' && cancellation?.result?.diskDurability === 'unconfirmed'
  function changeOpen(next: boolean) {
    if (next) { onOpen?.(); checkRetainedFork(operation) }
    trackFeedback(readers, key, reader.current, next)
    setOpen(next)
    if (!next) dismissDecoration(operation)
  }
  useEffect(() => () => { trackFeedback(readers, key, reader.current, false); dismissOffscreenDecoration(latest.current) }, [key])
  useEffect(() => { trackFeedback(readers, key, reader.current, open); return () => trackFeedback(readers, key, reader.current, false) }, [key, open])
  const settlementVisible = Boolean(takeover && visible)
  useLayoutEffect(() => {
    trackFeedback(visibleFeedback, key, reader.current, settlementVisible)
    return () => trackFeedback(visibleFeedback, key, reader.current, false)
  }, [key, settlementVisible])
  // Offscreen completion needs no decorative wait; open readers and unresolved references remain.
  useEffect(() => { if (!visible) dismissOffscreenDecoration(operation) }, [operation, visible])
  useEffect(() => { if (visible) checkRetainedFork(operation) }, [operation, visible])
  const remaining = remainingHandoff(operation)
  const statusText = cancellation?.pending ? label(operation) : preparingCancel ? '正在提交取消'
    : checking ? '正在检查' : continuing ? '正在继续接手' : cancelPreparationIssue ? '取消未提交'
    : remaining ? remaining.status
    : forkChildId && phase === 'partial' ? 'Fork 已创建 · 原操作待核对'
    : focusFork && operation.kind === 'fork' && operation.admittedReference && phase === 'unconfirmed' ? 'Fork 回执待核对' : label(operation)
  const busy = preparingCancel || checking || continuing || phase === 'pending'
  const status = <><SemanticIcon name={busy ? 'status.loading' : focusFork ? 'action.fork-conversation' : created || phase === 'succeeded' || phase === 'cancelled' ? 'action.confirm' : phase === 'failed' ? 'status.failed' : 'status.unknown'}
    size={12} {...(visible && busy ? { animation: 'spin' as const } : {})} aria-hidden="true" /><span role="status" data-text={statusText}>{statusText}</span>{operation.kind === 'source-close' ? <span className="agent-operation-feedback__subject">{operation.close.name}</span> : null}</>
  const onAnimationEnd = (event: { animationName: string }) => {
    if (event.animationName === 'agent-operation-settle') dismissDecoration(operation)
  }
  function check() {
    setChecking(true)
    void inspectAgentOperation(operation).finally(() => setChecking(false))
  }
  function cancel(continueOriginal = false) {
    if (!takeover) return
    setCancelIssue(null)
    setPreparingCancel(true)
    void cancelTakeoverOperation(takeover, { continueOriginal })
      .catch(cause => setCancelIssue(cause instanceof Error ? cause : new Error(String(cause))))
      .finally(() => setPreparingCancel(false))
  }
  const canContinueCancel = cancellation?.result?.outcome === 'unconfirmed' && !cancellation.pending
  const quickActions = takeover ? <>
    {created ? <Button data-operation-action="view" onClick={() => {
      void openCancelledTakeoverTarget(takeover).catch(cause => useAppStore.getState().reportError(cause))
    }}>查看 Agent</Button> : null}
    <Button data-operation-action="check" disabled={checking} aria-busy={checking} aria-label={cancellation ? '检查取消结果' : '检查结果'}
      onClick={check}>检查</Button>
    {canCancel || canContinueCancel || cancellation?.pending ? <Button data-operation-action="cancel"
      disabled={preparingCancel || cancellation?.pending} aria-busy={preparingCancel || cancellation?.pending}
      onClick={() => cancel(Boolean(canContinueCancel))}>
      {canContinueCancel ? '继续取消' : cancelPreparationIssue || cancellation?.dispatch === 'not-submitted' ? '重试取消' : remaining?.ready ? '取消后续操作' : '取消接手'}
    </Button> : null}
  </> : null
  const close = operation.kind === 'source-close' ? operation.close : undefined
  const closeTarget = close?.prepared.target
  const detail = <div className="agent-operation-feedback__detail">
    {close ? <p><strong>{closeTarget?.kind === 'region' ? '原分屏' : '原标签页'}</strong> · {close.name}
      {close.sourceName && close.sourceName !== close.name ? <><br />{close.sourceName}</> : null}</p> : null}
    {delivery ? <p className="agent-operation-feedback__summary">
      {delivery.recipient.hostId} · {delivery.recipient.agentSessionId}<br />
      {operation.message ?? '已有会话的交接结果待核对。'}
    </p> : takeover ? <p className="agent-operation-feedback__summary">{phase === 'cancelled' ? '原会话与草稿已保留。'
      : created ? cancellation?.result?.initialInput === 'held' ? '新 Agent 已创建。尚未发送的接手步骤已撤销。' : '新 Agent 已保留。首条输入按原回执核对。'
      : cancellation?.pending ? '等待原工作区确认取消。'
      : cancellation ? '取消结果仍待确认。可以检查原请求。'
      : phase === 'retired' || recordedRetirement ? '接手 Agent 已创建，后来关闭了。'
      : remaining ? remaining.summary
      : recordedCreation ? recordedCreation.initialPrompt === 'confirmed' ? '接手 Agent 已创建，首条交接已确认。'
        : recordedCreation.initialPrompt === 'not-requested' ? '接手 Agent 已创建，尚无首条交接记录。' : '接手 Agent 已创建，首条交接待确认。'
      : clubPreparation ? phase === 'partial' ? '接手尚未提交。可从原 Agent 的 Promotion 继续这次晋升。'
        : '可检查原 Mote，或从原 Agent 的 Promotion 继续这次晋升。'
      : hasRequest ? '取消会撤销尚未执行的接手步骤，原会话和草稿会保留。' : '旧记录缺少完整请求，只能检查结果。'}</p>
      : operation.kind === 'fork' ? <p className="agent-operation-feedback__summary">{forkChildId
        ? phase === 'succeeded' ? '子 Agent 的创建和放置已确认。' : '原放置回执仍待核对。'
        : operation.message ?? '等待原 Fork 回执。可核对同一次操作。'}</p>
      : operation.message ? <p>{operation.message}</p> : null}
    {cancelPreparationIssue ? <p className="agent-operation-feedback__action-note" role="status">{cancelPreparationIssue.message}</p> : null}
    {showSaveGap ? <p className="agent-operation-feedback__save-notice">取消结果已核对，原保存回执待确认。</p> : null}
    <div className="agent-operation-feedback__actions">
      {takeover ? compact || retainedOnly ? quickActions : null : <Button data-operation-action="check" disabled={checking} aria-busy={checking} onClick={check}><CheckIcon size={12} />核对原操作</Button>}
      {operation.kind === 'stop' && operation.canContinue && operation.phase !== 'succeeded' ? <Button onClick={() => {
        void stopSessionInBackground({ control: operation.control, operationId: operation.operationId }, { continueOriginal: true })
      }}><StopIcon size={12} />继续同次停止</Button> : null}
      {operation.kind === 'restart' && operation.canContinue ? <Button disabled={checking} onClick={() => {
        void continueSessionRestart(operation)
      }}><RestartIcon size={12} />继续同次重启</Button> : null}
      {operation.kind === 'source-close' && operation.canContinue ? <Button disabled={checking} onClick={() => {
        void import('../lib/source-workbench-close-background').then(({ continueSourceWorkbenchClose }) => continueSourceWorkbenchClose(operation))
      }}>继续同次关闭</Button> : null}
      {takeover && delivery && !busy && phase !== 'succeeded' ? <Button data-operation-action="continue" onClick={() => {
        setContinuing(true)
        void import('../lib/existing-takeover').then(({ runExistingTakeover }) => runExistingTakeover(takeover, 'deliver'))
          .catch(cause => useAppStore.getState().reportError(cause)).finally(() => setContinuing(false))
      }}>继续原接手</Button> : null}
      {takeover && !cancellation && hasRequest && !takeoverRecipientExited(report?.agent?.takeoverRecipient) && ['partial', 'unconfirmed', 'failed'].includes(operation.phase) ? <Button data-operation-action="continue" className={remaining ? undefined : 'agent-operation-feedback__quiet'} disabled={checking || continuing || preparingCancel} aria-busy={continuing} onClick={() => {
        setContinuing(true)
        void import('../lib/session-takeover').then(({ continueTakeoverOperation }) => continueTakeoverOperation(takeover))
          .catch(cause => useAppStore.getState().reportError(cause)).finally(() => setContinuing(false))
      }}>{remaining?.action ?? '继续原接手'}</Button> : null}
      {takeover && created ? <Button className="agent-operation-feedback__quiet" onClick={event => {
          const origin = event.currentTarget
          void cancelledTakeoverStopTarget(takeover).then(({ session, agent }) => {
            stop.requestStop(session, session.label ?? agent.agentSessionId, origin)
          }).catch(cause => useAppStore.getState().reportError(cause))
        }}>停止接手 Agent…</Button> : null}
    </div>
    <NoticeDetails className="agent-operation-feedback__technical" summary="技术信息">
      {operation.kind === 'takeover' && operation.message ? <p>原接手反馈：{operation.message}</p> : null}
      {operation.kind === 'fork' && forkChildId && operation.message ? <p>{operation.message}</p> : null}
      <div className="agent-operation-feedback__reference"><code>{operation.operationId}</code><ContentCopyButton text={operation.operationId} identity={key} label="复制原操作编号" actionLabel="复制" /></div>
      {close && closeTarget && closeTarget.kind !== 'unplaced-tab' ? <>
        <p>原主机 {close.destination.hostId} · Runtime {close.destination.reference.runtimeId}</p>
        <p>工作区 {closeTarget.displayWorkspaceId} · 分组 {closeTarget.groupId}<br />
          标签页 {closeTarget.tabId}{closeTarget.kind === 'region' ? ` · 分屏 ${closeTarget.regionId}` : ''}</p>
      </> : null}
      {operation.kind === 'stop' || operation.kind === 'restart' ? <p>原 Run：{operation.control.run.runId}</p> : null}
      {operation.callerOperationIds?.length ? <p>原请求：{operation.callerOperationIds.join(' · ')}</p> : null}
      {resultAgentId ? <p>Agent {resultAgentId}</p> : null}
      {cancellation ? <>
        <div className="agent-operation-feedback__reference"><code>{cancellation.input.operationId}</code><ContentCopyButton text={cancellation.input.operationId} identity={key} label="复制取消操作编号" actionLabel="复制" /></div>
        {cancellation.issue ? <p>取消检查：{cancellation.issue}</p> : null}
        {cancellation.result ? <p>取消记录保存：{cancellation.result.diskDurability === 'confirmed' ? '已确认' : '尚未确认'} · 原输入：{cancellation.result.initialInput === 'held' ? '未派发步骤已保留' : cancellation.result.initialInput === 'already-dispatched' ? '已派发' : '尚未确认'}</p> : null}
        {cancellation.result?.agent ? <p>接手 Agent：{cancellation.result.agent.agentSessionId}</p> : null}
      </> : null}
    </NoticeDetails>
  </div>
  const showTakeoverRail = !compact && Boolean(takeover) && !retainedOnly
  return <>
    <div className={`agent-operation-feedback__item${!compact && takeover ? ' agent-operation-feedback__takeover' : ''}`}
      data-kind={operation.kind} data-operation-id={operation.operationId} data-phase={phase} data-detail-open={open} data-takeover-created={created || undefined}
      data-result-settling={cancellation?.settlingFeedback}>
      <div className="agent-operation-feedback__rail">
        {showTakeoverRail ? <span className="agent-operation-feedback__label agent-operation-feedback__readout" onAnimationEnd={onAnimationEnd}>{status}</span> : null}
        <div className="agent-operation-feedback__quick-actions">
          {showTakeoverRail ? quickActions : null}
          <CompactOperationDetail operation={operation} active={active} open={open} onOpenChange={changeOpen} status={status}
            statusText={statusText} focusFork={focusFork} regionStatus={regionStatus ? statusText : undefined} align={compact ? 'end' : 'start'} rail={showTakeoverRail && (remaining?.ready ? 'follow-up' : 'more')}
            retainedOnly={retainedOnly} clubPreparation={clubPreparation} onAnimationEnd={onAnimationEnd}>{detail}</CompactOperationDetail>
          {!compact && takeover && canDismissTakeoverCardFeedback(takeover) ? <button type="button" className="icon-button" aria-label={dismissLabel} title={dismissLabel}
            onClick={() => { dismissTakeoverCardFeedback(takeover); onCardDismiss?.() }}><CloseIcon size={14} /></button> : null}
        </div>
      </div>
      {!compact && (cancelPreparationIssue || showSaveGap) ? <span className="agent-operation-feedback__action-note" role="status">
        {cancelPreparationIssue ? cancelPreparationReason : '原保存回执待确认'}
      </span> : null}
    </div>
    {stop.dialog}
  </>
}

function CompactOperationDetail({ operation, active, open, onOpenChange, status, statusText, focusFork, regionStatus, align, rail, retainedOnly, clubPreparation, onAnimationEnd, children }: {
  operation: Operation; active: boolean; open: boolean; onOpenChange(open: boolean): void; status: ReactNode;
  statusText: string; focusFork: boolean; regionStatus: string | undefined;
  align: 'start' | 'end'; rail: false | 'more' | 'follow-up'; retainedOnly: boolean; clubPreparation: boolean; onAnimationEnd(event: { animationName: string }): void; children: ReactNode
}) {
  const followUp = rail === 'follow-up' ? '后续操作' : undefined
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null)
  const [content, setContent] = useState<HTMLDivElement | null>(null)
  const surface = useRef<HTMLDivElement | null>(null)
  const focusOnPlace = useRef(false)
  const hoverReading = useRef(false)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const cancelHover = useCallback(() => clearTimeout(hoverTimer.current), [])
  useEffect(() => cancelHover, [active, cancelHover])
  function scheduleHover(opening: boolean) {
    cancelHover()
    hoverTimer.current = setTimeout(() => {
      hoverReading.current = true
      focusOnPlace.current = false
      onOpenChange(opening)
    }, opening ? 240 : 200)
  }
  const attach = useCallback((node: HTMLDivElement | null) => { if (node) surface.current = node; setContent(node) }, [])
  useLayoutEffect(() => { if (!active && open) onOpenChange(false) }, [active, open, onOpenChange])
  useLayoutEffect(() => {
    if (!open || !active || !anchor || !content) return
    let current = true
    const position = async () => {
      const result = await computePosition(anchor, content, { strategy: 'fixed', placement: `bottom-${align}`,
        middleware: [offset(6), flip(), shift({ padding: 12 }), size({ padding: 12, apply: ({ availableHeight, availableWidth }) => {
          if (current) Object.assign(content.style, { maxHeight: Math.max(0, availableHeight) + 'px', maxWidth: Math.max(0, availableWidth) + 'px' })
        } })] })
      if (current) {
        Object.assign(content.style, { left: result.x + 'px', top: result.y + 'px', visibility: 'visible' })
        if (focusOnPlace.current) {
          focusOnPlace.current = false
          const focused = anchor.ownerDocument.activeElement
          if (focused === anchor || focused === anchor.ownerDocument.body) content.focus({ preventScroll: true })
        }
      }
    }
    const release = autoUpdate(anchor, content, () => { void position() })
    return () => { current = false; release() }
  }, [open, active, anchor, content, align])
  const retainedLabel = clubPreparation ? '查看晋升进度' : '查看原接手记录'
  return <Dialog.Root modal={false} open={open && active} onOpenChange={next => {
    cancelHover()
    if (next) hoverReading.current = false
    focusOnPlace.current = next
    onOpenChange(next)
  }}>
      <Dialog.Trigger asChild><button ref={setAnchor} type="button" data-operation-action="details"
        data-region-operation={regionStatus !== undefined ? '' : undefined}
        className={retainedOnly || followUp ? 'agent-button' : rail ? 'icon-button agent-operation-feedback__more' : 'agent-operation-feedback__label'} onAnimationEnd={onAnimationEnd}
        onPointerEnter={focusFork ? event => {
          if (event.pointerType !== 'mouse' || !active) return
          if (open) cancelHover(); else scheduleHover(true)
        } : undefined}
        onPointerLeave={focusFork ? () => { cancelHover(); if (open && hoverReading.current) scheduleHover(false) } : undefined}
        onClick={focusFork ? event => {
          cancelHover()
          if (!open || !hoverReading.current) return
          event.preventDefault()
          hoverReading.current = false
          content?.focus({ preventScroll: true })
        } : undefined}
        aria-label={retainedOnly ? retainedLabel : `${focusFork || operation.kind === 'takeover' ? statusText : label(operation)}${operation.kind === 'source-close' ? '，' + operation.close.name : ''}，查看${followUp ?? '操作详情'}`} title={operation.kind === 'source-close' ? operation.close.name : regionStatus ?? (rail === 'more' && !retainedOnly ? '操作详情' : undefined)}>
        {regionStatus !== undefined ? <SemanticIcon name={operation.kind === 'stop' ? 'action.stop' : operation.kind === 'restart' ? 'action.restart-session' : 'action.fork-conversation'}
          size={12} className="agent-operation-feedback__region-glyph" /> : null}
        {retainedOnly ? retainedLabel : followUp ?? (rail ? <MoreIcon size={14} /> : status)}
        {operation.kind === 'source-close' ? <SemanticIcon name={open ? 'navigation.up' : 'navigation.down'}
          size={11} className="agent-operation-feedback__disclosure" aria-hidden="true" /> : null}
      </button></Dialog.Trigger>
      <DocumentOverlayPortal component={Dialog.Portal}>
        <Dialog.Content ref={attach} className="agent-operation-feedback__popover" data-kind={operation.kind} data-phase={feedbackPhase(operation)}
          data-focus-fork-detail={focusFork || undefined}
          style={{ visibility: 'hidden' }} aria-describedby={undefined} tabIndex={-1}
          onPointerEnter={focusFork ? cancelHover : undefined}
          onPointerLeave={focusFork ? () => { if (hoverReading.current) scheduleHover(false) } : undefined}
          onFocusCapture={focusFork ? () => { cancelHover(); hoverReading.current = false } : undefined}
          onOpenAutoFocus={event => event.preventDefault()}
          onCloseAutoFocus={event => {
            if (focusFork && hoverReading.current) { event.preventDefault(); return }
            const owner = anchor?.ownerDocument ?? surface.current?.ownerDocument, focused = owner?.activeElement
            if (focused && focused !== owner?.body && focused !== anchor && !surface.current?.contains(focused)) event.preventDefault()
          }}>
          <div className="agent-operation-feedback__popover-header">
            <Dialog.Title className="agent-operation-feedback__popover-title">{focusFork ? statusText : regionStatus ?? (retainedOnly ? clubPreparation ? '晋升进度' : '原接手记录' : `${titles[operation.kind]}操作详情`)}</Dialog.Title>
            <Dialog.Close className="icon-button" aria-label="关闭操作详情"><CloseIcon size={14} /></Dialog.Close>
          </div>
          {retainedOnly && <p className="agent-operation-feedback__summary">{status}</p>}
          {children}
        </Dialog.Content>
      </DocumentOverlayPortal>
  </Dialog.Root>
}
