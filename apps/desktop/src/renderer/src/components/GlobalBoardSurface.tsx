import { demandAgentReferenceKey, demandAgentReferenceLabel, mergeDemandAgentReferences } from '@agentmux/demand/relations'
import { SearchInput } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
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
import type { GoalDiscussionTaskMode } from '../lib/goal-discussion-request'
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
const historyPageSize = 20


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
  const [historyLimit, setHistoryLimit] = useState(() => resolveGoalsPreferences(config?.goals).showFinished ? historyPageSize : 0)
  const [moteErrors, setMoteErrors] = useState<Record<string, { message: string; mode: 'open' | GoalDiscussionTaskMode }>>({})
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
    const normalized = query.trim().toLocaleLowerCase()
    return projectedDemands.filter(demand => {
      const matchesQuery = !normalized || `${demand.title} ${demand.description} ${demand.projectName ?? ''}`.toLocaleLowerCase().includes(normalized)
      const matchesRouting = routingFilter === 'all' || (routingFilter === 'unassigned' ? !demand.projectId || !demand.assigneeSessionIds?.length : Boolean(demand.projectId && demand.assigneeSessionIds?.length))
      return matchesQuery && (statusFilter === 'all' || demand.status === statusFilter) && (projectFilter === 'all' || demand.projectId === projectFilter) && matchesRouting && (assigneeFilter === 'all' || demand.assigneeSessionIds?.some(ref => demandAgentReferenceKey(ref) === assigneeFilter))
    })
  }, [assigneeFilter, projectFilter, query, routingFilter, statusFilter, projectedDemands])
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
  const visibleDemands = stageFilter ? groups[0]?.goals ?? [] : filteredDemands
  const history = useMemo(() => (stageFilter ? allGroups.find(group => group.stage === stageFilter)?.goals ?? [] : scopedDemands)
    .filter(goal => freshness.get(goal.id)?.stage === 'history'), [allGroups, freshness, scopedDemands, stageFilter])
  const firstHistoryPage = stageFilter === 'finished' || statusFilter === 'done' || statusFilter === 'cancelled' || query.trim() ? historyPageSize : 0
  const shownHistory = useMemo(() => history.slice(0, Math.max(historyLimit, firstHistoryPage)), [history, historyLimit, firstHistoryPage])
  function loadHistory() { setHistoryLimit(limit => Math.min(history.length, Math.max(limit, firstHistoryPage) + historyPageSize)) }
  function loadHistoryFromButton() {
    const first = history[shownHistory.length]
    loadHistory()
    if (first) requestAnimationFrame(() => surfaceRef.current?.querySelector<HTMLElement>(`[data-demand-id="${CSS.escape(first.id)}"]`)?.focus())
  }
  const columns = useMemo(() => goalBoardColumns(visibleDemands, statusFilter), [visibleDemands, statusFilter])
  const summaryGroups = defaultGroups.filter(group => group.stage !== 'finished')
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
    setSelectedDemand(null)
    requestAnimationFrame(() => {
      const { mainSurface, selectedDemandId: currentGoal } = useAppStore.getState()
      if (mainSurface !== 'board' || currentGoal !== null) return
      const surface = surfaceRef.current
      const restoredAction = actionId ? surface?.querySelector<HTMLElement>(`[data-goal-next-entry="${CSS.escape(actionId)}"]`) : null
      const restored = row?.isConnected ? row : restoredAction ?? (rowId ? surface?.querySelector<HTMLElement>(`[data-demand-id="${CSS.escape(rowId)}"]`) : null)
      if (restored) restored.focus()
      else newGoalRef.current?.focus()
    })
  }
  async function openMote(demandId: string, mode?: GoalDiscussionTaskMode) {
    if (moteRequests.current.has(demandId)) return
    moteRequests.current.add(demandId); setMotePending(current => ({ ...current, [demandId]: mode ?? 'open' }))
    try {
      const tabId = mode ? await requestDemandPmoTask(demandId, mode) : await openDemandPmo(demandId)
      if (tabId && mode !== 'closeout') requestPmoTeamsTopicFloatingOpen({ targetTabId: tabId })
      setMoteErrors(current => { const next = { ...current }; delete next[demandId]; return next })
    } catch (error) { setMoteErrors(current => ({ ...current, [demandId]: { mode: mode ?? 'open', message: error instanceof Error ? error.message : String(error) } })) }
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
    return <GoalCloseoutHandoff goalId={demand.id} delivery={demand.closeoutHandoff?.delivery} pending={Boolean(motePending[demand.id])}
      error={moteErrors[demand.id]?.mode === 'closeout' ? moteErrors[demand.id]?.message : undefined} compact={compact} {...(tone ? { tone } : {})}
      onHandoff={() => void openMote(demand.id, 'closeout')} onOpen={() => void openMote(demand.id)} />
  }
  function rowAction(demand: DemandProjection, fact: GoalNextStepFact, compact = false) {
    const action = fact.action
    const tone = fact.stage === 'you' ? 'you' : fact.stage === 'attention' ? 'attention' : undefined
    const entry = (label: string, compactLabel: string, icon: 'review' | 'tickets' | 'refresh') => {
      const Icon = icon === 'review' ? ReviewActionIcon : icon === 'tickets' ? ThemeObjectListIcon : RefreshActionIcon
      return <div className="goal-next-action" data-goal-action-tone={tone}>
        <Button type="button" data-goal-next-entry={demand.id} title={compact ? label : undefined} aria-label={compact ? label : undefined} onClick={event => {
          selectedRowRef.current = event.currentTarget
          setSelectedDemand(demand.id, acknowledgementFailed(demand.id) ? undefined : goalReadingTarget(action))
        }}>{compact ? <><Icon size={12} aria-hidden="true" /><span className="goal-next-action__label">{compactLabel}</span></> : label}</Button>
      </div>
    }
    if (acknowledgementFailed(demand.id)) return entry('Check acknowledgement', 'Check', 'refresh')
    if (action === 'answer') return entry('Decide', 'Decide', 'review')
    if (action === 'assign') return entry('Review assignment', 'Assign', 'tickets')
    if (action === 'handoff' && compact && !demand.closeoutHandoff && !moteErrors[demand.id] && !motePending[demand.id])
      return entry('Review handoff', 'Handoff', 'review')
    if (action === 'handoff') return closeoutAction(demand, action, compact, tone)
    if (action === 'clarify') return entry('Clarify goal', 'Clarify', 'review')
    if (action === 'inspect-loop') return entry('Review delivery', 'Delivery', 'refresh')
    if (action === 'inspect-work') return entry('View original work', 'View work', 'tickets')
    if (action === 'verify-scope') return entry('Check coverage', 'Coverage', 'review')
    if (action === 'review-results' && fact.mark === 'unknown') return entry('Review missing evidence', 'Evidence', 'review')
    if (action === 'review-results' || action === 'review-proposal')
      return entry(action === 'review-results' ? 'Review results' : 'Review proposal', action === 'review-results' ? 'Review' : 'Proposal', 'review')
    if (action === 'view-ready') return entry('View ready Tickets', 'Tickets', 'tickets')
    return null
  }
  function renderRow(demand: DemandProjection) {
    const fact = goalNextStepFact(demand, retainedStarts[demand.id])
    return <GoalRow key={demand.id} board={view === 'board'} demand={demand} fact={fact}
      nextAction={rowAction(demand, fact, compactGoals)} showAction={!selectedDemandId} freshness={freshness.get(demand.id)} selected={demand.id === selectedDemandId} acknowledgementFailed={acknowledgementFailed(demand.id)} stageChanged={changedStages.has(demand.id)} selectedSessionId={selectedSessionId} compact={compactGoals || Boolean(selectedDemandId)} onSelect={(row, section) => { selectedRowRef.current = row; setSelectedDemand(demand.id, section) }} />
  }

  const search = <SearchInput className="goals-search" ref={searchRef} aria-label={tickets ? 'Search tickets' : 'Search goals'} placeholder={tickets ? 'Search…' : 'Search goals…'}
          clearLabel="Clear search" value={tickets ? ticketQuery : query} onValueChange={tickets ? setTicketQuery : setQuery} />
  const viewSwitch = !selectedDemandId ? <SurfaceModeSwitch value={view} onChange={setView} active ariaLabel="Goal view" options={[{ value: 'list', label: <ThemeObjectListIcon size={14} />, ariaLabel: 'List view' }, { value: 'board', label: <ThemeLayoutColumns3Icon size={14} />, ariaLabel: 'Board view' }, { value: 'tickets', label: 'Tickets' }]} /> : null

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
      <header className="goals-page-header">
        {hasGoals && !selectedDemandId ? <img className="goals-page-header__art" src={goalsHeaderArtUrl} alt="" aria-hidden="true" width={139} height={96} draggable={false} onError={event => { event.currentTarget.hidden = true }} /> : null}
        <div className="goals-page-header__title"><span className="goals-page-header__mark" aria-hidden="true"><ThemeObjectGoalIcon size={16} /></span><h1>{hasGoals || tickets ? 'Goals' : 'No goals yet'}</h1></div>
        {hasGoals && view === 'list' ? <p className="goals-page-header__summary" aria-live="polite">{summaryGroups.map(group => group.stage === 'you'
          ? <button key={group.stage} type="button" data-goal-summary-stage="you" aria-pressed={stageFilter === 'you'}
              onClick={() => setStageFilter(current => current === 'you' ? null : 'you')}>{goalGroupSummary(group.stage, group.goals.length)}</button>
          : <span key={group.stage} data-goal-summary-stage={group.stage}>{goalGroupSummary(group.stage, group.goals.length)}</span>)}
          {!summaryGroups.some(group => group.stage === 'you') ? <span data-goal-summary-clear>Nothing waits on you</span> : null}</p> : null}
        <div className="goals-page-header__actions">
          <GlobalGoalPatrolControl hasGoals={hasGoals} />
          <button ref={newGoalRef} type="button" className={selectedDemandId ? 'small-button' : 'primary-button'} aria-label="New Goal" aria-describedby="goals-create-effect" data-new-goal disabled={Boolean(creation)} onClick={createGoal}><ThemeActionCreateIcon size={14} />New Goal<span id="goals-create-effect" className="goals-visually-hidden">Draft + discussion</span></button>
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
        {view === 'board' && hasGoals ? <GoalBoardWorkflow groups={workflowGroups} selected={stageFilter} compact={compactGoals}
          onSelect={value => setStageFilter(current => current === value ? null : value)} /> : null}
        <div className={`goals-collection goals-collection--${view}`} data-goals-density={compactGoals ? 'compact' : 'regular'} role="region" aria-label="Global goals" onScroll={event => {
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
      onGrounding={() => void openMote(selectedDemand.id, 'grounding')}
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
