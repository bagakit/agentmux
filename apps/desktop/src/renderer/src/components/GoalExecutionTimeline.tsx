import { goalLanguage, goalText } from '../lib/goal-text'
import { useKeyframes, type Keyframe } from '../lib/timeline-keyframes'
import { TimelineKeyframeSettings } from './TimelineKeyframeSettings'
import { memo, useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@agentmux/client-ui/components/Button'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { getModalOverlayContainer, ModalContent, ModalPortal, ModalRoot, Title as ModalTitle } from '@agentmux/client-ui/components/Modal'
import { formatDuration } from '@agentmux/client-ui/conversation-time'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { delegationWorkerHostId } from '@agentmux/demand/delegations'
import type { DemandGroundingCheck } from '@agentmux/demand/goals'
import type { GoalPlanReviewer } from '@agentmux/demand/goal-plan'
import type { DemandRecord } from '../lib/global-demand-board'
import { useGoalAgentName } from '../lib/goal-discussion-recipient'
import { goalPatrolRequestLabel } from '../lib/goal-presentation'
import { api } from '../lib/api'
import { goalKeyframeOwner, goalReportFrames } from '../lib/goal-film-frames'
import type { TimelineFrame } from '../lib/timeline-film'
import * as Menu from './HoverDropdownMenu'
import { TimelineFilmStrip } from './TimelineFilm'
import { moveReadingHost } from '../lib/move-reading-host'
import { TimelineScaleControl, useTimelineCompression } from './TimelineScaleControl'
import { FocusRelationKey } from './FocusRelationMark'
import { timeAtPosition, timePosition, type TimeWindow } from '../lib/timeline-scale'
import { useWorkbenchDocument } from '../lib/workbench-document'
import type { GoalPlanNodeView, GoalPlanReadingTarget, GoalPlanReveal } from './GoalPlanGraph'
import { useWorkbenchNameTooltip } from './WorkbenchNameTooltip'
import { markWindowOverlayDismissal, wasWindowOverlayDismissed } from './WindowOverlayHost'
import { GoalPlanMark, goalPlanRevisionPresentation, goalPlanStateLabel } from './GoalPlanState'
import { TimelineBand, TimelineGrid, TimelineRuler, type TimelineTick } from './TimelineRuler'

export type GoalTimelineOriginal = { kind: 'start' | 'delegation'; operationId: string }
  | { kind: 'confirmation'; revision: number; at: number }
  | { kind: 'coordination'; key: string }
type TimelineEventKind = 'planned' | 'pass' | 'changes' | 'report' | 'confirmation' | 'receipt'
type TimelineEvent = {
  id: string; at: number; label: string; compact?: string; result: string; kind?: TimelineEventKind; actor?: string; participant?: 'user' | 'device'
  reference?: string; note?: string; original?: GoalTimelineOriginal; reviewOperationId?: string
  approval?: ApprovalObservation
  frames?: TimelineFrame[]
  report?: { author: TimelineAssignee; checks: readonly DemandGroundingCheck[] }
  request?: string
  route?: { from: string; to: string }
}
type ApprovalObservation = NonNullable<DemandRecord['approvalObservations']>[number]
type TimeSpan = { from: number; to: number }
type TimelineAssignee = { agentSessionId: string; hostId: string; role?: 'Target' | 'Assigned' | 'Claimed' }
type Row = { assignee?: TimelineAssignee; id: string; title: string; number?: number; ticket?: true; target?: GoalPlanReadingTarget; original?: GoalTimelineOriginal; events: TimelineEvent[]; active?: TimeSpan & { request: string }; planned?: TimeSpan }
type TimelineSource = Pick<DemandRecord, 'id' | 'alignment' | 'plan' | 'delegations' | 'dispatches' | 'patrols' | 'responsibility' | 'approvalObservations'>
type OpenEvent = { row: Row; event: TimelineEvent; trigger: HTMLButtonElement }
type ApprovalReading = 'idle' | 'loading' | 'unavailable' | { delivery: ApprovalObservation['delivery']; nativeCompleted: boolean }
function timelineRowKey(row: Row): string {
  return row.original?.kind === 'delegation' ? `delegation:${row.id}` : row.id
}
const eventTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'long' })
const format = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const seconds = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' })
const Disclosure = semanticIconComponent('navigation.disclosure')
const History = semanticIconComponent('object.history')
const Participant = semanticIconComponent('object.user')
const Agent = semanticIconComponent('object.agent')
const ZoomIn = semanticIconComponent('action.zoom-in')
const ZoomOut = semanticIconComponent('action.zoom-out')
const Expand = semanticIconComponent('layout.expand')
const Collapse = semanticIconComponent('layout.collapse')
const TIME_ZOOM_LEVELS = [1, 2, 4, 8, 16] as const

function timelineExcerpt(text: string) {
  const line = text.slice(0, 512).replace(/\s+/gu, ' ').trim()
  return line && text.length > 512 ? line + '…' : line
}

function participantIdentity(author: Pick<GoalPlanReviewer, 'kind' | 'id'> | undefined) {
  if (!author || author.kind === 'agent') return undefined
  return { participant: author.kind, actor: `${author.kind === 'user' ? goalText('User', '用户') : goalText('Device', '设备')} ${author.id}` }
}

const approvalDecision = {
  get approved() { return goalText('Approved', '已批准') },
  get denied() { return goalText('Denied', '已拒绝') },
  get cancelled() { return goalText('Cancelled', '已取消') },
  get recorded() { return goalText('Response recorded', '已记录答复') }
}
const approvalDelivery: Record<ApprovalObservation['delivery'], string> = {
  get saved() { return goalText('Response saved', '已保存答复') },
  get unknown() { return goalText('Delivery unconfirmed', '尚未确认送达') },
  get 'bytes-accepted'() { return goalText('Input accepted', '已接收输入') },
  get 'hook-written'() { return goalText('Response written to Provider connection', '已将答复写入服务商连接') },
  get 'acp-acknowledged'() { return goalText('Provider acknowledged receipt', '服务商已确认收到答复') },
  get 'native-rpc-written'() { return goalText('Response written to Provider RPC', '已将答复写入服务商的 RPC 接口') }
}

function OriginalApproval({ approval }: { approval: ApprovalObservation }) {
  const [reading, setReading] = useState<ApprovalReading>('idle')
  const originalReading = useRef<HTMLDListElement>(null)
  const { attribution, operationId, requestId } = approval, { inputKey } = attribution
  const loaded = typeof reading === 'object' ? reading : undefined
  useLayoutEffect(() => { if (loaded) originalReading.current?.focus() }, [loaded])
  async function read() {
    setReading('loading')
    try {
      const receipt = await api.sessions.inspectInteraction({ kind: 'agent', hostId: 'local', agentSessionId: inputKey.agentSessionId, run: inputKey.expectedRun }, operationId)
      const original = receipt?.goalApproval
      if (!receipt || receipt.operationId !== operationId || receipt.expectedRequest.id !== requestId || receipt.run.runId !== inputKey.expectedRun.runId ||
          !original || original.goalId !== attribution.goalId || original.dispatchOperationId !== attribution.dispatchOperationId ||
          original.inputKey.agentSessionId !== inputKey.agentSessionId || original.inputKey.submissionId !== inputKey.submissionId ||
          original.inputKey.attemptId !== inputKey.attemptId || original.inputKey.expectedRun.runId !== inputKey.expectedRun.runId ||
          original.at !== attribution.at || original.actor.kind !== attribution.actor.kind || original.actor.id !== attribution.actor.id) {
        setReading('unavailable')
        return
      }
      setReading({ delivery: receipt.delivery, nativeCompleted: Boolean(receipt.nativeCompleted) })
    } catch { setReading('unavailable') }
  }
  return <>
    <dl ref={originalReading} tabIndex={loaded ? -1 : undefined} aria-label={loaded ? goalText('Original permission receipt', '原权限回执') : undefined}>
      {loaded ? <>
        <div><dt>{goalText('Permission request', '权限请求')}</dt><dd><code>{requestId}</code></dd></div>
        <div><dt>{goalText('Goal Start', '目标启动记录')}</dt><dd><code>{attribution.dispatchOperationId}</code></dd></div>
      </> : null}
      <div><dt>{goalText('Delivery', '送达状态')}</dt><dd>{approvalDelivery[loaded?.delivery ?? approval.delivery]}</dd></div>
      {(loaded?.nativeCompleted ?? approval.nativeCompleted) ? <div><dt>{goalText('Provider', '服务商')}</dt><dd>{goalText('Native completion observed', '已确认原生操作完成')}</dd></div> : null}
    </dl>
    {reading === 'unavailable' ? <p className="goals-service" role="status">{goalText('The original permission receipt is unavailable.', '无法读取原权限回执。')}</p> : null}
    {loaded ? null : <Button type="button" disabled={reading === 'loading'} onClick={() => void read()}>{reading === 'loading' ? goalText('Reading original response…', '正在读取原答复…') : goalText('Open original response', '打开原答复')}</Button>}
  </>
}

/** The current proposal and its retained confirmation notices hold the original confirmation, independent of the requester. */
function goalParticipationEvents(demand: TimelineSource): TimelineEvent[] {
  const confirmations = new Map<number, TimelineEvent>()
  function addConfirmation(alignment: TimelineSource['alignment'], source?: { key: string; operationId: string }) {
    if (!alignment || alignment.confirmedAt === null || alignment.confirmedBy?.kind === 'agent') return
    const { revision, confirmedAt, confirmedBy } = alignment
    const id = `confirmation:${revision}`
    confirmations.set(revision, { id, at: confirmedAt, label: goalText('Goal confirmed', '已确认目标'), compact: goalText('Confirmed', '已确认'), result: goalText(`Proposal revision ${revision} confirmed`, `已确认提案第 ${revision} 版`), kind: 'confirmation',
      ...participantIdentity(confirmedBy), ...(source ? { original: { kind: 'coordination', key: source.key }, reference: source.operationId }
        : { original: { kind: 'confirmation', revision, at: confirmedAt } }) })
  }
  const requests: TimelineEvent[] = []
  for (const request of demand.patrols ?? []) {
    if (request.purpose === 'advance') continue // Automatic reminder is not participation by its authorizing actor.
    const key = `patrol:${request.operationId}`, original = { kind: 'coordination' as const, key }
    if (request.purpose === 'confirmation' && request.alignment && request.alignment.revision !== demand.alignment?.revision && !confirmations.has(request.alignment.revision))
      addConfirmation(request.alignment, { key, operationId: request.operationId })
    const author = participantIdentity(request.requestedBy)
    if (!author) continue
    requests.push({ id: key, at: request.requestedAt, label: goalPatrolRequestLabel(request),
      result: goalText('Original request recorded', '已记录原请求'), ...author, reference: request.operationId, original })
  }
  addConfirmation(demand.alignment)
  return [...confirmations.values(), ...requests]
}

/** Receipt times are events. Only an exact, confirmed activity observation can supply a live span. */
export function goalExecutionRows(demand: TimelineSource, keyframes: readonly Keyframe[] = []): Row[] {
  const nodes = new Map((demand.plan?.nodes ?? []).map(node => [node.id, node.title]))
  const live = new Map((demand.responsibility?.executions ?? []).filter(row => row.execution.kind === 'delegation').map(row => [row.execution.operationId, row]))
  const counts = new Map<string, number>()
  const rows = new Map<string, Row>()
  for (const attempt of demand.delegations ?? []) {
    const nodeId = attempt.planNodeId && nodes.has(attempt.planNodeId) ? attempt.planNodeId : undefined
    // A linked dispatch identifies a route, not delivery, creation or the
    // author of the linking action. Task dependencies never imply messages.
    const owner = attempt.ownerAgentSessionId + ' · ' + attempt.hostId
    const workerHost = delegationWorkerHostId(attempt)
    const worker = attempt.workerAgentSessionId + ' · ' + workerHost
    const directed = attempt.linkedAt !== undefined && attempt.sourceMessageId &&
      (attempt.ownerAgentSessionId !== attempt.workerAgentSessionId || attempt.hostId !== workerHost)
    const row: Row = { id: attempt.operationId, title: nodeId ? nodes.get(nodeId)! : goalText('Delegated work', '已委派的任务'),
      original: { kind: 'delegation', operationId: attempt.operationId },
      assignee: { agentSessionId: attempt.workerAgentSessionId, hostId: workerHost,
        ...(attempt.linkedAt === undefined ? { role: 'Target' as const } : {}) },
      events: [{ id: 'prepare', at: attempt.preparedAt, label: goalText('Delegation prepared', '委派已准备好'), compact: goalText('Prepared', '已准备'), result: goalText('Preparation recorded', '已记录准备情况'),
        ...(attempt.requestText && { request: attempt.requestText }), actor: owner, reference: attempt.operationId }] }
    if (nodeId) {
      row.number = (counts.get(nodeId) ?? 0) + 1
      counts.set(nodeId, row.number)
      row.target = { nodeId, attemptId: attempt.operationId }
    }
    if (attempt.linkedAt !== undefined) row.events.push({ id: 'link', at: attempt.linkedAt, label: goalText('Original dispatch linked', '已关联原派发记录'), compact: goalText('Linked', '已关联'),
      ...(directed && { route: { from: owner, to: worker } }),
      result: goalText('Original dispatch association verified', '已核验原派发关系'), ...(attempt.requestText && { request: attempt.requestText }), reference: attempt.sourceMessageId })
    if (attempt.report) row.events.push({ id: 'report', at: attempt.report.submittedAt, label: goalText('Report recorded', '已记录报告'), compact: goalText('Report', '报告'), kind: 'report',
      ...(directed && attempt.report.replyMessageId && attempt.report.authorAgentSessionId === attempt.workerAgentSessionId &&
        { route: { from: worker, to: owner } }),
      result: goalText('Worker report saved', '已保存执行人的报告'), actor: attempt.report.authorAgentSessionId + ' · ' + workerHost,
      report: { author: { agentSessionId: attempt.report.authorAgentSessionId, hostId: workerHost }, checks: attempt.report.grounding.checks },
      reference: attempt.report.replyMessageId, note: attempt.report.grounding.summary, frames: goalReportFrames(demand.id, attempt, keyframes) })
    if (attempt.collection) {
      const { operationId, collector, collectedAt } = attempt.collection
      row.events.push({ id: 'collection', at: collectedAt, label: goalText('Report collected', '已收取报告'), kind: 'report', result: goalText('Original report collected', '已收取原报告'),
        ...(participantIdentity(collector) ?? { actor: collector.id }), reference: operationId,
        original: { kind: 'coordination', key: `collection:${attempt.operationId}` } })
    }
    const fact = live.get(attempt.operationId), observation = fact?.observation, from = fact?.stateSince, execution = fact?.execution
    if (!attempt.report && attempt.linkedAt !== undefined && from !== undefined && from >= attempt.linkedAt && fact?.binding === 'confirmed' &&
      fact.phase === 'executing' && observation?.semantic === 'active' && !observation.stale && observation.observedAt > from &&
      execution && !('target' in execution) && execution.hostId === workerHost &&
      execution.runId === attempt.workerRunId && execution.agentSessionId === attempt.workerAgentSessionId) {
      const request = timelineExcerpt(attempt.requestText ?? '') || timelineExcerpt(attempt.text) || (nodeId ? timelineExcerpt(row.title) : '')
      row.active = { from, to: observation.observedAt, request }
    }
    rows.set(timelineRowKey(row), row)
  }
  for (const review of demand.plan?.reviews ?? []) {
    const row = rows.get(`delegation:${review.delegationOperationId}`)
    const author = participantIdentity(review.reviewer) ?? { actor: [review.reviewer.id, review.reviewer.hostId].filter(Boolean).join(' · ') }
    if (row?.target?.nodeId === review.nodeId) row.events.push({ id: `review:${review.operationId}`, at: review.reviewedAt,
      kind: review.verdict === 'pass' ? 'pass' : 'changes',
      label: review.verdict === 'pass' ? goalText('Review passed', '审核通过') : goalText('Changes requested', '已要求修改'),
      compact: review.verdict === 'pass' ? goalText('Passed', '通过') : goalText('Changes', '待修改'), result: review.check.result || (review.verdict === 'pass' ? goalText('Passed', '通过') : goalText('Changes requested', '已要求修改')),
      ...author, reference: review.operationId,
      note: review.note, reviewOperationId: review.operationId })
  }
  const goalEvents = goalParticipationEvents(demand)
  const approvals = new Map<string, ApprovalObservation[]>()
  for (const approval of demand.approvalObservations ?? []) {
    const { goalId, dispatchOperationId } = approval.attribution
    if (goalId !== demand.id) continue
    const group = approvals.get(dispatchOperationId) ?? []
    group.push(approval)
    approvals.set(dispatchOperationId, group)
  }
  for (const revision of demand.plan?.history ?? []) {
    const author = participantIdentity(revision.author)
    if (!author) continue
    const key = `plan:${revision.operationId}`, change = revision.change
    const event: TimelineEvent = { id: key, at: revision.revisedAt, result: goalText(`Plan revision ${revision.revision} saved`, `已保存第 ${revision.revision} 版计划`),
      ...goalPlanRevisionPresentation(revision), ...author, reference: revision.operationId, original: { kind: 'coordination', key } }
    const title = change && nodes.get(change.nodeId)
    if (!change || !title) {
      goalEvents.push(event)
      continue
    }
    const id = `node:${change.nodeId}`
    const row = rows.get(id) ?? { id, title, ticket: true as const, target: { nodeId: change.nodeId }, events: [] }
    row.events.push(event)
    rows.set(id, row)
  }
  for (const [nodeId, title] of nodes) {
    const id = `node:${nodeId}`
    if (!counts.has(nodeId) && !rows.has(id)) rows.set(id, { id, title, target: { nodeId }, events: [] })
  }
  for (const start of demand.dispatches ?? []) {
    if (start.execution !== 'finite') continue
    const rejected = start.stage === 'rejected'
    const at = start.stage === 'requested' ? start.request.requestedAt : rejected ? start.requestedAt : start.request?.requestedAt ?? start.preparedAt
    const author = participantIdentity(start.request?.requestedBy)
    const events: TimelineEvent[] = [{ id: 'request', at, label: rejected ? goalText('Request refused', '请求已被拒绝') : author ? goalText('Task requested', '已请求执行任务') : goalText('Request saved', '请求已保存'),
      kind: rejected ? 'changes' : 'receipt',
      result: rejected ? goalText('Original request rejected', '原请求已被拒绝') : goalText('Original request retained', '已保留原请求'), ...author, reference: start.operationId }]
    const receipt = start.receipt
    if (receipt) events.push({ id: 'receipt', at: receipt.kind === 'core-input' ? receipt.observedAt : receipt.createdAt,
      label: goalText('Original input recorded', '已记录原输入'), result: receipt.kind === 'core-input'
        ? receipt.outcome === 'terminal-confirmed' ? goalText('Terminal input confirmed', '已确认终端输入') : goalText('Input admitted', '已接收输入') : goalText('Core prompt saved', 'Core 已保存输入'),
      reference: receipt.kind === 'core-input' ? receipt.inputKey.submissionId : receipt.itemId })
    if (receipt?.kind === 'core-input') for (const approval of approvals.get(start.operationId) ?? []) {
      const { attribution } = approval, key = attribution.inputKey
      if (key.agentSessionId !== receipt.inputKey.agentSessionId || key.expectedRun.runId !== receipt.inputKey.expectedRun.runId ||
          key.submissionId !== receipt.inputKey.submissionId || key.attemptId !== undefined) continue
      events.push({ id: `approval:${approval.operationId}`, at: attribution.at, label: goalText('Linked permission response', '已关联权限答复'),
        result: approvalDecision[approval.decision], ...participantIdentity(attribution.actor),
        note: goalText('Explicitly linked to this Start. Provider causality is unknown.', '已明确关联本次任务。尚不确定服务商的操作是否由该任务触发。'), reference: approval.operationId, approval })
    }
    rows.set(`start:${start.operationId}`, { id: `start:${start.operationId}`, title: goalText('One-time task', '一次性任务'),
      original: { kind: 'start', operationId: start.operationId }, events })
  }
  const order = new Map([...nodes.keys()].map((id, index) => [id, index]))
  const sorted = [...rows.values()].sort((a, b) =>
    (order.get(a.target?.nodeId ?? '') ?? order.size) - (order.get(b.target?.nodeId ?? '') ?? order.size) ||
    (a.target?.attemptId ? 1 : 0) - (b.target?.attemptId ? 1 : 0))
  return goalEvents.length ? [{ id: 'goal-participation', title: goalText('Goal participation', '目标参与记录'), events: goalEvents }, ...sorted] : sorted
}

function timelineRoleLabel(role: TimelineAssignee['role']) {
  return role === 'Target' ? goalText('Target', '接收人') : role === 'Assigned' ? goalText('Assigned', '已指派')
    : role === 'Claimed' ? goalText('Claimed', '已认领') : undefined
}

function TimelineAssigneeName({ assignee, namedOnly }: { assignee: TimelineAssignee; namedOnly?: boolean }) {
  const { agentSessionId, hostId, role } = assignee
  const name = useGoalAgentName(agentSessionId, hostId)
  // Use only the leading display clause in the roster. The host-qualified
  // identity and the complete display name remain available on the same row.
  const label = name?.split(' · ', 1)[0] || name || agentSessionId
  if (namedOnly && label === agentSessionId) return null
  const roleLabel = timelineRoleLabel(role)
  const identity = [roleLabel, name, agentSessionId, hostId].filter(Boolean).join(' · ')
  return <span className="goal-execution-time__assignee" title={identity}>
    {roleLabel && roleLabel + ' '}{label}
  </span>
}

function shortPlanState(item: GoalPlanNodeView, full: string) {
  if (item.wholeGoal) return full
  if (item.state === 'waiting') return goalText('Waiting', '等待中')
  if (item.state === 'ready') return goalText('Ready', '可执行')
  if (item.state === 'changes') return goalText('Needs changes', '待修改')
  if (item.state === 'unknown') {
    if (item.unknown.length > 1) return goalText(`${item.unknown.length} unknowns`, `${item.unknown.length} 项未确认`)
    if (item.unknown[0] === 'completion-proof') return goalText('Proof unavailable', '无法读取凭证')
    if (item.unknown[0] === 'dispatch-link') return goalText('Unconfirmed', '未确认')
    if (item.unknown[0] === 'predecessors') return goalText('Evidence changed', '证据已变更')
  }
  return full
}

function MessageRoute({ event }: { event: TimelineEvent }) {
  const route = event.route
  if (!route) return null
  return <span className="goal-time-route">
    <bdi>{route.from}</bdi><FocusRelationKey kind="communication" /><span className="goals-visually-hidden">{goalText(' to ', ' 至 ')}</span><bdi>{route.to}</bdi>
  </span>
}

type Milestone = { side: 'left' | 'right'; width: number; text: string; latest: boolean }

// Mounted only in an open tooltip or film popup. Never scan grounding checks
// or resolve additional Agent names while rendering the tracks.
function TimelineEventReading({ row, event }: { row: Row; event: TimelineEvent }) {
  const { report, approval, at } = event
  const note = event.note || event.request
  const checks = report?.checks
  const counts = { met: 0, gap: 0, unknown: 0 }
  if (checks) for (const check of checks) counts[check.outcome]++
  return <span className="goal-time-reading" data-kind={event.kind ?? 'receipt'}>
    <span className="goal-time-reading__meta">
      <span className="goal-time-reading__kind">{event.label}</span>
      <time dateTime={new Date(at).toISOString()}>{eventTime.format(at)}</time>
    </span>
    {note && <bdi className="goal-time-reading__note" dir="auto">{timelineExcerpt(note)}</bdi>}
    <span className="goal-time-reading__byline">
      {event.actor && (event.participant ? <Participant size={13} aria-hidden="true" /> : <Agent size={13} aria-hidden="true" />)}
      {report && <TimelineAssigneeName assignee={report.author} namedOnly />}
      {event.route ? <MessageRoute event={event} /> : <bdi>{event.actor || goalText('Unknown author', '发起人未知')}</bdi>}
      {row.number && <span>{goalText('Attempt', '尝试')} {row.number}</span>}
    </span>
    <span className="goal-time-reading__facts">
      <span dir="auto">{timelineExcerpt(event.result)}</span>
      {checks?.length ? <span>{counts.met}/{checks.length} {goalText('reported met', '项报告达标')}
        {counts.gap > 0 && ` · ${counts.gap} ${goalText(counts.gap === 1 ? 'gap' : 'gaps', '项有差距')}`}
        {counts.unknown > 0 && ` · ${counts.unknown} ${goalText('unknown', '项未确认')}`}</span> : null}
      {approval && <span>{approvalDelivery[approval.delivery]}</span>}
    </span>
  </span>
}

function TimelineEventButton({ row, event, open, detailsId, style, caption, besideGroup, onOpen }: {
  caption?: Milestone | undefined; besideGroup?: boolean
  row: Row; event: TimelineEvent; open: boolean; detailsId: string; style?: CSSProperties | undefined; onOpen: (trigger: HTMLButtonElement) => void
}) {
  const recap = style && event.kind === 'report' && event.note ? timelineExcerpt(event.note) : undefined
  const frames = caption && event.frames?.length ? event.frames : undefined
  const description = [recap, ...(frames ? [goalText('Report images', '报告图片'), ...frames.map(frame => frame.label)] : []),
    event.route && `${event.route.from} ${goalText('to', '至')} ${event.route.to}`].filter(Boolean).join(' · ')
  const routeFits = event.route && caption && caption.width >= (frames ? Math.min(frames.length, 3) * 42 + 92 : 86)
  const detail = useMemo(() => <TimelineEventReading row={row} event={event} />, [row, event])
  const preview = useWorkbenchNameTooltip(row.title, detail, open || !!frames,
    { placement: 'top', pointerPassThrough: true, className: 'goal-execution-time__preview' })
  return <><button type="button" className={style ? 'goal-execution-time__point' : 'goal-execution-time__receipt'}
    {...preview.props} data-timeline-at={event.at} data-goal-time-event={event.label} data-goal-time-event-id={event.id}
    data-goal-time-kind={event.kind ?? 'receipt'} data-beside-group={besideGroup || undefined}
    data-goal-time-participant={event.participant} style={style}
    aria-label={style ? event.label : undefined} aria-description={description || undefined} aria-expanded={open} aria-controls={open ? detailsId : undefined}
    onKeyDown={e => { if (e.key === 'Escape' && wasWindowOverlayDismissed(e.nativeEvent)) e.stopPropagation() }}
    onClick={e => { preview.cancelHover(); onOpen(e.currentTarget) }}>
    {caption && <span aria-hidden="true" className={`goal-execution-time__milestone${caption.latest ? ' goal-execution-time__tag' : ''}${frames ? ' goal-execution-time__film' : ''}`}
      data-goal-time-side={caption.side} data-goal-time-kind={event.kind ?? 'receipt'}
      style={{ maxWidth: caption.width, '--goal-frame-count': frames?.length } as CSSProperties}
      data-short-film={frames && caption.width < Math.min(frames.length, 3) * 42 + 52 || undefined}>
      {routeFits && <span className="goal-time-transfer" data-direction={event.report ? 'reply' : 'dispatch'}><FocusRelationKey kind="communication" /></span>}
      {recap ? <bdi className="goal-execution-time__recap">{recap}</bdi> : !frames && caption.text}
      {frames && <TimelineFilmStrip frames={frames} popup={!open}
        popupContent={<span className="goal-time-film-reading"><strong>{row.title}</strong>{detail}</span>} />}
    </span>}
    {style ? null : <><span className="goal-execution-time__receipt-copy"><span>{event.label}</span>{event.result && event.result !== event.label ? <small>{event.result}</small> : null}</span><time dateTime={new Date(event.at).toISOString()}>{format.format(event.at)}</time></>}
  </button>{preview.content}</>
}

type EventPoint = { event: TimelineEvent; events: TimelineEvent[]; position: number }

/** One disclosure per collision, in chronological order. The report beside the
 * count remains a direct shortcut even when it shares a timestamp with a receipt. */
function TimelineEventGroup({ row, point, onOpen }: { row: Row; point: EventPoint; onOpen: (event: TimelineEvent, trigger: HTMLButtonElement) => void }) {
  const trigger = useRef<HTMLButtonElement>(null)
  const choosing = useRef(false)
  const [open, setOpen] = useState(false)
  const { events, position, event } = point
  const first = events[0]!.at, last = events.at(-1)!.at
  const count = goalText(`${events.length} ${event.kind === 'planned' ? 'planned dates' : 'events'}`, `${events.length} ${event.kind === 'planned' ? '个计划日期' : '个事件'}`)
  const label = `${count} · ${eventTime.format(first)}${last === first ? '' : ' – ' + eventTime.format(last)}`
  return <Menu.Root open={open} onOpenChange={setOpen}>
    <Menu.Trigger ref={trigger} className="goal-execution-time__point goal-execution-time__group" type="button"
      style={{ left: `${position}%` }} aria-label={label} data-timeline-at={event.at}
      data-goal-time-kind={timelineRowOutcome(events)} data-goal-time-group={JSON.stringify(events.map(item => item.id))}>
      <span>{events.length > 99 ? '99+' : events.length}</span>
    </Menu.Trigger>
    {open && trigger.current && <Menu.Portal container={getModalOverlayContainer(trigger.current)}>
      <Menu.Content className="tab-context-menu goal-execution-time__menu" aria-label={label}
        side="top" sideOffset={4} collisionPadding={8} onCloseAutoFocus={e => {
          if (choosing.current) e.preventDefault()
          choosing.current = false
        }}>
        <Menu.Label className="goal-time-menu-heading">
          <strong>{row.title}</strong>
          <span>{row.assignee && <TimelineAssigneeName assignee={row.assignee} />}{row.number && <span>{goalText('Attempt', '尝试')} {row.number}</span>}
            <span>{count}</span></span>
        </Menu.Label>
        {events.map(item => <Menu.Item className="tab-context-menu__item" key={item.id} textValue={item.label}
          data-goal-time-event={item.label} data-goal-time-event-id={item.id} data-kind={item.kind ?? 'receipt'}
          onSelect={() => {
            if (!trigger.current) return
            choosing.current = true
            onOpen(item, trigger.current)
          }}>
          <time dateTime={new Date(item.at).toISOString()} title={eventTime.format(item.at)}>{seconds.format(item.at)}</time>
          <span><strong className="goal-time-reading__kind">{item.label}</strong>
            <small dir="auto">{timelineExcerpt(item.note || item.request || item.result)}</small>
            {item.route ? <MessageRoute event={item} /> : item.actor && <bdi>{item.actor}</bdi>}
          </span>
        </Menu.Item>)}
      </Menu.Content>
    </Menu.Portal>}
  </Menu.Root>
}

function timelineRowOutcome(events: readonly TimelineEvent[]): TimelineEventKind | 'recorded' {
  if (events[0]?.kind === 'planned') return 'planned'
  if (events.some(event => event.kind === 'pass')) return 'pass'
  if (events.some(event => event.kind === 'changes')) return 'changes'
  if (events.some(event => event.kind === 'report')) return 'report'
  if (events.some(event => event.kind === 'confirmation')) return 'confirmation'
  return 'recorded'
}

function formatTimelineSpan(ms: number): string {
  const days = Math.floor(ms / 86_400_000)
  if (days >= 1) {
    const hours = Math.floor((ms % 86_400_000) / 3_600_000)
    return hours ? goalText(`${days}d ${hours}h`, `${days} 天 ${hours} 小时`) : goalText(`${days}d`, `${days} 天`)
  }
  const hours = Math.floor(ms / 3_600_000)
  if (hours >= 1) {
    const minutes = Math.floor((ms % 3_600_000) / 60_000)
    return minutes ? goalText(`${hours}h ${minutes}m`, `${hours} 小时 ${minutes} 分钟`) : goalText(`${hours}h`, `${hours} 小时`)
  }
  return formatDuration(ms)
}

/** Bounds and event order depend on the records, never on zoom or text fit.
 * Preserve receipt order and make a separate plotting order only when needed. */
function timelineTracks(recorded: Row[], wholeGoal: GoalPlanNodeView | undefined, plannedStartAt: DemandRecord['plannedStartAt'], targetAt: DemandRecord['targetAt']) {
  const rows: Row[] = wholeGoal && !recorded.length ? [{ id: `node:${wholeGoal.node.id}`, title: wholeGoal.node.title,
    target: { nodeId: wholeGoal.node.id, wholeGoal: true }, events: [] }] : [...recorded]
  const hasPlanned = plannedStartAt != null || targetAt != null
  if (hasPlanned) {
    const schedule: Row = { id: 'goal-schedule', title: goalText('Goal schedule', '目标日程'), events: [] }
    if (plannedStartAt != null && targetAt != null && plannedStartAt <= targetAt) schedule.planned = { from: plannedStartAt, to: targetAt }
    else {
      if (plannedStartAt != null) schedule.events.push({ id: 'planned-start', kind: 'planned', at: plannedStartAt, label: goalText('Planned start', '计划开始时间'), result: goalText('Saved planned start', '已保存计划开始时间') })
      if (targetAt != null) schedule.events.push({ id: 'planned-finish', kind: 'planned', at: targetAt, label: goalText('Target date', '目标日期'), result: goalText('Saved target date', '已保存目标日期') })
    }
    rows.unshift(schedule)
  }
  const ordered = new Map<Row, TimelineEvent[]>()
  let start = Infinity, end = -Infinity, eventCount = 0, hasParticipant = false
  for (const row of rows) {
    let previous = -Infinity, chronological = true
    for (const event of row.events) {
      if (event.kind !== 'planned') eventCount++
      if (event.at < previous) chronological = false
      previous = event.at
      start = Math.min(start, event.at)
      end = Math.max(end, event.at)
      if (event.participant) hasParticipant = true
    }
    if (!chronological) ordered.set(row, [...row.events].sort((left, right) => left.at - right.at))
    const interval = row.active ?? row.planned
    if (interval) { start = Math.min(start, interval.from); end = Math.max(end, interval.to) }
  }
  const hasTimes = Number.isFinite(start), span = end - start
  const hasObserved = rows.some(row => Boolean(row.active))
  const receiptOnly = Boolean(wholeGoal && !hasPlanned && span === 0 &&
    rows.every(row => row.events.length > 0 && !row.target && !row.active))
  return { rows, ordered, start, end, hasTimes, span, eventCount, hasParticipant, hasObserved, hasPlanned, receiptOnly }
}

/** Merge hit areas, never timestamps. A report owns its actual time coordinate
 * and gets first choice of the free space beside it. No work span is extended. */
function timelinePoints(sorted: readonly TimelineEvent[], offset: (at: number) => number, plotWidth: number) {
  const points: EventPoint[] = []
  const film = sorted.find(event => event.frames?.length)
  const filmX = film && offset(film.at) * plotWidth / 100
  for (const event of sorted) {
    const position = offset(event.at)
    const last = points.at(-1)
    const x = position * plotWidth / 100
    const lastX = last && last.position * plotWidth / 100
    // Where both neighbouring controls would squeeze the film out, combine
    // the nearby receipts on its roomier side with the report control.
    const reserve = filmX !== undefined && lastX !== undefined && (filmX <= plotWidth / 2
      ? x > filmX && x - filmX < 64
      : x <= filmX && filmX - lastX < 64)
    if (last && lastX !== undefined && (x - lastX < 24 || reserve)) {
      last.events.push(event)
      if (event.id === 'report') { last.event = event; last.position = position }
    } else points.push({ event, events: [event], position })
  }
  return points
}

function milestoneCaptions(points: EventPoint[], plotWidth: number, activityStart?: number) {
  const captions = new Map<TimelineEvent, Milestone>()
  const gaps = points.map(({ position }, i) => {
    const prior = points[i - 1]
    return (position - (prior?.position ?? 0)) * plotWidth / 100 - (prior ? 25 : 12)
  })
  gaps.push(((activityStart ?? 100) - (points.at(-1)?.position ?? 0)) * plotWidth / 100 - 12)
  function place(i: number) {
    const { event, events } = points[i]!
    const report = event.id === 'report'
    if (events.length > 1 && !report) return
    const latest = i === points.length - 1
    // A report is output. Prefer its right-hand gap, without moving its
    // timestamp or hiding the image when it falls on the very last tick.
    const left = gaps[i]!, right = gaps[i + 1]!
    const leaveVerdict = report && !latest && left >= 42 && left + 12 >= right
    const preferRight = event.frames?.length ? right >= 38 || right >= left : !leaveVerdict && right >= left
    const side = preferRight ? 'right' : 'left'
    const index = side === 'right' ? i + 1 : i
    const space = Math.floor(gaps[index]!)
    const text = event.compact && (!latest || space < event.label.length * 6 + 10) ? event.compact : event.label
    const width = Math.min(report ? 340 : text.length * 7 + 12 + (event.route ? 34 : 0), space)
    if (width < (report ? 16 : Math.min(text.length * 6 + 6, latest ? 86 : 110))) return
    captions.set(event, { side, width, text, latest })
    gaps[index] = space - width - 3
  }
  const report = points.findIndex(point => point.event.id === 'report')
  const latest = points.length - 1
  if (report >= 0 && points[report]!.event.frames?.length) place(report)
  if (latest >= 0 && latest !== report) place(latest)
  if (report >= 0 && !captions.has(points[report]!.event)) place(report)
  for (let i = latest - 1; i >= 0; i--) if (i !== report) place(i)
  return captions
}

/** Keep source order. Only adjacent older attempts of the very same
 * Ticket can share a disclosure. A live span always has its own row. */
function attemptGroups(rows: Row[], byId: ReadonlyMap<string, GoalPlanNodeView>) {
  const groups: Row[][] = []
  let prior: string | undefined
  for (const row of rows) {
    const target = row.target
    const current = target && byId.get(target.nodeId)?.delegation
    const key = target?.attemptId && current && current.operationId !== target.attemptId && !row.active
      ? target.nodeId : undefined
    if (key && key === prior) groups.at(-1)!.push(row)
    else groups.push([row])
    prior = key
  }
  return groups
}

/** Only observed work makes a continuous stroke. Even a long chain of
 * acknowledgements stays discrete, with review outcomes on their own level. */
const GoalOverview = memo(function GoalOverview({ rows, offset }: { rows: readonly Row[]; offset: (at: number) => number }) {
  const marks = { planned: '', receipt: '', report: '', pass: '', changes: '', confirmation: '', observed: '' }
  for (const row of rows) {
    if (row.active) marks.observed += `M${offset(row.active.from)} 13H${offset(row.active.to)}`
    for (const event of row.events) {
      const kind = event.kind ?? 'receipt'
      marks[kind] += `M${offset(event.at)} ${kind === 'receipt' ? '6v4' : '1v9'}`
    }
  }
  return <TimelineBand>{Object.entries(marks).map(([kind, path]) =>
    path && <path key={kind} data-band={kind} d={path} />)}</TimelineBand>
})

function goalTimelineTicks(window: TimeWindow, zoom: number, plotWidth: number, label: Intl.DateTimeFormat): TimelineTick[] {
  const { start, end } = window, span = end - start
  const intervals = span < 60_000 ? 1 : span < 120_000 ? 1 : span < 180_000 ? 2 : 3
  const labelSpacing = label === format ? 138 : label === seconds ? 96 : 80
  const count = Math.min(intervals * zoom, Math.max(1, Math.floor(plotWidth / labelSpacing)))
  const ticks: TimelineTick[] = [{ instant: start, tier: 'major', edge: 'start' }]
  const endLabel = label.format(end)
  let previousLabel = label.format(start)
  for (let index = 1; index < count; index++) {
    const instant = Math.round(timeAtPosition(100 * index / count, window))
    const text = label.format(instant)
    if (text !== previousLabel && text !== endLabel) {
      ticks.push({ instant, tier: 'major' })
      previousLabel = text
    }
  }
  if (previousLabel !== endLabel) ticks.push({ instant: end, tier: 'major', edge: 'end' })
  return ticks
}

function timeViewportWidth(scroller: HTMLDivElement) {
  const gutter = scroller.querySelector<HTMLElement>('.goal-execution-time__axis-label')
  return Math.max(1, scroller.clientWidth - (gutter?.offsetWidth ?? 0))
}

function keepTimelinePointVisible(viewport: HTMLDivElement, point: HTMLElement) {
  const ruler = viewport.querySelector('.goal-execution-time__axis')?.getBoundingClientRect()
  const bounds = viewport.getBoundingClientRect()
  const visibleTop = ruler?.bottom ?? bounds.top
  const visibleBottom = bounds.top + viewport.clientHeight - 4
  const row = point.closest('[data-goal-time-row]')?.getBoundingClientRect()
  const { top, bottom } = row && row.height <= visibleBottom - visibleTop ? row : point.getBoundingClientRect()
  if (bottom > visibleBottom) viewport.scrollTop += bottom - visibleBottom
  else if (top < visibleTop) viewport.scrollTop += top - visibleTop
}

export function GoalExecutionTimeline({ demand, nodes, selected, onSelect, onOpenRecord }: {
  demand: DemandRecord; nodes: readonly GoalPlanNodeView[]; selected: GoalPlanReadingTarget | null
  onSelect: (selection: GoalPlanReveal) => void
  onOpenRecord: (target: GoalTimelineOriginal, restoreFocus: () => void) => boolean
}) {
  const document = useWorkbenchDocument()
  const host = useMemo(() => {
    const element = document.createElement('div')
    element.style.display = 'contents'
    return element
  }, [document])
  const inlineSlot = useRef<HTMLDivElement>(null), fullscreenSlot = useRef<HTMLDivElement>(null)
  const timeline = useRef<HTMLElement>(null), detail = useRef<HTMLHeadingElement>(null)
  const fullscreenButton = useRef<HTMLButtonElement>(null), exitButton = useRef<HTMLButtonElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const scrollReading = useRef<{ center: number; top: number; width: number; viewport: number; inset: number } | null>(null)
  const restoreFullscreenFocus = useRef(true)
  const detailsId = useId()
  const [openEvent, setOpenEvent] = useState<OpenEvent | null>(null)
  const [sourceUnavailable, setSourceUnavailable] = useState(false)
  const keyframes = useKeyframes(goalKeyframeOwner(demand))
  const recorded = useMemo(() => goalExecutionRows(demand, keyframes), [keyframes, demand.id, demand.alignment, demand.plan, demand.delegations, demand.dispatches, demand.patrols, demand.responsibility, demand.approvalObservations])
  const wholeGoal = nodes.find(item => item.wholeGoal)
  const { plannedStartAt, targetAt } = demand
  const { rows, ordered, start, end, hasTimes, span, eventCount, hasParticipant, hasObserved, hasPlanned, receiptOnly } = useMemo(
    () => timelineTracks(recorded, wholeGoal, plannedStartAt, targetAt), [recorded, wholeGoal, plannedStartAt, targetAt])
  const zoomable = hasTimes && span >= 1000
  const [requestedZoom, setZoom] = useState(0)
  const zoom = zoomable ? requestedZoom : 0
  const [compression, setCompression] = useTimelineCompression('goal')
  const [fullscreen, setFullscreen] = useState(false)
  const [inlineHeight, setInlineHeight] = useState(0)
  // CSS scales the whole time column, leaving both ruler margins fixed.
  // Keep its unzoomed width so ticks and hit areas move in the same commit.
  const scale = TIME_ZOOM_LEVELS[zoom]!
  const [plot, setPlot] = useState<{ unit: number; inset: number }>()
  const plotWidth = plot ? plot.unit * scale - 2 * plot.inset : 0
  const measured = useRef({ scale, plotWidth })
  const restoreScroll = useCallback((moved = false) => {
    const element = scroller.current, reading = scrollReading.current
    if (!element || !reading) return
    scrollReading.current = null
    // Only moving between inline and full screen changes the viewport.
    const viewport = moved ? timeViewportWidth(element) : reading.viewport
    const width = moved ? element.scrollWidth - element.clientWidth + viewport : reading.width
    const center = reading.inset + reading.center * (width - 2 * reading.inset)
    element.scrollLeft = Math.max(0, Math.min(width - viewport, center - viewport / 2))
    element.scrollTop = reading.top
  }, [])
  const mountInline = useCallback((slot: HTMLDivElement | null) => {
    inlineSlot.current = slot
    if (slot) slot.append(host)
  }, [host])
  useLayoutEffect(() => () => host.remove(), [host])
  const observePlot = useCallback((element: HTMLDivElement | null) => {
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width
      if (!width || width === measured.current.plotWidth) return
      const inset = parseFloat(getComputedStyle(element).marginInlineStart) || 0
      setPlot({ unit: (width + 2 * inset) / measured.current.scale, inset })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => { measured.current = { scale, plotWidth } }, [scale, plotWidth])
  useLayoutEffect(() => restoreScroll(), [restoreScroll, scale, compression])
  useLayoutEffect(() => {
    const history = scroller.current?.querySelector<HTMLDetailsElement>('.goal-execution-time__history:has([data-selected])')
    if (history) history.open = true
  }, [selected?.nodeId, selected?.attemptId])
  useLayoutEffect(() => {
    if (openEvent) {
      detail.current?.focus()
      if (scroller.current && fullscreenSlot.current?.contains(scroller.current) && openEvent.trigger.isConnected) {
        keepTimelinePointVisible(scroller.current, openEvent.trigger)
      }
    }
  }, [openEvent])

  function rememberScroll() {
    const element = scroller.current
    if (!element) return
    const viewport = timeViewportWidth(element)
    const width = plot ? plot.unit * scale : element.scrollWidth - element.clientWidth + viewport
    // The gutters stay fixed. Normalize only the time-bearing part so even
    // an off-centre time survives zoom, scale changes and moving the plot.
    const inset = plot?.inset ?? 0
    const center = (element.scrollLeft + viewport / 2 - inset) / (width - 2 * inset)
    const reading = { center, top: element.scrollTop, width, viewport, inset }
    scrollReading.current = reading
    return reading
  }
  function changeCompression(next: number) {
    const reading = rememberScroll()
    if (reading) {
      const at = timeAtPosition(reading.center * 100, window)
      reading.center = timePosition(at, { ...window, compression: next }) / 100
    }
    setCompression(next)
  }
  function changeZoom(next: number) {
    const reading = rememberScroll()
    if (reading) {
      reading.width *= TIME_ZOOM_LEVELS[next]! / scale
    }
    setZoom(next)
  }
  function fitTimeline() {
    // The minimum column can scroll even at 1×. Fit always returns to the
    // start, whereas stepping down a level preserves the reading position.
    if (scroller.current) scroller.current.scrollLeft = 0
    scrollReading.current = null
    setZoom(0)
  }
  function changeFullscreen(next: boolean, returnFocus = true) {
    rememberScroll()
    if (next) setInlineHeight(timeline.current?.offsetHeight ?? 0)
    else if (inlineSlot.current && host.parentElement === fullscreenSlot.current) {
      // The original selection still belongs to the mounted modal at this point.
      moveReadingHost(host, inlineSlot.current)
      restoreScroll(true)
    }
    restoreFullscreenFocus.current = returnFocus
    setFullscreen(next)
  }
  function readTarget(selection: GoalPlanReveal) {
    if (fullscreen) changeFullscreen(false, false)
    onSelect(selection)
  }
  function present(body: ReactNode, variant?: 'empty' | 'receipts', emptyRow?: Row) {
    return <ModalRoot open={fullscreen} onOpenChange={changeFullscreen}>
      <div className="goal-execution-time__dock" data-fullscreen={fullscreen || undefined} ref={mountInline}
        style={fullscreen ? { height: inlineHeight } : undefined} />
      {fullscreen ?
        <ModalPortal>
          <ModalContent ref={fullscreenSlot} className="goal-timeline-fullscreen" aria-describedby={undefined}
            onOpenAutoFocus={event => {
              event.preventDefault()
              if (fullscreenSlot.current) moveReadingHost(host, fullscreenSlot.current)
              restoreScroll(true)
              const focus = openEvent ? detail.current : exitButton.current
              focus?.focus({ preventScroll: true })
            }}
            onCloseAutoFocus={event => {
              event.preventDefault()
              if (restoreFullscreenFocus.current) {
                const focus = fullscreenButton.current ?? timeline.current?.querySelector<HTMLElement>('[data-goal-time-open]') ?? timeline.current
                focus?.focus({ preventScroll: true })
              }
            }}
            onEscapeKeyDown={event => {
              if (openEvent) { event.preventDefault(); closeEvent() }
            }}>
            <ModalTitle className="goals-visually-hidden">{goalText('Execution timeline for', '执行时间线 ·')} {demand.title}</ModalTitle>
          </ModalContent>
        </ModalPortal>
        : null}
      {createPortal(<section ref={timeline} tabIndex={-1}
        className={variant ? `goal-execution-time goal-execution-time--${variant}` : 'goal-execution-time'}
        aria-label={goalText('Execution timeline', '执行时间线')} data-goal-execution-time data-goal-time-row={emptyRow?.id}
        data-goal-time-row-key={emptyRow ? timelineRowKey(emptyRow) : undefined}>
        {body}
        {eventDetail}
      </section>, host)}
    </ModalRoot>
  }

  function toolbar(zoomable: boolean) {
    return <div key="tools" className="goal-execution-time__tools" role="group" aria-label={goalText('Timeline view', '时间线视图')}>
      {zoomable ? <>
        <TimelineScaleControl value={compression} onChange={changeCompression} language={goalLanguage()} />
        <TimelineKeyframeSettings language={goalLanguage()} />
        <IconButton type="button" aria-label={goalText('Zoom out timeline', '缩小时间线')} title={goalText('Zoom out', '缩小')} disabled={zoom === 0} onClick={() => changeZoom(zoom - 1)}><ZoomOut size={14} /></IconButton>
        <Button type="button" aria-label={goalText('Fit timeline to window', '让时间线适应窗口')} title={goalText('Fit timeline to window', '让时间线适应窗口')} onClick={fitTimeline}>{goalText('Fit', '适应窗口')}</Button>
        <IconButton type="button" aria-label={goalText('Zoom in timeline', '放大时间线')} title={goalText('Zoom in', '放大')} disabled={zoom === TIME_ZOOM_LEVELS.length - 1} onClick={() => changeZoom(zoom + 1)}><ZoomIn size={14} /></IconButton>
      </> : null}
      {fullscreen
        ? <IconButton ref={exitButton} type="button" aria-label={goalText('Exit full screen', '退出全屏')} title={goalText('Exit full screen (Esc)', '退出全屏（Esc）')} onClick={() => changeFullscreen(false)}><Collapse size={14} /></IconButton>
        : <IconButton ref={fullscreenButton} type="button" aria-label={goalText('Open timeline full screen', '全屏查看时间线')} title={goalText('Full screen', '全屏')} onClick={() => changeFullscreen(true)}><Expand size={14} /></IconButton>}
    </div>
  }

  function timelineHeading(span = 0) {
    return <div className="goal-execution-time__title">
      <h3>{goalText('Execution timeline', '执行时间线')}</h3>
      {fullscreen ? <span className="goal-execution-time__goal" title={demand.title}>{demand.title}</span> : null}
      {span > 0 ? <span className="goal-execution-time__window" data-goal-time-span>{formatTimelineSpan(span)} {goalText('span', '时间跨度')}</span> : null}
    </div>
  }

  function showEvent(row: Row, event: TimelineEvent, trigger: HTMLButtonElement) {
    setSourceUnavailable(false)
    setOpenEvent({ row, event, trigger })
  }
  function eventButton(row: Row, event: TimelineEvent, style?: CSSProperties, caption?: Milestone, besideGroup = false) {
    return <TimelineEventButton key={event.id} row={row} event={event} style={style} caption={caption} detailsId={detailsId} besideGroup={besideGroup}
      open={openEvent !== null && timelineRowKey(openEvent.row) === timelineRowKey(row) && openEvent.event.id === event.id}
      onOpen={trigger => showEvent(row, event, trigger)} />
  }
  function restoreEvent({ row, event, trigger }: OpenEvent) {
    const key = timelineRowKey(row)
    const originalRow = timeline.current?.dataset.goalTimeRowKey === key ? timeline.current
      : timeline.current?.querySelector<HTMLElement>(`[data-goal-time-row-key="${CSS.escape(key)}"]`)
    function offersEvent(button: HTMLButtonElement) {
      const members = button.dataset.goalTimeGroup
      return members ? (JSON.parse(members) as string[]).includes(event.id) : button.dataset.goalTimeEventId === event.id
    }
    // A report menu can keep its button while zoom moves a receipt out of it.
    // Prefer the actual opener when the menu and report shortcut both apply.
    const point = originalRow?.contains(trigger) && offersEvent(trigger) ? trigger
      : originalRow?.querySelector<HTMLButtonElement>(`[data-goal-time-event-id="${CSS.escape(event.id)}"]`)
    const group = !point && originalRow ? [...originalRow.querySelectorAll<HTMLButtonElement>('[data-goal-time-group]')].find(offersEvent) : undefined
    const focus = point ?? group ?? originalRow?.querySelector<HTMLElement>('[data-goal-time-open]') ?? originalRow ?? timeline.current
    const history = focus?.closest<HTMLDetailsElement>('.goal-execution-time__history')
    if (history) history.open = true
    focus?.focus()
  }
  function closeEvent() {
    if (openEvent) restoreEvent(openEvent)
    setOpenEvent(null)
  }
  const byId = useMemo(() => new Map(nodes.map(item => [item.node.id, item])), [nodes])
  const groups = useMemo(() => attemptGroups(rows, byId), [rows, byId])
  const window = useMemo(() => ({ start, end, compression: zoomable ? compression : 1 }), [start, end, zoomable, compression])
  const offset = useCallback((at: number) => timePosition(at, window), [window])
  const currentRow = openEvent ? rows.find(row => timelineRowKey(row) === timelineRowKey(openEvent.row)) : undefined
  const currentEvent = currentRow?.events.find(event => event.id === openEvent?.event.id)
  const eventDetail = openEvent && (() => {
    const { row, event, trigger } = openEvent
    const reading = currentEvent ?? event
    const target = currentRow?.target
    const original = reading.original ?? currentRow?.original
    const restoreFocus = () => restoreEvent(openEvent)
    function openOriginal() {
      if (target && !reading.original) {
        readTarget({ target: { ...target, ...(event.reviewOperationId ? { reviewOperationId: event.reviewOperationId } : {}) }, trigger, restoreFocus })
      } else if (!original || !onOpenRecord(original, restoreFocus)) {
        setSourceUnavailable(true)
        return
      } else if (fullscreen) changeFullscreen(false, false)
      setOpenEvent(null)
    }
    return <section className="goal-execution-time__detail" id={detailsId} aria-labelledby={detailsId + '-title'} onKeyDown={e => {
      if (e.key === 'Escape' && !e.nativeEvent.isComposing && !e.defaultPrevented && !wasWindowOverlayDismissed(e.nativeEvent)) {
        markWindowOverlayDismissal(e.nativeEvent)
        e.stopPropagation()
        closeEvent()
      }
    }}>
      <div className="goal-execution-time__detail-heading"><div><h4 ref={detail} id={detailsId + '-title'} tabIndex={-1}>{reading.label}</h4>
          <span>{row.title}</span></div>
        <Button type="button" onClick={closeEvent}>{goalText('Close', '关闭')}</Button></div>
      <dl><div><dt>{goalText('Time', '时间')}</dt><dd><time dateTime={new Date(reading.at).toISOString()}>{eventTime.format(reading.at)}</time></dd></div>
        <div><dt>{goalText('Author', '发起人')}</dt><dd>{reading.actor || goalText('Unknown author', '发起人未知')}</dd></div>
        {reading.route && <div><dt>{goalText('Route', '传递路径')}</dt><dd><MessageRoute event={reading} /></dd></div>}
        <div><dt>{goalText('Result', '结果')}</dt><dd>{reading.result}</dd></div>
        {reading.reference ? <div><dt>{goalText('Reference', '引用')}</dt><dd><code>{reading.reference}</code></dd></div> : null}</dl>
      {reading.note ? <p>{reading.note}</p> : null}
      {!currentEvent || sourceUnavailable ? <p className="goals-service" role="status">{goalText('The original event source is unavailable.', '暂时无法读取原事件来源。')}</p> : null}
      {currentEvent?.approval ? <OriginalApproval key={currentEvent.approval.operationId} approval={currentEvent.approval} />
        : currentEvent && (target || original) ? <Button type="button" onClick={openOriginal}>
        {reading.original?.kind === 'confirmation' ? goalText('Open original proposal', '打开原提案') : reading.original ? goalText('Open original record', '打开原记录')
          : event.reviewOperationId ? goalText('Open original review', '打开原审核') : target?.attemptId ? goalText('Open original attempt', '打开原尝试记录') : target ? goalText('Open Ticket', '打开工单') : goalText('Open original record', '打开原记录')}
      </Button> : null}
    </section>
  })()
  const onlyRow = rows.length === 1 ? rows[0] : undefined
  if (onlyRow?.target && !onlyRow.events.length && !onlyRow.active && !onlyRow.planned) {
    const { target } = onlyRow
    const active = selected?.nodeId === target.nodeId && selected.attemptId === target.attemptId && selected.wholeGoal === target.wholeGoal
    return present(<>
      {fullscreen ? <header className="goal-execution-time__header">
        {timelineHeading()}
        {toolbar(false)}
      </header> : <h3>{goalText('Execution timeline', '执行时间线')}</h3>}
      <div className="goal-execution-time__empty-summary">
        <span>{goalText('No times recorded', '暂无时间记录')}</span>
        <button type="button" data-goal-time-open aria-label={goalText(`Read ${onlyRow.title}`, `查看${onlyRow.title}`)} aria-pressed={active} onClick={event => readTarget({ target, trigger: event.currentTarget })}>{goalText('View task', '查看任务')}</button>
      </div>
    </>, 'empty', onlyRow)
  }
  if (receiptOnly) {
    return present(<>
      <header className="goal-execution-time__header">
        {timelineHeading()}
        {hasParticipant ? <span className="goal-execution-time__participation-key">{goalText('User or device', '用户或设备')}</span> : null}
        {toolbar(false)}
      </header>
      {demand.approvalObservationIssue ? <p className="goals-service" role="status">{demand.approvalObservationIssue}</p> : null}
      <div className="goal-execution-time__receipt-groups">
        {rows.map(row => <div className="goal-execution-time__receipt-group" key={timelineRowKey(row)} data-goal-time-row={row.id} data-goal-time-row-key={timelineRowKey(row)} tabIndex={-1}>
          <strong>{row.title}</strong>
          <ul className="goal-execution-time__receipts">{row.events.map(event => <li key={event.id} data-goal-time-kind={event.kind ?? 'receipt'} data-goal-time-participant={event.participant}>{eventButton(row, event)}</li>)}</ul>
        </div>)}
      </div>
    </>, 'receipts')
  }
  const progress = demand.planState
  const clockDetail = span / scale / window.compression < (plotWidth >= 400 ? 300_000 : 60_000) ? seconds : clock
  const tickFormat = hasTimes && new Date(start).toDateString() === new Date(end).toDateString() ? clockDetail : format
  const measuredWidth = plotWidth || 260 * scale
  const ticks = hasTimes ? goalTimelineTicks(window, scale, measuredWidth, tickFormat) : []
  return present(<>
    <header className="goal-execution-time__header">
      {timelineHeading(hasTimes ? span : 0)}
      {hasObserved || hasPlanned || hasParticipant ? <div className="goal-execution-time__legend">
        {hasObserved ? <span className="goal-execution-time__key goal-execution-time__key--live">{goalText('Observed', '实际')}</span> : null}
        {hasPlanned ? <span className="goal-execution-time__key goal-execution-time__key--planned">{goalText('Planned', '计划')}</span> : null}
        {hasParticipant ? <span className="goal-execution-time__participation-key">{goalText('User or device', '用户或设备')}</span> : null}
      </div> : null}
      {fullscreen || hasTimes ? toolbar(zoomable) : null}
    </header>
    {demand.approvalObservationIssue ? <p className="goals-service" role="status">{demand.approvalObservationIssue}</p> : null}
    <div ref={scroller} className="goal-execution-time__scroll" tabIndex={0} role="region" aria-label={goalText('Timeline tracks', '时间线轨道')}>
      <div className="goal-execution-time__rows" data-timed={hasTimes || undefined} style={{ '--goal-time-zoom': scale } as CSSProperties}>
      {hasTimes ? <TimelineGrid window={window} ticks={ticks} className="goal-execution-time__grid" /> : null}
      <div className="goal-execution-time__row goal-execution-time__axis">
        <span className="goal-execution-time__axis-label">{goalText('Task & executor', '任务与执行人')}
          <small>{progress && <span data-goal-time-progress>{goalText(`${progress.done}/${progress.total} done`, `已完成 ${progress.done}/${progress.total}`)}</span>}
            {eventCount > 0 && <span>{eventCount} {goalText(eventCount === 1 ? 'event' : 'events', '个事件')}</span>}</small>
        </span>
        {hasTimes ? <TimelineRuler window={window} ticks={ticks} className="goal-execution-time__ticks" tickClassName="goal-execution-time__tick"
          title={zoom ? goalText('Scroll horizontally or use Shift+scroll to browse time', '横向滚动或按住 Shift 滚动以浏览时间线') : undefined}
          viewport={scroller} readTime={seconds.format} scaleRef={observePlot}
          describe={tick => eventTime.format(tick.instant)} label={tick => tickFormat.format(tick.instant)}>
          <GoalOverview rows={rows} offset={offset} />
        </TimelineRuler>
          : <span className="goal-execution-time__unrecorded">{goalText('No schedule or execution times', '暂无日程或执行时间')}</span>}
      </div>
      {groups.map(group => {
        const first = group[0]!
        if (group.length === 1) return renderTrack(first)
        const label = goalText(`${group.length} earlier attempts`, `之前的 ${group.length} 次尝试`)
        return <details className="goal-execution-time__history" key={`history:${timelineRowKey(first)}`}>
          <summary className="goal-execution-time__row" aria-label={`${first.title} · ${label}`} title={first.title}>
            <span className="goal-execution-time__task"><Disclosure size={12} aria-hidden="true" />{label}</span>
            <span className="goal-execution-time__ticks"><GoalOverview rows={group} offset={offset} /></span>
          </summary>
          {group.map(renderTrack)}
        </details>
      })}
    </div></div>
  </>)

  function renderTrack(row: Row) {
    const { target, active: activity } = row
    const active = target && selected?.nodeId === target.nodeId && selected.attemptId === target.attemptId && selected.wholeGoal === target.wholeGoal
    const item = target && byId.get(target.nodeId)
    const previous = Boolean(target?.attemptId && item?.delegation && item.delegation.operationId !== target.attemptId)
    const state = row.ticket ? goalText('Ticket', '工单') : previous ? goalText('Previous attempt', '之前的尝试') : item ? goalPlanStateLabel(item) : undefined
    const compactState = previous ? goalText('Earlier', '之前') : item && state && !row.ticket ? shortPlanState(item, state) : state
    const attempt = row.number && (previous || row.number > 1) ? goalText(`Attempt ${row.number}`, `第 ${row.number} 次尝试`) : undefined
    const duration = activity && formatDuration(activity.to - activity.from)
    const interval = activity ?? row.planned
    const clipText = interval && (activity?.request || timelineExcerpt(demand.title))
    const activityDetails = activity && `${goalText('Observed activity', '实际活动')} · ${duration} · ${eventTime.format(activity.from)} – ${eventTime.format(activity.to)} · ${clipText}`
    const points = timelinePoints(ordered.get(row) ?? row.events, offset, measuredWidth)
    const last = points.at(-1)?.events.at(-1)
    const clipStart = interval ? offset(interval.from) : 0
    const clipWidth = interval ? offset(interval.to) - clipStart : 0
    const captions = milestoneCaptions(points, measuredWidth, activity && clipStart)
    const inset = activity && last ? Math.max(0, 13 - (clipStart - offset(last.at)) * measuredWidth / 100) : 0
    const clipTitle = activityDetails ?? (row.planned && `${goalText('Planned', '计划')} · ${formatTimelineSpan(row.planned.to - row.planned.from)} · ${eventTime.format(row.planned.from)} – ${eventTime.format(row.planned.to)} · ${demand.title}`)
    // Short spans can borrow blank space without extending their true end.
    // Only a schedule has no preceding receipts to obscure on the left.
    const short = clipText && clipWidth * measuredWidth / 100 < 86
    const after = short && (100 - clipStart - clipWidth) * measuredWidth / 100 >= 64
    const before = short && !after && row.planned && clipStart * measuredWidth / 100 >= 64
    const outside = before || after
    const clip = interval && <span className={`goal-execution-time__clip goal-execution-time__${activity ? 'live' : 'planned'}`}
      data-goal-observed-activity={activity ? true : undefined} data-goal-planned-period={row.planned ? true : undefined}
      data-timeline-clip={clipText ? 'text' : 'empty'} data-outside={outside || undefined} tabIndex={row.planned ? 0 : undefined}
      style={{ left: `${clipStart}%`, width: `${clipWidth}%`, '--clip-inset': `${inset}px` } as CSSProperties} role="img" aria-label={clipTitle} title={clipTitle}>
      <span className="goal-execution-time__clip-copy" dir="auto">{clipText}</span>
    </span>
    const caption = outside && <span className="goal-execution-time__short-request" aria-hidden="true" data-before={before || undefined}
      style={before ? { right: `${100 - clipStart}%` } : { left: `${clipStart + clipWidth}%` }} dir="auto" title={clipTitle}>{clipText}</span>
    // Historical attempts have their own worker. Never relabel one with the
    // current Ticket's executor, even when its original Session is gone.
    const assignee: TimelineAssignee | undefined = row.assignee ?? (item?.node.executor && !row.ticket
      ? { ...item.node.executor, role: item.claimed ? 'Claimed' : 'Assigned' } : undefined)
    const secondary = row.ticket || !target ? last?.actor : item?.claimable ? goalText('Open to claim', '可认领') : undefined
    const marker = <>
      {item && !previous ? <GoalPlanMark item={item} />
        : <span className="goal-execution-time__symbol" aria-hidden="true">{previous || row.planned || row.id === 'goal-schedule' ? <History size={14} />
          : last?.participant ? <Participant size={14} /> : <Agent size={14} />}</span>}
      <span className="goal-execution-time__task-copy">
        <span className="goal-execution-time__task-name"><strong>{row.title}</strong>
          {target ? <Disclosure className="goal-execution-time__open" size={11} aria-hidden="true" /> : null}
        </span>
        <small className="goal-execution-time__metadata">
          {assignee ? <TimelineAssigneeName assignee={assignee} /> : secondary ? <span title={secondary}>{secondary}</span> : null}
          {state ? <span className="goal-execution-time__state" title={state}>{compactState}</span> : null}
          {attempt && <span className="goal-execution-time__attempt" title={attempt}>#{row.number}</span>}
        </small>
        {duration ? <small className="goal-execution-time__activity-focus" aria-hidden="true">{goalText(`${duration} observed`, `实际 ${duration}`)}</small> : null}
      </span>
    </>
    const ticks = points.flatMap(point => point.events.length > 1 ? point.events.filter(event => event.at !== point.event.at) : [])
    const first = points[0]?.events[0]
    const spanWidth = first && first.kind !== 'planned' && last ? offset(last.at) - offset(first.at) : 0
    const title = [goalText(`Read ${row.title}`, `查看${row.title}`), state, attempt, assignee && [timelineRoleLabel(assignee.role), assignee.agentSessionId, assignee.hostId].filter(Boolean).join(' · '), activityDetails].filter(Boolean).join(' · ')
    function selectRow(trigger: HTMLButtonElement) {
      if (target) readTarget({ target, trigger })
    }
    return <div className={`goal-execution-time__row${target ? ' goal-execution-time__row--action' : ''}`} key={timelineRowKey(row)}
      data-plan-state={previous || row.ticket ? undefined : item?.state ?? undefined} data-goal-time-row={row.id} data-goal-time-row-key={timelineRowKey(row)} data-selected={active || undefined} data-previous={previous || undefined} tabIndex={-1}>
      {target ? <button className="goal-execution-time__task" type="button" data-goal-time-open aria-pressed={Boolean(active)}
        aria-label={title} title={title} onClick={e => selectRow(e.currentTarget)}>{marker}</button>
        : <div className="goal-execution-time__task">{marker}</div>}
      {row.events.length || interval ? <div className="goal-execution-time__track" data-clip={interval && 'inline'}>
        {spanWidth > 0.5 ? <span className="goal-execution-time__span" data-goal-time-outcome={timelineRowOutcome(row.events)}
          style={{ left: `${offset(first!.at)}%`, width: `${spanWidth}%` }} aria-hidden="true" /> : null}
        {ticks.length > 0 && <svg className="goal-execution-time__group-ticks" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true">
          <path vectorEffect="non-scaling-stroke" d={ticks.map(event => `M${offset(event.at)} 0V10`).join('')} />
        </svg>}
        {target ? <button className="goal-execution-time__track-open" type="button" tabIndex={-1} aria-label={title}
          onClick={e => {
            const rowButton = e.currentTarget.parentElement?.parentElement?.querySelector<HTMLButtonElement>('[data-goal-time-open]')
            if (rowButton) selectRow(rowButton)
          }}>
          {clip}{caption}
        </button> : <>{clip}{caption}</>}
        {points.map(point => {
          const { event, events, position } = point
          const caption = captions.get(event)
          const style = { left: `${position}%` }
          if (events.length === 1) return eventButton(row, event, style, caption)
          return <span key={`group:${event.id}`}>
            <TimelineEventGroup row={row} point={point} onOpen={(selected, trigger) => showEvent(row, selected, trigger)} />
            {caption && eventButton(row, event, style, caption, true)}
          </span>
        })}
      </div> : <span className="goal-execution-time__track goal-execution-time__track--empty">{goalText('No attempt recorded', '暂无尝试记录')}</span>}
    </div>
  }
}
