import { compactReferenceId } from '@agentmux/client-ui/display-name'
import { demandAgentReferenceLabel } from '@agentmux/demand/relations'
import { sameDemandExecution, type DemandExecutionReference } from '@agentmux/demand/responsibility'
import type { GoalResponsibilityRow } from '@agentmux/core/goal-responsibility'
import { useGoalAgentPresentation } from '../lib/goal-discussion-recipient'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useId, useRef, useState, type ReactNode } from 'react'
import * as ContextMenu from '@radix-ui/react-context-menu'
import { useShallow } from 'zustand/react/shallow'
import { Button } from '@agentmux/client-ui/components/Button'
import { agentSessionPresentationIndex } from '../lib/session-presentation'
import { currentDemandIndex, currentDemandKey } from '../lib/goal-current-work'
import { goalReadingTarget, type GoalReadingTarget, type GoalNextStepFact, type GoalNextStepSource, type GoalStage } from '../lib/goal-presentation'
import type { GoalFreshness } from '../lib/goal-freshness'
import { GOAL_GROUP_LABELS, GoalStageMark, type GoalGroup } from '../lib/goal-groups'
import { goalNeedsCloseout, type DemandProjection, type GoalBoardColumn } from '../lib/global-demand-board'
import { useAppStore } from '../store'
import { GoalResponsibilitySummary, goalResponsibilityAlert } from './GoalResponsibilitySummary'
import { GoalTicketProgress } from './GoalPlanGraph'
import { GoalPlanThumbnail } from './GoalPlanThumbnail'
import { GoalFreshnessStamp } from './GoalFreshness'
import { GoalLoopMark } from './GoalLoopPresentation'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { GoalAgentGroup } from './GoalAgentGroup'
import { SurfaceState } from './SurfaceState'
import goalsArtUrl from '@agentmux/client-ui/brand/illustrations/concepts/goals-companions.png'

const ThemeStatusSelectedIcon = semanticIconComponent('status.selected')
const ThemeNavigationDisclosureIcon = semanticIconComponent('navigation.disclosure')
const CopyLinkIcon = semanticIconComponent('action.copy-address')
const CopiedIcon = semanticIconComponent('status.copied')
const AlertIcon = semanticIconComponent('status.warning')
const UnknownIcon = semanticIconComponent('status.unknown')
const COMPACT_STAGE_LABELS: Record<GoalStage, string> = {
  define: 'Define', agents: 'Agents', you: 'You', finished: 'Done', attention: 'Attn', unknown: 'Unk'
}
/** The four lifecycle reading positions and the two independent conditions all use the list's owner-derived grouping. */
export function GoalBoardWorkflow({ groups, selected, compact = false, onSelect }: { groups: readonly GoalGroup[]; selected: GoalStage | null; compact?: boolean; onSelect(stage: GoalStage | null): void }) {
  const counts = new Map(groups.map(group => [group.stage, group.goals.length]))
  const stageButton = (stage: GoalStage) => {
    const count = counts.get(stage) ?? 0
    const label = `${GOAL_GROUP_LABELS[stage]}, ${count} ${count === 1 ? 'goal' : 'goals'}`
    return <button key={stage} type="button" className="goals-flow__step" data-goal-flow-stage={stage} aria-pressed={selected === stage}
      title={label} aria-label={label} onClick={() => onSelect(stage)}>
      <GoalStageMark stage={stage} size={compact ? 11 : 12} /><span>{compact ? COMPACT_STAGE_LABELS[stage] : GOAL_GROUP_LABELS[stage]}</span><strong>{count}</strong>
    </button>
  }
  return <nav className="goals-flow" data-goals-density={compact ? 'compact' : 'regular'} aria-label="Filter goals by workflow stage" onKeyDown={event => {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key) || event.altKey || event.metaKey || event.ctrlKey) return
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')], index = buttons.indexOf(event.target as HTMLButtonElement)
    if (index < 0) return
    event.preventDefault()
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length
    buttons[next]?.focus()
  }}>
    <button type="button" className="goals-flow__all" data-goal-flow-all title="Show all workflow stages" aria-label="Show all workflow stages" aria-pressed={selected === null} onClick={() => onSelect(null)}>
      {compact ? <span>All</span> : <>Workflow<span>All</span></>}
    </button>
    <div className="goals-flow__path">{(['define', 'agents', 'you', 'finished'] as const).map(stage => <div className="goals-flow__stop" key={stage}>
      {stageButton(stage)}
    </div>)}</div>
    <div className="goals-flow__conditions">{(['attention', 'unknown'] as const).map(stageButton)}</div>
  </nav>
}

function boardExecution(source: GoalNextStepSource): DemandExecutionReference | undefined {
  if (source.kind === 'delegation') return source
  if (source.kind !== 'start' || !source.runId) return
  const { kind, operationId, runId } = source
  if (source.agentReference) return { kind, operationId, runId, target: source.agentReference }
  if (source.hostId) return { kind, operationId, runId, hostId: source.hostId, agentSessionId: source.agentSessionId }
}

function BoardNextOwner({ row, demand }: { row: GoalResponsibilityRow; demand: DemandProjection }) {
  const { nextOwner, execution } = row
  const manager = demand.responsibility?.supervisor
  const host = nextOwner.kind === 'manager' && nextOwner.agentSessionId === manager?.agentSessionId ? manager?.hostId :
    nextOwner.kind === 'worker' && !('target' in execution) && nextOwner.agentSessionId === execution.agentSessionId ? execution.hostId : undefined
  const reference = nextOwner.agentReference
  const recipient = useGoalAgentPresentation(reference ?? nextOwner.agentSessionId, host ?? undefined)
  const owner = nextOwner.kind === 'human' ? 'You' : nextOwner.kind === 'external' ? 'External' : reference
    ? `${compactReferenceId(reference.execution.agentSessionId)} @ ${compactReferenceId(reference.execution.runtimeId)}` :
      recipient.name ?? (nextOwner.agentSessionId ? compactReferenceId(nextOwner.agentSessionId) : 'Unconfirmed')
  return <span className="goals-board__next-owner" title={reference ? demandAgentReferenceLabel(reference) : nextOwner.action}>
    Next <strong>{owner}</strong>
  </span>
}

/** One Goal reading unit shared by the list and board. */
export function GoalRow({ demand, fact, nextAction, showAction = true, freshness, selected, selectedSessionId, acknowledgementFailed, stageChanged, onSelect, compact = false, board = false }: { board?: boolean; demand: DemandProjection; fact: GoalNextStepFact; nextAction?: ReactNode; showAction?: boolean; freshness?: GoalFreshness | undefined; selected: boolean; selectedSessionId: string | null; acknowledgementFailed: boolean; stageChanged: boolean; onSelect: (row: HTMLDivElement, section?: GoalReadingTarget) => void; compact?: boolean }) {
  const teamDescriptionId = useId(), freshnessId = useId()
  const inHistory = fact.stage === 'finished' || freshness?.stage === 'history'
  const descriptions = [freshness ? freshnessId : undefined, demand.supervisorSessionId || demand.assigneeSessionIds?.length ? teamDescriptionId : undefined].filter(Boolean).join(' ') || undefined
  const anchor = useRef<HTMLDivElement>(null)
  const [copiedLink, setCopiedLink] = useState<string>()
  const link = demand.address?.goalUrl
  const execution = useAppStore(useShallow((state) => {
    if (inHistory || !demand.sessionIds.length && !selectedSessionId) return { unconfirmed: 0, context: null }
    const byId = agentSessionPresentationIndex(state.sessions)
    let unconfirmed = 0
    for (const id of demand.sessionIds) {
      const matches = typeof id === 'string' ? byId.get(id) : undefined
      const original = matches?.[0]?.control
      if (!original || matches?.some(({ control }) => control.hostId !== original.hostId || control.agentSessionId !== original.agentSessionId)) unconfirmed++
    }
    const focused = selectedSessionId ? byId.get(selectedSessionId) : undefined
    const source = focused?.length === 1 && focused[0]?.kind === 'agent' ? focused[0] : undefined
    const work = source ? currentDemandIndex(state.demands).get(currentDemandKey(source.control.hostId, source.control.agentSessionId)) : undefined
    const fact = work?.goals.find(goal => goal.goalId === demand.id)
    const context = !fact ? null : work?.state === 'current' && fact.confirmed ? 'Current execution'
      : fact.confirmed ? work?.state === 'ambiguous' ? fact.attributionAmbiguous ? 'Multiple original executions' : 'Multiple confirmed Goals' : 'Last confirmed input · input unconfirmed' : 'Input unconfirmed'
    return { unconfirmed, context }
  }))
  const missingLinks = execution.unconfirmed
    ? `${execution.unconfirmed} linked ${execution.unconfirmed === 1 ? 'Session' : 'Sessions'} unconfirmed` : null
  const nextStep = acknowledgementFailed ? 'Acknowledgement unconfirmed' : fact.text
  const stage = acknowledgementFailed ? 'you' : fact.stage
  const target = acknowledgementFailed ? undefined : goalReadingTarget(fact.action)
  const review = target === 'results' || fact.action === 'review-proposal' && !acknowledgementFailed
  const select = () => { if (anchor.current) onSelect(anchor.current, target) }
  const original = board && !acknowledgementFailed ? boardExecution(fact.source) : undefined
  const responsibility = fact.action !== 'handoff' && original && demand.responsibility?.executions.find(row => sameDemandExecution(original, row.execution))
  const responsibilityAlert = compact && !inHistory ? goalResponsibilityAlert(demand) : null
  const hasPlanRing = Boolean(demand.plan && demand.planState?.total)
  const hasLoop = Boolean((board || compact) && demand.goalLoop)
  const hasSignals = hasPlanRing || hasLoop || Boolean(responsibilityAlert)
  const row = <div ref={anchor} role="button" tabIndex={0} className={`goals-row${!demand.alignment ? ' goals-row--undefined' : ''}${selected ? ' goals-row--selected' : ''}${compact ? ' goals-row--compact' : ''}`}
    data-demand-id={demand.id} data-demand-status={demand.status} data-goal-row-stage={stage}
    data-goal-freshness={freshness?.stage} data-goal-age-muted={demand.status === 'done' || goalNeedsCloseout(demand) || fact.action ? true : undefined}
    {...(stageChanged ? { 'data-goal-stage-changed': true } : {})} {...(execution.context === 'Current execution' ? { 'data-session-context': true } : {})} aria-pressed={selected} aria-describedby={descriptions} aria-label={review ? `Review ${target === 'definition' ? 'proposal' : 'results'} for ${demand.title}. ${nextStep}` : `Open goal ${demand.title}. ${nextStep}`} onClick={select} onKeyDown={(event) => {
    if (event.target !== event.currentTarget) return
    if (board && (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10')) {
      event.preventDefault()
      const node = event.currentTarget, rect = node.getBoundingClientRect()
      node.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: rect.left + 8, clientY: rect.bottom }))
    }
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select() }
  }}>
    <GoalStageMark stage={acknowledgementFailed ? stage : fact.mark ?? stage} size={compact ? 11 : 12} cancelled={demand.status === 'cancelled'} />
    <div className="goals-row__copy">
      <strong title={demand.title}>{demand.title}</strong>
      <span className="goals-row__next" title={compact ? nextStep : undefined}>{nextStep}</span>
      {board && !compact && !inHistory ? <GoalPlanThumbnail demand={demand} stage={stage} cancelled={demand.status === 'cancelled'} /> : null}
      <div className="goals-row__footer">
        <div className="goals-row__facts">
          {freshness ? <GoalFreshnessStamp freshness={freshness} id={freshnessId} compact={compact} /> : null}
          {demand.projectName ? <span className="goals-row__project" title={demand.projectName}>{demand.projectName}</span> : null}
          {hasSignals ? <span className="goals-row__signals">
            {demand.plan && demand.planState ? <GoalTicketProgress progress={demand.planState} showUnit={board && !compact} /> : null}
            {hasLoop && demand.goalLoop ? <GoalLoopMark summary={demand.goalLoop} compact={compact} /> : null}
            {responsibilityAlert ? <span className="goals-row__alert-mark" data-goal-responsibility-alert={responsibilityAlert.kind} title={responsibilityAlert.label} aria-label={responsibilityAlert.label}>
              {responsibilityAlert.kind === 'unknown' ? <UnknownIcon size={12} aria-hidden="true" /> : <AlertIcon size={12} aria-hidden="true" />}
            </span> : null}
          </span> : null}
          {!compact && responsibility ? <BoardNextOwner row={responsibility} demand={demand} /> : null}
          {execution.context ? <span>{execution.context}</span> : null}
          {missingLinks && (compact ? <span className="goals-row__missing" title={missingLinks}>
            <UnknownIcon size={11} aria-hidden="true" /><span aria-hidden="true">{execution.unconfirmed}</span>
            <span className="goals-visually-hidden">{missingLinks}</span>
          </span> : <span>{missingLinks}</span>)}
        </div>
        <GoalAgentGroup demand={demand} descriptionId={teamDescriptionId} board={board} compact={compact} />
      </div>
      {!compact && !inHistory ? <GoalResponsibilitySummary demand={demand} compact /> : null}
    </div>
    {selected ? <ThemeStatusSelectedIcon className="goals-row__selected" size={13} aria-label="Selected goal" />
      : board && link && copiedLink === link ? <CopiedIcon className="goals-row__open" size={14} aria-hidden="true" />
      : <ThemeNavigationDisclosureIcon className="goals-row__open" size={14} aria-hidden="true" />}
    {board && link && copiedLink === link ? <span className="goals-visually-hidden" role="status">Goal link copied</span> : null}
  </div>
  const openCard = board ? <ContextMenu.Root modal={false} onOpenChange={open => { if (open) setCopiedLink(undefined) }}>
    <ContextMenu.Trigger asChild>{row}</ContextMenu.Trigger>
    <DocumentOverlayPortal component={ContextMenu.Portal}>
      <ContextMenu.Content className="tab-context-menu" collisionPadding={8} aria-label="Goal card actions"
        onCloseAutoFocus={event => { event.preventDefault(); anchor.current?.focus({ preventScroll: true }) }}>
        <ContextMenu.Item className="tab-context-menu__item" disabled={!link} onSelect={() => {
          if (link) void copyTextToClipboard(link, useAppStore.getState().reportError).then(saved => { if (saved) setCopiedLink(link) })
        }}><CopyLinkIcon size={14} />{link ? 'Copy goal link' : 'Goal link unavailable'}</ContextMenu.Item>
      </ContextMenu.Content>
    </DocumentOverlayPortal>
  </ContextMenu.Root> : row
  return nextAction ? <div className="goals-row-with-action">{openCard}{showAction ? nextAction : null}</div> : openCard
}

/** The grouped list, the work-status board and the empty states of the same filtered collection. */
export function GoalsCollectionBody({ view, groups, columns, hasGoals, hasMatches, hasHistory, query, filterCount, hideStart, onClearConditions, renderRow }: {
  view: 'list' | 'board'; groups: readonly GoalGroup[]; columns: readonly GoalBoardColumn[]
  hasGoals: boolean; hasMatches: boolean; hasHistory: boolean; query: string; filterCount: number; hideStart: boolean
  onClearConditions(): void; renderRow(demand: DemandProjection): ReactNode
}) {
  const occupied = columns.filter(column => column.goals.length > 0)
  const empty = columns.filter(column => column.goals.length === 0)
  if (!hasMatches) {
    if (hasHistory) return null
    if (hasGoals) return <SurfaceState layout="inline" className="goals-empty" title="No goals match this view."
      description={query.trim() ? `No match for “${query.trim()}”${filterCount ? ' with the current filters' : ''}.` : 'The current filters hide these goals.'}
      actions={query.trim() || filterCount ? <Button type="button" onClick={onClearConditions}>Clear search & filters</Button> : undefined} />
    return <div className="goals-empty">{hideStart ? null : <div className="goals-empty__start">
      <img src={goalsArtUrl} alt="" aria-hidden="true" draggable={false} onError={event => { event.currentTarget.hidden = true }} />
      <p>Start from a common action above, or create a goal and shape it with the agent in its own discussion.</p>
    </div>}</div>
  }
  return view === 'list' ? <div className="goals-list">{groups.map(group => <section key={group.stage} className="goals-group" data-goal-group={group.stage} aria-labelledby={`goals-group-${group.stage}`}><h2 id={`goals-group-${group.stage}`} className="goals-group__heading"><GoalStageMark stage={group.stage} size={11} /><span>{GOAL_GROUP_LABELS[group.stage]}</span><span className="goals-group__count">{group.goals.length}</span></h2>{group.goals.map(renderRow)}</section>)}</div>
      : <div className="goals-board" aria-label="Goals by work status">
        <header className="goals-board__heading"><h2>Work status</h2>
          {empty.length ? <details className="goals-board__empty-states" aria-label="Empty work statuses">
            <summary>{empty.length} empty {empty.length === 1 ? 'status' : 'statuses'}</summary>
            <div>{empty.map(column => <span key={column.id} data-empty-status={column.id}>{column.label} <strong>0</strong></span>)}</div>
          </details> : null}
        </header>
        <div className="goals-board__lanes">{occupied.map(column => <section className="goals-board-column" key={column.id} data-status={column.id} aria-label={`${column.label} goals`}>
          <header><strong>{column.label}</strong><span>{column.goals.length}</span></header>{column.goals.map(renderRow)}
        </section>)}</div>
      </div>
}
