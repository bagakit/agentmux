import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@agentmux/client-ui/components/Button'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { ModalContent, ModalPortal, ModalRoot, Title as ModalTitle } from '@agentmux/client-ui/components/Modal'
import { formatDuration } from '@agentmux/client-ui/conversation-time'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { delegationWorkerHostId } from '@agentmux/demand/delegations'
import type { GoalPlanReviewer } from '@agentmux/demand/goal-plan'
import type { DemandRecord } from '../lib/global-demand-board'
import { useGoalAgentName } from '../lib/goal-discussion-recipient'
import { goalPatrolRequestLabel } from '../lib/goal-presentation'
import { api } from '../lib/api'
import { goalReportFrames } from '../lib/goal-film-frames'
import type { TimelineFrame } from '../lib/timeline-film'
import { TimelineFilmStrip } from './TimelineFilm'
import { moveReadingHost } from '../lib/move-reading-host'
import { timePosition, type TimeWindow } from '../lib/timeline-scale'
import { useWorkbenchDocument } from '../lib/workbench-document'
import type { GoalPlanNodeView, GoalPlanReadingTarget, GoalPlanReveal } from './GoalPlanGraph'
import { useWorkbenchNameTooltip } from './WorkbenchNameTooltip'
import { markWindowOverlayDismissal, wasWindowOverlayDismissed } from './WindowOverlayHost'
import { GoalPlanMark, goalPlanRevisionPresentation, goalPlanStateLabel } from './GoalPlanState'
import { TimelineBand, TimelineGrid, TimelineRuler, type TimelineTick } from './TimelineRuler'

export type GoalTimelineOriginal = { kind: 'start' | 'delegation'; operationId: string }
  | { kind: 'confirmation'; revision: number; at: number }
  | { kind: 'coordination'; key: string }
type TimelineEventKind = 'pass' | 'changes' | 'report' | 'confirmation' | 'receipt'
type TimelineEvent = {
  id: string; at: number; label: string; compact?: string; result: string; kind?: TimelineEventKind; actor?: string; participant?: 'user' | 'device'
  reference?: string; note?: string; original?: GoalTimelineOriginal; reviewOperationId?: string
  approval?: ApprovalObservation
  frames?: TimelineFrame[]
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
const unknownActor = 'Unknown author'
const format = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const seconds = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' })
const Disclosure = semanticIconComponent('navigation.disclosure')
const History = semanticIconComponent('object.history')
const Participant = semanticIconComponent('object.user')
const Agent = semanticIconComponent('object.agent')
const Activity = semanticIconComponent('object.activity')
const Schedule = semanticIconComponent('object.schedule')
const ZoomIn = semanticIconComponent('action.zoom-in')
const ZoomOut = semanticIconComponent('action.zoom-out')
const Expand = semanticIconComponent('layout.expand')
const Collapse = semanticIconComponent('layout.collapse')
const TIME_ZOOM_LEVELS = [1, 2, 4, 8, 16] as const

function timelineExcerpt(text: string) {
  const line = text.slice(0, 512).replace(/\s+/gu, ' ').trim()
  return text.length > 512 ? line + '…' : line
}

function participantIdentity(author: Pick<GoalPlanReviewer, 'kind' | 'id'> | undefined) {
  if (!author || author.kind === 'agent') return undefined
  return { participant: author.kind, actor: `${author.kind === 'user' ? 'User' : 'Device'} ${author.id}` }
}

const approvalDecision = { approved: 'Approved', denied: 'Denied', cancelled: 'Cancelled', recorded: 'Response recorded' }
const approvalDelivery: Record<ApprovalObservation['delivery'], string> = {
  saved: 'Response saved', unknown: 'Delivery unconfirmed', 'bytes-accepted': 'Input accepted',
  'hook-written': 'Response written to Provider connection', 'acp-acknowledged': 'Provider acknowledged receipt',
  'native-rpc-written': 'Response written to Provider RPC'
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
    <dl ref={originalReading} tabIndex={loaded ? -1 : undefined} aria-label={loaded ? 'Original permission receipt' : undefined}>
      {loaded ? <>
        <div><dt>Permission request</dt><dd><code>{requestId}</code></dd></div>
        <div><dt>Goal Start</dt><dd><code>{attribution.dispatchOperationId}</code></dd></div>
      </> : null}
      <div><dt>Delivery</dt><dd>{approvalDelivery[loaded?.delivery ?? approval.delivery]}</dd></div>
      {(loaded?.nativeCompleted ?? approval.nativeCompleted) ? <div><dt>Provider</dt><dd>Native completion observed</dd></div> : null}
    </dl>
    {reading === 'unavailable' ? <p className="goals-service" role="status">The original permission receipt is unavailable.</p> : null}
    {loaded ? null : <Button type="button" disabled={reading === 'loading'} onClick={() => void read()}>{reading === 'loading' ? 'Reading original response…' : 'Open original response'}</Button>}
  </>
}

/** The current proposal and its retained confirmation notices hold the original confirmation, independent of the requester. */
function goalParticipationEvents(demand: TimelineSource): TimelineEvent[] {
  const confirmations = new Map<number, TimelineEvent>()
  function addConfirmation(alignment: TimelineSource['alignment'], source?: { key: string; operationId: string }) {
    if (!alignment || alignment.confirmedAt === null || alignment.confirmedBy?.kind === 'agent') return
    const { revision, confirmedAt, confirmedBy } = alignment
    const id = `confirmation:${revision}`
    confirmations.set(revision, { id, at: confirmedAt, label: 'Goal confirmed', compact: 'Confirmed', result: `Proposal revision ${revision} confirmed`, kind: 'confirmation',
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
      result: 'Original request recorded', ...author, reference: request.operationId, original })
  }
  addConfirmation(demand.alignment)
  return [...confirmations.values(), ...requests]
}

/** Receipt times are events. Only an exact, confirmed activity observation can supply a live span. */
export function goalExecutionRows(demand: TimelineSource): Row[] {
  const nodes = new Map((demand.plan?.nodes ?? []).map(node => [node.id, node.title]))
  const live = new Map((demand.responsibility?.executions ?? []).filter(row => row.execution.kind === 'delegation').map(row => [row.execution.operationId, row]))
  const counts = new Map<string, number>()
  const rows = new Map<string, Row>()
  for (const attempt of demand.delegations ?? []) {
    const nodeId = attempt.planNodeId && nodes.has(attempt.planNodeId) ? attempt.planNodeId : undefined
    const row: Row = { id: attempt.operationId, title: nodeId ? nodes.get(nodeId)! : 'Delegated work',
      original: { kind: 'delegation', operationId: attempt.operationId },
      assignee: { agentSessionId: attempt.workerAgentSessionId, hostId: delegationWorkerHostId(attempt),
        ...(attempt.linkedAt === undefined ? { role: 'Target' as const } : {}) },
      events: [{ id: 'prepare', at: attempt.preparedAt, label: 'Delegation prepared', compact: 'Prepared', result: 'Preparation recorded',
        actor: attempt.ownerAgentSessionId + ' · ' + attempt.hostId, reference: attempt.operationId }] }
    if (nodeId) {
      row.number = (counts.get(nodeId) ?? 0) + 1
      counts.set(nodeId, row.number)
      row.target = { nodeId, attemptId: attempt.operationId }
    }
    if (attempt.linkedAt !== undefined) row.events.push({ id: 'link', at: attempt.linkedAt, label: 'Original dispatch linked', compact: 'Linked',
      result: 'Original dispatch association verified', reference: attempt.sourceMessageId })
    if (attempt.report) row.events.push({ id: 'report', at: attempt.report.submittedAt, label: 'Report recorded', compact: 'Report', kind: 'report',
      result: 'Worker report saved', actor: attempt.report.authorAgentSessionId + ' · ' + delegationWorkerHostId(attempt),
      reference: attempt.report.replyMessageId, note: attempt.report.grounding.summary, frames: goalReportFrames(demand.id, attempt) })
    if (attempt.collection) {
      const { operationId, collector, collectedAt } = attempt.collection
      row.events.push({ id: 'collection', at: collectedAt, label: 'Report collected', kind: 'report', result: 'Original report collected',
        ...(participantIdentity(collector) ?? { actor: collector.id }), reference: operationId,
        original: { kind: 'coordination', key: `collection:${attempt.operationId}` } })
    }
    const fact = live.get(attempt.operationId), observation = fact?.observation, from = fact?.stateSince, execution = fact?.execution
    if (!attempt.report && attempt.linkedAt !== undefined && from !== undefined && from >= attempt.linkedAt && fact?.binding === 'confirmed' &&
      fact.phase === 'executing' && observation?.semantic === 'active' && !observation.stale && observation.observedAt > from &&
      execution && !('target' in execution) && execution.hostId === delegationWorkerHostId(attempt) &&
      execution.runId === attempt.workerRunId && execution.agentSessionId === attempt.workerAgentSessionId) {
      row.active = { from, to: observation.observedAt, request: timelineExcerpt(attempt.requestText ?? attempt.text) }
    }
    rows.set(timelineRowKey(row), row)
  }
  for (const review of demand.plan?.reviews ?? []) {
    const row = rows.get(`delegation:${review.delegationOperationId}`)
    const author = participantIdentity(review.reviewer) ?? { actor: [review.reviewer.id, review.reviewer.hostId].filter(Boolean).join(' · ') }
    if (row?.target?.nodeId === review.nodeId) row.events.push({ id: `review:${review.operationId}`, at: review.reviewedAt,
      kind: review.verdict === 'pass' ? 'pass' : 'changes',
      label: review.verdict === 'pass' ? 'Review passed' : 'Changes requested',
      compact: review.verdict === 'pass' ? 'Passed' : 'Changes', result: review.check.result || (review.verdict === 'pass' ? 'Passed' : 'Changes requested'),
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
    const event: TimelineEvent = { id: key, at: revision.revisedAt, result: `Plan revision ${revision.revision} saved`,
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
    const events: TimelineEvent[] = [{ id: 'request', at, label: rejected ? 'Request refused' : author ? 'Task requested' : 'Request saved',
      kind: rejected ? 'changes' : 'receipt',
      result: rejected ? 'Original request rejected' : 'Original request retained', ...author, reference: start.operationId }]
    const receipt = start.receipt
    if (receipt) events.push({ id: 'receipt', at: receipt.kind === 'core-input' ? receipt.observedAt : receipt.createdAt,
      label: 'Original input recorded', result: receipt.kind === 'core-input'
        ? receipt.outcome === 'terminal-confirmed' ? 'Terminal input confirmed' : 'Input admitted' : 'Core prompt saved',
      reference: receipt.kind === 'core-input' ? receipt.inputKey.submissionId : receipt.itemId })
    if (receipt?.kind === 'core-input') for (const approval of approvals.get(start.operationId) ?? []) {
      const { attribution } = approval, key = attribution.inputKey
      if (key.agentSessionId !== receipt.inputKey.agentSessionId || key.expectedRun.runId !== receipt.inputKey.expectedRun.runId ||
          key.submissionId !== receipt.inputKey.submissionId || key.attemptId !== undefined) continue
      events.push({ id: `approval:${approval.operationId}`, at: attribution.at, label: 'Linked permission response',
        result: approvalDecision[approval.decision], ...participantIdentity(attribution.actor),
        note: 'Explicitly linked to this Start. Provider causality is unknown.', reference: approval.operationId, approval })
    }
    rows.set(`start:${start.operationId}`, { id: `start:${start.operationId}`, title: 'One-time task',
      original: { kind: 'start', operationId: start.operationId }, events })
  }
  const order = new Map([...nodes.keys()].map((id, index) => [id, index]))
  const sorted = [...rows.values()].sort((a, b) =>
    (order.get(a.target?.nodeId ?? '') ?? order.size) - (order.get(b.target?.nodeId ?? '') ?? order.size) ||
    (a.target?.attemptId ? 1 : 0) - (b.target?.attemptId ? 1 : 0))
  return goalEvents.length ? [{ id: 'goal-participation', title: 'Goal participation', events: goalEvents }, ...sorted] : sorted
}

function TimelineAssigneeName({ assignee }: { assignee: TimelineAssignee }) {
  const { agentSessionId, hostId, role } = assignee
  const name = useGoalAgentName(agentSessionId, hostId)
  // Use only the leading display clause in the roster. The host-qualified
  // identity and the complete display name remain available on the same row.
  const label = name?.split(' · ', 1)[0] || name || agentSessionId
  const identity = [role, name, agentSessionId, hostId].filter(Boolean).join(' · ')
  return <span className="goal-execution-time__assignee" title={identity}>
    {role && role + ' '}{label}
  </span>
}

function shortPlanState(item: GoalPlanNodeView, full: string) {
  if (item.wholeGoal) return full
  if (item.state === 'waiting') return 'Waiting'
  if (item.state === 'ready') return 'Ready'
  if (item.state === 'changes') return 'Needs changes'
  if (item.state === 'unknown') {
    if (item.unknown.length > 1) return `${item.unknown.length} unknowns`
    if (item.unknown[0] === 'completion-proof') return 'Proof unavailable'
    if (item.unknown[0] === 'dispatch-link') return 'Unconfirmed'
    if (item.unknown[0] === 'predecessors') return 'Evidence changed'
  }
  return full
}

type Milestone = { side: 'left' | 'right'; width: number; text: string; latest: boolean }

function TimelineEventButton({ event, open, detailsId, style, caption, onOpen }: {
  caption?: Milestone | undefined
  event: TimelineEvent; open: boolean; detailsId: string; style?: CSSProperties | undefined; onOpen: (trigger: HTMLButtonElement) => void
}) {
  const recap = style && event.kind === 'report' && event.note ? timelineExcerpt(event.note) : undefined
  const frames = style && event.frames?.length ? event.frames : undefined
  const preview = useWorkbenchNameTooltip(event.label, [eventTime.format(event.at), event.actor || unknownActor, event.result,
    recap, event.approval && approvalDelivery[event.approval.delivery]].filter(Boolean).join(' · '), open || !!frames,
    { placement: 'top', pointerPassThrough: true })
  return <><button type="button" className={style ? 'goal-execution-time__point' : 'goal-execution-time__receipt'}
    {...preview.props} data-timeline-at={event.at} data-goal-time-event={event.label} data-goal-time-event-id={event.id}
    data-goal-time-kind={event.kind ?? 'receipt'}
    data-goal-time-participant={event.participant} style={style}
    aria-label={style ? event.label : undefined} aria-description={frames ? [recap, 'Report images', ...frames.map(frame => frame.label)].join(' · ') : recap} aria-expanded={open} aria-controls={open ? detailsId : undefined}
    onKeyDown={e => { if (e.key === 'Escape' && wasWindowOverlayDismissed(e.nativeEvent)) e.stopPropagation() }}
    onClick={e => { preview.cancelHover(); onOpen(e.currentTarget) }}>
    {caption && <span aria-hidden="true" className={`goal-execution-time__milestone${caption.latest ? ' goal-execution-time__tag' : ''}`}
      data-goal-time-side={caption.side} data-goal-time-kind={event.kind ?? 'receipt'}
      style={{ maxWidth: caption.width }}>{caption.text}</span>}
    {frames ? <span className="goal-execution-time__recap goal-execution-time__film" aria-hidden="true"
      style={{ '--goal-frame-count': frames.length } as CSSProperties}>
      <TimelineFilmStrip frames={frames} popup={!open} />
      <bdi>{recap || event.label}</bdi>
    </span> : recap && <span className="goal-execution-time__recap" aria-hidden="true"><bdi>{recap}</bdi></span>}
    {style ? null : <><span className="goal-execution-time__receipt-copy"><span>{event.label}</span>{event.result && event.result !== event.label ? <small>{event.result}</small> : null}</span><time dateTime={new Date(event.at).toISOString()}>{format.format(event.at)}</time></>}
  </button>{preview.content}</>
}

function timelineRowOutcome(events: readonly TimelineEvent[]): TimelineEventKind | 'recorded' {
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
    return hours ? `${days}d ${hours}h` : `${days}d`
  }
  const hours = Math.floor(ms / 3_600_000)
  if (hours >= 1) {
    const minutes = Math.floor((ms % 3_600_000) / 60_000)
    return minutes ? `${hours}h ${minutes}m` : `${hours}h`
  }
  return formatDuration(ms)
}

/**
 * Give the last receipt first choice, then work backwards on each lane. A
 * label belongs to its event's button. Reserve its full width before trying
 * an earlier label, and never place one on top of a confirmed work interval.
 */
function milestoneCaptions(points: ReturnType<typeof timelinePoints>['points'], plotWidth: number, activityStart?: number) {
  const captions = new Map<TimelineEvent, Milestone>()
  const boundary: number[] = []
  if (activityStart !== undefined) boundary[0] = activityStart * plotWidth / 100 - 4
  for (let i = points.length - 1; i >= 0; i--) {
    const { event, position, lane, prior } = points[i]!
    const x = position * plotWidth / 100
    const left = x - (prior === undefined ? 0 : prior * plotWidth / 100 + 14) - 14
    const right = (boundary[lane] ?? plotWidth) - x - 14
    const latest = i === points.length - 1
    const side = right >= left ? 'right' : 'left'
    const space = Math.floor(Math.max(left, right))
    const text = event.compact && (!latest || space < event.label.length * 6 + 10) ? event.compact : event.label
    const width = Math.min(152, space)
    const fits = width >= Math.min(text.length * 6 + 6, latest ? 86 : 110)
    if (fits) captions.set(event, { side, width, text, latest })
    boundary[lane] = x - 14 - (fits && side === 'left' ? width + 4 : 0)
  }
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
function GoalOverview({ rows, offset }: { rows: readonly Row[]; offset: (at: number) => number }) {
  const marks = { receipt: '', report: '', pass: '', changes: '', confirmation: '', observed: '' }
  for (const row of rows) {
    if (row.active) marks.observed += `M${offset(row.active.from)} 13H${offset(row.active.to)}`
    for (const event of row.events) {
      const kind = event.kind ?? 'receipt'
      marks[kind] += `M${offset(event.at)} ${kind === 'receipt' ? '6v4' : '1v9'}`
    }
  }
  return <TimelineBand>{Object.entries(marks).map(([kind, path]) =>
    path && <path key={kind} data-band={kind} d={path} />)}</TimelineBand>
}

/** Place colliding points on separate lanes without changing their time coordinates. */
function timelinePoints(events: TimelineEvent[], offset: (at: number) => number, plotWidth: number) {
  const lastPosition: number[] = []
  const hitWidth = 26 / Math.max(1, plotWidth) * 100
  const points = [...events].sort((left, right) => left.at - right.at).map(event => {
    const position = offset(event.at)
    const free = lastPosition.findIndex(last => position - last >= hitWidth)
    const lane = free === -1 ? lastPosition.length : free
    const prior = lastPosition[lane]
    lastPosition[lane] = position
    return { event, position, lane, prior }
  })
  return { points, lanes: Math.max(1, lastPosition.length) }
}

function goalTimelineTicks(window: TimeWindow, zoom: number, plotWidth: number, label: Intl.DateTimeFormat): TimelineTick[] {
  const { start, end } = window, span = end - start
  const intervals = span < 60_000 ? 1 : span < 120_000 ? 1 : span < 180_000 ? 2 : 3
  const labelSpacing = label === format ? 138 : label === seconds ? 96 : 80
  const count = Math.min(intervals * zoom, Math.max(1, Math.floor(plotWidth / labelSpacing)))
  const ticks: TimelineTick[] = [{ instant: start, tier: 'major', edge: 'start' }]
  const endLabel = label.format(end)
  let previousLabel = label.format(start)
  for (let index = 1; index < count; index++) {
    const instant = Math.round(start + span * index / count)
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
  const scrollReading = useRef<{ center: number; top: number } | null>(null)
  const restoreFullscreenFocus = useRef(true)
  const detailsId = useId()
  const [openEvent, setOpenEvent] = useState<OpenEvent | null>(null)
  const [sourceUnavailable, setSourceUnavailable] = useState(false)
  const [zoom, setZoom] = useState(0)
  const [fullscreen, setFullscreen] = useState(false)
  const [inlineHeight, setInlineHeight] = useState(0)
  const [plotWidth, setPlotWidth] = useState(0)
  const restoreScroll = useCallback(() => {
    const element = scroller.current, reading = scrollReading.current
    if (!element || !reading) return
    const viewport = timeViewportWidth(element)
    const width = element.scrollWidth - element.clientWidth + viewport
    element.scrollLeft = reading.center * width - viewport / 2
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
      if (entry && entry.contentRect.width > 0) setPlotWidth(entry.contentRect.width)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(restoreScroll, [restoreScroll, zoom])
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
    const width = element.scrollWidth - element.clientWidth + viewport
    scrollReading.current = { center: (element.scrollLeft + viewport / 2) / width, top: element.scrollTop }
  }
  function changeZoom(next: number) {
    rememberScroll()
    if (next === 0 && scrollReading.current) scrollReading.current.center = 0
    setZoom(next)
  }
  function changeFullscreen(next: boolean, returnFocus = true) {
    rememberScroll()
    if (next) setInlineHeight(timeline.current?.offsetHeight ?? 0)
    else if (inlineSlot.current && host.parentElement === fullscreenSlot.current) {
      // The original selection still belongs to the mounted modal at this point.
      moveReadingHost(host, inlineSlot.current)
      restoreScroll()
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
              restoreScroll()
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
            <ModalTitle className="goals-visually-hidden">Execution timeline for {demand.title}</ModalTitle>
          </ModalContent>
        </ModalPortal>
        : null}
      {createPortal(<section ref={timeline} tabIndex={-1}
        className={variant ? `goal-execution-time goal-execution-time--${variant}` : 'goal-execution-time'}
        aria-label="Execution timeline" data-goal-execution-time data-goal-time-row={emptyRow?.id}
        data-goal-time-row-key={emptyRow ? timelineRowKey(emptyRow) : undefined}>
        {body}
        {eventDetail}
      </section>, host)}
    </ModalRoot>
  }

  function toolbar(zoomable: boolean) {
    return <div className="goal-execution-time__tools" role="group" aria-label="Timeline view">
      {zoomable ? <>
        <IconButton type="button" aria-label="Zoom out timeline" title="Zoom out" disabled={zoom === 0} onClick={() => changeZoom(zoom - 1)}><ZoomOut size={14} /></IconButton>
        <Button type="button" aria-label="Fit timeline to window" title="Fit timeline to window" onClick={() => changeZoom(0)}>Fit</Button>
        <IconButton type="button" aria-label="Zoom in timeline" title="Zoom in" disabled={zoom === TIME_ZOOM_LEVELS.length - 1} onClick={() => changeZoom(zoom + 1)}><ZoomIn size={14} /></IconButton>
      </> : null}
      {fullscreen
        ? <IconButton ref={exitButton} type="button" aria-label="Exit full screen" title="Exit full screen (Esc)" onClick={() => changeFullscreen(false)}><Collapse size={14} /></IconButton>
        : <IconButton ref={fullscreenButton} type="button" aria-label="Open timeline full screen" title="Full screen" onClick={() => changeFullscreen(true)}><Expand size={14} /></IconButton>}
    </div>
  }

  function timelineHeading(span = 0) {
    return <div className="goal-execution-time__title">
      <h3>Execution timeline</h3>
      {fullscreen ? <span className="goal-execution-time__goal" title={demand.title}>{demand.title}</span> : null}
      {span > 0 ? <span className="goal-execution-time__window" data-goal-time-span>{formatTimelineSpan(span)} span</span> : null}
    </div>
  }

  function eventButton(row: Row, event: TimelineEvent, style?: CSSProperties, caption?: Milestone) {
    return <TimelineEventButton key={event.id} event={event} style={style} caption={caption} detailsId={detailsId}
      open={openEvent !== null && timelineRowKey(openEvent.row) === timelineRowKey(row) && openEvent.event.id === event.id}
      onOpen={trigger => {
        setSourceUnavailable(false)
        setOpenEvent({ row, event, trigger })
      }} />
  }
  function restoreEvent({ row, event, trigger }: OpenEvent) {
    const key = timelineRowKey(row)
    const originalRow = timeline.current?.dataset.goalTimeRowKey === key ? timeline.current
      : timeline.current?.querySelector<HTMLElement>(`[data-goal-time-row-key="${CSS.escape(key)}"]`)
    const point = originalRow?.querySelector<HTMLElement>(`[data-goal-time-event-id="${CSS.escape(event.id)}"]`)
    const focus = trigger.isConnected ? trigger : point ?? originalRow?.querySelector<HTMLElement>('[data-goal-time-open]') ?? originalRow ?? timeline.current
    const history = focus?.closest<HTMLDetailsElement>('.goal-execution-time__history')
    if (history) history.open = true
    focus?.focus()
  }
  function closeEvent() {
    if (openEvent) restoreEvent(openEvent)
    setOpenEvent(null)
  }
  const recorded = useMemo(() => goalExecutionRows(demand), [demand.id, demand.alignment, demand.plan, demand.delegations, demand.dispatches, demand.patrols, demand.responsibility, demand.approvalObservations])
  const wholeGoal = nodes.find(item => item.wholeGoal)
  const rows: Row[] = wholeGoal && !recorded.length ? [{ id: `node:${wholeGoal.node.id}`, title: wholeGoal.node.title,
    target: { nodeId: wholeGoal.node.id, wholeGoal: true }, events: [] }] : [...recorded]
  const { plannedStartAt, targetAt } = demand
  if (plannedStartAt != null || targetAt != null) {
    const schedule: Row = { id: 'goal-schedule', title: 'Goal schedule', events: [] }
    if (plannedStartAt != null && targetAt != null && plannedStartAt <= targetAt) schedule.planned = { from: plannedStartAt, to: targetAt }
    else {
      if (plannedStartAt != null) schedule.events.push({ id: 'planned-start', at: plannedStartAt, label: 'Planned start', result: 'Saved planned start' })
      if (targetAt != null) schedule.events.push({ id: 'planned-finish', at: targetAt, label: 'Target date', result: 'Saved target date' })
    }
    rows.unshift(schedule)
  }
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
        <Button type="button" onClick={closeEvent}>Close</Button></div>
      <dl><div><dt>Time</dt><dd><time dateTime={new Date(reading.at).toISOString()}>{eventTime.format(reading.at)}</time></dd></div>
        <div><dt>Author</dt><dd>{reading.actor || unknownActor}</dd></div>
        <div><dt>Result</dt><dd>{reading.result}</dd></div>
        {reading.reference ? <div><dt>Reference</dt><dd><code>{reading.reference}</code></dd></div> : null}</dl>
      {reading.note ? <p>{reading.note}</p> : null}
      {!currentEvent || sourceUnavailable ? <p className="goals-service" role="status">The original event source is unavailable.</p> : null}
      {currentEvent?.approval ? <OriginalApproval key={currentEvent.approval.operationId} approval={currentEvent.approval} />
        : currentEvent && (target || original) ? <Button type="button" onClick={openOriginal}>
        {reading.original?.kind === 'confirmation' ? 'Open original proposal' : reading.original ? 'Open original record'
          : event.reviewOperationId ? 'Open original review' : target?.attemptId ? 'Open original attempt' : target ? 'Open Ticket' : 'Open original record'}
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
      </header> : <h3>Execution timeline</h3>}
      <div className="goal-execution-time__empty-summary">
        <span>No times recorded</span>
        <button type="button" data-goal-time-open aria-label={`Read ${onlyRow.title}`} aria-pressed={active} onClick={event => readTarget({ target, trigger: event.currentTarget })}>View task</button>
      </div>
    </>, 'empty', onlyRow)
  }
  const byId = new Map(nodes.map(item => [item.node.id, item]))
  let start = Infinity, end = -Infinity
  for (const row of rows) {
    for (const event of row.events) { start = Math.min(start, event.at); end = Math.max(end, event.at) }
    const interval = row.active ?? row.planned
    if (interval) { start = Math.min(start, interval.from); end = Math.max(end, interval.to) }
  }
  const hasTimes = Number.isFinite(start), span = end - start
  const eventCount = rows.reduce((count, row) => count + row.events.length, 0)
  const hasParticipant = rows.some(row => row.events.some(event => event.participant))
  const hasObserved = rows.some(row => Boolean(row.active))
  const hasPlanned = rows.some(row => Boolean(row.planned))
  const receiptOnly = Boolean(
    wholeGoal && rows.length > 0 && rows.every(row => row.events.length > 0 && !row.target && !row.active && !row.planned) && (
      (rows.length === 1 && rows[0]!.id !== 'goal-participation') || !hasTimes || span === 0
    )
  )
  if (receiptOnly) {
    return present(<>
      <header className="goal-execution-time__header">
        {timelineHeading()}
        {hasParticipant ? <span className="goal-execution-time__participation-key">User or device</span> : null}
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
  const window = { start, end }
  const scale = TIME_ZOOM_LEVELS[zoom]!
  const progress = demand.planState
  const clockDetail = span / scale < (plotWidth >= 400 ? 300_000 : 60_000) ? seconds : clock
  const tickFormat = hasTimes && new Date(start).toDateString() === new Date(end).toDateString() ? clockDetail : format
  const measuredWidth = plotWidth || 260 * scale
  const ticks = hasTimes ? goalTimelineTicks(window, scale, measuredWidth, tickFormat) : []
  const offset = (at: number) => timePosition(at, window)
  return present(<>
    <header className="goal-execution-time__header">
      {timelineHeading(hasTimes ? span : 0)}
      {hasObserved || hasPlanned || hasParticipant ? <div className="goal-execution-time__legend">
        {hasObserved ? <span className="goal-execution-time__key goal-execution-time__key--live">Observed</span> : null}
        {hasPlanned ? <span className="goal-execution-time__key goal-execution-time__key--planned">Planned</span> : null}
        {hasParticipant ? <span className="goal-execution-time__participation-key">User or device</span> : null}
      </div> : null}
      {fullscreen || hasTimes ? toolbar(hasTimes && span >= 1000) : null}
    </header>
    {demand.approvalObservationIssue ? <p className="goals-service" role="status">{demand.approvalObservationIssue}</p> : null}
    <div ref={scroller} className="goal-execution-time__scroll" tabIndex={0} role="region" aria-label="Timeline tracks">
      <div className="goal-execution-time__rows" data-timed={hasTimes || undefined} style={{ '--goal-time-zoom': scale } as CSSProperties}>
      {hasTimes ? <TimelineGrid window={window} ticks={ticks} className="goal-execution-time__grid" /> : null}
      <div className="goal-execution-time__row goal-execution-time__axis">
        <span className="goal-execution-time__axis-label">Task &amp; executor
          <small>{progress && <span data-goal-time-progress>{progress.done}/{progress.total} done</span>}
            {eventCount > 0 && <span>{eventCount} {eventCount === 1 ? 'event' : 'events'}</span>}</small>
        </span>
        {hasTimes ? <TimelineRuler window={window} ticks={ticks} className="goal-execution-time__ticks" tickClassName="goal-execution-time__tick"
          title={zoom ? 'Scroll horizontally or use Shift+scroll to browse time' : undefined}
          viewport={scroller} readTime={seconds.format} scaleRef={observePlot}
          describe={tick => eventTime.format(tick.instant)} label={tick => tickFormat.format(tick.instant)}>
          <GoalOverview rows={rows} offset={offset} />
        </TimelineRuler>
          : <span className="goal-execution-time__unrecorded">No schedule or execution times</span>}
      </div>
      {attemptGroups(rows, byId).map(group => {
        const first = group[0]!
        if (group.length === 1) return renderTrack(first)
        const label = `${group.length} earlier attempts`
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
    const state = row.ticket ? 'Ticket' : previous ? 'Previous attempt' : item ? goalPlanStateLabel(item) : undefined
    const compactState = previous ? 'Earlier' : item && state && !row.ticket ? shortPlanState(item, state) : state
    const attempt = row.number && (previous || row.number > 1) ? `Attempt ${row.number}` : undefined
    const duration = activity && formatDuration(activity.to - activity.from)
    const activityDetails = activity && `Observed activity · ${duration} · ${format.format(activity.from)} – ${format.format(activity.to)} · ${activity.request}`
    const { points, lanes } = timelinePoints(row.events, offset, measuredWidth)
    const last = points.at(-1)?.event
    const interval = activity ?? row.planned
    const clipStart = interval ? offset(interval.from) : 0
    const clipWidth = interval ? offset(interval.to) - clipStart : 0
    // Keep the full 26px event target even when linking and work begin together.
    const stacked = activity && points.some(point => (clipStart - point.position) * measuredWidth / 100 < 14)
    const captions = milestoneCaptions(points, measuredWidth, activity && !stacked ? clipStart : undefined)
    const clipTitle = activityDetails ?? (row.planned && `Planned · ${format.format(row.planned.from)} – ${format.format(row.planned.to)} · ${demand.title}`)
    const clip = interval && <span className={`goal-execution-time__clip goal-execution-time__${activity ? 'live' : 'planned'}`}
      data-goal-observed-activity={activity ? true : undefined} data-goal-planned-period={row.planned ? true : undefined}
      style={{ left: `${clipStart}%`, width: `${clipWidth}%` }} role="img" aria-label={clipTitle} title={clipTitle}>
      <span className="goal-execution-time__clip-heading">
        {activity ? <Activity aria-hidden="true" size={12} /> : <Schedule aria-hidden="true" size={12} />}
        <span className="goal-execution-time__bar-summary">{activity
          ? <>{duration}<span> observed</span></>
          : <>Planned<span> · {formatTimelineSpan(interval.to - interval.from)}</span></>}</span>
      </span>
      <span className="goal-execution-time__clip-copy" dir="auto">{activity?.request ?? timelineExcerpt(demand.title)}</span>
    </span>
    // Historical attempts have their own worker. Never relabel one with the
    // current Ticket's executor, even when its original Session is gone.
    const assignee: TimelineAssignee | undefined = row.assignee ?? (item?.node.executor && !row.ticket
      ? { ...item.node.executor, role: item.claimed ? 'Claimed' : 'Assigned' } : undefined)
    const secondary = row.planned ? `${tickFormat.format(row.planned.from)} – ${tickFormat.format(row.planned.to)}`
      : row.ticket || !target ? last?.actor : item?.claimable ? 'Open to claim' : undefined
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
        {duration ? <small className="goal-execution-time__activity-focus" aria-hidden="true">{duration} observed</small> : null}
        {activity && clipWidth * measuredWidth / 100 < 104 ? <small className="goal-execution-time__short-request" aria-hidden="true" dir="auto">{activity.request}</small> : null}
      </span>
    </>
    const spanWidth = points.length >= 2 ? points.at(-1)!.position - points[0]!.position : 0
    const title = [`Read ${row.title}`, state, attempt, assignee && [assignee.role, assignee.agentSessionId, assignee.hostId].filter(Boolean).join(' · '), activityDetails].filter(Boolean).join(' · ')
    function selectRow(trigger: HTMLButtonElement) {
      if (target) readTarget({ target, trigger })
    }
    return <div className={`goal-execution-time__row${target ? ' goal-execution-time__row--action' : ''}`} key={timelineRowKey(row)}
      data-plan-state={previous || row.ticket ? undefined : item?.state ?? undefined} data-goal-time-row={row.id} data-goal-time-row-key={timelineRowKey(row)} data-selected={active || undefined} data-previous={previous || undefined} tabIndex={-1}>
      {target ? <button className="goal-execution-time__task" type="button" data-goal-time-open aria-pressed={Boolean(active)}
        aria-label={title} title={activityDetails ?? title} onClick={e => selectRow(e.currentTarget)}>{marker}</button>
        : <div className="goal-execution-time__task">{marker}</div>}
      {row.events.length || interval ? <div className="goal-execution-time__track" data-clip={interval ? stacked ? 'stacked' : 'inline' : undefined}
        style={{ '--goal-event-lanes': lanes } as CSSProperties}>
        {spanWidth > 0.5 ? <span className="goal-execution-time__span" data-goal-time-outcome={timelineRowOutcome(row.events)}
          style={{ left: `${points[0]!.position}%`, width: `${spanWidth}%` }} aria-hidden="true" /> : null}
        {target ? <button className="goal-execution-time__track-open" type="button" tabIndex={-1} aria-label={title}
          onClick={e => {
            const rowButton = e.currentTarget.parentElement?.parentElement?.querySelector<HTMLButtonElement>('[data-goal-time-open]')
            if (rowButton) selectRow(rowButton)
          }}>
          {clip}
        </button> : clip}
        {points.map(({ event, position, lane }) => eventButton(row, event,
          { left: `${position}%`, '--goal-event-lane': lane, '--goal-event-x': `${position}cqw` } as CSSProperties, captions.get(event)))}
      </div> : <span className="goal-execution-time__track goal-execution-time__track--empty">No attempt recorded</span>}
    </div>
  }
}
