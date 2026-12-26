import { goalTicketFindings } from '@agentmux/demand/goal-grounding'
import type { GoalFreshness } from '../lib/goal-freshness'
import { GoalFreshnessBanner } from './GoalFreshness'
import { GoalClosure } from './GoalClosure'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { GoalDecision } from './GoalDecision'
import { Button } from '@agentmux/client-ui/components/Button'
import { deriveObjectId } from '@agentmux/identity'
import { goalConclusion, goalWorkEnded, isCurrentGroundingAccepted } from '@agentmux/demand/goals'
import { demandPatrolByRequest } from '@agentmux/demand/goal-patrol'
import { demandExecutionReferences } from '@agentmux/demand/responsibility'
import { GoalReadingOutline, type GoalReadingSection } from './GoalReadingOutline'
import * as Menu from './DropdownMenu'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { pendingGoalDeletion, selectGoalDeletionKey, useAppStore } from '../store'
import { goalNeedsCloseout, type DemandProjection } from '../lib/global-demand-board'
import { ComposerTextarea } from '@agentmux/client-ui/input'
import { GoalCommonProperties, GoalProperties } from './GoalProperties'
import { GoalWorkArea } from './GoalWorkArea'
import { GoalReviewer } from './GoalCloseoutHandoff'
import { GoalOutcome, GoalOwner } from './GoalOutcome'
import { GoalIntent } from './GoalIntent'
import { ConfirmationDialog } from './ConfirmationDialog'
import { goalAgentPresentation, type GoalAgentRole } from '../lib/goal-agent-selection'
import { agentSessionPresentationIndex } from '../lib/session-presentation'
import { GoalAgentPicker } from './GoalAgentPicker'
import { GoalExecution } from './GoalExecution'
import { GoalPlanGraph, goalPlanDeliveries, goalPlanProjection, type GoalPlanReveal } from './GoalPlanGraph'
import { GoalPlanRequest } from './GoalPlanRequest'
import { GoalSupervisorRail, type GoalCoordinationReveal } from './GoalSupervisorRail'
import type { GoalTimelineOriginal } from './GoalExecutionTimeline'
import type { RequestGoalVerification } from '../lib/goal-discussion-request'
import { useGoalDiscussionRecipient } from '../lib/goal-discussion-recipient'
import { editGoalDraft, saveGoalDrafts } from '../lib/goal-edit-drafts'
import { GoalActivity } from './GoalActivity'
import { GoalAcknowledgementRecovery, GoalAlignment, type GoalAcknowledgementFeedback } from './GoalAlignment'
import { goalHasOriginalWork, goalNextStepFact, goalReadingTarget, goalReadyTickets } from '../lib/goal-presentation'
import { GOAL_GROUP_LABELS, GoalStageMark } from '../lib/goal-groups'
import type { GoalQueuePosition } from '../lib/goal-navigation'
import type { GoalStage } from '../lib/goal-presentation'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { desktopPresentationCommitted } from '../lib/desktop-presentation'
import { api } from '../lib/api'
import { applyGoalDelegationResult, beginGoalDelegationRead, refreshGoalDelegations } from '../lib/goal-delegation-work'
import '../styles/goal-reading.css'

const ThemeNavigationBackIcon = semanticIconComponent('navigation.back')
const ThemeActionMoreIcon = semanticIconComponent('action.more')
const ThemeActionRemoveIcon = semanticIconComponent('action.remove')
const ThemeNavigationForwardIcon = semanticIconComponent('navigation.forward')
const ThemeNavigationDisclosureIcon = semanticIconComponent('navigation.disclosure')
const DiscussionIcon = semanticIconComponent('object.agent-messaging')
const ThemeDoneIcon = semanticIconComponent('status.completed')
const QUEUE_NAMES: Record<GoalStage, string> = { you: 'needs you', attention: 'needs attention', define: 'needs defining', agents: 'is with agents', unknown: 'is unknown', finished: 'is finished' }
const SupervisorPaneIcon = semanticIconComponent('layout.open-right')
const CopyLinkIcon = semanticIconComponent('action.copy-address')

const draftNames = new Intl.ListFormat('en-GB', { type: 'conjunction' })

export function GoalDetail({ demand, closeoutAction, freshness, onClose, onOpenMote, onGrill, onGrounding, onPlan, acknowledgementFeedback, onAcknowledgementFeedbackChange, motePending = null, moteError, onRetryMote, queue = null, onOpenGoal }: { closeoutAction?: ReactNode; freshness?: GoalFreshness | undefined; queue?: GoalQueuePosition | null; onOpenGoal?: (id: string) => void; demand: DemandProjection; onClose: () => void; onOpenMote: () => void; onGrill: () => void; onGrounding: RequestGoalVerification; onPlan: () => void; acknowledgementFeedback: GoalAcknowledgementFeedback; onAcknowledgementFeedbackChange: (patch: Partial<GoalAcknowledgementFeedback>) => void; motePending?: 'open' | 'grill' | 'grounding' | 'plan' | null; moteError: { message: string; mode: 'open' | 'grill' | 'plan' } | null; onRetryMote: () => void }) {
  const updateDemand = useAppStore((state) => state.updateDemand)
  const deleteDemand = useAppStore((state) => state.deleteDemand)
  const draft = useAppStore(useShallow(state => { const drafts = state.goalEditDrafts[demand.id]; return { title: drafts?.title, description: drafts?.description, tags: drafts?.tags, reviews: Boolean(drafts?.planReviews) } }))
  const retainedStart = useAppStore(state => state.goalFiniteStartIntents[demand.id])
  const title = draft?.title?.value ?? demand.title, description = draft?.description?.value ?? demand.description
  const titleDirty = Boolean(draft?.title), descriptionDirty = Boolean(draft?.description)
  const failedPatch = useRef<Parameters<typeof updateDemand>[1]>({})
  const [saveError, setSaveError] = useState<string | null>(null)
  const [deleteRequested, setDeleteRequested] = useState<DemandProjection | null>(null)
  const deletionKey = selectGoalDeletionKey(demand)
  const deletion = useAppStore(state => state.goalDeletions[deletionKey(state.goalDeletions)])
  const deletionUnresolved = pendingGoalDeletion(deletion)
  const discarded = deleteRequested ? (['title', 'description', 'tags'] as const).filter(field => draft[field]) : []
  const actionsRef = useRef<HTMLButtonElement>(null)
  const deliveryMenuTrigger = useRef<HTMLButtonElement>(null)
  const chosenDelivery = useRef(false)
  const detailRef = useRef<HTMLElement>(null)
  const teamRef = useRef<HTMLElement>(null)
  const teamRegionId = useId()
  const overviewRef = useRef<HTMLElement>(null)
  const planRef = useRef<HTMLDivElement>(null)
  const planningControls = useRef<HTMLDivElement>(null)
  const resultsRef = useRef<HTMLDivElement>(null)
  const executionRef = useRef<HTMLElement>(null)
  const [inspectorRole, setInspectorRole] = useState<GoalAgentRole | 'assign-and-request' | null>(null)
  const activityRef = useRef<HTMLDivElement>(null)
  const [showSupervisor, setShowSupervisor] = useState(false)
  const [planReveal, setPlanReveal] = useState<GoalPlanReveal | null>(null)
  const [timelineReading, setTimelineReading] = useState<{
    kind: 'confirmation'; restoreFocus: () => void
  } | { kind: 'coordination'; reveal: GoalCoordinationReveal; restoreFocus: () => void } | null>(null)
  const readingJump = useRef<{ top: number; target: HTMLElement } | null>(null)
  const fact = useMemo(() => goalNextStepFact(demand, retainedStart), [demand, retainedStart])
  // Keep the original keyed review (and any open drafts) mounted as priority changes.
  const resultsFirst = Boolean(demand.grounding && demand.alignment?.revision === demand.grounding.alignmentRevision &&
    (fact.action === 'review-results' || fact.action === 'verify-scope' ||
      !demand.plan?.nodes.length && isCurrentGroundingAccepted(demand.alignment, demand.grounding)))
  const definitionInBrief = !demand.plan && !demand.grounding
  const firstSection = resultsFirst ? 'results' : demand.plan?.nodes.length ? 'plan' : 'overview'
  const [readingSection, setReadingSection] = useState<GoalReadingSection>(firstSection)
  const refreshDemand = useAppStore(state => state.refreshDemand)
  async function confirmDelete() {
    setDeleteRequested(null)
    if (!deleteRequested || deletionUnresolved) return
    const closed = await deleteDemand(deleteRequested.id, deleteRequested)
    if (closed && useAppStore.getState().selectedDemandId === null) onClose()
  }
  function checkDeletion() {
    if (deletion?.phase === 'unknown') return useAppStore.getState().checkGoalDeletion(demand.id, deletion.requestId)
  }
  const [activityIssue, setActivityIssue] = useState<string>()
  const [activityRetry, retryActivity] = useState(0)
  const partialActivity = demand.activityScope === 'latest'
  useEffect(() => {
    if (!partialActivity) return
    let current = true
    setActivityIssue(undefined)
    void refreshDemand(demand.id).catch(error => {
      if (current) setActivityIssue(error instanceof Error ? error.message : String(error))
    })
    return () => { current = false }
  }, [activityRetry, demand.id, partialActivity, refreshDemand])
  const hasActivity = Boolean(demand.activities?.length || demand.decisions?.length)
  const hasExecution = (!goalConclusion(demand).closed && !goalWorkEnded(demand.status)) || retainedStart !== undefined || goalHasOriginalWork(demand)
    || Boolean(demand.delegationObservationIssue || demand.delegationReadCut && demand.delegationReadCut.goalUpdatedAt < demand.updatedAt)
  const reportId = demand.grounding?.submissionId
  const visibleSection = (readingSection === 'results' && !reportId || readingSection === 'activity' && !hasActivity || readingSection === 'execution' && !hasExecution) ? 'plan' : readingSection
  const toolbarRef = useRef<HTMLElement>(null)
  const supervisorToggle = useRef<HTMLButtonElement>(null)
  const previousReadingTop = useRef<number | null>(null)
  const readingEntry = useAppStore(state => state.goalReadingEntry)
  const revealedEntry = useRef<string | null>(null)
  const [copied, setCopied] = useState<'goal' | 'plan' | null>(null)
  const [copyIssue, setCopyIssue] = useState<string | null>(null)
  const [fullBrief, setFullBrief] = useState(false)
  const [intentEditing, setIntentEditing] = useState(descriptionDirty)
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current, detail = detailRef.current
    if (!detail || !toolbar) return
    const updateOffsets = () => {
      detail.style.setProperty('--goal-detail-toolbar-height', `${toolbar.offsetHeight}px`)
      detail.style.setProperty('--goal-detail-reading-offset', `${toolbar.offsetHeight + 12}px`)
      if (supervisorToggle.current && getComputedStyle(supervisorToggle.current).display === 'none') setShowSupervisor(false)
    }
    updateOffsets()
    const observer = new ResizeObserver(updateOffsets)
    observer.observe(detail)
    observer.observe(toolbar)
    return () => observer.disconnect()
  }, [demand.id])
  useLayoutEffect(() => {
    if (!showSupervisor && previousReadingTop.current !== null && detailRef.current) {
      detailRef.current.scrollTop = previousReadingTop.current
      previousReadingTop.current = null
    }
  }, [showSupervisor])
  function revealSection(section: HTMLElement | null, focus = true) {
    const detail = detailRef.current
    if (!detail || !section) return
    if (section === activityRef.current) {
      const history = section.querySelector<HTMLDetailsElement>('.goal-history')
      if (history) history.open = true
    }
    if (section === planRef.current) {
      const disclosure = section.querySelector<HTMLDetailsElement>('.goal-plan-disclosure')
      if (disclosure) disclosure.open = true
    }
    const destination = section.closest<HTMLElement>('[data-goal-reading-section]')?.dataset.goalReadingSection as GoalReadingSection | undefined
    if (destination) setReadingSection(destination)
    if (focus) useAppStore.setState({ goalReadingEntry: null })
    const margin = Number.parseFloat(getComputedStyle(section).scrollMarginTop) || 0
    const top = detail.scrollTop + section.getBoundingClientRect().top - detail.getBoundingClientRect().top - margin
    // Preserve the goal title and progress when the first report already fits below them.
    const keepTitle = resultsFirst && destination === 'results' && top + Math.min(section.offsetHeight, 300) < detail.clientHeight - margin
    detail.scrollTop = keepTitle ? 0 : Math.max(0, top)
    readingJump.current = destination ? { top: detail.scrollTop, target: section } : null
    if (focus) section.focus({ preventScroll: true })
  }
  function revealWork(section: HTMLElement | null, focus = true) {
    if (!showSupervisor) { revealSection(section, focus); return }
    previousReadingTop.current = null
    setShowSupervisor(false)
    requestAnimationFrame(() => revealSection(section, focus))
  }
  function currentReport() {
    return resultsRef.current?.querySelector<HTMLElement>('[data-goal-grounding-submission]') ?? null
  }
  function revealGoalReview(definition: boolean) {
    const section = resultsRef.current
    const clarification = definition && section?.querySelector<HTMLElement>('[data-goal-clarification]')
    if (clarification) { revealWork(clarification); return }
    const details = definition ? section?.querySelector<HTMLDetailsElement>('.goal-review__disclosure') : null
    if (details) details.open = true
    const report = definition ? null : currentReport()
    revealWork(report ?? section)
  }
  function revealOriginalWork(source: { kind: 'start' | 'delegation' | 'patrol'; operationId: string }, readRecord = false) {
    const operation = CSS.escape(source.operationId)
    const detail = detailRef.current
    const pending = source.kind === 'start' ? detail?.querySelector<HTMLElement>(`[data-goal-retained-operation="${operation}"]`) : null
    const record = detail?.querySelector<HTMLElement>(`[data-goal-work-kind="${source.kind}"][data-goal-work-operation="${operation}"]`)
    const original = readRecord ? record ?? pending : pending ?? record
    if (!original) return false
    if (source.kind === 'patrol') {
      revealSupervisor(true, original)
      return true
    }
    for (let ancestor = original.parentElement; ancestor && ancestor !== executionRef.current; ancestor = ancestor.parentElement) {
      if (ancestor instanceof HTMLDetailsElement) ancestor.open = true
    }
    revealWork(original)
    return true
  }
  function revealSupervisor(focus = true, target = teamRef.current) {
    const side = teamRef.current
    const detail = detailRef.current
    if (!side || !detail || !target) return
    const narrow = supervisorToggle.current && getComputedStyle(supervisorToggle.current).display !== 'none'
    if (narrow) {
      if (!showSupervisor) previousReadingTop.current = detail.scrollTop
      setShowSupervisor(true)
    }
    useAppStore.setState({ goalReadingEntry: null })
    const reveal = () => {
      if (narrow) {
        detail.scrollTop = target === side ? 0 : Math.max(0, detail.scrollTop + target.getBoundingClientRect().top
          - detail.getBoundingClientRect().top - (toolbarRef.current?.offsetHeight ?? 0) - 12)
      } else if (target !== side) {
        const bounds = target.getBoundingClientRect(), viewport = side.getBoundingClientRect()
        if (bounds.top < viewport.top || bounds.bottom > viewport.bottom)
          side.scrollTop += bounds.top - viewport.top - 12
      }
      if (focus) target.focus({ preventScroll: true })
    }
    if (narrow && !showSupervisor) requestAnimationFrame(reveal)
    else reveal()
  }
  function revealTimelineRecord(source: GoalTimelineOriginal, restoreFocus: () => void) {
    if (source.kind === 'confirmation') {
      if (demand.alignment?.revision !== source.revision || demand.alignment.confirmedAt !== source.at || !resultsRef.current) return false
      setTimelineReading({ kind: 'confirmation', restoreFocus })
      revealGoalReview(true)
      return true
    }
    if (source.kind === 'coordination') {
      if (!teamRef.current) return false
      setTimelineReading({ kind: 'coordination', reveal: { key: source.key, focus: target => revealSupervisor(true, target) }, restoreFocus })
      return true
    }
    return revealOriginalWork(source, source.kind === 'start')
  }
  function returnToTimeline() {
    previousReadingTop.current = null
    setShowSupervisor(false)
    setReadingSection('plan')
    setTimelineReading(null)
    if (timelineReading) requestAnimationFrame(timelineReading.restoreFocus)
  }
  function revealPlanningControls() {
    const target = planningControls.current
    const actions = target?.querySelector('details')
    if (actions) actions.open = true
    revealSupervisor(true, target)
  }
  function revealAttempt(nodeId: string, operationId: string, trigger: HTMLButtonElement, reviewDelivery = false) {
    previousReadingTop.current = null
    setShowSupervisor(false)
    readingJump.current = null
    setReadingSection('plan')
    setPlanReveal({ target: { nodeId, attemptId: operationId }, trigger, reviewDelivery,
      ...(showSupervisor ? { restore: () => revealSupervisor(false) } : {}) })
  }
  useLayoutEffect(() => {
    const detail = detailRef.current
    if (!detail || showSupervisor) return
    let frame: number | null = null
    const roots = resultsFirst
      ? [currentReport(), planRef.current, overviewRef.current, executionRef.current, activityRef.current]
      : [planRef.current, overviewRef.current, currentReport(), executionRef.current, activityRef.current]
    function updateReadingSection() {
      frame = null
      const jump = readingJump.current
      const viewport = detail!.getBoundingClientRect()
      const focused = detail!.ownerDocument.activeElement
      if (focused && planRef.current?.contains(focused) && focused !== planRef.current) {
        const bounds = focused.getBoundingClientRect()
        if (bounds.bottom >= viewport.top + (toolbarRef.current?.offsetHeight ?? 0) && bounds.top < viewport.bottom) {
          readingJump.current = null
          setReadingSection('plan')
          return
        }
      }
      if (jump?.top === detail!.scrollTop && jump.target.isConnected) return
      if (!viewport.height) return
      // A late layout change can shift the scroll offset, especially near the end
      // of a short report. Keep the reader's focused heading while it is visible.
      if (jump && jump.target === detail!.ownerDocument.activeElement) {
        const { top } = jump.target.getBoundingClientRect()
        if (top >= viewport.top && top < viewport.bottom) return
      }
      readingJump.current = null
      const sections = roots.filter((section): section is HTMLElement => Boolean(section))
      if (!sections.length) return
      const margin = Number.parseFloat(getComputedStyle(sections[0]!).scrollMarginTop) || 0
      const readingLine = viewport.top + margin + 2
      const positions = sections.map(section => ({ id: section.dataset.goalReadingSection as GoalReadingSection, top: section.getBoundingClientRect().top }))
      const passed = positions.filter(section => section.top <= readingLine)
      const latestTop = Math.max(...passed.map(section => section.top))
      // When anchors align, keep the one the reader explicitly selected.
      const currentRow = passed.filter(section => Math.abs(section.top - latestTop) <= 2)
      const tail = positions.at(-1)
      const atEnd = detail!.scrollHeight > detail!.clientHeight && detail!.scrollHeight - detail!.scrollTop - detail!.clientHeight <= 2
      setReadingSection(current => atEnd && tail && tail.top < viewport.bottom ? tail.id
        : currentRow.find(section => section.id === current)?.id ?? currentRow[0]?.id ?? firstSection)
    }
    function scheduleReadingSection() { if (frame === null) frame = requestAnimationFrame(updateReadingSection) }
    scheduleReadingSection()
    detail.addEventListener('focusin', scheduleReadingSection)
    detail.addEventListener('scroll', scheduleReadingSection, { passive: true })
    const observer = new ResizeObserver(scheduleReadingSection)
    observer.observe(detail)
    for (const section of roots) if (section) observer.observe(section)
    return () => {
      detail.removeEventListener('focusin', scheduleReadingSection)
      detail.removeEventListener('scroll', scheduleReadingSection)
      observer.disconnect()
      if (frame !== null) cancelAnimationFrame(frame)
    }
  }, [demand.id, showSupervisor, hasActivity, hasExecution, reportId, firstSection, resultsFirst])
  useLayoutEffect(() => {
    if (!readingEntry || readingEntry.phase !== 'ready' || !readingEntry.section || readingEntry.goalId !== demand.id || revealedEntry.current === readingEntry.token) return
    const state = useAppStore.getState()
    if (state.mainSurface !== 'board' || state.selectedDemandId !== demand.id || state.goalReadingEntry?.token !== readingEntry.token) return
    if (readingEntry.runtimeId !== undefined && readingEntry.runtimeId !== demand.address?.runtimeId || readingEntry.namespace !== undefined && readingEntry.namespace !== demand.address?.namespace) return
    if (readingEntry.section !== 'plan') {
      const current = goalNextStepFact(demand, retainedStart)
      if (acknowledgementFeedback.failure || goalReadingTarget(current.action) !== readingEntry.section) return
      revealedEntry.current = readingEntry.token
      const { source } = current
      if (readingEntry.section === 'loop') revealSupervisor(true, teamRef.current?.querySelector<HTMLElement>('.goals-continuation'))
      else if (readingEntry.section === 'work') {
        if (source.kind === 'start' || source.kind === 'delegation' || source.kind === 'patrol') revealOriginalWork(source)
      } else revealGoalReview(readingEntry.section === 'definition')
      return
    }
    if (!planRef.current) return
    revealedEntry.current = readingEntry.token
    if (readingEntry.ticketNodeId) setPlanReveal({ target: { nodeId: readingEntry.ticketNodeId } })
    revealWork(planRef.current, false)
    desktopPresentationCommitted()
  }, [readingEntry, demand.id])
  async function copyLink(kind: 'goal' | 'plan') {
    const link = kind === 'goal' ? demand.address?.goalUrl : demand.address?.planUrl
    if (!link) { setCopyIssue('The original Goal address is not confirmed. Your goal and work are kept.'); return }
    setCopyIssue(null)
    const saved = await copyTextToClipboard(link, error => setCopyIssue(error instanceof Error ? error.message : String(error)))
    if (saved) setCopied(kind)
  }
  async function update(patch: Parameters<typeof updateDemand>[1], expectedUpdatedAt?: number, relationAccess?: Parameters<typeof updateDemand>[4]): Promise<boolean> {
    try { await updateDemand(demand.id, patch, undefined, expectedUpdatedAt, relationAccess); for (const key of Object.keys(patch) as Array<keyof typeof patch>) if (failedPatch.current[key] === patch[key]) delete failedPatch.current[key]; if (!Object.keys(failedPatch.current).length) setSaveError(null); return true }
    catch (error) { if (expectedUpdatedAt !== undefined) throw error; failedPatch.current = { ...failedPatch.current, ...patch }; setSaveError(error instanceof Error ? error.message : String(error)); return false }
  }
  const intentBody = <ComposerTextarea syntax="markdown" aria-label="Goal description" value={description} onValueChange={value => editGoalDraft(demand.id, 'description', value)} onBlur={() => { if (descriptionDirty) void saveGoalDrafts(demand.id, ['description']) }} rows={Math.max(3, Math.min(14, description.split('\n').length + 1))} placeholder="Describe the outcome in your own words…" />
  const recipient = useGoalDiscussionRecipient(demand.id)
  const intent = (lines: number) => <GoalIntent expanded={fullBrief} onExpand={setFullBrief} text={description} lines={lines} editor={intentBody} editing={intentEditing || descriptionDirty} onEditingChange={editing => { setIntentEditing(editing); if (!editing && descriptionDirty) void saveGoalDrafts(demand.id, ['description']) }} />
  const editDrafts = [draft?.title, draft?.description, draft?.tags]
  const draftIssue = editDrafts.find(entry => entry?.issue)?.issue
  const hasEditDraft = editDrafts.some(Boolean)
  const saveFeedback = saveError || draftIssue ? <div className="goals-service" role="status">Changes are not saved. Your draft is kept. <span>{saveError ?? draftIssue}</span><Button type="button" onClick={() => void retrySave()}>Retry save</Button></div> : null
  async function retrySave() {
    await saveGoalDrafts(demand.id)
    if (Object.keys(failedPatch.current).length) await update({ ...failedPatch.current })
  }
  const finished = demand.status === 'done' || demand.status === 'cancelled'
  const chooseSupervisor = !acknowledgementFeedback.failure && (fact.action === 'assign' || Boolean(closeoutAction && !demand.closeoutHandoff && !finished))
  const supervisorAction = demandExecutionReferences(demand).length ? 'inspect' : 'advance'
  async function assignAndRequest(patch: Parameters<typeof updateDemand>[1], expectedUpdatedAt: number) {
    const selected = patch.supervisorSessionId
    if (typeof selected !== 'string') return false
    const candidates = agentSessionPresentationIndex(useAppStore.getState().sessions).get(selected)
    const agent = goalAgentPresentation(candidates ?? [], selected)
    if (!agent || agent.processState !== 'running') return false
    const expectedSupervisor = { hostId: agent.control.hostId, agentSessionId: agent.control.agentSessionId, runId: agent.control.run.runId }
    const operationId = deriveObjectId('goal-assignment-inspection', JSON.stringify([demand.id, expectedUpdatedAt, expectedSupervisor]))
    try {
      const cut = beginGoalDelegationRead()
      const result = await api.demands.delegation('goal.patrol', { goalId: demand.id, operationId, expectedSupervisor, assignAtUpdatedAt: expectedUpdatedAt })
      applyGoalDelegationResult(result, cut)
      if (!demandPatrolByRequest(result.patrols, operationId)) throw new Error('The original assignment and request receipt is unavailable.')
    } catch (error) {
      await refreshGoalDelegations(demand.id)
      if (!demandPatrolByRequest(useAppStore.getState().demands[demand.id]?.patrols, operationId)) throw error
    }
    void useAppStore.getState().refreshDemand(demand.id).catch(error => useAppStore.getState().reportError(error))
    return true
  }
  const projection = useMemo(() => goalPlanProjection(demand, fact), [demand, fact])
  const findings = useMemo(() => {
    const report = demand.grounding
    if (!report || report.acceptedAt != null || report.alignmentRevision !== demand.alignment?.revision ||
      !projection.progress || projection.revision !== demand.plan?.revision) return
    return goalTicketFindings(projection.nodes, report.checks)
  }, [projection, demand.grounding, demand.alignment?.revision, demand.plan?.revision])
  const deliveries = useMemo(() => goalPlanDeliveries(projection), [projection])
  const onlyDelivery = deliveries.length === 1 ? deliveries[0] : undefined
  const currentWork = !acknowledgementFeedback.failure && (fact.source.kind === 'start' || fact.source.kind === 'delegation' || fact.source.kind === 'patrol') ? fact.source : null
  const originalPatrol = currentWork?.kind === 'patrol' ? demandPatrolByRequest(demand.patrols, currentWork.operationId) : undefined
  const parallelReady = currentWork?.kind === 'delegation' ? goalReadyTickets(demand.planState).length : 0
  const currentDelegation = currentWork?.kind === 'delegation'
    ? demand.delegations?.find(attempt => attempt.operationId === currentWork.operationId) : undefined
  const graph = <GoalPlanGraph demand={demand} projection={projection} reveal={planReveal} currentDelegation={currentDelegation} onOpenGoalWork={currentWork ? () => revealOriginalWork(currentWork) : undefined} onOpenTimelineRecord={revealTimelineRecord}
      resultLink={resultsFirst && demand.plan ? <button type="button" className="goal-review-link" onClick={() => revealGoalReview(false)}>
        <ThemeNavigationForwardIcon size={13} aria-hidden="true" />Goal result · {fact.text}
      </button> : null}
      planningLink={!finished ? <Button type="button" onClick={revealPlanningControls}>{demand.plan?.nodes.length ? 'Plan actions' : 'Plan with Supervisor'}<SupervisorPaneIcon size={14} aria-hidden="true" /></Button> : null}
      planLink={demand.address ? <button type="button" className="icon-button goal-plan__copy" title={copied === 'plan' ? 'Plan link copied' : 'Copy plan link'} onClick={() => void copyLink('plan')}>
        {copied === 'plan' ? <ThemeDoneIcon size={15} aria-hidden="true" /> : <CopyLinkIcon size={15} aria-hidden="true" />}
        <span className="goals-visually-hidden">{copied === 'plan' ? 'Plan link copied' : 'Copy plan link'}</span>
      </button> : null} />
  const plan = <div key="plan" ref={planRef} tabIndex={-1} className="goals-detail__plan" data-goal-reading-section="plan" data-goal-reading-id={demand.id} data-goal-reading-runtime={demand.address?.runtimeId} data-goal-reading-namespace={demand.address?.namespace}>
    {demand.plan?.nodes.length ? graph : <details className="goal-plan-disclosure">
      <summary>{navigator.language.startsWith('zh') ? '执行计划与时间线' : 'Execution plan and timeline'}</summary>
      {graph}
    </details>}
  </div>
  const zh = navigator.language.startsWith('zh')
  const stage = acknowledgementFeedback.failure ? 'you' : fact.stage
  const next = acknowledgementFeedback.failure ? 'Acknowledgement unconfirmed' : fact.action === 'answer' ? 'Needs your decision'
    : fact.action === 'handoff' && demand.closeoutHandoff ? demand.closeoutHandoff.delivery === 'confirmed'
      ? zh ? '交接请求已送达' : 'Handoff delivered'
      : zh ? '需要你核对交接是否送达' : 'Your turn · Delivery unconfirmed'
    : fact.text
  const decision = demand.decisionRequests?.at(-1)
  const missingDoneReport = demand.status === 'done' && !demand.grounding
  const readReport = Boolean(demand.grounding) && (fact.source.kind === 'results' || fact.source.kind === 'definition' && !demand.alignment)
  const reportAction = !readReport || acknowledgementFeedback.failure ? undefined
    : fact.action === 'review-results' ? zh ? '审阅报告和证据' : 'Review results'
    : fact.action === 'verify-scope' ? zh ? '核对报告范围' : 'Check coverage'
    : !demand.alignment ? zh ? '查看以往结果' : 'Read results' : undefined
  const renderOutcome = (primary: boolean) => <GoalOutcome embedded={resultsFirst} primary={primary} goal={demand} reportAction={reportAction}
    onBrief={() => { setFullBrief(true); revealWork(overviewRef.current) }}
    onReport={() => {
      const report = currentReport()
      const details = report?.querySelector<HTMLDetailsElement>('.goal-review__disclosure')
      if (details) details.open = true
      revealGoalReview(false)
    }}
    onHistory={() => revealWork(activityRef.current)} />
  const definition = <div key="results" ref={resultsRef} tabIndex={-1} className="goals-detail__definition" aria-label="Criteria and results">
    {timelineReading?.kind === 'confirmation' ? <Button type="button" onClick={returnToTimeline}>Back to event</Button> : null}
    <GoalAlignment renderReportTools={resultsFirst ? renderOutcome : undefined} findings={findings} onRevealAttempt={revealAttempt} emphasis={fact.source.kind === 'definition' || fact.source.kind === 'results' ? fact.source.kind : null}
      feedback={acknowledgementFeedback} onFeedbackChange={onAcknowledgementFeedbackChange}
      demand={demand} onGrill={onGrill} onGrounding={onGrounding} motePending={motePending}
      closeoutFirst={Boolean(closeoutAction) && demand.closeoutHandoff?.delivery !== 'confirmed'} />
    <GoalClosure key={demand.id} goal={demand} />
  </div>
  const readDefinition = fact.action === 'clarify' || Boolean(demand.alignment) && (fact.source.kind === 'definition' || missingDoneReport && !demand.alignment?.confirmedAt)
  const reviewFromPlan = readDefinition && fact.stage === 'you' && projection.revision !== null && visibleSection === 'plan' && !showSupervisor && !acknowledgementFeedback.failure
  const requestFeedback = moteError ? <div className="goals-service" role="status">
    {moteError.mode === 'open' ? 'Goal saved. The discussion could not be opened.' : `${moteError.mode === 'plan' ? 'Planning' : 'Goal'} request delivery is unconfirmed. Your goal and current work are kept.`}
    <span>{moteError.message}</span>
    <Button type="button" disabled={Boolean(motePending)} onClick={onRetryMote}>
      {moteError.mode === 'open' ? 'Retry opening discussion' : moteError.mode === 'plan' ? 'Check planning request' : 'Retry goal request'}
    </Button>
  </div> : null
  const readingTargets = { plan: planRef, overview: overviewRef, execution: executionRef, activity: activityRef }
  return <aside ref={detailRef} className="goals-detail" data-goal-detail-id={demand.id} data-goal-view={showSupervisor ? 'supervisor' : 'work'} aria-label={`Goal workspace for ${demand.title}`}>
    <header ref={toolbarRef} className="goals-detail__toolbar">
      <nav className="goal-outline__trail" aria-label="Goal location">
        <button type="button" className="goal-outline__back" onClick={onClose} aria-label="Back to goals"><ThemeNavigationBackIcon size={13} aria-hidden="true" />Goals</button>
        {demand.projectName ? <span className="goal-outline__project" title={demand.projectName}><i aria-hidden="true">/</i><span>{demand.projectName}</span></span> : null}
        <i aria-hidden="true">/</i>
        <GoalReadingOutline resultsFirst={resultsFirst} current={visibleSection} supervisor={showSupervisor} hasActivity={hasActivity} hasExecution={hasExecution} hasResults={Boolean(reportId)}
          onNavigate={id => id === 'results' ? revealGoalReview(false) : revealWork(readingTargets[id].current)} />
      </nav>
      <div className="goal-outline__tools">
        {reviewFromPlan ? <Button type="button" aria-label="Review goal criteria before confirming" onClick={() => revealGoalReview(true)}>Review to confirm</Button> : null}
        <button type="button" ref={supervisorToggle} className="goals-detail__team-link" data-goal-supervisor-toggle
          aria-label="Supervisor" aria-controls={teamRegionId} title={showSupervisor ? 'Return to goal' : 'Open Supervisor'} aria-pressed={showSupervisor}
          onClick={() => showSupervisor ? setShowSupervisor(false) : revealSupervisor()}>
          <SupervisorPaneIcon size={16} aria-hidden="true" /><span>{showSupervisor ? 'Return to goal' : 'Supervisor'}</span>
        </button>
        <Menu.Root modal={false}>
          <Menu.Trigger asChild><button ref={actionsRef} type="button" className="icon-button" aria-label="Goal actions"><ThemeActionMoreIcon size={15} /></button></Menu.Trigger>
          <Menu.Portal><div className="window-overlay-host__entry" data-overlay-layer="popover">
            <Menu.Content className="tab-context-menu" align="end" sideOffset={4} collisionPadding={8} aria-label="Goal actions">
              {demand.address ? <Menu.Item className="tab-context-menu__item" onSelect={() => void copyLink('goal')}><CopyLinkIcon size={14} />{copied === 'goal' ? 'Goal link copied' : 'Copy goal link'}</Menu.Item>
                : <Menu.Label className="goal-outline__address-issue"><strong>Goal address unconfirmed</strong>{demand.addressIssue ?? 'The original Goal owner has not confirmed its address.'}</Menu.Label>}
              <Menu.Separator className="tab-context-menu__separator" />
              {deletion?.phase === 'unknown'
                ? <Menu.Item className="tab-context-menu__item" onSelect={() => void checkDeletion()}>Check deletion</Menu.Item>
                : <Menu.Item className="tab-context-menu__item goals-delete-action" disabled={deletionUnresolved} onSelect={() => { actionsRef.current?.focus(); setDeleteRequested(demand) }}><ThemeActionRemoveIcon size={13} />Delete goal</Menu.Item>}
            </Menu.Content>
          </div></Menu.Portal>
        </Menu.Root>
      </div>
    </header>
    {deletion ? <div className="goals-service goals-creation" role="status" data-goal-deletion={deletion.phase}>
      {deletion.phase === 'deleting' ? 'Deleting goal…' : deletion.phase === 'checking' ? 'Checking deletion…'
        : deletion.phase === 'present' ? 'This goal still exists. Your edits are kept.'
        : deletion.phase === 'rejected' ? 'Deletion was declined. Your goal and edits are kept.'
        : 'Deletion is unconfirmed. Check this goal without deleting it again.'}
      {deletion.issue ? <span>{deletion.issue}</span> : null}
      {deletion.phase === 'unknown' ? <Button type="button" onClick={() => void checkDeletion()}>Check deletion</Button> : null}
    </div> : null}
    <article className="goals-document">
      <div className="goals-detail__body">
        <div className="goals-detail__intro">
          <header className="goals-detail__head">
            <div className="goals-detail__identity">
              <div className="goals-detail__title">
                <ComposerTextarea className="goals-title" aria-label="Goal title" value={title} onValueChange={value => editGoalDraft(demand.id, 'title', value)} rows={1} onBlur={() => { if (titleDirty && title.trim()) void saveGoalDrafts(demand.id, ['title']) }} />
                <div className="goals-detail__meta">
                  <p className="goals-detail__stage" data-goal-detail-stage-kind={stage}><span className="goals-detail__status"><GoalStageMark stage={acknowledgementFeedback.failure ? stage : fact.mark ?? stage} cancelled={demand.status === 'cancelled'} /><strong data-goal-detail-stage>{next}</strong></span>{currentWork ? <button type="button" className="goals-detail__current-work" onClick={() => revealOriginalWork(currentWork)}>{currentWork.kind === 'patrol' ? originalPatrol?.executions.length ? 'View original inspection' : 'View original request' : closeoutAction ? 'View original execution' : 'View current work'}<ThemeNavigationForwardIcon size={12} aria-hidden="true" /></button> : null}</p>
                  {projection.progress ? <span className="goals-detail__progress" data-goal-meta-plan={`${projection.progress.done}/${projection.progress.total}`}>
                        {projection.progress.done} of {projection.progress.total} Tickets passed</span> : null}
                  {freshness ? <GoalFreshnessBanner freshness={freshness} muted={goalNeedsCloseout(demand) || Boolean(fact.action)} /> : null}
                </div>
              </div>
            </div>
            <div className="goals-detail__actions">
              {deliveries.length ? <span className="goals-detail__pending-review">{deliveries.length} awaiting review</span> : null}
              {resultsFirst && demand.plan ? <Button type="button" onClick={() => revealWork(planRef.current)}>View plan<ThemeNavigationForwardIcon size={13} aria-hidden="true" /></Button> : null}
              {resultsFirst && demand.plan && hasActivity ? <Button type="button" onClick={() => revealWork(activityRef.current)}>Latest activity</Button> : null}
              {onlyDelivery ? <Button variant="primary" onClick={event => revealAttempt(onlyDelivery.node.id, onlyDelivery.delegation.operationId, event.currentTarget, true)}>View delivery<ThemeNavigationForwardIcon size={13} aria-hidden="true" /></Button>
                : deliveries.length > 1 ? <Menu.Root modal={false}>
                  <Menu.Trigger asChild><Button variant="primary" ref={deliveryMenuTrigger}>Choose delivery<ThemeNavigationDisclosureIcon size={13} aria-hidden="true" /></Button></Menu.Trigger>
                  <Menu.Portal><Menu.Content className="tab-context-menu" align="end" aria-label="Deliveries awaiting review"
                    onCloseAutoFocus={event => { if (chosenDelivery.current) event.preventDefault(); chosenDelivery.current = false }}>
                    {deliveries.map(({ node, delegation }) => <Menu.Item key={delegation.operationId} className="tab-context-menu__item" onSelect={() => {
                      const trigger = deliveryMenuTrigger.current
                      if (trigger) { chosenDelivery.current = true; revealAttempt(node.id, delegation.operationId, trigger, true) }
                    }}>{node.title}</Menu.Item>)}
                  </Menu.Content></Menu.Portal>
                </Menu.Root> : null}
              {!acknowledgementFeedback.failure && (fact.source.kind === 'plan' || parallelReady > 0) ? <Button type="button" onClick={() => revealWork(planRef.current)}>
                {parallelReady ? `View ${parallelReady} ready ${parallelReady === 1 ? 'Ticket' : 'Tickets'}` : fact.action === 'view-ready' ? 'View ready Tickets' : 'View plan'}<ThemeNavigationForwardIcon size={13} aria-hidden="true" />
              </Button> : null}
              {fact.action === 'inspect-loop' && !acknowledgementFeedback.failure ? <Button type="button" onClick={() => revealSupervisor(true, teamRef.current?.querySelector<HTMLElement>('.goals-continuation'))}>Review delivery</Button> : null}
              {!resultsFirst && readDefinition && !reviewFromPlan && !acknowledgementFeedback.failure
                ? <Button type="button" onClick={() => revealGoalReview(true)}>{fact.action === 'clarify' ? 'Clarify goal' : demand.alignment?.criteria.length ? 'Read success criteria' : 'Read proposal'}</Button> : null}
              {queue && queue.total > 1 ? <span className="goals-detail__queue" data-goal-queue><span>{GOAL_GROUP_LABELS[queue.stage]} · {queue.index} of {queue.total}</span>{queue.nextId ? <Button type="button" data-goal-queue-next aria-label={`Next goal that ${QUEUE_NAMES[queue.stage]}`} onClick={() => onOpenGoal?.(queue.nextId!)}>Next<ThemeNavigationForwardIcon size={13} /></Button> : null}</span> : null}
            </div>
            <p className="goals-detail__edit-status" aria-live="polite">{hasEditDraft ? draftIssue ? 'Edits kept · Save unconfirmed' : 'Unsaved edits' : null}</p>
          </header>
          {decision && <GoalDecision key={JSON.stringify([demand.id, decision.id])} demand={demand} request={decision} />}
          <div className="goal-summary" data-handoff={Boolean(!resultsFirst && closeoutAction && demand.closeoutHandoff) || undefined}>
            {!resultsFirst && renderOutcome(false)}
            <div className="goal-summary__responsibility">
              {!goalConclusion(demand).closed && <GoalOwner goal={demand} />}
              {!closeoutAction && demand.closeoutHandoff && !finished && <GoalReviewer handoff={demand.closeoutHandoff} />}
              {chooseSupervisor ? <div className="goal-handoff-options" data-assignment={fact.action === 'assign' || undefined}>
                <Button type="button" variant={fact.action === 'assign' ? 'primary' : 'secondary'} className="goals-detail__current-work" onClick={() => setInspectorRole('assign-and-request')}>{supervisorAction === 'inspect' ? 'Choose Supervisor to inspect' : 'Choose Supervisor to advance'}</Button>
                {fact.action === 'assign' ? <span className="goals-caption">The selected Supervisor checks existing work and coordinates the remaining tasks.</span> : null}
                {closeoutAction}
              </div> : closeoutAction}
              {closeoutAction && demand.closeoutHandoff && !finished && !chooseSupervisor ? <details className="goal-owner-change">
                <summary>{navigator.language.startsWith('zh') ? '另选负责人' : 'Choose another owner'}</summary>
                <p className="goals-caption">{navigator.language.startsWith('zh') ? '确认后，新负责人会检查原工作。原核验请求与结案权限不会转交。' : 'After confirmation, the new owner checks existing work. The original request and permission to close stay with the reviewer.'}</p>
                <Button type="button" onClick={() => setInspectorRole('assign-and-request')}>{navigator.language.startsWith('zh') ? '选择负责人' : 'Select owner'}</Button>
              </details> : null}
            </div>
          </div>
          {copyIssue ? <p className="goals-service" role="status">Link could not be copied. {copyIssue}</p> : null}
          {moteError?.mode !== 'open' ? requestFeedback : null}
          {acknowledgementFeedback.failure ? <GoalAcknowledgementRecovery goalId={demand.id} feedback={acknowledgementFeedback} onFeedbackChange={onAcknowledgementFeedbackChange} /> : null}
        </div>
        <div className="goals-detail__main">
          {resultsFirst && definition}
          {plan}
          <section ref={overviewRef} tabIndex={-1} className="goals-detail__overview" aria-label="Goal overview" data-goal-reading-section="overview"
            data-goal-reading-id={demand.id} data-goal-reading-runtime={demand.address?.runtimeId} data-goal-reading-namespace={demand.address?.namespace}>
            <div className="goals-section-heading goals-detail__overview-heading">
              <h2 className="goals-visually-hidden">Goal overview</h2>
              <span className="goals-detail__eyebrow" aria-hidden="true">{zh ? '目标说明' : 'Goal brief'}</span>
              <Button type="button" className="goals-detail__discussion" disabled={Boolean(motePending)} onClick={onOpenMote}
                aria-label={`Open discussion for ${demand.title}`} title={recipient.openLabel}>
                <DiscussionIcon size={14} aria-hidden="true" />
                {motePending === 'open' ? 'Opening discussion…' : recipient.openLabel}
              </Button>
            </div>
            {moteError?.mode === 'open' ? requestFeedback : null}
            {descriptionDirty ? <span className="goals-caption">Unsaved draft</span> : null}
            <div className="goals-intent-body goals-detail__brief" aria-label="Goal brief">{intent(demand.plan ? 3 : 6)}{saveFeedback}</div>
            {definitionInBrief && definition}
          </section>
          {!definitionInBrief && !resultsFirst && definition}
          {hasExecution ? <GoalWorkArea key={demand.id} demand={demand} sectionRef={executionRef} primary={!acknowledgementFeedback.failure && !deliveries.length && !closeoutAction} onRevealResults={() => revealGoalReview(false)} /> : null}
          {hasActivity ? <div ref={activityRef} tabIndex={-1} className="goals-detail__activity" data-goal-reading-section="activity" data-goal-reading-id={demand.id} data-goal-reading-runtime={demand.address?.runtimeId} data-goal-reading-namespace={demand.address?.namespace}>{partialActivity ? <div role="status">{activityIssue ?? 'Reading original activity…'}
            {activityIssue && <Button type="button" onClick={() => retryActivity(value => value + 1)}>Read again</Button>}
          </div> : <GoalActivity demand={demand} />}</div> : null}
        </div>
      </div>
        <aside ref={teamRef} id={teamRegionId} tabIndex={-1} className="goals-detail__side" aria-label="Goal team and properties">
          <GoalSupervisorRail demand={demand} coordinationReveal={timelineReading?.kind === 'coordination' ? timelineReading.reveal : undefined} onReturnToTimeline={returnToTimeline} inspectionIsCurrent={currentWork?.kind === 'patrol' && !deliveries.length}
            onChooseSupervisor={() => setInspectorRole('supervisor')} onAddAssignee={() => setInspectorRole('assignees')}
            planning={!finished ? <div ref={planningControls} className="goal-supervisor-rail__planning" tabIndex={-1} aria-label="Planning with Supervisor">
              <GoalPlanRequest demand={demand} onRequest={onPlan} pending={motePending === 'plan'} busy={Boolean(motePending)}
                onChooseSupervisor={() => setInspectorRole(demand.assigneeSessionIds?.length ? 'supervisor' : 'assignees')} />
            </div> : null}
            deliveries={deliveries.map(({ node, delegation }) => ({ nodeId: node.id, operationId: delegation.operationId, title: node.title }))} onRevealAttempt={revealAttempt} />
          <details className="goals-detail__relationships"><summary>Team and relationships</summary>
            <GoalExecution demand={demand} onUpdate={update} onChooseSupervisor={() => setInspectorRole('supervisor')} />
          </details>
          <details className="goals-detail__properties" aria-label="Goal properties"><summary><ThemeNavigationDisclosureIcon className="goals-detail__properties-chevron" size={12} aria-hidden="true" />Properties<span>Status, priority, project</span></summary><GoalCommonProperties demand={demand} onUpdate={patch => void update(patch)} /><GoalProperties demand={demand} onUpdate={patch => void update(patch)} /></details>
        </aside>
    </article>
    {inspectorRole ? <GoalAgentPicker demand={demand} role={inspectorRole === 'assign-and-request' ? 'supervisor' : inspectorRole}
      followUp={inspectorRole === 'assign-and-request' ? supervisorAction : undefined} onSave={inspectorRole === 'assign-and-request' ? assignAndRequest : update}
      onClose={() => setInspectorRole(null)} /> : null}
    <ConfirmationDialog open={Boolean(deleteRequested)} title="Delete goal?" subject={draft.title ? <>
        <span className="confirmation-dialog__address">Saved title</span>
        <bdi data-confirmation-object="saved-title">{demand.title}</bdi>
        <span className="confirmation-dialog__address">Unsaved title for this goal</span>
        <bdi data-confirmation-object="draft-title">{title.trim() ? title : 'Empty title'}</bdi>
      </> : demand.title}
      description={`This removes the goal and its saved planning records.${discarded.length ? ` Once confirmed, deletion also discards the unsaved ${draftNames.format(discarded)} ${discarded.length === 1 ? 'draft' : 'drafts'}.` : ''}${draft.reviews ? ' Ticket review drafts stay on this device.' : ''} Linked Sessions keep running.`}
      confirmLabel="Delete goal" onCancel={() => setDeleteRequested(null)}
      onConfirm={() => void confirmDelete()} />
  </aside>
}
