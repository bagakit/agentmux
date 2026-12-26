import { goalLanguage, goalText } from '../lib/goal-text'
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
const GROUP_NAMES_ZH: Record<GoalStage, string> = { you: '需要你处理', attention: '需要关注', define: '待明确', agents: '由 Agent 处理', unknown: '进展未知', finished: '已结束' }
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
  const planDisclosure = useRef<HTMLDetailsElement>(null)
  const hasTickets = Boolean(demand.plan?.nodes.length)
  // Mount the graph once. Its initial layout must see an expanded plan,
  // and a refresh without tickets must not close an active reading.
  const [planExpanded, setPlanExpanded] = useState(hasTickets)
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
  const zh = goalLanguage() === 'zh'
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
    if (section === planRef.current && planDisclosure.current) planDisclosure.current.open = true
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
    if (!link) { setCopyIssue(goalText('The original Goal address is not confirmed. Your goal and work are kept.', '暂时无法确认原目标地址，目标和工作记录已保留。')); return }
    setCopyIssue(null)
    const saved = await copyTextToClipboard(link, error => setCopyIssue(error instanceof Error ? error.message : String(error)))
    if (saved) setCopied(kind)
  }
  async function update(patch: Parameters<typeof updateDemand>[1], expectedUpdatedAt?: number, relationAccess?: Parameters<typeof updateDemand>[4]): Promise<boolean> {
    try { await updateDemand(demand.id, patch, undefined, expectedUpdatedAt, relationAccess); for (const key of Object.keys(patch) as Array<keyof typeof patch>) if (failedPatch.current[key] === patch[key]) delete failedPatch.current[key]; if (!Object.keys(failedPatch.current).length) setSaveError(null); return true }
    catch (error) { if (expectedUpdatedAt !== undefined) throw error; failedPatch.current = { ...failedPatch.current, ...patch }; setSaveError(error instanceof Error ? error.message : String(error)); return false }
  }
  const intentBody = <ComposerTextarea syntax="markdown" aria-label={goalText('Goal description', '目标说明')} value={description} onValueChange={value => editGoalDraft(demand.id, 'description', value)} onBlur={() => { if (descriptionDirty) void saveGoalDrafts(demand.id, ['description']) }} rows={Math.max(3, Math.min(14, description.split('\n').length + 1))} placeholder={goalText('Describe the outcome in your own words…', '用自己的话描述想要的成果…')} />
  const recipient = useGoalDiscussionRecipient(demand.id)
  const intent = (lines: number) => <GoalIntent expanded={fullBrief} onExpand={setFullBrief} text={description} lines={lines} editor={intentBody} editing={intentEditing || descriptionDirty} onEditingChange={editing => { setIntentEditing(editing); if (!editing && descriptionDirty) void saveGoalDrafts(demand.id, ['description']) }} />
  const editDrafts = [draft?.title, draft?.description, draft?.tags]
  const draftIssue = editDrafts.find(entry => entry?.issue)?.issue
  const hasEditDraft = editDrafts.some(Boolean)
  const saveFeedback = saveError || draftIssue ? <div className="goals-service" role="status">{goalText('Changes are not saved. Your draft is kept.', '暂未保存更改，草稿已保留。')} <span>{saveError ?? draftIssue}</span><Button type="button" onClick={() => void retrySave()}>{goalText('Retry save', '重新保存')}</Button></div> : null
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
      if (!demandPatrolByRequest(result.patrols, operationId)) throw new Error(goalText('The original assignment and request receipt is unavailable.', '未找到原分工和请求的回执。'))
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
        <ThemeNavigationForwardIcon size={13} aria-hidden="true" />{goalText('Goal result ·', '目标成果 ·')} {fact.text}
      </button> : null}
      planningLink={!finished ? <Button type="button" onClick={revealPlanningControls}>{demand.plan?.nodes.length ? goalText('Plan actions', '计划操作') : goalText('Plan with Supervisor', '与负责人制定计划')}<SupervisorPaneIcon size={14} aria-hidden="true" /></Button> : null}
      planLink={demand.address ? <button type="button" className="icon-button goal-plan__copy" title={copied === 'plan' ? goalText('Plan link copied', '已复制计划链接') : goalText('Copy plan link', '复制计划链接')} onClick={() => void copyLink('plan')}>
        {copied === 'plan' ? <ThemeDoneIcon size={15} aria-hidden="true" /> : <CopyLinkIcon size={15} aria-hidden="true" />}
        <span className="goals-visually-hidden">{copied === 'plan' ? goalText('Plan link copied', '已复制计划链接') : goalText('Copy plan link', '复制计划链接')}</span>
      </button> : null} />
  const plan = <div key="plan" ref={planRef} tabIndex={-1} className="goals-detail__plan" data-goal-reading-section="plan" data-goal-reading-id={demand.id} data-goal-reading-runtime={demand.address?.runtimeId} data-goal-reading-namespace={demand.address?.namespace}>
    <details ref={planDisclosure} className="goal-plan-disclosure" open={hasTickets || planExpanded}
      onToggle={event => setPlanExpanded(event.currentTarget.open)}>
      <summary hidden={hasTickets}>{zh ? '执行计划与时间线' : 'Execution plan and timeline'}</summary>
      {graph}
    </details>
  </div>
  const stage = acknowledgementFeedback.failure ? 'you' : fact.stage
  const next = acknowledgementFeedback.failure ? goalText('Acknowledgement unconfirmed', '尚未收到确认回执') : fact.action === 'answer' ? goalText('Needs your decision', '等待你决定')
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
  const definition = <div key="results" ref={resultsRef} tabIndex={-1} className="goals-detail__definition" aria-label={goalText('Criteria and results', '验收标准与成果')}>
    {timelineReading?.kind === 'confirmation' ? <Button type="button" onClick={returnToTimeline}>{goalText('Back to event', '返回事件')}</Button> : null}
    <GoalAlignment renderReportTools={resultsFirst ? renderOutcome : undefined} findings={findings} onRevealAttempt={revealAttempt} emphasis={fact.source.kind === 'definition' || fact.source.kind === 'results' ? fact.source.kind : null}
      feedback={acknowledgementFeedback} onFeedbackChange={onAcknowledgementFeedbackChange}
      demand={demand} onGrill={onGrill} onGrounding={onGrounding} motePending={motePending}
      closeoutFirst={Boolean(closeoutAction) && demand.closeoutHandoff?.delivery !== 'confirmed'} />
    <GoalClosure key={demand.id} goal={demand} />
  </div>
  const readDefinition = fact.action === 'clarify' || Boolean(demand.alignment) && (fact.source.kind === 'definition' || missingDoneReport && !demand.alignment?.confirmedAt)
  const reviewFromPlan = readDefinition && fact.stage === 'you' && projection.revision !== null && visibleSection === 'plan' && !showSupervisor && !acknowledgementFeedback.failure
  const requestFeedback = moteError ? <div className="goals-service" role="status">
    {moteError.mode === 'open' ? goalText('Goal saved. The discussion could not be opened.', '目标已保存，暂时无法打开讨论。') : goalText(`${moteError.mode === 'plan' ? 'Planning' : 'Goal'} request delivery is unconfirmed. Your goal and current work are kept.`, `${moteError.mode === 'plan' ? '计划' : '目标'}请求尚未确认送达，目标和当前工作已保留。`)}
    <span>{moteError.message}</span>
    <Button type="button" disabled={Boolean(motePending)} onClick={onRetryMote}>
      {moteError.mode === 'open' ? goalText('Retry opening discussion', '重新打开讨论') : moteError.mode === 'plan' ? goalText('Check planning request', '核对计划请求') : goalText('Retry goal request', '重试目标请求')}
    </Button>
  </div> : null
  const readingTargets = { plan: planRef, overview: overviewRef, execution: executionRef, activity: activityRef }
  return <aside ref={detailRef} className="goals-detail" data-goal-detail-id={demand.id} data-goal-view={showSupervisor ? 'supervisor' : 'work'} aria-label={goalText(`Goal workspace for ${demand.title}`, `目标「${demand.title}」的工作区`)}>
    <header ref={toolbarRef} className="goals-detail__toolbar">
      <nav className="goal-outline__trail" aria-label={goalText('Goal location', '目标位置')}>
        <button type="button" className="goal-outline__back" onClick={onClose} aria-label={goalText('Back to goals', '返回目标列表')}><ThemeNavigationBackIcon size={13} aria-hidden="true" />{goalText('Goals', '目标')}</button>
        {demand.projectName ? <span className="goal-outline__project" title={demand.projectName}><i aria-hidden="true">/</i><span>{demand.projectName}</span></span> : null}
        <i aria-hidden="true">/</i>
        <GoalReadingOutline resultsFirst={resultsFirst} current={visibleSection} supervisor={showSupervisor} hasActivity={hasActivity} hasExecution={hasExecution} hasResults={Boolean(reportId)}
          onNavigate={id => id === 'results' ? revealGoalReview(false) : revealWork(readingTargets[id].current)} />
      </nav>
      <div className="goal-outline__tools">
        {reviewFromPlan ? <Button type="button" aria-label={goalText('Review goal criteria before confirming', '确认前请审阅目标标准')} onClick={() => revealGoalReview(true)}>{goalText('Review to confirm', '审阅并确认')}</Button> : null}
        <button type="button" ref={supervisorToggle} className="goals-detail__team-link" data-goal-supervisor-toggle
          aria-label={goalText('Supervisor', '负责人')} aria-controls={teamRegionId} title={showSupervisor ? goalText('Return to goal', '返回目标') : goalText('Open Supervisor', '查看负责人')} aria-pressed={showSupervisor}
          onClick={() => showSupervisor ? setShowSupervisor(false) : revealSupervisor()}>
          <SupervisorPaneIcon size={16} aria-hidden="true" /><span>{showSupervisor ? goalText('Return to goal', '返回目标') : goalText('Supervisor', '负责人')}</span>
        </button>
        <Menu.Root modal={false}>
          <Menu.Trigger asChild><button ref={actionsRef} type="button" className="icon-button" aria-label={goalText('Goal actions', '目标操作')}><ThemeActionMoreIcon size={15} /></button></Menu.Trigger>
          <Menu.Portal><div className="window-overlay-host__entry" data-overlay-layer="popover">
            <Menu.Content className="tab-context-menu" align="end" sideOffset={4} collisionPadding={8} aria-label={goalText('Goal actions', '目标操作')}>
              {demand.address ? <Menu.Item className="tab-context-menu__item" onSelect={() => void copyLink('goal')}><CopyLinkIcon size={14} />{copied === 'goal' ? goalText('Goal link copied', '已复制目标链接') : goalText('Copy goal link', '复制目标链接')}</Menu.Item>
                : <Menu.Label className="goal-outline__address-issue"><strong>{goalText('Goal address unconfirmed', '目标地址未确认')}</strong>{demand.addressIssue ?? goalText('The original Goal owner has not confirmed its address.', '原目标所在端尚未确认地址。')}</Menu.Label>}
              <Menu.Separator className="tab-context-menu__separator" />
              {deletion?.phase === 'unknown'
                ? <Menu.Item className="tab-context-menu__item" onSelect={() => void checkDeletion()}>{goalText('Check deletion', '核对删除结果')}</Menu.Item>
                : <Menu.Item className="tab-context-menu__item goals-delete-action" disabled={deletionUnresolved} onSelect={() => { actionsRef.current?.focus(); setDeleteRequested(demand) }}><ThemeActionRemoveIcon size={13} />{goalText('Delete goal', '删除目标')}</Menu.Item>}
            </Menu.Content>
          </div></Menu.Portal>
        </Menu.Root>
      </div>
    </header>
    {deletion ? <div className="goals-service goals-creation" role="status" data-goal-deletion={deletion.phase}>
      {deletion.phase === 'deleting' ? goalText('Deleting goal…', '正在删除目标…') : deletion.phase === 'checking' ? goalText('Checking deletion…', '正在核对删除结果…')
        : deletion.phase === 'present' ? goalText('This goal still exists. Your edits are kept.', '目标仍在，你的编辑已保留。')
        : deletion.phase === 'rejected' ? goalText('Deletion was declined. Your goal and edits are kept.', '删除请求被拒绝，目标和编辑已保留。')
        : goalText('Deletion is unconfirmed. Check this goal without deleting it again.', '删除结果未知。请核对状态，避免重复删除。')}
      {deletion.issue ? <span>{deletion.issue}</span> : null}
      {deletion.phase === 'unknown' ? <Button type="button" onClick={() => void checkDeletion()}>{goalText('Check deletion', '核对删除结果')}</Button> : null}
    </div> : null}
    <article className="goals-document">
      <div className="goals-detail__body">
        <div className="goals-detail__intro">
          <header className="goals-detail__head">
            <div className="goals-detail__identity">
              <div className="goals-detail__title">
                <ComposerTextarea className="goals-title" aria-label={goalText('Goal title', '目标标题')} value={title} onValueChange={value => editGoalDraft(demand.id, 'title', value)} rows={1} onBlur={() => { if (titleDirty && title.trim()) void saveGoalDrafts(demand.id, ['title']) }} />
                <div className="goals-detail__meta">
                  <p className="goals-detail__stage" data-goal-detail-stage-kind={stage}><span className="goals-detail__status"><GoalStageMark stage={acknowledgementFeedback.failure ? stage : fact.mark ?? stage} cancelled={demand.status === 'cancelled'} /><strong data-goal-detail-stage>{next}</strong></span>{currentWork ? <button type="button" className="goals-detail__current-work" onClick={() => revealOriginalWork(currentWork)}>{currentWork.kind === 'patrol' ? originalPatrol?.executions.length ? goalText('View original inspection', '查看原检查记录') : goalText('View original request', '查看原请求') : closeoutAction ? goalText('View original execution', '查看原执行记录') : goalText('View current work', '查看当前工作')}<ThemeNavigationForwardIcon size={12} aria-hidden="true" /></button> : null}</p>
                  {projection.progress ? <span className="goals-detail__progress" data-goal-meta-plan={`${projection.progress.done}/${projection.progress.total}`}>
                        {projection.progress.done} {goalText('of', '/')} {projection.progress.total} {goalText('Tickets passed', '项工单通过')}</span> : null}
                  {freshness ? <GoalFreshnessBanner freshness={freshness} muted={goalNeedsCloseout(demand) || Boolean(fact.action)} /> : null}
                </div>
              </div>
            </div>
            <div className="goals-detail__actions">
              {deliveries.length ? <span className="goals-detail__pending-review">{deliveries.length} {goalText('awaiting review', '项待审阅')}</span> : null}
              {resultsFirst && demand.plan ? <Button type="button" onClick={() => revealWork(planRef.current)}>{goalText('View plan', '查看计划')}<ThemeNavigationForwardIcon size={13} aria-hidden="true" /></Button> : null}
              {resultsFirst && demand.plan && hasActivity ? <Button type="button" onClick={() => revealWork(activityRef.current)}>{goalText('Latest activity', '最近动态')}</Button> : null}
              {onlyDelivery ? <Button variant="primary" onClick={event => revealAttempt(onlyDelivery.node.id, onlyDelivery.delegation.operationId, event.currentTarget, true)}>{goalText('View delivery', '查看交付')}<ThemeNavigationForwardIcon size={13} aria-hidden="true" /></Button>
                : deliveries.length > 1 ? <Menu.Root modal={false}>
                  <Menu.Trigger asChild><Button variant="primary" ref={deliveryMenuTrigger}>{goalText('Choose delivery', '选择交付')}<ThemeNavigationDisclosureIcon size={13} aria-hidden="true" /></Button></Menu.Trigger>
                  <Menu.Portal><Menu.Content className="tab-context-menu" align="end" aria-label={goalText('Deliveries awaiting review', '待审阅的交付')}
                    onCloseAutoFocus={event => { if (chosenDelivery.current) event.preventDefault(); chosenDelivery.current = false }}>
                    {deliveries.map(({ node, delegation }) => <Menu.Item key={delegation.operationId} className="tab-context-menu__item" onSelect={() => {
                      const trigger = deliveryMenuTrigger.current
                      if (trigger) { chosenDelivery.current = true; revealAttempt(node.id, delegation.operationId, trigger, true) }
                    }}>{node.title}</Menu.Item>)}
                  </Menu.Content></Menu.Portal>
                </Menu.Root> : null}
              {!acknowledgementFeedback.failure && (fact.source.kind === 'plan' || parallelReady > 0) ? <Button type="button" onClick={() => revealWork(planRef.current)}>
                {parallelReady ? goalText(`View ${parallelReady} ready ${parallelReady === 1 ? 'Ticket' : 'Tickets'}`, `查看 ${parallelReady} 项就绪工单`) : fact.action === 'view-ready' ? goalText('View ready Tickets', '查看就绪工单') : goalText('View plan', '查看计划')}<ThemeNavigationForwardIcon size={13} aria-hidden="true" />
              </Button> : null}
              {fact.action === 'inspect-loop' && !acknowledgementFeedback.failure ? <Button type="button" onClick={() => revealSupervisor(true, teamRef.current?.querySelector<HTMLElement>('.goals-continuation'))}>{goalText('Review delivery', '核对送达情况')}</Button> : null}
              {!resultsFirst && readDefinition && !reviewFromPlan && !acknowledgementFeedback.failure
                ? <Button type="button" onClick={() => revealGoalReview(true)}>{fact.action === 'clarify' ? goalText('Clarify goal', '澄清目标') : demand.alignment?.criteria.length ? goalText('Read success criteria', '查看验收标准') : goalText('Read proposal', '查看提案')}</Button> : null}
              {queue && queue.total > 1 ? <span className="goals-detail__queue" data-goal-queue><span>{goalText(GOAL_GROUP_LABELS[queue.stage], GROUP_NAMES_ZH[queue.stage])} · {queue.index} {goalText('of', '/')} {queue.total}</span>{queue.nextId ? <Button type="button" data-goal-queue-next aria-label={goalText(`Next goal that ${QUEUE_NAMES[queue.stage]}`, `下一个目标（${GROUP_NAMES_ZH[queue.stage]}）`)} onClick={() => onOpenGoal?.(queue.nextId!)}>{goalText('Next', '下一个')}<ThemeNavigationForwardIcon size={13} /></Button> : null}</span> : null}
            </div>
            <p className="goals-detail__edit-status" aria-live="polite">{hasEditDraft ? draftIssue ? goalText('Edits kept · Save unconfirmed', '编辑已保留，尚未确认保存') : goalText('Unsaved edits', '有未保存的编辑') : null}</p>
          </header>
          {decision && <GoalDecision key={JSON.stringify([demand.id, decision.id])} demand={demand} request={decision} />}
          <div className="goal-summary" data-handoff={Boolean(!resultsFirst && closeoutAction && demand.closeoutHandoff) || undefined}>
            {!resultsFirst && renderOutcome(false)}
            <div className="goal-summary__responsibility">
              {!goalConclusion(demand).closed && <GoalOwner goal={demand} />}
              {!closeoutAction && demand.closeoutHandoff && !finished && <GoalReviewer handoff={demand.closeoutHandoff} />}
              {chooseSupervisor ? <div className="goal-handoff-options" data-assignment={fact.action === 'assign' || undefined}>
                <Button type="button" variant={fact.action === 'assign' ? 'primary' : 'secondary'} className="goals-detail__current-work" onClick={() => setInspectorRole('assign-and-request')}>{supervisorAction === 'inspect' ? goalText('Choose Supervisor to inspect', '选择负责人检查') : goalText('Choose Supervisor to advance', '选择负责人推进')}</Button>
                {fact.action === 'assign' ? <span className="goals-caption">{goalText('The selected Supervisor checks existing work and coordinates the remaining tasks.', '选定的负责人会检查现有工作，并协调剩余任务。')}</span> : null}
                {closeoutAction}
              </div> : closeoutAction}
              {closeoutAction && demand.closeoutHandoff && !finished && !chooseSupervisor ? <details className="goal-owner-change">
                <summary>{zh ? '另选负责人' : 'Choose another owner'}</summary>
                <p className="goals-caption">{zh ? '确认后，新负责人会检查原工作。原核验请求与结案权限不会转交。' : 'After confirmation, the new owner checks existing work. The original request and permission to close stay with the reviewer.'}</p>
                <Button type="button" onClick={() => setInspectorRole('assign-and-request')}>{zh ? '选择负责人' : 'Select owner'}</Button>
              </details> : null}
            </div>
          </div>
          {copyIssue ? <p className="goals-service" role="status">{goalText('Link could not be copied.', '未能复制链接。')} {copyIssue}</p> : null}
          {moteError?.mode !== 'open' ? requestFeedback : null}
          {acknowledgementFeedback.failure ? <GoalAcknowledgementRecovery goalId={demand.id} feedback={acknowledgementFeedback} onFeedbackChange={onAcknowledgementFeedbackChange} /> : null}
        </div>
        <div className="goals-detail__main">
          {resultsFirst && definition}
          {plan}
          <section ref={overviewRef} tabIndex={-1} className="goals-detail__overview" aria-label={goalText('Goal overview', '目标概览')} data-goal-reading-section="overview"
            data-goal-reading-id={demand.id} data-goal-reading-runtime={demand.address?.runtimeId} data-goal-reading-namespace={demand.address?.namespace}>
            <div className="goals-section-heading goals-detail__overview-heading">
              <h2 className="goals-visually-hidden">{goalText('Goal overview', '目标概览')}</h2>
              <span className="goals-detail__eyebrow" aria-hidden="true">{goalText('Goal brief', '目标说明')}</span>
              <Button type="button" className="goals-detail__discussion" disabled={Boolean(motePending)} onClick={onOpenMote}
                aria-label={goalText(`Open discussion for ${demand.title}`, `打开「${demand.title}」的讨论`)} title={recipient.openLabel}>
                <DiscussionIcon size={14} aria-hidden="true" />
                {motePending === 'open' ? goalText('Opening discussion…', '正在打开讨论…') : recipient.openLabel}
              </Button>
            </div>
            {moteError?.mode === 'open' ? requestFeedback : null}
            {descriptionDirty ? <span className="goals-caption">{goalText('Unsaved draft', '未保存的草稿')}</span> : null}
            <div className="goals-intent-body goals-detail__brief" aria-label={goalText('Goal brief', '目标说明')}>{intent(demand.plan ? 3 : 6)}{saveFeedback}</div>
            {definitionInBrief && definition}
          </section>
          {!definitionInBrief && !resultsFirst && definition}
          {hasExecution ? <GoalWorkArea key={demand.id} demand={demand} sectionRef={executionRef} primary={!acknowledgementFeedback.failure && !deliveries.length && !closeoutAction} onRevealResults={() => revealGoalReview(false)} /> : null}
          {hasActivity ? <div ref={activityRef} tabIndex={-1} className="goals-detail__activity" data-goal-reading-section="activity" data-goal-reading-id={demand.id} data-goal-reading-runtime={demand.address?.runtimeId} data-goal-reading-namespace={demand.address?.namespace}>{partialActivity ? <div role="status">{activityIssue ?? goalText('Reading original activity…', '正在读取原始动态…')}
            {activityIssue && <Button type="button" onClick={() => retryActivity(value => value + 1)}>{goalText('Read again', '重新读取')}</Button>}
          </div> : <GoalActivity demand={demand} />}</div> : null}
        </div>
      </div>
        <aside ref={teamRef} id={teamRegionId} tabIndex={-1} className="goals-detail__side" aria-label={goalText('Goal team and properties', '目标团队和属性')}>
          <GoalSupervisorRail demand={demand} coordinationReveal={timelineReading?.kind === 'coordination' ? timelineReading.reveal : undefined} onReturnToTimeline={returnToTimeline} inspectionIsCurrent={currentWork?.kind === 'patrol' && !deliveries.length}
            onChooseSupervisor={() => setInspectorRole('supervisor')} onAddAssignee={() => setInspectorRole('assignees')}
            planning={!finished ? <div ref={planningControls} className="goal-supervisor-rail__planning" tabIndex={-1} aria-label={goalText('Planning with Supervisor', '与负责人制定计划')}>
              <GoalPlanRequest demand={demand} onRequest={onPlan} pending={motePending === 'plan'} busy={Boolean(motePending)}
                onChooseSupervisor={() => setInspectorRole(demand.assigneeSessionIds?.length ? 'supervisor' : 'assignees')} />
            </div> : null}
            deliveries={deliveries.map(({ node, delegation }) => ({ nodeId: node.id, operationId: delegation.operationId, title: node.title }))} onRevealAttempt={revealAttempt} />
          <details className="goals-detail__relationships"><summary>{goalText('Team and relationships', '团队与关系')}</summary>
            <GoalExecution demand={demand} onUpdate={update} onChooseSupervisor={() => setInspectorRole('supervisor')} />
          </details>
          <details className="goals-detail__properties" aria-label={goalText('Goal properties', '目标属性')}><summary><ThemeNavigationDisclosureIcon className="goals-detail__properties-chevron" size={12} aria-hidden="true" />{goalText('Properties', '属性')}<span>{goalText('Status, priority, project', '状态、优先级、项目')}</span></summary><GoalCommonProperties demand={demand} onUpdate={patch => void update(patch)} /><GoalProperties demand={demand} onUpdate={patch => void update(patch)} /></details>
        </aside>
    </article>
    {inspectorRole ? <GoalAgentPicker demand={demand} role={inspectorRole === 'assign-and-request' ? 'supervisor' : inspectorRole}
      followUp={inspectorRole === 'assign-and-request' ? supervisorAction : undefined} onSave={inspectorRole === 'assign-and-request' ? assignAndRequest : update}
      onClose={() => setInspectorRole(null)} /> : null}
    <ConfirmationDialog open={Boolean(deleteRequested)} title={goalText('Delete goal?', '删除目标？')} subject={draft.title ? <>
        <span className="confirmation-dialog__address">{goalText('Saved title', '已保存的标题')}</span>
        <bdi data-confirmation-object="saved-title">{demand.title}</bdi>
        <span className="confirmation-dialog__address">{goalText('Unsaved title for this goal', '此目标未保存的标题')}</span>
        <bdi data-confirmation-object="draft-title">{title.trim() ? title : goalText('Empty title', '空标题')}</bdi>
      </> : demand.title}
      description={zh ? `将删除此目标及已保存的计划记录。${discarded.length ? '未保存的' + discarded.map(field => ({ title: '标题', description: '说明', tags: '标签' })[field]).join('、') + '草稿会一并删除。' : ''}${draft.reviews ? '工单审阅草稿保留在此设备上。' : ''}关联会话会继续运行。`
        : `This removes the goal and its saved planning records.${discarded.length ? ` Once confirmed, deletion also discards the unsaved ${draftNames.format(discarded)} ${discarded.length === 1 ? 'draft' : 'drafts'}.` : ''}${draft.reviews ? ' Ticket review drafts stay on this device.' : ''} Linked Sessions keep running.`}
      confirmLabel={goalText('Delete goal', '删除目标')} cancelLabel={goalText('Cancel', '取消')} onCancel={() => setDeleteRequested(null)}
      onConfirm={() => void confirmDelete()} />
  </aside>
}
