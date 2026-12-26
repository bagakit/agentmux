import { demandAgentReferenceKey, demandAgentReferenceLabel, mergeDemandAgentReferences } from '@agentmux/demand/relations'
import { SearchInput } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Button } from '@agentmux/client-ui/components/Button'
import { agentSessionPresentationIndex } from '../lib/session-presentation'
import { projectWorkspaces } from '../lib/workspace-projects'
import { goalNextStepFact, goalReadingTarget, type GoalNextStepFact, type GoalStage } from '../lib/goal-presentation'
import { GOAL_GROUP_LABELS, goalGroupSummary, groupGoals } from '../lib/goal-groups'
import { adjacentGoalId, createGoalRetainedStartsSelector, goalQueuePosition, stageIndex, stageTransitions } from '../lib/goal-navigation'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import { useAppStore } from '../store'
import { executionFocusSessionId } from '../lib/agent-focus'
import { DEMAND_STATUS_IDS, DEMAND_STATUS_LABELS, goalBoardColumns, projectDemands, type DemandProjection, type DemandStatus } from '../lib/global-demand-board'
import { useGoalFreshness } from '../lib/goal-freshness'
import { GoalCloseoutHandoff } from './GoalCloseoutHandoff'
import type { GoalDiscussionTaskMode, GoalVerificationOptions, GoalVerificationReceipt } from '../lib/goal-discussion-request'
import { requestPmoTeamsTopicFloatingOpen } from '../lib/pmo-teams-topic-floating'
import { DIRECT_GOAL_TITLE, directGoalRequest, retryDirectGoal, saveDirectGoal, startDirectGoal, subscribeDirectGoalRequest } from '../lib/goals-direct-pmo'
import { GoalActiveTickets } from './GoalActiveTickets'
import { GoalDetail } from './GoalDetail'
import { GoalBoardWorkflow, GoalRow, GoalsCollectionBody } from './GoalsCollection'
import { EMPTY_GOAL_ACKNOWLEDGEMENT, type GoalAcknowledgementFeedback } from './GoalAlignment'
import { GoalsCommonActions } from './GoalsCommonActions'
import { GlobalGoalPatrolControl } from './GlobalGoalPatrolControl'
import { SelectionField } from './SelectionField'
import { SurfaceModeSwitch } from './SurfaceModeSwitch'
import { resolveGoalFreshness, resolveGoalsPreferences } from '@agentmux/host/goals-preferences'
import goalsHeaderArtUrl from '@agentmux/client-ui/brand/illustrations/goals/goals-companions-header.png'

const ThemeActionClearIcon = semanticIconComponent('action.clear')
const ThemeActionAdjustIcon = semanticIconComponent('action.adjust')
const ThemeObjectListIcon = semanticIconComponent('object.list')
const ThemeLayoutColumns3Icon = semanticIconComponent('layout.columns-3')
const ThemeLayoutRows4Icon = semanticIconComponent('layout.rows-4')
const ThemeActionCreateIcon = semanticIconComponent('action.create')
const ThemeObjectGoalIcon = semanticIconComponent('object.goal')
const ReviewActionIcon = semanticIconComponent('action.review-source')
const RefreshActionIcon = semanticIconComponent('action.refresh')
const ForwardIcon = semanticIconComponent('navigation.forward')
const historyPageSize = 20

/** The board lead and the card navigate to the same reading surface. Handoff itself stays on the card. */
function readingEntry(fact: GoalNextStepFact, failed: boolean) {
  const entry = (label: string, short: string, Icon = ReviewActionIcon) => ({ label, short, Icon })
  if (failed) return entry('Check acknowledgement', 'Check', RefreshActionIcon)
  switch (fact.action) {
    case 'answer': return entry('Decide', 'Decide')
    case 'assign': return entry('Review assignment', 'Assign', ThemeObjectListIcon)
    case 'handoff': return entry('Review handoff', 'Handoff')
    case 'clarify': return entry('Clarify goal', 'Clarify')
    case 'inspect-loop': return entry('Review delivery', 'Delivery', RefreshActionIcon)
    case 'inspect-work': return entry('View original work', 'View work', ThemeObjectListIcon)
    case 'verify-scope': return entry('Check coverage', 'Coverage')
    case 'review-results': return fact.mark === 'unknown' ? entry('Review missing evidence', 'Evidence') : entry('Review results', 'Review')
    case 'review-proposal': return entry('Review proposal', 'Proposal')
    case 'view-ready': return entry('View ready Tickets', 'Tickets', ThemeObjectListIcon)
  }
}

export function GlobalBoardSurface() {
  const config = useAppStore((state) => state.config)
  const demands = useAppStore((state) => state.demands)
  const selectedDemandId = useAppStore((state) => state.selectedDemandId)
  const compactGoals = useAppStore(state => state.compactGoals)
  const toggleCompactGoals = useAppStore(state => state.toggleCompactGoals)
  const selectedSessionId = useAppStore((state) => executionFocusSessionId(state.agentFocus))
  const setSelectedDemand = useAppStore((state) => state.setSelectedDemand)
  const creation = useSyncExternalStore(subscribeDirectGoalRequest, directGoalRequest, directGoalRequest)
  const requestDemandPmoTask = useAppStore((state) => state.requestDemandPmoTask)
  const openDemandPmo = useAppStore((state) => state.openDemandPmo)
  const [query, setQuery] = useState('')
  const [view, setView] = useState<'list' | 'board' | 'tickets'>(() => resolveGoalsPreferences(config?.goals).defaultView)
  const tickets = view === 'tickets'
  const [ticketQuery, setTicketQuery] = useState('')
  const [ticketProject, setTicketProject] = useState('all')
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [stageFilter, setStageFilter] = useState<GoalStage | null>(null)
  const [statusFilter, setStatusFilter] = useState<DemandStatus | 'all'>('all')
  const [projectFilter, setProjectFilter] = useState('all')
  const [routingFilter, setRoutingFilter] = useState<'all' | 'unassigned' | 'assigned'>('all')
  const [assigneeFilter, setAssigneeFilter] = useState('all')
  const assigneeEntries = useAppStore(useShallow(state => {
    if ((!filtersOpen || tickets) && assigneeFilter === 'all') return [] as string[]
    const index = agentSessionPresentationIndex(state.sessions)
    const refs = mergeDemandAgentReferences(state.sessions.filter(session => session.kind === 'agent').map(session => session.control.agentSessionId), Object.values(state.demands).flatMap(demand => demand.assigneeSessionIds ?? []))
    return refs.flatMap(ref => { const candidates = typeof ref === 'string' ? index.get(ref) : undefined, session = candidates?.length === 1 ? candidates[0] : undefined; return [demandAgentReferenceKey(ref), session ? state.agentNames[session.id] ?? session.label : `${demandAgentReferenceLabel(ref)} · Unavailable`] })
  }))
  const assigneeIds = assigneeEntries.filter((_value, index) => index % 2 === 0)
  const assigneeName = (id: string) => { const index = assigneeIds.indexOf(id); return index < 0 ? `${id} · Unavailable` : assigneeEntries[index * 2 + 1]! }
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const defaultLimit = resolveGoalsPreferences(config?.goals).showFinished ? historyPageSize : 0
  const [historyLimit, setHistoryLimit] = useState(defaultLimit)
  const historyScope = useMemo(() => {
    if (!normalizedQuery && !stageFilter && statusFilter === 'all' && projectFilter === 'all' && routingFilter === 'all' && assigneeFilter === 'all') return null
    const showMatches = stageFilter === 'finished' || statusFilter === 'done' || statusFilter === 'cancelled' || Boolean(normalizedQuery)
    return { initialLimit: showMatches ? historyPageSize : defaultLimit }
  }, [normalizedQuery, stageFilter, statusFilter, projectFilter, routingFilter, assigneeFilter, defaultLimit])
  const [matchPage, setMatchPage] = useState<{ scope: NonNullable<typeof historyScope>; limit: number } | null>(null)
  const collectionRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    // A shorter result can clamp the old scroll position to its bottom and immediately load another page.
    if (collectionRef.current) collectionRef.current.scrollTop = 0
  }, [historyScope])
  const [moteErrors, setMoteErrors] = useState<Record<string, { message: string; mode: 'open' | Exclude<GoalDiscussionTaskMode, 'grounding'> }>>({})
  const [motePending, setMotePending] = useState<Record<string, 'open' | GoalDiscussionTaskMode>>({})
  const selectedMotePending = selectedDemandId ? motePending[selectedDemandId] : undefined
  const selectedMoteError = selectedDemandId ? moteErrors[selectedDemandId] : undefined
  const [acknowledgementFeedback, setAcknowledgementFeedback] = useState<Record<string, GoalAcknowledgementFeedback>>({})
  const moteRequests = useRef(new Set<string>())
  const newGoalRef = useRef<HTMLButtonElement>(null)
  const filterRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const selectedRowRef = useRef<HTMLElement | null>(null)
  const surfaceRef = useRef<HTMLElement>(null)
  const projectedDemands = useMemo(() => projectDemands(config, [], demands), [demands, config])
  const hasGoals = projectedDemands.length > 0
  const showCollectionTools = hasGoals || tickets
  const freshness = useGoalFreshness(projectedDemands, resolveGoalFreshness(config?.goals?.freshness))
  const retainedStartsSelector = useMemo(() => createGoalRetainedStartsSelector(projectedDemands), [projectedDemands])
  const retainedStarts = useAppStore(useShallow(retainedStartsSelector))
  const selectedDemand = projectedDemands.find((demand) => demand.id === selectedDemandId) ?? null
  const projects = useMemo(() => projectWorkspaces((config?.workspaces ?? []).filter((workspace) => workspace.id !== SCRATCH_WORKSPACE_ID)), [config?.workspaces])
  const scopedDemands = useMemo(() => {
    return projectedDemands.filter(demand => {
      const matchesQuery = !normalizedQuery || `${demand.title} ${demand.description} ${demand.projectName ?? ''}`.toLocaleLowerCase().includes(normalizedQuery)
      const matchesRouting = routingFilter === 'all' || (routingFilter === 'unassigned' ? !demand.projectId || !demand.assigneeSessionIds?.length : Boolean(demand.projectId && demand.assigneeSessionIds?.length))
      return matchesQuery && (statusFilter === 'all' || demand.status === statusFilter) && (projectFilter === 'all' || demand.projectId === projectFilter) && matchesRouting && (assigneeFilter === 'all' || demand.assigneeSessionIds?.some(ref => demandAgentReferenceKey(ref) === assigneeFilter))
    })
  }, [assigneeFilter, projectFilter, normalizedQuery, routingFilter, statusFilter, projectedDemands])
  const acknowledgementFailed = (id: string) => Boolean(acknowledgementFeedback[id]?.failure)
  const filteredDemands = useMemo(() => scopedDemands.filter(demand => freshness.get(demand.id)?.stage !== 'history'), [scopedDemands, freshness])
  const allGroups = useMemo(() => groupGoals(scopedDemands, id => Boolean(acknowledgementFeedback[id]?.failure), id => retainedStarts[id]), [scopedDemands, acknowledgementFeedback, retainedStarts])
  const defaultGroups = useMemo(() => {
    const visible = new Set(filteredDemands)
    return allGroups.map(group => ({ ...group, goals: group.goals.filter(goal => visible.has(goal)) })).filter(group => group.goals.length)
  }, [allGroups, filteredDemands])
  // Finished keeps its discoverable total; older matches render only in the paged history.
  const workflowGroups = useMemo(() => allGroups.flatMap(group => group.stage === 'finished' ? [group] : defaultGroups.filter(item => item.stage === group.stage)), [allGroups, defaultGroups])
  const groups = useMemo(() => stageFilter ? defaultGroups.filter(group => group.stage === stageFilter) : defaultGroups, [defaultGroups, stageFilter])
  // The first item in each lane follows the same reading order as the lead and keyboard queue.
  const visibleDemands = useMemo(() => groups.flatMap(group => group.goals), [groups])
  const history = useMemo(() => (stageFilter ? allGroups.find(group => group.stage === stageFilter)?.goals ?? [] : scopedDemands)
    .filter(goal => freshness.get(goal.id)?.stage === 'history'), [allGroups, freshness, scopedDemands, stageFilter])
  const pageLimit = matchPage?.scope === historyScope ? matchPage.limit : historyScope?.initialLimit ?? historyLimit
  const shownHistory = useMemo(() => history.slice(0, pageLimit), [history, pageLimit])
  function loadHistory() {
    const more = (limit: number) => Math.min(history.length, limit + historyPageSize)
    if (historyScope) setMatchPage(current => ({ scope: historyScope, limit: more(current?.scope === historyScope ? current.limit : historyScope.initialLimit) }))
    else setHistoryLimit(more)
  }
  function loadHistoryFromButton() {
    const first = history[shownHistory.length]
    loadHistory()
    if (first) requestAnimationFrame(() => surfaceRef.current?.querySelector<HTMLElement>(`[data-demand-id="${CSS.escape(first.id)}"]`)?.focus())
  }
  const columns = useMemo(() => goalBoardColumns(visibleDemands, statusFilter), [visibleDemands, statusFilter])
  const summaryGroups = groups.filter(group => group.stage !== 'finished')
  // A Goal that was already shown and moved group because its facts changed gets one short cue.
  const shownStages = useRef(new Map<string, GoalStage>())
  const [changedStages, setChangedStages] = useState<Set<string>>(() => new Set())
  useEffect(() => {
    const moved = stageTransitions(shownStages.current, workflowGroups)
    shownStages.current = stageIndex(workflowGroups)
    if (moved.size) setChangedStages(moved)
  }, [workflowGroups])
  const queue = selectedDemandId && !tickets ? goalQueuePosition(groups, selectedDemandId) : null
  function moveFocus(from: HTMLElement, step: 1 | -1) {
    const navigation = shownHistory.length ? [...groups, { stage: 'finished' as const, goals: shownHistory }] : groups
    const id = adjacentGoalId(navigation, from.dataset.demandId ?? null, step)
    if (id) surfaceRef.current?.querySelector<HTMLElement>(`[data-demand-id="${CSS.escape(id)}"]`)?.focus()
  }
  const appliedFilters = [
    ...(!tickets && stageFilter ? [{ label: GOAL_GROUP_LABELS[stageFilter], clear: () => setStageFilter(null) }] : []),
    ...(!tickets && statusFilter !== 'all' ? [{ label: DEMAND_STATUS_LABELS[statusFilter], clear: () => setStatusFilter('all') }] : []),
    ...(projectFilter !== 'all' ? [{ label: projects.find((project) => project.id === projectFilter)?.name ?? 'Project unavailable', clear: () => setProjectFilter('all') }] : []),
    ...(!tickets && routingFilter !== 'all' ? [{ label: routingFilter === 'unassigned' ? 'Needs routing' : 'Assigned', clear: () => setRoutingFilter('all') }] : []),
    ...(!tickets && assigneeFilter !== 'all' ? [{ label: assigneeName(assigneeFilter), clear: () => setAssigneeFilter('all') }] : [])
  ]
  function clearConditions() { setStageFilter(null); setQuery(''); setStatusFilter('all'); setProjectFilter('all'); setRoutingFilter('all'); setAssigneeFilter('all'); setFiltersOpen(false); queueMicrotask(() => searchRef.current?.focus()) }

  function closeDetail() {
    const row = selectedRowRef.current
    const actionId = row?.dataset.goalNextEntry
    const rowId = row?.dataset.demandId ?? actionId ?? selectedDemandId
    selectedRowRef.current = null
    const alreadyClosed = useAppStore.getState().selectedDemandId === null
    if (!alreadyClosed) setSelectedDemand(null)
    requestAnimationFrame(() => {
      const { mainSurface, selectedDemandId: currentGoal } = useAppStore.getState()
      if (mainSurface !== 'board' || currentGoal !== null) return
      const surface = surfaceRef.current
      if (alreadyClosed && surface?.ownerDocument.activeElement !== surface?.ownerDocument.body) return
      const restoredAction = actionId ? surface?.querySelector<HTMLElement>(`[data-goal-next-entry="${CSS.escape(actionId)}"]`) : null
      const restored = row?.isConnected ? row : restoredAction ?? (rowId ? surface?.querySelector<HTMLElement>(`[data-demand-id="${CSS.escape(rowId)}"]`) : null)
      if (restored) restored.focus()
      else newGoalRef.current?.focus()
    })
  }
  async function openMote(demandId: string, mode?: GoalDiscussionTaskMode, target?: GoalVerificationOptions['verificationTarget']): Promise<GoalVerificationReceipt | undefined> {
    if (moteRequests.current.has(demandId)) return
    moteRequests.current.add(demandId); setMotePending(current => ({ ...current, [demandId]: mode ?? 'open' }))
    try {
      if (mode === 'grounding') {
        let receipt: GoalVerificationReceipt | undefined
        await requestDemandPmoTask(demandId, mode, { ...(target ? { verificationTarget: target } : {}), onVerification: value => { receipt = value } })
        return receipt
      }
      const tabId = mode ? await requestDemandPmoTask(demandId, mode) : await openDemandPmo(demandId)
      if (tabId && mode !== 'closeout') requestPmoTeamsTopicFloatingOpen({ targetTabId: tabId })
      setMoteErrors(current => { const next = { ...current }; delete next[demandId]; return next })
    } catch (error) {
      if (mode === 'grounding') throw error
      // A lost reply can already have a saved recipient or even a confirmed delivery.
      if (mode === 'closeout') void useAppStore.getState().refreshDemand(demandId).catch(() => {
        // The original operation and the failure below stay visible for another explicit check.
      })
      setMoteErrors(current => ({ ...current, [demandId]: { mode: mode ?? 'open', message: error instanceof Error ? error.message : String(error) } }))
    }
    finally { moteRequests.current.delete(demandId); setMotePending(current => { const next = { ...current }; delete next[demandId]; return next }) }
  }
  function createGoal() {
    if (stageFilter && stageFilter !== 'define') setStageFilter(null)
    const project = projects.find(candidate => candidate.id === projectFilter)
    if (query.trim() && !DIRECT_GOAL_TITLE.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())) setQuery('')
    if (statusFilter !== 'all' && statusFilter !== 'backlog') setStatusFilter('all')
    if (routingFilter === 'assigned') setRoutingFilter('all')
    if (assigneeFilter !== 'all') setAssigneeFilter('all')
    if (projectFilter !== 'all' && !project) setProjectFilter('all')
    void startDirectGoal(project)
  }
  function closeoutAction(demand: DemandProjection, action: GoalNextStepFact['action'] = goalNextStepFact(demand, retainedStarts[demand.id]).action, compact = false, tone?: 'you' | 'attention') {
    if (acknowledgementFailed(demand.id) || !demand.closureBasis ||
        action !== 'handoff' && action !== 'assign') return null
    return <GoalCloseoutHandoff goalId={demand.id} handoff={demand.closeoutHandoff} detail={selectedDemandId === demand.id} pending={Boolean(motePending[demand.id])}
      error={moteErrors[demand.id]?.mode === 'closeout' ? moteErrors[demand.id]?.message : undefined} compact={compact} {...(tone ? { tone } : {})}
      onHandoff={() => void openMote(demand.id, 'closeout')} onOpen={() => void openMote(demand.id)} />
  }
  function openEntry(trigger: HTMLElement, id: string, action: GoalNextStepFact['action']) {
    selectedRowRef.current = trigger
    setSelectedDemand(id, acknowledgementFailed(id) ? undefined : goalReadingTarget(action))
  }
  function rowAction(demand: DemandProjection, fact: GoalNextStepFact, compact = false) {
    const failed = acknowledgementFailed(demand.id)
    const tone = failed || fact.stage === 'you' ? 'you' : fact.stage === 'attention' ? 'attention' : undefined
    if (!failed && fact.action === 'handoff' && (!compact || demand.closeoutHandoff || moteErrors[demand.id] || motePending[demand.id]))
      return closeoutAction(demand, fact.action, compact, tone)
    const entry = readingEntry(fact, failed)
    if (!entry) return null
    const { label, short, Icon } = entry
    return <div className="goal-next-action" data-goal-action-tone={tone}>
      <Button type="button" data-goal-next-entry={demand.id} title={compact ? label : undefined} aria-label={compact ? label : undefined}
        onClick={event => openEntry(event.currentTarget, demand.id, fact.action)}>
        {compact ? <><Icon size={12} aria-hidden="true" /><span className="goal-next-action__label">{short}</span></> : label}
      </Button>
    </div>
  }
  function boardLead() {
    const group = groups[0], goal = group?.goals[0]
    if (view !== 'board' || !group || !goal || group.stage === 'finished') return null
    const fact = goalNextStepFact(goal, retainedStarts[goal.id])
    const label = readingEntry(fact, acknowledgementFailed(goal.id))?.label ?? 'Open goal'
    return <button key={goal.id} className="goals-board-lead" type="button" data-goal-spotlight={goal.id} data-stage={group.stage}
      title={goal.title} onClick={event => openEntry(event.currentTarget, goal.id, fact.action)}>
      <span className="goals-board-lead__subject">
        <span>{group.stage === 'you' ? 'Your turn' : GOAL_GROUP_LABELS[group.stage]}{group.goals.length > 1 ? ` · 1 of ${group.goals.length}` : ''}</span>
        <strong>{goal.title}</strong>
      </span>
      <svg className="goals-board-lead__trace" aria-hidden="true" viewBox="0 0 206 48" fill="none">
        <g stroke="currentColor" strokeWidth=".85">
          <path d="M0 24C60 24 55 2 99 10S138 24 206 24M0 24C60 24 55 46 99 38S138 24 206 24"/>
          <path d="M0 24C68 24 71 35 100 28S163 24 206 24" strokeDasharray="2 3"/>
          <circle cx="99" cy="10" r="2.5" fill="var(--surface-1)"/>
          <circle cx="139" cy="29" r="1.8" fill="currentColor"/>
        </g>
        <path fill="var(--amber-text)" d="M82 21q1 6 6 7-5 1-6 7-1-6-6-7 5-1 6-7"/>
      </svg>
      <span className="goals-board-lead__action">{label}<ForwardIcon size={15} aria-hidden="true" /></span>
    </button>
  }
  function renderRow(demand: DemandProjection) {
    const fact = goalNextStepFact(demand, retainedStarts[demand.id])
    return <GoalRow key={demand.id} board={view === 'board'} demand={demand} fact={fact}
      nextAction={rowAction(demand, fact, compactGoals)} showAction={!selectedDemandId} freshness={freshness.get(demand.id)} selected={demand.id === selectedDemandId} acknowledgementFailed={acknowledgementFailed(demand.id)} stageChanged={changedStages.has(demand.id)} selectedSessionId={selectedSessionId} compact={compactGoals || Boolean(selectedDemandId)} onSelect={(row, section) => { selectedRowRef.current = row; setSelectedDemand(demand.id, section) }} />
  }

  const search = <SearchInput className="goals-search" ref={searchRef} aria-label={tickets ? 'Search tickets' : 'Search goals'} placeholder={tickets ? 'Search…' : 'Search goals…'}
          clearLabel="Clear search" value={tickets ? ticketQuery : query} onValueChange={tickets ? setTicketQuery : setQuery} />
  const viewSwitch = !selectedDemandId ? <SurfaceModeSwitch value={view} onChange={setView} active ariaLabel="Goal view" options={[{ value: 'list', label: <ThemeObjectListIcon size={14} />, ariaLabel: 'List view' }, { value: 'board', label: <ThemeLayoutColumns3Icon size={14} />, ariaLabel: 'Board view' }, { value: 'tickets', label: 'Tickets' }]} /> : null

  const lead = boardLead()
  return <section ref={surfaceRef} data-desktop-goals-view className={`global-board-surface goals-surface${selectedDemandId ? ' goals-surface--detail-open' : ''}`} onKeyDown={(event) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('.goals-collection [data-demand-id]')
    if (row && event.target === row && !event.nativeEvent.isComposing && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const step = event.key === 'j' || event.key === 'ArrowDown' ? 1 : event.key === 'k' || event.key === 'ArrowUp' ? -1 : 0
      if (step) { event.preventDefault(); moveFocus(row, step); return }
    }
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
    if ((event.target as HTMLElement).closest('[role="menu"], [role="listbox"], [role="dialog"]')) return
    if (!tickets && filtersOpen) { setFiltersOpen(false); queueMicrotask(() => filterRef.current?.focus()) }
    else if (selectedDemand && !['INPUT', 'TEXTAREA', 'SELECT'].includes((event.target as HTMLElement).tagName)) closeDetail()
  }}>
    <div className="goals-layout"><div className="goals-index" data-goals-density={compactGoals && !selectedDemandId && !tickets ? 'compact' : 'regular'}>
      <header className="goals-page-header" data-board-header={view === 'board' && hasGoals && !selectedDemandId || undefined}>
        {hasGoals && !selectedDemandId && view === 'board' && !compactGoals ? <svg className="goals-board-orbit" viewBox="0 0 124 74" fill="none" aria-hidden="true">
          <g stroke="currentColor" strokeWidth=".8" transform="rotate(-17 62 37)">
            <ellipse cx="62" cy="37" rx="59" ry="23" strokeDasharray="2 4" />
            <path d="M 5 33 Q 22 7 77 13 M 46 60 Q 99 68 119 42" />
            <circle cx="88" cy="15" r="2.4"/><circle cx="27" cy="56" r="1.8"/>
          </g>
          <path fill="var(--amber-text)" d="M94 4q1 6 6 7-5 1-6 7-1-6-6-7 5-1 6-7M14 34q.5 4 4 4-3.5.5-4 4-.5-3.5-4-4 3.5 0 4-4"/>
        </svg> : null}
        {hasGoals && !selectedDemandId ? <img className="goals-page-header__art" src={goalsHeaderArtUrl} alt="" aria-hidden="true" width={139} height={96} draggable={false} onError={event => { event.currentTarget.hidden = true }} /> : null}
        <div className="goals-page-header__title"><span className="goals-page-header__mark" aria-hidden="true"><ThemeObjectGoalIcon size={16} /></span><h1>{hasGoals || tickets ? 'Goals' : 'No goals yet'}</h1></div>
        {lead}
        {hasGoals && view === 'list' ? <p className="goals-page-header__summary" aria-live="polite">{summaryGroups.map(group => group.stage === 'you'
          ? <button key={group.stage} type="button" data-goal-summary-stage="you" aria-pressed={stageFilter === 'you'}
              onClick={() => setStageFilter(current => current === 'you' ? null : 'you')}>{goalGroupSummary(group.stage, group.goals.length)}</button>
          : <span key={group.stage} data-goal-summary-stage={group.stage}>{goalGroupSummary(group.stage, group.goals.length)}</span>)}
          {!summaryGroups.some(group => group.stage === 'you') ? <span data-goal-summary-clear>Nothing waits on you</span> : null}</p> : null}
        <div className="goals-page-header__actions">
          <GlobalGoalPatrolControl hasGoals={hasGoals} />
          <button ref={newGoalRef} type="button" className={selectedDemandId || lead ? 'small-button' : 'primary-button'} aria-label="New Goal" aria-describedby="goals-create-effect" data-new-goal disabled={Boolean(creation)} onClick={createGoal}><ThemeActionCreateIcon size={14} />New Goal<span id="goals-create-effect" className="goals-visually-hidden">Draft + discussion</span></button>
        </div>
        <GoalsCommonActions emptyGoals={!hasGoals} contextCompact={Boolean(selectedDemandId)} onReturnToCommon={() => setSelectedDemand(null)} />
      </header>
      {!tickets ? <header className="goals-toolbar">
        {showCollectionTools ? <>{search}
        <button ref={filterRef} type="button" className={`small-button${appliedFilters.length ? ' small-button--active' : ''}`} aria-label="Goal filters" aria-expanded={filtersOpen} aria-controls="goals-filters" onClick={() => setFiltersOpen(!filtersOpen)}><ThemeActionAdjustIcon size={13} /><span>Filter</span>{appliedFilters.length ? <span>{appliedFilters.length}</span> : null}</button></> : null}
        {viewSwitch}
        {hasGoals && !selectedDemandId ? <Button type="button" className={compactGoals ? 'small-button--active' : ''}
          aria-label="Compact goals" aria-pressed={compactGoals} onClick={toggleCompactGoals}>
          <ThemeLayoutRows4Icon size={14} aria-hidden="true" />Compact
        </Button> : null}
        {view === 'board' && hasGoals ? <GoalBoardWorkflow groups={workflowGroups} selected={stageFilter} compact={compactGoals}
          onSelect={value => setStageFilter(current => current === value ? null : value)} /> : null}
      </header> : null}
      {!tickets && showCollectionTools && filtersOpen ? <div id="goals-filters" className="goals-filters" aria-label="Filter goals">
        <label>Work status<SelectionField label="Filter work status" value={statusFilter} onValueChange={value => setStatusFilter(value as typeof statusFilter)} options={[{ value: 'all', label: 'All statuses' }, ...DEMAND_STATUS_IDS.map(value => ({ value, label: DEMAND_STATUS_LABELS[value] }))]} /></label>
        <label>Project<SelectionField label="Filter project" value={projectFilter} onValueChange={setProjectFilter} options={[{ value: 'all', label: 'All projects' }, ...(projectFilter !== 'all' && !projects.some(project => project.id === projectFilter) ? [{ value: projectFilter, label: 'Project unavailable', disabled: true }] : []), ...projects.map(project => ({ value: project.id, label: project.name }))]} /></label>
        <label>Routing<SelectionField label="Filter routing" value={routingFilter} onValueChange={value => setRoutingFilter(value as typeof routingFilter)} options={[{ value: 'all', label: 'All routing' }, { value: 'unassigned', label: 'Needs routing' }, { value: 'assigned', label: 'Assigned' }]} /></label>
        <label>Assignee<SelectionField label="Filter assignee" value={assigneeFilter} onValueChange={setAssigneeFilter} options={[{ value: 'all', label: 'Any assignee' }, ...assigneeIds.map(value => ({ value, label: assigneeName(value) }))]} /></label>
      </div> : null}
      {!tickets && showCollectionTools && appliedFilters.length ? <div className="goals-filter-chips">{appliedFilters.map((filter) => <button type="button" key={filter.label} onClick={filter.clear} aria-label={`Clear ${filter.label} filter`}>{filter.label}<ThemeActionClearIcon size={11} /></button>)}<button type="button" className="goals-filter-chips__clear" data-goal-clear-all onClick={clearConditions}>Clear all</button></div> : null}
      {creation ? <div className="goals-service goals-creation" role="status" data-direct-goal-id={creation.id}>
        {creation.pending ? creation.phase === 'save' ? 'Saving goal…' : 'Goal saved. Preparing its discussion…' : creation.phase === 'save' ? creation.notSaved ? 'The goal is not saved. Save this same goal to continue.' : 'Goal save is unconfirmed. Read this same goal before continuing.' : 'Goal saved. Its discussion is unconfirmed; the original workface is kept.'}
        {creation.error ? <><span>{creation.error}</span><Button type="button" variant="primary" onClick={() => void (creation.notSaved ? saveDirectGoal() : retryDirectGoal())}>{creation.phase === 'save' ? creation.notSaved ? 'Save this goal' : 'Read goal again' : 'Retry goal discussion'}</Button></> : null}
      </div> : null}
      {tickets ? <GoalActiveTickets search={search} viewSwitch={viewSwitch} demands={demands} project={ticketProject} onProjectChange={setTicketProject} query={ticketQuery}
        onOpen={(trigger, resultId) => {
          selectedRowRef.current = trigger
          if (resultId) setSelectedDemand(resultId, 'results')
        }}
        onShowGoals={() => { setView('list'); queueMicrotask(() => surfaceRef.current?.querySelector<HTMLButtonElement>('[data-surface-mode="list"]')?.focus()) }}
        onClearConditions={() => { setTicketQuery(''); setTicketProject('all'); searchRef.current?.focus() }} /> : <>
        <div ref={collectionRef} className={`goals-collection goals-collection--${view}`} data-goals-density={compactGoals ? 'compact' : 'regular'} role="region" aria-label="Global goals" onScroll={event => {
          const scroller = event.currentTarget
          if (scroller.scrollTop > 0 && shownHistory.length < history.length && scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 100) loadHistory()
        }}>
          <GoalsCollectionBody view={view} groups={groups} columns={columns} hasGoals={hasGoals} hasMatches={visibleDemands.length > 0} hasHistory={history.length > 0} query={query} filterCount={appliedFilters.length} hideStart={creation?.phase === 'save' && !creation.notSaved} onClearConditions={clearConditions} renderRow={renderRow} />
          {history.length ? <section className="goals-history" aria-labelledby="goals-history-heading">
            <header><h2 id="goals-history-heading">History</h2><span>{shownHistory.length} of {history.length}</span></header>
            {shownHistory.map(renderRow)}
            {shownHistory.length < history.length ? <button className="small-button" type="button" onClick={loadHistoryFromButton}>{shownHistory.length ? 'Load more history' : 'Show goal history'}</button> : null}
          </section> : null}
        </div>
        {hasGoals ? <footer className="goals-footer"><span>{visibleDemands.length} current {visibleDemands.length === 1 ? 'goal' : 'goals'}{history.length ? ` · ${history.length} in history` : ''}</span></footer> : null}
      </>}
    </div>
    {selectedDemand ? <GoalDetail
      key={selectedDemand.id}
      demand={selectedDemand}
      closeoutAction={closeoutAction(selectedDemand)}
      freshness={freshness.get(selectedDemand.id)}
      acknowledgementFeedback={acknowledgementFeedback[selectedDemand.id] ?? EMPTY_GOAL_ACKNOWLEDGEMENT}
      onAcknowledgementFeedbackChange={(patch) => setAcknowledgementFeedback(current => ({ ...current, [selectedDemand.id]: { ...(current[selectedDemand.id] ?? EMPTY_GOAL_ACKNOWLEDGEMENT), ...patch } }))}
      onClose={closeDetail}
      onOpenMote={() => void openMote(selectedDemand.id)}
      onGrill={() => void openMote(selectedDemand.id, 'grill')}
      onGrounding={target => openMote(selectedDemand.id, 'grounding', target)}
      onPlan={() => void openMote(selectedDemand.id, 'plan')}
      motePending={selectedMotePending === 'closeout' ? null : selectedMotePending ?? null}
      moteError={selectedMoteError && selectedMoteError.mode !== 'closeout' ? { mode: selectedMoteError.mode, message: selectedMoteError.message } : null}
      onRetryMote={() => { const mode = moteErrors[selectedDemand.id]?.mode; void openMote(selectedDemand.id, mode === 'open' ? undefined : mode) }}
      queue={queue}
      onOpenGoal={setSelectedDemand}
    /> : selectedDemandId ? <aside className="goals-detail"><button className="small-button" onClick={closeDetail}>Back to goals</button><p className="goals-service">The selected goal is not available yet. Its identity is kept while recovery continues.</p></aside> : null}
    </div>
  </section>
}
