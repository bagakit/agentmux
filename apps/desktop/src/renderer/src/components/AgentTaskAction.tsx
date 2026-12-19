import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { SemanticIcon, type SemanticIconId } from '@agentmux/client-ui/icons'
import { PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID, scratchTopicLogicalPath } from '@agentmux/host/mote-model'
import { Button } from '@agentmux/client-ui/components/Button'
import { Textarea } from '@agentmux/client-ui/input'
import { useScratchTopics } from '../hooks/useScratchTopics'
import { scratchMoteTopics } from '../lib/scratch-topic-snapshots'
import { initializeLauncherState, useLauncherInputReady, useLauncherState } from '../lib/launcher-state'
import { useAppStore } from '../store'
import { agentDeriveDefinition, agentDeriveRoutes, resolveAgentDeriveCatalog, type AgentDeriveRoute, type AgentDeriveSource, type AgentDerivedAction } from '@agentmux/core/agent-derived-actions'
import { agentDeriveMenu } from '../lib/agent-derive-menu'
import { agentTaskPresetIcon, agentTaskPresetPrompt } from '../lib/agent-task-presets'
import { AgentTaskReviewPage, type AgentTaskReview } from './AgentTaskReview'
import { ExistingAgentField } from './ExistingAgentField'
import type { ExistingAgentTarget } from '../lib/session-presentation'
import { handoffAgentTask, handoffMoteTask, type AgentTaskDelivery, type AgentTaskDeliveryIssue } from '../lib/agent-task-handoff'
import { requestAgentConversationFloatingOpen, requestPmoTeamsTopicFloatingOpen } from '../lib/pmo-teams-topic-floating'
import { MoteActionChooser } from './MoteActionChooser'
import { DeriveActionLabel, deriveTriggerProps, DeriveHeading, DeriveInstruction, DerivePanel } from './DerivePanel'
import { prepareAgentTask, taskMaterialCommand, taskPacket, type AgentTaskPacket, type PreparedAgentTask } from '../lib/agent-task-packet'

export type AgentTaskRecipient = { kind: 'mote'; topicId: string; hostId?: string } | { kind: 'new-agent'; targetKey: string }
  | { kind: 'existing-agent'; target: ExistingAgentTarget | null }
/** Adapt the selected material only after the user chooses a task and a recipient. */
export function deriveTaskActions(actions: readonly AgentDerivedAction[], count: number,
  packet: (prompt: string) => AgentTaskPacket, hasAgentMenu: boolean): AgentTaskActionItem[] {
  const catalogue = resolveAgentDeriveCatalog({ actions: [...actions] })
  return agentDeriveMenu(catalogue, count, 'tasks', hasAgentMenu).flatMap<AgentTaskActionItem>(item => {
    const { routes } = item
    if (item.kind === 'preset') {
      const prompt = (recipient: AgentTaskRecipient) => agentTaskPresetPrompt(item.id, recipient.kind)
      return [{ id: item.id, label: item.label, description: item.description, icon: agentTaskPresetIcon(item.id), routes,
        previewPrompt: prompt, createTask: async recipient => packet(prompt(recipient)) }]
    }
    if (item.kind !== 'custom') return []
    const { action } = item
    return [{ id: `custom:${action.id}`, label: action.label, icon: 'action.derived-action', routes,
      executorId: action.executorId, allowedExecutorIds: action.allowedExecutorIds,
      previewPrompt: () => action.instruction, createTask: async () => packet(action.instruction) }]
  })
}
export type AgentTaskActionItem = {
  routes?: readonly AgentDeriveRoute[]
  id: string; label: string; description?: string; icon?: SemanticIconId; executorId?: string | undefined; allowedExecutorIds?: string[] | undefined
  /** Material stays separate from the editable instruction, including after draft restoration. */
  material?: { preview: ReactNode; compose(instruction: string): string }
  onQueued?(recipient: ExistingAgentTarget, delivery: AgentTaskDelivery): void
  previewPrompt?(recipient: AgentTaskRecipient): string
  createTask(recipient: AgentTaskRecipient): Promise<AgentTaskPacket>
}
type NewAgentPreparation = { kind: 'prepared'; open(): void } | { kind: 'refused'; detail: string }
type NewAgentTarget = { key: string; ready?: boolean; label?: string; details?: ReactNode
  onTask(task: PreparedAgentTask, current: () => boolean, actionId: string, executorId?: string, allowedExecutorIds?: string[]): Promise<NewAgentPreparation | undefined> }
type TaskResult = PreparedAgentTask & { state: 'queued' | 'not-queued' | 'retained' | 'unconfirmed' | 'prepared'; detail?: string; reason?: string; code?: string; draftSaved?: boolean; delivery?: AgentTaskDelivery; openPrepared?: () => void }
type RecordedTaskResult = TaskResult & { actionLabel: string }
const hasRetainedTask = (result: TaskResult | undefined) => Boolean(result && (result.state !== 'not-queued' || result.draftSaved))
type TaskProps = { review?: AgentTaskReview; scopeKey: string; active?: boolean; orientation?: 'horizontal' | 'vertical'
  existingAgentSources?: readonly AgentDeriveSource[] | undefined
  newAgent?: NewAgentTarget; portalContainer?: HTMLElement | null; sourceCount?: number; sourceChanged?: boolean } & (
  { actions: readonly AgentTaskActionItem[]; preview?: never; createTask?: never }
  | { actions?: never; preview: string; createTask(): Promise<string> })

function RetainedTaskDetails({ task, label }: { task: PreparedAgentTask & { code?: string }; label: string }) {
  const [expanded, setExpanded] = useState(false)
  const commands = useMemo(() => expanded ? taskMaterialCommand(task) : null, [expanded, task])
  return <details className="mote-task-details" onToggle={event => setExpanded(event.currentTarget.open)}><summary>{label} · Task details</summary><pre tabIndex={0}>{task.prompt}</pre>
    {commands ? <details><summary>Read the original sources</summary><pre tabIndex={0} data-task-read-commands>{commands}</pre></details> : null}
    {task.code ? <p>Delivery code <code>{task.code}</code></p> : null}
  </details>
}

/** One chooser and handoff owner; changing presentation never changes Main input ownership. */
export function AgentTaskAction({ review, scopeKey, active = true, orientation = 'horizontal', newAgent, existingAgentSources, portalContainer, sourceCount, sourceChanged, ...input }: TaskProps) {
  const topicId = useLauncherState(state => state.moteTopicId ?? PMO_TEAMS_TOPIC_ID)
  const inputReady = useLauncherInputReady()
  const inputIssue = useLauncherState(state => inputReady ? null : state.persistenceIssue)
  const selectMote = useLauncherState(state => state.selectMote)
  const legacy = input.actions === undefined
  // Agent destinations are local to this discussion and never replace the saved Mote.
  const [agentChoice, setAgentChoice] = useState<{ scopeKey: string; kind: 'new-agent' } |
    { scopeKey: string; kind: 'existing-agent'; target: ExistingAgentTarget | null } | null>(review ? { scopeKey, kind: 'new-agent' } : null)
  const allTasks: readonly AgentTaskActionItem[] = input.actions ?? [{ id: 'task', label: 'Ask Mote to handle setup', createTask: input.createTask! }]
  const reviewing = !!review?.actionId
  const tasks = reviewing ? allTasks.filter(action => action.id === review.actionId) : allTasks
  const defaultRoutes = agentDeriveRoutes(agentDeriveDefinition('task'), sourceCount ?? 1)
  const routesFor = (action: AgentTaskActionItem) => action.routes ?? defaultRoutes
  const supports = (action: AgentTaskActionItem, kind: AgentTaskRecipient['kind']) => routesFor(action).some(route =>
    route.target === kind && (kind === 'new-agent' ? route.trigger === 'confirm-launcher' : route.trigger === 'send-task'))
  const allowMotes = tasks.some(action => supports(action, 'mote'))
  const allowExisting = !!existingAgentSources && tasks.some(action => supports(action, 'existing-agent'))
  const allowNew = !!newAgent && tasks.some(action => supports(action, 'new-agent'))
  const hasRecipient = allowMotes || allowExisting || allowNew
  const choice = agentChoice?.scopeKey === scopeKey && (agentChoice.kind === 'existing-agent' ? allowExisting : allowNew)
    ? agentChoice : null
  const recipient: AgentTaskRecipient = choice?.kind === 'existing-agent' ? { kind: choice.kind, target: choice.target }
    : newAgent && choice ? { kind: 'new-agent', targetKey: newAgent.key }
    : allowMotes ? { kind: 'mote', topicId }
    : allowExisting ? { kind: 'existing-agent', target: null }
    : newAgent && allowNew ? { kind: 'new-agent', targetKey: newAgent.key } : { kind: 'mote', topicId }
  const { topics, error } = useScratchTopics(SCRATCH_WORKSPACE_ID, active && allowMotes && (!review || reviewing && recipient.kind === 'mote'))
  const recipientReady = recipient.kind === 'existing-agent' ? !!recipient.target : recipient.kind === 'new-agent' || inputReady
  // Only Mote targets are relative to the configured Topics workspace.
  const workspace = useAppStore(state => recipient.kind === 'mote'
    ? state.config?.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID) : undefined)
  const ownerKey = recipient.kind === 'mote'
    ? JSON.stringify([scopeKey, workspace?.id, workspace?.hostId, workspace?.path, recipient])
    : JSON.stringify([scopeKey, recipient])
  // Existing inline help may finish its authorized handoff while hidden. A detached menu
  // has no current submission intent; already admitted queue receipts are still retained.
  const permitted = portalContainer === undefined && legacy || active && (review ? reviewing : portalContainer !== null)
  const lifetime = useRef({ key: ownerKey, permitted, generation: 0 })
  if (lifetime.current.key !== ownerKey || lifetime.current.permitted !== permitted) lifetime.current = { key: ownerKey, permitted, generation: lifetime.current.generation + 1 }
  const [results, setResults] = useState<Record<string, Record<string, RecordedTaskResult>>>({})
  const ownedResults = results[ownerKey]
  const [busy, setBusy] = useState(false), inFlight = useRef(false)
  const root = useRef<HTMLDivElement>(null), live = useRef(true)
  const activeRef = useRef(active); activeRef.current = active
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  const actions = tasks.filter(action => supports(action, recipient.kind))
  const resultKey = (action: AgentTaskActionItem) => JSON.stringify([ownerKey, action.id])
  const editorField = useRef<HTMLTextAreaElement>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [draftIssue, setDraftIssue] = useState(false)
  const editorAction = editing ? actions.find(action => resultKey(action) === editing && !hasRetainedTask(ownedResults?.[action.id])) : undefined
  const reviewed = reviewing ? actions[0] : undefined
  // Review edits belong to this action and source, even if the destination changes.
  const promptKey = (action: AgentTaskActionItem) => review ? JSON.stringify([scopeKey, action.id]) : resultKey(action)
  const promptDraft = (action: AgentTaskActionItem, drafts: ReturnType<typeof useLauncherState.getState>['drafts']) =>
    drafts[`focus-task-prompt:${promptKey(action)}`]?.prompt ?? drafts[`focus-task-prompt:${resultKey(action)}`]?.prompt
  const edited = reviewed ?? editorAction
  const editorKey = edited ? promptKey(edited) : null
  const savedPrompt = useLauncherState(state => edited ? promptDraft(edited, state.drafts) : undefined)
  const editValue = savedPrompt ?? (reviewed ?? editorAction)?.previewPrompt?.(recipient) ?? ''
  useLayoutEffect(() => { if (active && editorKey) editorField.current?.focus({ preventScroll: true }) }, [active, editorKey, portalContainer])
  useEffect(() => { if (!active) setEditing(null) }, [active])
  function editPrompt(key: string) {
    setDraftIssue(Boolean(useLauncherState.getState().persistenceIssue))
    setEditing(key)
  }
  const open = (target: AgentTaskRecipient, task?: TaskResult) => {
    if (target.kind === 'existing-agent') {
      if (target.target) requestAgentConversationFloatingOpen(target.target.sessionId, target.target.hostId)
    } else if (target.kind === 'mote') {
      const reference = task?.delivery?.reference
      if (reference && 'displayWorkspaceId' in reference) requestAgentConversationFloatingOpen(reference.sessionId, reference.hostId, undefined, reference)
      else requestPmoTeamsTopicFloatingOpen({ targetTopicId: target.topicId })
    } else task?.openPrepared?.()
  }
  async function handoff(action: AgentTaskActionItem, invoker: HTMLElement, editedPrompt?: string) {
    if (inFlight.current) return
    const capturedRecipient = recipient, original = ownedResults?.[action.id]
    if (original && hasRetainedTask(original)) { open(capturedRecipient, original); return }
    if (!recipientReady) return
    const generation = lifetime.current.generation
    const current = () => live.current && lifetime.current.permitted && lifetime.current.key === ownerKey && lifetime.current.generation === generation
    const mayNavigate = () => current() && activeRef.current && root.current?.isConnected &&
      !root.current.closest('[hidden], [inert]') &&
      (document.activeElement === invoker || document.activeElement === document.body)
    inFlight.current = true; setBusy(true)
    let task: PreparedAgentTask = { prompt: editedPrompt ?? (legacy ? input.preview! : '') }
    let deliveryIssue: AgentTaskDeliveryIssue | undefined
    const remember = (value: TaskResult) => {
      if (live.current) setResults(previous => ({ ...previous, [ownerKey]: { ...previous[ownerKey], [action.id]: { ...value, actionLabel: action.label } } }))
    }
    const create = async (target = capturedRecipient) => {
      task = prepareAgentTask(await action.createTask(target))
      if (editedPrompt !== undefined) task = { ...task, prompt: editedPrompt }
      if (action.material) task = { ...task, prompt: action.material.compose(task.prompt) }
      return taskPacket(task)
    }
    try {
      if (capturedRecipient.kind === 'new-agent') {
        await create()
        if (!current()) return
        // The caller prepares the exact original Launcher; only its explicit submit starts an Agent.
        const preparation = await newAgent!.onTask(task, current, action.id, action.executorId, action.allowedExecutorIds)
        if (!preparation) return
        remember(preparation.kind === 'prepared'
          ? { state: 'prepared', ...task, openPrepared: preparation.open, detail: 'Task prepared in the original Launcher. Choose an Executor there to start an Agent.' }
          : { state: 'not-queued', ...task, detail: preparation.detail })
        return
      }
      const rejected = (failure: AgentTaskDeliveryIssue) => {
        deliveryIssue = failure
        remember({ ...task, ...failure })
      }
      if (capturedRecipient.kind === 'existing-agent') {
        await create()
        if (!current() || !capturedRecipient.target) return
        const reply = handoffAgentTask(capturedRecipient.target, task, rejected, existingAgentSources ?? [], action.allowedExecutorIds)
        if (reply.state !== 'superseded') remember(deliveryIssue ? { ...task, ...deliveryIssue } : { ...reply, state: reply.state })
        if (reply.state === 'queued' && action.onQueued && reply.delivery) action.onQueued(capturedRecipient.target, reply.delivery)
        else if (mayNavigate() && reply.state === 'queued') open(capturedRecipient)
        return
      }
      const topic = topics?.find(item => item.id === capturedRecipient.topicId)
      const rootPath = workspace && topic ? scratchTopicLogicalPath(workspace, topic) : null
      if (!workspace || !topic || rootPath === null) {
        remember({ state: 'not-queued', ...task, detail: 'Could not confirm this Mote. Task not sent; open it or refresh the Mote list.' })
        if (mayNavigate()) open(capturedRecipient)
        return
      }
      const reply = await handoffMoteTask({ workspace, topic, rootPath }, hostId => create({ ...capturedRecipient, hostId }),
        current, rejected, existingAgentSources ?? [], action.allowedExecutorIds)
      if (!live.current || reply.state === 'superseded') return
      remember(deliveryIssue && reply.state === 'queued' ? { ...task, ...deliveryIssue } : { ...reply, state: reply.state })
      if (mayNavigate() && reply.state !== 'retained' && reply.state !== 'unconfirmed') open(capturedRecipient)
    } catch (cause) {
      remember({ state: capturedRecipient.kind === 'new-agent' ? 'unconfirmed' : 'not-queued', ...task,
        detail: cause instanceof Error ? cause.message : 'This task was not confirmed. Your settings and original drafts are kept.' })
    } finally {
      inFlight.current = false; if (live.current) setBusy(false)
    }
  }
  // Keep the original handoff owner and its receipts mounted without rebuilding a closed preview.
  if (portalContainer === null && !reviewing) return null
  const motes = allowMotes ? scratchMoteTopics(topics) : []
  const chooser = hasRecipient && <MoteActionChooser active={active} showMotes={allowMotes} motes={motes} topicId={topicId} pending={busy} {...(portalContainer ? { menuContainer: portalContainer } : {})}
    existingAgent={allowExisting ? { selected: recipient.kind === 'existing-agent',
      onSelect: () => setAgentChoice({ scopeKey, kind: 'existing-agent', target: recipient.kind === 'existing-agent' ? recipient.target : null }) } : undefined}
    onSelect={id => { setAgentChoice(null); selectMote(id) }} newAgent={newAgent && allowNew ? { kind: 'new-agent', key: newAgent.key,
      ...(newAgent.label !== undefined ? { label: newAgent.label } : {}), selected: recipient.kind === 'new-agent', onSelect: () => setAgentChoice({ scopeKey, kind: 'new-agent' }) } : undefined} />
  function actionButton(action: AgentTaskActionItem) {
    const key = resultKey(action), original = ownedResults?.[action.id]
    const retainedAgent = recipient.kind === 'new-agent' && hasRetainedTask(original)
    const label = legacy ? busy ? 'Preparing task…' : original?.state === 'queued' ? 'Open queued task'
      : original?.state === 'unconfirmed' || original?.state === 'retained' ? 'Check original task' : original?.draftSaved ? 'Open task draft' : action.label : action.label
    const hasPreview = orientation === 'vertical' && action.previewPrompt !== undefined
    const draft = hasPreview && !hasRetainedTask(original) ? promptDraft(action, useLauncherState.getState().drafts) : undefined
    return <button type="button" key={action.id} className={orientation === 'vertical' ? 'tab-context-menu__item mote-task-action__button' : 'launcher-mote__create'}
      title={hasPreview ? undefined : action.description} aria-description={action.description} data-mote-task-action-id={action.id}
      {...(hasPreview ? deriveTriggerProps : {})}
      disabled={busy || (!review && (!recipientReady || (retainedAgent && !original?.openPrepared)))} onClick={event => {
        if (review) { review.open(action.id); return }
        if (draft !== undefined) editPrompt(key)
        else void handoff(action, event.currentTarget)
      }}>
      {orientation === 'vertical' && action.icon ? <DeriveActionLabel icon={action.icon}>{label}</DeriveActionLabel> : <span>{label}</span>}
      {orientation !== 'vertical' && action.description ? <small>{action.description}</small> : null}
    </button>
  }

  function previewAction(action: AgentTaskActionItem) {
    if (editorAction === action && editorKey) return <div className="mote-task-prompt__editor" data-prompt-editor={action.id}>
      <Textarea ref={editorField} data-derive-preview-focus="" aria-label={`Task prompt · ${action.label}`} value={editValue} readOnly={busy}
        onChange={event => setDraftIssue(!useLauncherState.getState().setDraft(`focus-task-prompt:${editorKey}`, 'prompt', event.currentTarget.value))} />
      {draftIssue ? <p role="status">Could not confirm saving this draft. Your text is still available here.</p> : null}
      <div className="derive-panel__editor-actions">
        <Button type="button" data-derive-preview-focus="" disabled={busy} onClick={() => {
          setEditing(null)
          Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[data-mote-task-action-id]') ?? [])
            .find(button => button.dataset.moteTaskActionId === action.id)?.focus({ preventScroll: true })
        }}>Back</Button>
        <Button type="button" data-derive-preview-focus="" disabled={!recipientReady || busy || !editValue.trim()} onClick={event => void handoff(action, event.currentTarget, editValue)}>
          {recipient.kind === 'new-agent' ? 'Prepare task' : 'Send task'}
        </Button>
      </div>
    </div>

    const key = resultKey(action)
    const original = ownedResults?.[action.id]
    const editable = !hasRetainedTask(original) && (review || recipient.kind !== 'existing-agent' || recipientReady)
    const prompt = editable ? promptDraft(action, useLauncherState.getState().drafts) : original?.prompt
    return <div className="mote-task-prompt" data-prompt-preview={action.id}>
      <DeriveInstruction tabIndex={-1} role="region" aria-label={`Instruction · ${action.label}`} className="mote-task-prompt__body" data-derive-preview-focus="">{prompt ?? action.previewPrompt?.(recipient) ?? action.description}</DeriveInstruction>
      {editable && action.previewPrompt ? <Button type="button" data-derive-preview-focus="" className="mote-task-prompt__caption" aria-label={`Edit prompt · ${action.label}`} onClick={() => review ? review.open(action.id, true) : editPrompt(key)}>
        <SemanticIcon name="action.edit" size={12} />Edit prompt
      </Button> : null}
    </div>
  }
  const feedback = <>
    {allowMotes && recipient.kind === 'mote' && !recipientReady ? <p role="status">{inputIssue ?? 'Reading saved Mote choice…'} {inputIssue ? <Button type="button" onClick={() => void initializeLauncherState().catch(() => {})}>Retry saved input</Button> : null}</p> : null}
    {!legacy && busy ? <p role="status">Preparing task…</p> : null}
    {Object.entries(ownedResults ?? {}).map(([actionId, original]) => reviewed && reviewed.id !== actionId ? null : <div className="mote-task-action__result" key={actionId}>
      <div role="status"><p className={original.reason ? 'mote-task-action__delivery-status' : undefined}>{original.state === 'queued'
        ? recipient.kind === 'existing-agent' ? 'Task queued.' : 'Task queued. Open Mote to follow up.' : original.detail}</p>
        {original.reason ? <p>{original.reason}</p> : null}</div>
      {original.delivery && (recipient.kind === 'existing-agent' || original.state === 'unconfirmed' || original.state === 'retained') ? <Button type="button" onClick={() => open(recipient, original)}>Open original conversation</Button> : null}
      {recipient.kind === 'mote' && original.state === 'not-queued' && !original.draftSaved ? <Button type="button" onClick={() => open(recipient)}>Open selected Mote</Button> : null}
      {original.openPrepared && !actions.some(action => action.id === actionId) ? <Button type="button" onClick={() => open(recipient, original)}>Open original Launcher</Button> : null}
      {!legacy ? <RetainedTaskDetails task={original} label={original.actionLabel} /> : null}
    </div>)}
    {error && (!review || recipient.kind === 'mote') ? <p role="status">Mote list could not be confirmed. Your saved choice is kept. <Button type="button" onClick={() => void useAppStore.getState().refreshScratchTopics(SCRATCH_WORKSPACE_ID, true)}>Refresh Motes</Button></p> : null}
  </>
  if (review && reviewed && editorKey) {
    const original = ownedResults?.[reviewed.id]
    const retained = hasRetainedTask(original)
    const recipientField = recipient.kind === 'new-agent' ? newAgent?.details
      : recipient.kind === 'existing-agent' ? <ExistingAgentField container={undefined} sources={existingAgentSources ?? []}
        target={recipient.target} busy={busy} allowedExecutorIds={reviewed.allowedExecutorIds}
        onSelect={target => setAgentChoice({ scopeKey, kind: 'existing-agent', target })} />
      : <MoteActionChooser motes={motes} topicId={topicId} active={active} pending={busy} onSelect={id => selectMote(id)} />
    // Reading an existing receipt needs no new delivery authorization.
    const ready = retained
      ? recipient.kind !== 'new-agent' || !!original?.openPrepared
      : active && recipientReady && (recipient.kind !== 'new-agent' || newAgent?.ready !== false)
    return review.present(<AgentTaskReviewPage review={review} count={sourceCount ?? 0} action={reviewed.label}
      busy={busy} targets={routesFor(reviewed).map(route => route.target).filter((kind): kind is AgentTaskRecipient['kind'] =>
        kind === 'new-agent' ? allowNew : kind === 'existing-agent' ? allowExisting : kind === 'mote' && allowMotes)}
      selected={recipient.kind} onSelect={kind => setAgentChoice(kind === 'mote' ? null : kind === 'new-agent' ? { scopeKey, kind }
        : { scopeKey, kind, target: recipient.kind === kind ? recipient.target : null })}
      recipient={<div ref={root}>{recipientField}</div>} instruction={retained && original ? original.prompt : editValue}
      retained={retained} onEdit={value => setDraftIssue(!useLauncherState.getState().setDraft(`focus-task-prompt:${editorKey}`, 'prompt', value))}
      onSubmit={ready ? button => void handoff(reviewed, button, editValue) : undefined}>
      {reviewed.material?.preview}
      {draftIssue ? <p role="status">Could not confirm saving this draft. Your text is still available here.</p> : null}
      {sourceChanged ? <p role="status">The original selection changed. Reopen Derive to choose the sources.</p> : null}
      {feedback}
    </AgentTaskReviewPage>)
  }
  const content = <div ref={root} className={`mote-task-action mote-task-action--${orientation}`} data-mote-task-action aria-busy={busy || undefined}>
    {orientation === 'vertical' ? <><DeriveHeading />
      {review ? <small className="agent-task-source-count">{sourceCount === 1 ? '1 Agent' : `${sourceCount ?? 0} Agents`}</small>
        : hasRecipient ? <div className="mote-task-action__recipient">
        <span>{sourceCount === 1 ? '1 Agent' : `${sourceCount ?? 0} Agents`}</span><span aria-hidden="true">→</span>{chooser}
      </div> : null}
      {!review && recipient.kind === 'new-agent' && allowNew ? newAgent?.details : null}
      {!review && recipient.kind === 'existing-agent' && existingAgentSources && allowExisting ? <ExistingAgentField sources={existingAgentSources}
        container={portalContainer} target={recipient.target} busy={busy}
        onSelect={target => setAgentChoice({ scopeKey, kind: 'existing-agent', target })} /> : null}
      {actions.length ? <DerivePanel lockedPreviewId={editorAction?.id}
        entries={actions.map(action => ({ id: action.id, label: action.label, control: actionButton(action), preview: () => previewAction(action) }))} />
        : <p role="status">{sourceChanged ? 'The original selection changed. Reopen Derive to choose the sources.'
          : tasks.length ? 'No supported recipient here. Reopen Derive from the original Agent.' : 'No selected Agents in this group.'}</p>}</>
      : <div className="launcher-mote__actions">{actions.map(actionButton)}{chooser}</div>}
    {!review ? feedback : null}
    {legacy ? <details><summary>Task details</summary><pre>{ownedResults?.[actions[0]!.id]?.prompt ?? input.preview}</pre></details> : null}
  </div>
  return portalContainer ? createPortal(content, portalContainer) : content
}
