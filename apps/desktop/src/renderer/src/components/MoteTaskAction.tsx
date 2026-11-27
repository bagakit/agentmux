import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { focusReferenceReadCommand } from '@agentmux/core/focus-task-guidance'
import { createPortal } from 'react-dom'
import { SemanticIcon, type SemanticIconId } from '@agentmux/client-ui/icons'
import { PMO_TEAMS_TOPIC_ID, SCRATCH_WORKSPACE_ID, scratchTopicLogicalPath } from '@agentmux/host/mote-model'
import { Button } from '@agentmux/client-ui/components/Button'
import { Textarea } from '@agentmux/client-ui/input'
import { useScratchTopics } from '../hooks/useScratchTopics'
import { scratchMoteTopics } from '../lib/scratch-topic-snapshots'
import { initializeLauncherState, useLauncherInputReady, useLauncherState } from '../lib/launcher-state'
import { useAppStore } from '../store'
import { handoffMoteTask, type MoteTaskDelivery, type MoteTaskDeliveryIssue } from '../lib/mote-task-handoff'
import { requestAgentConversationFloatingOpen, requestPmoTeamsTopicFloatingOpen } from '../lib/pmo-teams-topic-floating'
import { MoteActionChooser } from './MoteActionChooser'
import { DerivePanel } from './DerivePanel'
import { prepareMoteTask, type MoteTaskPacket, type PreparedMoteTask } from '../lib/mote-task-packet'

export type MoteTaskRecipient = { kind: 'mote'; topicId: string } | { kind: 'new-agent'; targetKey: string }
export type MoteTaskActionItem = {
  id: string; label: string; description?: string; icon?: SemanticIconId; executorId?: string | undefined
  previewPrompt?(recipient: MoteTaskRecipient): string
  createTask(recipient: MoteTaskRecipient): Promise<MoteTaskPacket>
}
type NewAgentTarget = { key: string; label?: string; details?: ReactNode
  onTask(prompt: string, current: () => boolean, focusTask?: PreparedMoteTask['focusTask'], executorId?: string): void | Promise<void>
  onOpen?(prompt: string, focusTask?: PreparedMoteTask['focusTask']): void }
type TaskResult = PreparedMoteTask & { state: 'queued' | 'not-queued' | 'retained' | 'unconfirmed' | 'prepared'; detail?: string; reason?: string; code?: string; draftSaved?: boolean; delivery?: MoteTaskDelivery }
const hasRetainedTask = (result: TaskResult | undefined) => Boolean(result && (result.state !== 'not-queued' || result.draftSaved))
type TaskProps = { scopeKey: string; active?: boolean; orientation?: 'horizontal' | 'vertical'
  newAgent?: NewAgentTarget; portalContainer?: HTMLElement | null; sourceCount?: number; sourceChanged?: boolean } & (
  { actions: readonly MoteTaskActionItem[]; preview?: never; createTask?: never }
  | { actions?: never; preview: string; createTask(): Promise<string> })

function RetainedTaskDetails({ task, label }: { task: PreparedMoteTask & { code?: string }; label: string }) {
  const [expanded, setExpanded] = useState(false)
  const commands = useMemo(() => expanded && task.focusTask ? focusReferenceReadCommand(task.focusTask) : null, [expanded, task.focusTask])
  return <details className="mote-task-details" onToggle={event => setExpanded(event.currentTarget.open)}><summary>{label} · Task details</summary><pre tabIndex={0}>{task.prompt}</pre>
    {commands ? <details><summary>Read the original Focus selection</summary><pre tabIndex={0} data-focus-task-read-commands>{commands}</pre></details> : null}
    {task.code ? <p>Delivery code <code>{task.code}</code></p> : null}
  </details>
}

/** One chooser and handoff owner; changing presentation never changes Main input ownership. */
export function MoteTaskAction({ scopeKey, active = true, orientation = 'horizontal', newAgent, portalContainer, sourceCount, sourceChanged, ...input }: TaskProps) {
  const topicId = useLauncherState(state => state.moteTopicId ?? PMO_TEAMS_TOPIC_ID)
  const inputReady = useLauncherInputReady()
  const inputIssue = useLauncherState(state => inputReady ? null : state.persistenceIssue)
  const selectMote = useLauncherState(state => state.selectMote)
  const { topics, error } = useScratchTopics(SCRATCH_WORKSPACE_ID, active)
  const workspace = useAppStore(state => state.config?.workspaces.find(item => item.id === SCRATCH_WORKSPACE_ID))
  const legacy = input.actions === undefined
  // New-Agent choice belongs only to this discussion; the saved Mote choice stays intact.
  const [agentChoice, setAgentChoice] = useState<string | null>(null)
  const agentKey = newAgent ? scopeKey : null
  const recipient: MoteTaskRecipient = newAgent && agentChoice === agentKey
    ? { kind: 'new-agent', targetKey: newAgent.key } : { kind: 'mote', topicId }
  const recipientReady = recipient.kind === 'new-agent' || inputReady
  const ownerKey = JSON.stringify([scopeKey, workspace?.id, workspace?.hostId, workspace?.path, recipient])
  // Existing inline help may finish its authorized handoff while hidden. A detached menu
  // has no current submission intent; already admitted queue receipts are still retained.
  const permitted = portalContainer === undefined && legacy || active && portalContainer !== null
  const lifetime = useRef({ key: ownerKey, permitted, generation: 0 })
  if (lifetime.current.key !== ownerKey || lifetime.current.permitted !== permitted) lifetime.current = { key: ownerKey, permitted, generation: lifetime.current.generation + 1 }
  const [results, setResults] = useState<Record<string, TaskResult>>({})
  const [busy, setBusy] = useState(false), inFlight = useRef(false)
  const root = useRef<HTMLDivElement>(null), live = useRef(true)
  const activeRef = useRef(active); activeRef.current = active
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  const actions: readonly MoteTaskActionItem[] = input.actions ?? [{ id: 'task', label: 'Ask Mote to handle setup', createTask: input.createTask! }]
  const resultKey = (action: MoteTaskActionItem) => JSON.stringify([ownerKey, action.id])
  const previewId = useId(), editorField = useRef<HTMLTextAreaElement>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const previewTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [editing, setEditing] = useState<string | null>(null)
  const [draftIssue, setDraftIssue] = useState(false)
  const editorAction = editing ? actions.find(action => resultKey(action) === editing && !hasRetainedTask(results[editing])) : undefined
  const editorKey = editorAction ? editing : null
  const savedPrompt = useLauncherState(state => editorKey ? state.drafts[`focus-task-prompt:${editorKey}`]?.prompt : undefined)
  const editValue = savedPrompt ?? editorAction?.previewPrompt?.(recipient) ?? ''
  useLayoutEffect(() => { if (active && editorKey) editorField.current?.focus({ preventScroll: true }) }, [active, editorKey, portalContainer])
  useEffect(() => {
    if (!active) { setPreview(null); setEditing(null) }
    return () => clearTimeout(previewTimer.current)
  }, [active])
  function changePreview(id: string | null, delay = 0) {
    clearTimeout(previewTimer.current)
    if (delay) previewTimer.current = setTimeout(() => setPreview(id), delay)
    else setPreview(id)
  }
  function editPrompt(key: string) {
    setDraftIssue(Boolean(useLauncherState.getState().persistenceIssue))
    changePreview(null); setEditing(key)
  }
  const open = (target: MoteTaskRecipient, task: PreparedMoteTask & { delivery?: MoteTaskDelivery } = { prompt: '' }) => {
    if (target.kind === 'mote') {
      const reference = task.delivery?.reference
      if (reference) requestAgentConversationFloatingOpen(reference.sessionId, reference.hostId, undefined, reference)
      else requestPmoTeamsTopicFloatingOpen({ targetTopicId: target.topicId })
    }
    else if (task.focusTask) newAgent?.onOpen?.(task.prompt, task.focusTask)
    else newAgent?.onOpen?.(task.prompt)
  }
  async function handoff(action: MoteTaskActionItem, invoker: HTMLElement, editedPrompt?: string) {
    if (!recipientReady || inFlight.current) return
    const capturedRecipient = recipient, key = resultKey(action), original = results[key]
    if (original && hasRetainedTask(original)) { open(capturedRecipient, original); return }
    const generation = lifetime.current.generation
    const current = () => live.current && lifetime.current.permitted && lifetime.current.key === ownerKey && lifetime.current.generation === generation
    const mayNavigate = () => current() && activeRef.current && root.current?.isConnected &&
      !root.current.closest('[hidden], [inert]') &&
      (document.activeElement === invoker || document.activeElement === document.body)
    inFlight.current = true; setBusy(true)
    let task: PreparedMoteTask = { prompt: editedPrompt ?? (legacy ? input.preview! : '') }
    let deliveryIssue: MoteTaskDeliveryIssue | undefined
    const remember = (value: TaskResult) => { if (live.current) setResults(previous => ({ ...previous, [key]: value })) }
    const create = async () => {
      task = prepareMoteTask(await action.createTask(capturedRecipient))
      if (editedPrompt !== undefined) task = { ...task, prompt: editedPrompt }
      return task.focusTask ? { prompt: task.prompt, focusTask: task.focusTask } : task.prompt
    }
    try {
      if (capturedRecipient.kind === 'new-agent') {
        await create()
        if (!current()) return
        // The caller prepares the exact original Launcher; only its explicit submit starts an Agent.
        await newAgent!.onTask(task.prompt, current, task.focusTask, action.executorId)
        remember({ state: 'prepared', ...task, detail: 'Task prepared in the original Launcher. Choose an Executor there to start an Agent.' })
        return
      }
      const topic = topics?.find(item => item.id === capturedRecipient.topicId)
      const rootPath = workspace && topic ? scratchTopicLogicalPath(workspace, topic) : null
      if (!workspace || !topic || rootPath === null) {
        remember({ state: 'not-queued', ...task, detail: 'Could not confirm this Mote. Task not sent; open it or refresh the Mote list.' })
        if (mayNavigate()) open(capturedRecipient)
        return
      }
      const reply = await handoffMoteTask({ workspace, topic, rootPath }, create, current, failure => {
        deliveryIssue = failure
        remember({ ...task, ...failure })
      })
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
  if (portalContainer === null) return null
  const motes = scratchMoteTopics(topics)
  const chooser = <MoteActionChooser active={active} motes={motes} topicId={topicId} pending={busy} {...(portalContainer ? { menuContainer: portalContainer } : {})}
    onSelect={id => { setAgentChoice(null); selectMote(id) }} newAgent={newAgent ? { kind: 'new-agent', key: newAgent.key,
      ...(newAgent.label !== undefined ? { label: newAgent.label } : {}), selected: recipient.kind === 'new-agent', onSelect: () => setAgentChoice(agentKey) } : undefined} />
  const previewAction = actions.find(action => action.id === preview) ?? actions[0]
  function actionButton(action: MoteTaskActionItem) {
    const key = resultKey(action), original = results[key]
    const retainedAgent = recipient.kind === 'new-agent' && original && original.state !== 'not-queued'
    const label = legacy ? busy ? 'Preparing task…' : original?.state === 'queued' ? 'Open queued task'
      : original?.state === 'unconfirmed' || original?.state === 'retained' ? 'Check original task' : original?.draftSaved ? 'Open task draft' : action.label : action.label
    const prompt = action.previewPrompt?.(recipient), hasPreview = orientation === 'vertical' && prompt !== undefined
    const expanded = hasPreview && previewAction?.id === action.id && !editorKey
    const canEdit = !hasRetainedTask(original)
    const draft = hasPreview && canEdit ? useLauncherState.getState().drafts[`focus-task-prompt:${key}`]?.prompt : undefined
    const button = <button type="button" key={action.id} className={orientation === 'vertical' ? 'tab-context-menu__item mote-task-action__button' : 'launcher-mote__create'} title={hasPreview ? undefined : action.description} aria-description={action.description} data-mote-task-action-id={action.id}
      aria-controls={hasPreview ? previewId : undefined} aria-expanded={hasPreview ? expanded : undefined}
      aria-keyshortcuts={hasPreview ? 'ArrowRight' : undefined}
      onFocus={hasPreview ? event => { if (event.currentTarget.matches(':focus-visible')) changePreview(action.id) } : undefined}
      onKeyDown={hasPreview ? event => {
        if (event.key !== 'ArrowRight') return
        event.preventDefault()
        changePreview(action.id)
        root.current?.ownerDocument.defaultView?.requestAnimationFrame(() => {
          root.current?.querySelector<HTMLElement>('[data-prompt-preview] button, [data-prompt-preview][tabindex]')?.focus({ preventScroll: true })
        })
      } : undefined}
      disabled={!recipientReady || busy || Boolean(retainedAgent && !newAgent?.onOpen)} onClick={event => {
        if (draft !== undefined) editPrompt(key)
        else void handoff(action, event.currentTarget)
      }}>
      {orientation === 'vertical' && action.icon ? <SemanticIcon name={action.icon} size={13} /> : null}<span>{label}</span>{orientation !== 'vertical' && action.description ? <small>{action.description}</small> : null}
    </button>
    return hasPreview ? <div key={action.id} className="mote-task-prompt" onPointerEnter={event => {
      if (event.pointerType === 'mouse') changePreview(action.id, expanded ? 0 : 110)
    }}>{button}</div> : button
  }
  const previewKey = previewAction ? resultKey(previewAction) : null
  const previewResult = previewKey ? results[previewKey] : undefined
  const previewEditable = Boolean(previewKey) && !hasRetainedTask(previewResult)
  const originalPrompt = previewAction?.previewPrompt?.(recipient)
  const previewPrompt = previewEditable && previewKey
    ? useLauncherState.getState().drafts[`focus-task-prompt:${previewKey}`]?.prompt ?? originalPrompt
    : previewResult?.prompt ?? originalPrompt
  const previewContent = previewAction && previewPrompt !== undefined ? <div id={previewId} data-prompt-preview={previewAction.id} tabIndex={previewEditable ? undefined : -1}>
    {previewEditable && previewKey ? <button type="button" className="mote-task-prompt__sheet" aria-label={`Edit prompt · ${previewAction.label}`} onClick={() => editPrompt(previewKey)}>
      <span className="mote-task-prompt__caption"><SemanticIcon name="action.edit" size={12} />Edit prompt</span>
      <span className="mote-task-prompt__body">{previewPrompt}</span>
    </button> : <div className="mote-task-prompt__sheet"><span className="mote-task-prompt__body">{previewPrompt}</span></div>}
  </div> : <div id={previewId} className="mote-task-prompt__empty">Hover over or focus an action to preview its instructions.</div>
  const content = <div ref={root} className={`mote-task-action mote-task-action--${orientation}`} data-mote-task-action aria-busy={busy || undefined}>
    {orientation === 'vertical' ? <><div className="mote-task-action__recipient"><strong>Derive</strong>
      <span>{sourceCount === 1 ? '1 Agent' : `${sourceCount ?? 0} Agents`}</span><span aria-hidden="true">→</span>{chooser}</div>
      {recipient.kind === 'new-agent' ? newAgent?.details : null}
      {editorAction && editorKey ? <div className="mote-task-prompt__editor" data-prompt-editor={editorAction.id}>
        <label htmlFor={`${previewId}-editor`}>{editorAction.label}</label>
        <Textarea ref={editorField} id={`${previewId}-editor`} aria-label={`Task prompt · ${editorAction.label}`} value={editValue} readOnly={busy}
          onChange={event => setDraftIssue(!useLauncherState.getState().setDraft(`focus-task-prompt:${editorKey}`, 'prompt', event.currentTarget.value))} />
        {draftIssue ? <p role="status">Could not confirm saving this draft. Your text is still available here.</p> : null}
        <div className="mote-task-prompt__actions">
          <Button type="button" disabled={busy} onClick={() => {
            setEditing(null)
            root.current?.ownerDocument.defaultView?.requestAnimationFrame(() => {
              Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[data-mote-task-action-id]') ?? []).find(button => button.dataset.moteTaskActionId === editorAction.id)?.focus({ preventScroll: true })
            })
          }}>Back</Button>
          <Button type="button" disabled={!recipientReady || busy || !editValue.trim()} onClick={event => void handoff(editorAction, event.currentTarget, editValue)}>
            {recipient.kind === 'new-agent' ? 'Prepare task' : 'Send task'}
          </Button>
        </div>
      </div> : actions.length ? <DerivePanel actions={<div className="launcher-mote__actions">{actions.map(actionButton)}</div>} preview={previewContent} />
        : <p role="status">{sourceChanged ? 'The original selection changed. Reopen Derive to choose the sources.' : 'No selected Agents in this group.'}</p>}</>
      : <div className="launcher-mote__actions">{actions.map(actionButton)}{chooser}</div>}
    {!recipientReady ? <p role="status">{inputIssue ?? 'Reading saved Mote choice…'} {inputIssue ? <Button type="button" onClick={() => void initializeLauncherState().catch(() => {})}>Retry saved input</Button> : null}</p> : null}
    {!legacy && busy ? <p role="status">Preparing task…</p> : null}
    {actions.map(action => { const original = results[resultKey(action)]; return original ? <div className="mote-task-action__result" key={action.id}>
      <div role="status"><p className={original.reason ? 'mote-task-action__delivery-status' : undefined}>{original.state === 'queued' ? 'Task queued. Open Mote to follow up.' : original.detail}</p>
        {original.reason ? <p>{original.reason}</p> : null}</div>
      {original.delivery && (original.state === 'unconfirmed' || original.state === 'retained') ? <Button type="button" onClick={() => open(recipient, original)}>Open original conversation</Button> : null}
      {original.state === 'not-queued' && !original.draftSaved ? <Button type="button" onClick={() => open(recipient)}>Open selected Mote</Button> : null}
      {!legacy ? <RetainedTaskDetails task={original} label={action.label} /> : null}
    </div> : null })}
    {error ? <p role="status">Mote list could not be confirmed. Your saved choice is kept. <Button type="button" onClick={() => void useAppStore.getState().refreshScratchTopics(SCRATCH_WORKSPACE_ID, true)}>Refresh Motes</Button></p> : null}
    {legacy ? <details><summary>Task details</summary><pre>{results[resultKey(actions[0]!)]?.prompt ?? input.preview}</pre></details> : null}
  </div>
  return portalContainer ? createPortal(content, portalContainer) : content
}
