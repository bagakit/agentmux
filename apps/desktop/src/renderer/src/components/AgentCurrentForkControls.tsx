import { mintObjectId } from '@agentmux/core/object-id'
import { formatConversationQuote, parseConversationQuote } from '@agentmux/core/conversation-quote'
import type { ConversationAnnotation } from '@agentmux/client-ui/components/ConversationMessage'
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { AgentMuxSpaceMutationReport } from '@agentmux/core/control'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { Button } from '@agentmux/client-ui/components/Button'
import { currentCoreSpatialGraph, useAppStore } from '../store'
import { useWorkfaceField } from '../lib/use-observed-app-store'
import { type OpenDestination, type OpenHttpLinkOrigin } from '../lib/open-destination'
import { CURRENT_FORK_DESTINATIONS, currentForkRequest, currentForkSourceMatches, currentForkUnavailableReason, supportsCurrentFork,
  retainedCoreForkOperation, retainedCurrentForkOperation, reviewCurrentFork, type CurrentForkReview, type CurrentForkSession } from '../lib/agent-current-fork'
import { deriveTriggerProps } from './DerivePanel'
import { DerivedActionOrigin, DerivedActionPage, isolateDerivedBackground, originalDerivedRegionTrigger, restoreDerivedFocus } from './DerivedActionPage'
import { OpenDestinationBar } from './OpenDestinationBar'
import { WorkbenchMenuScope } from './WorkbenchMenuScope'
import { agentOperationKey, beginAgentOperation, settleAgentCreation, updateAgentOperation, type AgentOperationFeedback } from '../lib/agent-operation-feedback'
import { SelectionField } from './SelectionField'
import { agentNewTabDestinations, requireAgentNewTabDestination, type AgentNewTabDestination } from '../lib/agent-new-tab-destination'
import { spatialCatalog } from '../lib/space-agent-control'
import { scratchTopicsForConfig } from '../lib/scratch-topic-snapshots'
import { uniqueSessionPresentation } from '../lib/session-presentation'
import type { SideQuestionDraft, SideQuestionDraftOwner } from '../../../shared/side-question-draft'

const ConversationForkIcon = semanticIconComponent('action.fork-conversation')
const DerivedActionIcon = semanticIconComponent('action.derived-action')
const ThemeActionSearchIcon = semanticIconComponent('action.search')
const DisclosureIcon = semanticIconComponent('navigation.disclosure')


type ForkState = { review: CurrentForkReview | null; displayId?: string | null; operationId: string | null; busy: boolean; dispatching: boolean;
  report: AgentMuxSpaceMutationReport | null; notice: string | null; operation: AgentOperationFeedback | null; destinations?: ReturnType<typeof agentNewTabDestinations>;
  retainSideQuestion?: () => Promise<() => void> }
const emptyState = (): ForkState => ({ review: null, operationId: null, busy: false, dispatching: false, report: null, notice: null, operation: null })
const creationSettled = (report: AgentMuxSpaceMutationReport | null | undefined) => report?.outcome === 'opened' || report?.outcome === 'retired' ||
  Boolean(report?.outcome === 'partial' && report.agent && report.to && report.save.layoutApplied)
const sideQuestionSettled = (report: AgentMuxSpaceMutationReport | null | undefined) =>
  report?.agent?.initialPrompt === 'confirmed' && creationSettled(report)
const retainedRetiredQuestion = (report: AgentMuxSpaceMutationReport | null | undefined) =>
  report?.outcome === 'retired' && !sideQuestionSettled(report) ? '侧问会话已关闭，首条问题的接纳仍未确认。原问题已保留。' : null
type Controls = { reason: string | null; readOnly: boolean; unsettled: boolean; state: ForkState; derived?: CurrentForkReview['derived'] | undefined; begin(): void; inspect(): void }

export type CurrentForkMenuAction = { control: ReactNode; reason: string | null; unsupported?: boolean }
export type ConversationSideQuestionControls = {
  available: boolean
  draftOwner?: SideQuestionDraftOwner | undefined
  prepare(): CurrentForkReview | null
  review(original: CurrentForkReview, annotation: ConversationAnnotation, retain: () => Promise<() => void>): string | null
  operation: { id: string; phase: 'review' | 'pending' | 'unconfirmed' | 'settled' | 'failed'; notice: string | null } | null
  inspect(draft: SideQuestionDraft): Promise<{ settled: boolean; notice: string | null } | null>
}

function forkControlsCleanup(mounted: { current: boolean }): () => void {
  return () => { mounted.current = false }
}

/** Lives with SessionPane, outside the dismissible menu, so an unknown operation is retained. */
export function useAgentCurrentForkControls({ session, linkOrigin, readOnly, sessionSource = false }: {
  session: CurrentForkSession | null; linkOrigin: Partial<OpenHttpLinkOrigin>; readOnly: boolean; sessionSource?: boolean
}) {
  const coreOperationId = retainedCoreForkOperation(session, currentCoreSpatialGraph())
  function restoredState(): ForkState {
    const current = useAppStore.getState()
    const operationId = coreOperationId ?? retainedCurrentForkOperation(session, current.spatialRequests ?? {})
    const operation: AgentOperationFeedback | null = operationId && session ? { kind: 'fork', operationId, phase: 'unconfirmed', startedAt: Date.now(),
      admittedReference: true, receiptRead: 'needed',
      subject: { hostId: session.control.hostId, agentSessionId: session.control.agentSessionId, regionId: linkOrigin.regionId } } : null
    return { ...emptyState(), operationId, operation, notice: operationId ? 'Earlier fork operation retained. Check its receipt without repeating creation.' : null }
  }
  const [state, setState] = useState<ForkState>(restoredState)
  const operationKey = state.operation ? agentOperationKey(state.operation) : null
  const sharedOperation = useWorkfaceField('agentOperations', operations => operationKey ? operations[operationKey] : undefined)
  const stateRef = useRef(state)
  const mounted = useRef(true)
  const ownerKey = JSON.stringify([session?.id, session?.control.hostId, session?.control.agentSessionId, session?.control.run.runId])
  const owner = useRef(ownerKey)
  const receiptRevision = useRef(0)
  stateRef.current = state
  function update(next: ForkState) { stateRef.current = next; if (mounted.current) setState(next) }
  useEffect(() => { mounted.current = true; return forkControlsCleanup(mounted) }, [])
  useEffect(() => {
    if (owner.current !== ownerKey) {
      owner.current = ownerKey
      if (!stateRef.current.review) update(restoredState())
    } else if (coreOperationId && !stateRef.current.operationId && !stateRef.current.operation) update(restoredState())
  }, [ownerKey, coreOperationId])
  useEffect(() => { if (state.operation && !state.review) beginAgentOperation(state.operation) }, [state.operation, state.review])
  useEffect(() => {
    if (sharedOperation?.report && stateRef.current.operationId === sharedOperation.operationId && stateRef.current.report !== sharedOperation.report) {
      receiptRevision.current += 1
      update({ ...stateRef.current, report: sharedOperation.report, notice: sharedOperation.message ?? null })
    }
  }, [sharedOperation])
  function currentSession(review: CurrentForkReview) {
    const value = uniqueSessionPresentation(useAppStore.getState().sessions, review.origin.sessionId)
    return value?.kind === 'agent' ? value : null
  }
  function requireOriginalRegion(review: CurrentForkReview) {
    const surface = review.origin.tabId && review.origin.regionId ? useAppStore.getState().tabs[review.origin.tabId]?.regions[review.origin.regionId] : undefined
    if (review.placement === 'region' && (surface?.kind !== 'agent' || surface.sessionId !== review.origin.sessionId)) {
      throw new Error('The original Region no longer contains the reviewed Agent Session.')
    }
    if (!currentForkSourceMatches(review, currentSession(review))) throw new Error('The reviewed source conversation changed. Review its current identity before this fork.')
  }
  function publish(operationId: string, patch: Partial<ForkState>) {
    if (stateRef.current.operationId === operationId) {
      if ('report' in patch) receiptRevision.current += 1
      update({ ...stateRef.current, ...patch })
    }
  }
  function observedOperation(operation: AgentOperationFeedback) {
    return useAppStore.getState().agentOperations[agentOperationKey(operation)]
  }
  function acceptReport(operation: AgentOperationFeedback, report: AgentMuxSpaceMutationReport) {
    const held = observedOperation(operation)
    const previous = held?.report ?? (stateRef.current.operationId === operation.operationId ? stateRef.current.report : null)
    // Successful decoration may already be dismissed. Its original receipt still
    // fences an older unknown reply and a retired child never becomes live again.
    if (previous?.outcome === 'retired' && (report.outcome !== 'retired' ||
      (sideQuestionSettled(previous) && !sideQuestionSettled(report))) || previous?.agent &&
      (previous.outcome === 'opened' || previous.outcome === 'partial') && report.outcome !== 'opened' && report.outcome !== 'retired') {
      if (held) settleAgentCreation(operation, previous)
      return previous
    }
    settleAgentCreation(operation, report)
    return observedOperation(operation)?.report ?? null
  }
  async function select(destination: OpenDestination, newTab?: AgentNewTabDestination) {
    const { review, retainSideQuestion } = stateRef.current
    if (!review || stateRef.current.busy || stateRef.current.dispatching || readOnly) return
    const operation: AgentOperationFeedback = { kind: 'fork', operationId: review.operationId,
      subject: { hostId: review.hostId, agentSessionId: review.source.agentSessionId, regionId: review.origin.regionId },
      phase: 'pending', startedAt: Date.now() }
    // Retain the original operation before dismissing the review or awaiting preparation.
    beginAgentOperation(operation)
    update({ ...stateRef.current, review: null, operation, busy: true, notice: null })
    let dispatched = false
    let restoreUnsentDraft: (() => void) | undefined
    try {
      requireOriginalRegion(review)
      const target = review.placement === 'session'
        ? newTab ? { zoneId: newTab.zoneId, ...(newTab.spaceId ? { spaceId: newTab.spaceId } : {}), displayWorkspaceId: newTab.displayWorkspaceId, groupId: newTab.groupId } : null
        : { tabId: review.origin.tabId!, regionId: review.origin.regionId!, displayWorkspaceId: review.origin.workspaceId!, groupId: review.origin.tabGroupId! }
      if (!target) throw new Error('Choose an existing destination for this new Tab.')
      const inspected = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: `fork-location:${mintObjectId()}`,
        operation: 'space.inspect', target })
      if (inspected.operation !== 'space.inspect') throw new Error('The original location inspection returned an unrelated result.')
      requireOriginalRegion(review)
      const current = useAppStore.getState(), layout = review.origin.workspaceId ? current.layouts[review.origin.workspaceId] : undefined
      const group = layout?.groups.find(value => value.id === review.origin.tabGroupId)
      const focus = current.mainSurface === 'workbench' && current.activeWorkspaceId === review.origin.workspaceId &&
        layout?.activeGroupId === review.origin.tabGroupId && group?.activeTabId === review.origin.tabId &&
        Boolean(review.origin.tabId && current.tabs[review.origin.tabId]?.layout.activeRegionId === review.origin.regionId)
      const confirmedDestination = review.placement === 'session' && newTab ? requireAgentNewTabDestination(newTab, inspected.catalog, current.layouts, { hostId: review.hostId }) : undefined
      const request = currentForkRequest(review, currentSession(review), inspected.catalog, destination, focus, confirmedDestination)
      if (retainSideQuestion) {
        restoreUnsentDraft = await retainSideQuestion()
        requireOriginalRegion(review)
      }
      dispatched = true
      publish(review.operationId, { busy: false, dispatching: true })
      const result = await current.executeControl(request)
      if (result.operation !== 'agent.open' || review.sideQuestion && result.requestId !== review.operationId) {
        throw new Error('Fork returned an unrelated receipt. Inspect its original operation.')
      }
      const report = acceptReport(operation, result)
      publish(review.operationId, { report, notice: observedOperation(operation)?.message ?? null })
    } catch (cause) {
      if (!dispatched) restoreUnsentDraft?.()
      const notice = `${presentError(cause)}${dispatched ? ' Inspect this operation; do not repeat creation.' : ' Fork was not dispatched.'}`
      const held = observedOperation(operation)
      updateAgentOperation(operation, { phase: held?.report?.agent ? held.phase : dispatched ? 'unconfirmed' : 'failed', message: notice })
      publish(review.operationId, { notice, ...(!dispatched ? { operationId: null, busy: false } : {}) })
    } finally { publish(review.operationId, dispatched ? { dispatching: false } : { busy: false }) }
  }
  async function inspect(requested?: AgentOperationFeedback) {
    const { report: currentReport, ...current } = stateRef.current
    const operation = requested ?? current.operation
    const operationId = requested?.operationId ?? current.operationId
    const shown = operationId === current.operationId
    if (!operationId || !operation || shown && current.busy || readOnly) return null
    const heldReport = shown ? currentReport : observedOperation(operation)?.report
    beginAgentOperation({ ...operation, phase: 'unconfirmed', ...(heldReport ? { report: heldReport } : {}) })
    const revision = receiptRevision.current, observed = observedOperation(operation)
    publish(operationId, { busy: true, notice: null })
    try {
      const result = await useAppStore.getState().executeControl({ schemaVersion: 5, requestId: `fork-check:${mintObjectId()}`,
        operation: 'space.inspect', target: { requestId: operationId } })
      if (result.operation !== 'space.inspect' || result.request && (result.request.requestId !== operationId ||
        result.request.report && result.request.report.requestId !== operationId)) throw new Error('Operation inspection returned an unrelated result.')
      // Both menu and card inspections are fenced behind a newer original-operation receipt.
      if (shown && receiptRevision.current !== revision || observedOperation(operation) !== observed) return null
      const report = result.request?.report ? acceptReport(operation, result.request.report) : null
      const notice = result.request?.known ? report ? null : 'The original operation is known; its result remains unconfirmed.'
        : 'The original operation has not been observed. Creation has not been repeated.'
      if (!report) updateAgentOperation(operation, { phase: observed?.report?.agent ? observed.phase : 'unconfirmed', message: notice ?? undefined })
      publish(operationId, { report: report ?? observed?.report ?? null, notice })
      const original = report ?? observed?.report
      return { settled: Boolean(sideQuestionSettled(original)), notice: retainedRetiredQuestion(original) ?? notice }
    } catch (cause) {
      if ((!shown || receiptRevision.current === revision) && observedOperation(operation) === observed) {
        updateAgentOperation(operation, { phase: observed?.report?.agent ? observed.phase : 'unconfirmed', message: presentError(cause) })
        publish(operationId, { notice: presentError(cause) })
        return { settled: false, notice: presentError(cause) }
      }
      return null
    } finally { publish(operationId, { busy: false }) }
  }
  function openReview(review: CurrentForkReview, displayId: string | null = null, retainSideQuestion?: () => Promise<() => void>) {
    const pending = stateRef.current
    const report = pending.operation ? observedOperation(pending.operation)?.report ?? pending.report : pending.report
    if (readOnly || pending.busy || pending.operationId && !pending.review && !creationSettled(report)) return false
    const current = useAppStore.getState()
    update({ ...emptyState(), operationId: review.operationId, review, displayId, ...(retainSideQuestion ? { retainSideQuestion } : {}), ...(review.placement === 'session' ? {
      destinations: agentNewTabDestinations(spatialCatalog(current, scratchTopicsForConfig(current.config, current.scratchTopicSnapshots) ?? []), current.layouts, { hostId: review.hostId })
    } : {}) })
    return true
  }
  function cancel() {
    if (stateRef.current.review) update(emptyState())
  }
  function actionAt(origin = linkOrigin, derived?: CurrentForkReview['derived'], displayId: string | null = null,
    transfer?: (review: CurrentForkReview) => boolean): CurrentForkMenuAction | null {
    if (!session) return null
    const reason = currentForkUnavailableReason(session, origin, readOnly, sessionSource)
    const presented = sharedOperation?.report ? { ...state, report: sharedOperation.report } : state
    // The official row also owns inspection of a previously submitted request.
    const unsupported = !readOnly && !supportsCurrentFork(session) && Boolean(derived || !state.operationId && !state.notice)
    return { reason, unsupported, control: <AgentCurrentForkControls reason={reason} readOnly={readOnly}
      unsettled={Boolean(state.busy || state.operationId && !state.review && !creationSettled(presented.report))}
      state={derived ? emptyState() : presented} derived={derived} begin={() => {
      if (reason) return
      const review = reviewCurrentFork(session, origin, mintObjectId(), sessionSource, derived)
      if (!transfer?.(review)) openReview(review, displayId)
    }} inspect={() => { void inspect() }} /> }
  }
  function sideQuestionAt(origin: OpenHttpLinkOrigin, displayId: string | null = null): ConversationSideQuestionControls {
    const report = sharedOperation?.report ?? state.report
    const draftOwner = session && !readOnly && (!origin.sessionId || origin.sessionId === session.id) &&
      origin.workspaceId && origin.tabGroupId && origin.tabId && origin.regionId ? {
        hostId: session.control.hostId, agentSessionId: session.control.agentSessionId,
        workspaceId: origin.workspaceId, tabGroupId: origin.tabGroupId, tabId: origin.tabId, regionId: origin.regionId
      } : undefined
    const settled = sideQuestionSettled(report)
    const operation = state.review?.sideQuestion ? { id: state.review.operationId, phase: 'review' as const, notice: null }
      : state.operation ? { id: state.operation.operationId,
        phase: state.busy || state.dispatching ? 'pending' as const : settled
          ? 'settled' as const : state.operationId ? 'unconfirmed' as const : 'failed' as const, notice: retainedRetiredQuestion(report) ?? state.notice }
        : null
    return { available: Boolean(draftOwner && session && !currentForkUnavailableReason(session, origin, readOnly)), draftOwner,
      operation, inspect(draft) {
        if (!draftOwner || draft.source.agentSessionId !== draftOwner.agentSessionId) return Promise.resolve(null)
        const operationId = draft.operationId
        return inspect({ kind: 'fork', operationId, phase: 'unconfirmed', startedAt: Date.now(), subject: {
          hostId: draftOwner.hostId, agentSessionId: draftOwner.agentSessionId, regionId: draftOwner.regionId
        } })
      }, prepare() {
      if (!draftOwner || !session || currentForkUnavailableReason(session, origin, readOnly)) return null
      const review = reviewCurrentFork(session, origin, mintObjectId())
      return currentForkSourceMatches(review, currentSession(review)) ? { ...review, sideQuestion: true } : null
    }, review(original, annotation, retain) {
      if (!currentForkSourceMatches(original, currentSession(original))) return '原会话、运行或原生身份已变化。请核对当前对话。'
      if (original.origin.tabId !== origin.tabId || original.origin.regionId !== origin.regionId ||
        original.origin.workspaceId !== origin.workspaceId || original.origin.tabGroupId !== origin.tabGroupId) return '原对话的位置已变化。请核对当前对话。'
      const attempted = observedOperation({ kind: 'fork', operationId: original.operationId, phase: 'pending', startedAt: 0,
        subject: { hostId: original.hostId, agentSessionId: original.source.agentSessionId, regionId: origin.regionId } })
      if (attempted && attempted.phase !== 'failed') return '侧问已提交。请在 Derive 中检查原请求的回执。'
      const instruction = formatConversationQuote({ ...annotation, sourceSessionId: original.source.agentSessionId })
      return openReview({ ...original, derived: { id: 'side-question', label: '侧问', instruction } }, displayId, retain)
        ? null : '还有一个原分叉请求待确认。请从 Derive 菜单检查它的回执。'
    } }
  }
  function reviewAt(origin: Partial<OpenHttpLinkOrigin>, label: string, active: boolean, displayId: string | null = null, trigger?: HTMLElement | null) {
    const review = state.review
    if (!review || state.displayId !== displayId || review.origin.tabId !== origin.tabId ||
      review.origin.regionId !== origin.regionId || review.origin.workspaceId !== origin.workspaceId ||
      review.origin.tabGroupId !== origin.tabGroupId) return null
    return <ForkReviewPage key={review.operationId} review={review} destinations={state.destinations} label={label} active={active}
      executorId={session?.executorId} readOnly={readOnly} returnTrigger={trigger} cancel={cancel}
      select={(destination, newTab) => { void select(destination, newTab) }} />
  }
  return { actionAt, reviewAt, sideQuestionAt, openReview, cancel, reviewOrigin: state.review?.origin }
}

function ForkInstruction({ instruction }: { instruction: string }) {
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  return <div className="agent-current-fork__instruction-group">
    <button type="button" className="agent-current-fork__disclosure" data-fork-instruction-toggle=""
      aria-controls={id} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      <DisclosureIcon size={12} aria-hidden="true" />{expanded ? 'Show less' : 'Show full instruction'}
    </button>
    <div id={id} className="agent-current-fork__instruction" data-expanded={expanded || undefined}
      role={expanded ? 'region' : undefined} aria-label={expanded ? 'Full instruction' : undefined}
      tabIndex={expanded ? 0 : undefined}>{instruction}</div>
  </div>
}

/** Menu selection opens the review workface. Only submitted operations appear in the menu. */
function AgentCurrentForkControls({ reason, readOnly, unsettled, state, derived, begin, inspect }: Controls) {
  const DropdownMenu = useContext(WorkbenchMenuScope)
  return <>
    <DropdownMenu.Item className="tab-context-menu__item" {...deriveTriggerProps} data-current-fork-action={derived ? undefined : ''} data-derived-action={derived?.id}
      aria-disabled={reason || unsettled ? true : undefined} disabled={!reason && unsettled}
      onSelect={event => { if (reason) event.preventDefault(); else begin() }}>
      {derived ? <DerivedActionIcon size={14} /> : <ConversationForkIcon size={14} />}<span>{derived ? `${derived.label}…` : 'Fork current conversation…'}</span>
    </DropdownMenu.Item>
    {state.operationId && !state.review ? <DropdownMenu.Label className="agent-region-menu__context agent-current-fork" data-current-fork-operation={state.operationId}>
      <strong>{state.busy ? 'Checking fork…' : state.report?.outcome === 'retired' ? 'Fork target closed' : state.report?.outcome === 'opened' ? 'Fork opened' : state.dispatching ? 'Fork request pending' : 'Fork needs review'}</strong>
      <span>Operation: {state.operationId}</span>
      {state.report?.agent ? <span>New Session: {state.report.agent.agentSessionId}{state.report.agent.runId ? ` · Run: ${state.report.agent.runId}` : ' · Run unknown'}</span> : null}
      {state.report?.to ? <span>Region: {state.report.to.regionId}</span> : null}
      {state.report?.issues.map((issue, index) => <span key={`${issue.step}:${index}`}>{issue.step}: {issue.message} {issue.recovery}</span>)}
      {state.report?.outcome !== 'opened' ? <span>The original Agent remains available. Check this operation without repeating creation.</span> : null}
    </DropdownMenu.Label> : null}
    {state.notice ? <DropdownMenu.Label className="agent-region-menu__context agent-current-fork"><span role="status">{state.notice}</span></DropdownMenu.Label> : null}
    {state.operationId && !state.review ? <DropdownMenu.Item className="tab-context-menu__item" disabled={state.busy || readOnly}
      onSelect={event => { event.preventDefault(); inspect() }}><ThemeActionSearchIcon size={14} /><span>Check fork operation</span></DropdownMenu.Item> : null}
  </>
}

function ForkReviewPage({ review, destinations, label, active, executorId, readOnly, returnTrigger, cancel, select }: {
  review: CurrentForkReview; destinations: ForkState['destinations']; label: string; active: boolean; executorId?: string | undefined;
  readOnly: boolean; returnTrigger?: HTMLElement | null | undefined; cancel(): void;
  select(destination: OpenDestination, newTab?: AgentNewTabDestination): void
}) {
  const surface = useRef<HTMLElement>(null)
  const [destinationKey, setDestinationKey] = useState<string | null>(null)
  const selected = destinations?.find(item => item.value === destinationKey)?.destination
  useLayoutEffect(() => {
    const node = surface.current
    if (!active || !node) return
    const trigger = returnTrigger ?? originalDerivedRegionTrigger(node, review.origin.sessionId, review.origin.regionId)
    const restoreBackground = isolateDerivedBackground(node)
    const first = node.querySelector<HTMLElement>('[data-fork-instruction-toggle], [data-destination="tab"], [data-destination="right"], [aria-label="Fork destination"]')
      ?? node.querySelector<HTMLElement>('[data-takeover-close]')
    first?.focus({ preventScroll: true })
    const frame = node.ownerDocument.defaultView?.requestAnimationFrame(() => {
      const focused = node.ownerDocument.activeElement
      if (focused === node.ownerDocument.body || focused === trigger) first?.focus({ preventScroll: true })
    })
    return () => {
      if (frame !== undefined) node.ownerDocument.defaultView?.cancelAnimationFrame(frame)
      restoreBackground()
      restoreDerivedFocus(node, trigger)
    }
  }, [active, returnTrigger, review])
  const title = review.derived?.label ?? 'Fork current conversation'
  const passage = review.sideQuestion && review.derived ? parseConversationQuote(review.derived.instruction) : null
  return <DerivedActionPage surfaceRef={surface} active={active} className="session-takeover--handoff agent-fork-page"
    data-current-fork-review="" aria-label={title} closeLabel={review.sideQuestion ? '取消侧问' : 'Cancel fork'} onClose={cancel}
    origin={<DerivedActionOrigin label={label} executorId={executorId} providerId={review.source.expectedNativeHandle.providerId} />}
    heading={<><h2>{title}</h2><p>{review.sideQuestion ? '从当前对话分叉，选中的原文会随问题一起带过去。' : 'Continue a copy of this conversation in a new workface.'}</p></>}>
    {passage ? <div className="agent-current-fork__instruction agent-current-fork__side-question" data-expanded>
      <p>{passage.note}</p><blockquote>{passage.quote}</blockquote>
    </div> : review.derived ? <ForkInstruction instruction={review.derived.instruction} /> : null}
    {readOnly ? <p role="status">This view is read-only.</p>
      : review.placement === 'session' ? <div className="agent-fork-page__destination">
        <SelectionField label="Fork destination" value={destinationKey} onValueChange={setDestinationKey}
          placeholder="Choose an existing destination" options={destinations ?? []} />
        {!destinations?.length ? <p role="status">No existing destination is confirmed.</p> : null}
        <Button type="button" disabled={!selected} onClick={() => select('tab', selected)}>Fork in new Tab</Button>
      </div> : review.sideQuestion ? <Button type="button" variant="primary" data-destination="right" onClick={() => select('right')}>在右侧提问</Button>
        : <OpenDestinationBar canSplit allowedDestinations={CURRENT_FORK_DESTINATIONS}
        accessibleContext="Choose where to fork the current conversation" onSelect={destination => select(destination)} />}
    <details className="agent-current-fork__source">
      <summary className="agent-current-fork__disclosure"><DisclosureIcon size={12} aria-hidden="true" />{review.sideQuestion ? '来源与运行详情' : 'Source and Run'}</summary>
      <dl><div><dt>Agent</dt><dd>{review.source.agentSessionId}</dd></div>
        <div><dt>Native conversation</dt><dd>{review.source.expectedNativeHandle.sessionId}</dd></div>
        <div><dt>Run</dt><dd>{review.source.expectedRun.runId}</dd></div></dl>
    </details>
  </DerivedActionPage>
}
