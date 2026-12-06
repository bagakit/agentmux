import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { AgentTimelineItemStatus } from '@agentmux/core'
import { conversationSelectedRange } from '../lib/use-conversation-reading-selection.js'
import { SemanticIcon } from '../theme/icons.js'
export type WorkflowObservationStatus = AgentTimelineItemStatus | 'running' | 'interrupted'
export type WorkflowRecordedTime = { from: string; to: string; offset: string }
export type RecordedProcessObservation = {
  id: string
  stepCount: number
  countUnit?: 'records'
  counts?: { complete: number; streaming: number; failed: number; unknown: number }
  status?: WorkflowObservationStatus
  recordedTime?: WorkflowRecordedTime
  label?: string
  /** Name recorded on the first member; identifies a summary without inventing a task. */
  title?: string
  elapsed?: string
  metrics?: ReactNode
  streaming?: boolean
}
type ObservationProps = {
  observation: RecordedProcessObservation
  actions?: ReactNode
  compact?: boolean
  chinese?: boolean
  subordinate?: boolean | undefined
  /** Anchored originals stay mounted; their owner hides individual process entries. */
  keepContentVisible?: boolean
  expanded: boolean
  onExpandedChange: (expanded: boolean) => void
  /** Persistent source-qualified issue, outside the collapsible payload. */
  notice?: ReactNode
  children: ReactNode
}

type ObservedToolProps = {
  observation: {
    id: string
    title: string
    status?: WorkflowObservationStatus
    recordedTime?: WorkflowRecordedTime
    source: ReactNode
    persistentSource: boolean
    /** Original result flag; independent of the operation's recorded status. */
    hasFailedResult?: boolean
  }
  className: string
  icon: ReactNode
  expanded?: boolean
  onToggle?: () => void
  controls?: string
  /** The native step owns a readable missing-status explanation in its original details. */
  missingStatusInDetails?: boolean
  /** A shared invocation keeps the original row mounted while another row owns disclosure. */
  hidden?: boolean
}

/** Consume this element's finite feedback so retained workfaces do not replay it. */
function finishDisclosureFeedback(element: Element | null, clear: () => void) {
  let current = true
  const finish = () => { if (current) clear() }
  const animation = element?.getAnimations?.().find(animation =>
    'animationName' in animation && animation.animationName === 'conversation-disclosure-enter' && animation.effect instanceof KeyframeEffect && animation.effect.target === element)
  if (animation) void animation.finished.then(finish, finish)
  else finish()
  return () => { current = false }
}

export function WorkflowStatusGlyph({ status, size = 12, recorded = false }: { status: 'running' | 'completed' | 'failed' | 'interrupted' | 'killed' | 'paused' | 'queued'; size?: number; recorded?: boolean }) {
  return <SemanticIcon name={status === 'running' ? recorded ? 'status.running' : 'status.working' : `status.${status}`}
    size={size} animation={status === 'running' && !recorded ? 'work' : 'none'} className={`wf-ico wf-ico--${status}`} />
}

export function RecordedStepsCard({ observation, compact = false, chinese = compact, subordinate, keepContentVisible = false, expanded, onExpandedChange, notice, actions, children }: ObservationProps) {
  const contentId = useId()
  const body = useRef<HTMLDivElement>(null)
  const [readOnce, setReadOnce] = useState(expanded)
  const [userDisclosure, setUserDisclosure] = useState<boolean | null>(null)
  if (userDisclosure !== null && userDisclosure !== expanded) setUserDisclosure(null)
  useLayoutEffect(() => { if (expanded) setReadOnce(true) }, [expanded])
  useLayoutEffect(() => {
    if (userDisclosure === true && expanded) return finishDisclosureFeedback(body.current, () => setUserDisclosure(null))
  }, [userDisclosure, expanded])
  if (observation.stepCount === 0) return null
  const { recordedTime, status } = observation
  const count = `${observation.stepCount} ${chinese ? observation.countUnit === 'records' || observation.metrics ? subordinate ? '条记录' : '条已加载记录' : '步'
    : observation.countUnit === 'records' || observation.metrics ? 'loaded records' : 'steps'}`
  const description = [recordedTime ? `${recordedTime.from} – ${recordedTime.to} · ${recordedTime.offset}` : '',
    status === undefined && !observation.metrics ? chinese ? '状态未记录' : 'Status not recorded' : ''].filter(Boolean).join(' · ')
  return <article className="wf-card wf-card--observation" data-observation-id={observation.id} data-status={status}
    data-user-disclosure={userDisclosure === true && expanded || undefined} data-content-anchored={keepContentVisible || undefined}>
    <div className="wf-observation__header">
    <button type="button" className="log-fold wf-head" data-conversation-reading-action="" data-compact={compact || undefined} data-open={expanded ? '' : undefined}
      aria-expanded={expanded} aria-controls={contentId}
      aria-label={subordinate && !observation.metrics && observation.label ? `${observation.label} · ${count}` : undefined}
      title={description || undefined}
      aria-description={description || undefined}
      onClick={() => { setUserDisclosure(!expanded); onExpandedChange(!expanded) }}>
      <span className="log-fold__node" aria-hidden="true"><SemanticIcon name={compact ? 'navigation.down' : 'navigation.disclosure'} size={compact ? 8 : 12} className="wf-chev log-fold__chevron" /></span>
      <span className="log-fold__label">
        {observation.label && (!subordinate || observation.metrics) ? <span className="wf-observation__label">{observation.label}</span> : null}
        {recordedTime && !compact ? <span className="log-fold__time" title={recordedTime.offset}>
          <span>{recordedTime.from}</span><span aria-hidden="true">–</span><span>{recordedTime.to}</span>
        </span> : null}
        {observation.metrics}
        {!subordinate || !observation.metrics ? <span className="log-fold__steps">{count}</span> : null}
        {observation.elapsed ? <span className="log-fold__elapsed">{observation.elapsed}</span> : null}
        {status === 'running' ? <span className="wf-chip" title="Last recorded operation status"><WorkflowStatusGlyph status="running" recorded />Recorded running</span> : null}
        {status === 'interrupted' ? <span className="wf-chip"><WorkflowStatusGlyph status="interrupted" recorded />Interrupted</span> : null}
        {status === 'failed' ? <span className="wf-chip log-row__chip--failed"><WorkflowStatusGlyph status="failed" />Failed</span> : null}
        {observation.streaming ? <span className="wf-chip"><SemanticIcon name="status.streaming" size={12} className="wf-ico" />Streaming</span> : null}
        {status === 'complete' || status === 'recorded' ? <span className="wf-observation__recorded">Recorded</span> : null}
        {status === undefined && !observation.metrics && !compact ? <span className="wf-observation__recorded">Status not recorded</span> : null}
      </span>
    </button>
    {actions ? <div className="wf-observation__actions">{actions}</div> : null}
    </div>
    {notice}
    {observation.counts ? <div className="wf-observation__summary" aria-label="Recorded step states">
      <span className="wf-observation__caption">Recorded activity</span>
      {observation.counts.complete > 0 ? <span className="wf-observation__stat" data-state="complete"><WorkflowStatusGlyph status="completed" />{observation.counts.complete} complete</span> : null}
      {observation.counts.streaming > 0 ? <span className="wf-observation__stat" data-state="streaming"><SemanticIcon name="status.streaming" size={12} className="wf-ico" />{observation.counts.streaming} streaming</span> : null}
      {observation.counts.failed > 0 ? <span className="wf-observation__stat" data-state="failed"><WorkflowStatusGlyph status="failed" />{observation.counts.failed} failed</span> : null}
      {observation.counts.unknown > 0 ? <span className="wf-observation__stat">{observation.counts.unknown} status not recorded</span> : null}
    </div> : null}
    <div ref={body} id={contentId} className="wf-body wf-observation__body" hidden={!expanded && !keepContentVisible} inert={!expanded && !keepContentVisible}>
      {expanded || readOnce || keepContentVisible ? children : null}
    </div>
  </article>
}

export function RecordedToolRow({ observation, className, icon, expanded, onToggle, controls, missingStatusInDetails = false, hidden = false }: ObservedToolProps) {
  const row = useRef<HTMLElement | null>(null)
  const [userDisclosure, setUserDisclosure] = useState<boolean | null>(null)
  if (userDisclosure !== null && userDisclosure !== expanded) setUserDisclosure(null)
  useLayoutEffect(() => {
    if (userDisclosure === true && expanded) return finishDisclosureFeedback(row.current?.nextElementSibling ?? null, () => setUserDisclosure(null))
  }, [userDisclosure, expanded])
  const node = row.current
  const document = node?.ownerDocument
  const focused = node?.contains(document?.activeElement ?? null) ?? false
  let selected = false
  if (hidden && node) {
    try { selected = conversationSelectedRange(document?.defaultView?.getSelection())?.intersectsNode(node) ?? false } catch { selected = true }
  }
  // The conversation's existing selection owner rechecks focus/selection before
  // presentation and when they change; sharing a header needs no second listener.
  const concealed = hidden && !focused && !selected
  const { recordedTime, status } = observation
  const content = <>
    <span className="log-row__node">{icon}</span>
    <span className="log-row__title" title={observation.title}>{observation.title}</span>
    {recordedTime ? onToggle ? <span className="log-row__time" title={recordedTime.offset}>{recordedTime.from}</span>
      : <time className="log-row__time" tabIndex={0} aria-description={recordedTime.offset} title={recordedTime.offset}>{recordedTime.from}</time> : null}
    <span className="log-row__meta">
      {observation.hasFailedResult && status !== 'failed' ? <span className="log-row__issue">含失败结果</span> : null}
      {status === 'streaming' ? <span className="log-row__chip"><SemanticIcon name="status.streaming" size={12} className="wf-ico" />Streaming</span> : null}
      {status === 'running' ? <span className="log-row__chip" title="Last recorded operation status"><WorkflowStatusGlyph status="running" recorded />Recorded running</span> : null}
      {status === 'interrupted' ? <span className="log-row__chip" title="Last recorded operation status"><WorkflowStatusGlyph status="interrupted" recorded />Interrupted</span> : null}
      {status === 'failed' ? <span className="log-row__chip log-row__chip--failed"><WorkflowStatusGlyph status="failed" />Failed</span> : null}
      {status === 'recorded' ? <span className="wf-observation__recorded">Recorded</span> : null}
      {status === undefined && !missingStatusInDetails ? <span className="wf-observation__recorded">Status not recorded</span> : null}
      <span className="log-row__source" data-persistent={observation.persistentSource ? '' : undefined}>{observation.source}</span>
      {onToggle ? <SemanticIcon name="navigation.disclosure" size={12} className="log-row__chevron" data-open={expanded ? '' : undefined} /> : null}
    </span>
  </>
  const rowClass = `${className} wf-tool-row wf-tool-row--observation`
  return onToggle ? <button ref={node => { row.current = node }} type="button" hidden={concealed} inert={concealed} className={rowClass} data-conversation-reading-action="" data-recorded-time={Boolean(recordedTime)} data-observation-step-id={observation.id}
    data-status={status} data-open={expanded ? '' : undefined} data-user-disclosure={userDisclosure === true && expanded || undefined} data-expandable="" aria-expanded={expanded} aria-controls={controls} aria-description={recordedTime?.offset}
    onClick={() => { setUserDisclosure(!expanded); onToggle() }}>{content}</button>
    : <div ref={node => { row.current = node }} hidden={concealed} inert={concealed} className={rowClass} data-recorded-time={Boolean(recordedTime)} data-observation-step-id={observation.id} data-status={status}>{content}</div>
}

export function RecordedAgentRow({ observation }: {
  observation: {
    id: string
    label: string
    source: string
    state?: 'pending' | 'running' | 'completed' | 'failed' | 'interrupted' | 'stopped' | 'not-found'
    message?: string
  }
}) {
  const [expanded, setExpanded] = useState(false)
  const [feedback, setFeedback] = useState(false)
  const detail = useRef<HTMLLIElement>(null)
  useLayoutEffect(() => {
    if (feedback) return finishDisclosureFeedback(detail.current, () => setFeedback(false))
  }, [feedback])
  const detailId = useId()
  const state = observation.state
  const glyph = state === 'running' ? 'running' : state === 'completed' ? 'completed'
    : state === 'failed' ? 'failed' : state === 'interrupted' ? 'interrupted' : state === 'stopped' ? 'killed'
    : state === 'pending' ? 'queued' : 'paused'
  return <>
    <li className="wf-agent wf-agent--observation" data-recorded-agent-id={observation.id}>
      <button type="button" className="wf-agent__button" aria-expanded={expanded}
        aria-controls={detailId} onClick={() => { setFeedback(!expanded); setExpanded(value => !value) }}>
        <span className="wf-agent__state">{state === undefined || state === 'not-found' ? <SemanticIcon name="status.neutral" size={12} className="semantic-icon" aria-hidden="true" /> : <WorkflowStatusGlyph status={glyph} recorded />}</span>
        <span className="wf-agent__label"><span className="wf-agent__name" title={observation.label}>{observation.label}</span></span>
        <span className="wf-agent__meta" title="Last recorded target state">
          <span>{state ?? 'State not recorded'}</span><SemanticIcon name="navigation.disclosure" className="wf-chev" size={12} aria-hidden="true" />
        </span>
      </button>
    </li>
    <li ref={detail} id={detailId} className="wf-detail" data-for-recorded-agent={observation.id} data-enter-feedback={feedback || undefined} hidden={!expanded} inert={!expanded}>
      <dl><div><dt>Native reference</dt><dd>{observation.source}</dd></div>
        {state ? <div><dt>Last recorded state</dt><dd>{state}</dd></div> : null}</dl>
      {observation.message === undefined ? null : <pre className="wf-native-process__text">{observation.message}</pre>}
    </li>
  </>
}

/** A host-controlled summary of one selected loaded group; owns no records or input. */
export function ObservedProcessDock({ title, source, summary, action, onClose }: {
  title: string
  source: ReactNode
  summary: ReactNode
  action?: ReactNode
  onClose: () => void
}) {
  const element = useRef<HTMLElement>(null)
  const [feedback, setFeedback] = useState(true)
  useLayoutEffect(() => {
    if (feedback) return finishDisclosureFeedback(element.current, () => setFeedback(false))
  }, [feedback])
  return <aside ref={element} className="wf-observed-dock" data-enter-feedback={feedback || undefined} aria-label={title}>
    <header className="wf-observed-dock__header">
      <strong>{title}</strong>
      <button type="button" className="wf-observed-dock__close" aria-label="取消固定过程摘要" onClick={onClose}>
        <SemanticIcon name="action.close" size={12} />
      </button>
    </header>
    <div className="wf-observed-dock__source">{source}</div>
    <div className="wf-observed-dock__footer">
      <div className="wf-observed-dock__summary">{summary}</div>
      {action ? <div className="wf-observed-dock__actions">{action}</div> : null}
    </div>
  </aside>
}
