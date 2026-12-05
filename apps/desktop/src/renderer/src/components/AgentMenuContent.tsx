import { useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { Button } from '@agentmux/client-ui/components/Button'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { Textarea } from '@agentmux/client-ui/input'
import type { AgentSessionControl } from '../../../shared/contracts'
import { sameAgentControl } from '../lib/agent-menu-target'
import { parseAgentDerivedActionFields, resolveAgentDeriveCatalog, type AgentDerivedAction } from '@agentmux/core/agent-derived-actions'
import { agentDeriveMenu } from '../lib/agent-derive-menu'
import { useAppStore } from '../store'
import type { RegionExecutionHost } from '../lib/region-execution-host'
import { DERIVE_OFFICIAL_ICONS, DeriveActionLabel, deriveTriggerProps, DeriveHeading, DeriveInstruction, DerivePanel, type DerivePanelEntry } from './DerivePanel'
import type { CurrentForkMenuAction } from './AgentCurrentForkControls'
import { WorkbenchMenuScope } from './WorkbenchMenuScope'
import { WorkbenchMenuHeading } from './WorkbenchMenuHeading'
import { WorkbenchMenuSubmenu } from './WorkbenchMenuSubmenu'
import { AgentWorkfaceClose } from './AgentWorkfaceMenu'

const Customize = semanticIconComponent('object.settings')
const Edit = semanticIconComponent('action.edit')
const History = semanticIconComponent('object.history')
const Information = semanticIconComponent('status.info')
const Next = semanticIconComponent('navigation.submenu')
const Restart = semanticIconComponent('action.restart-session')
const Stop = semanticIconComponent('action.stop')
const Refresh = semanticIconComponent('action.refresh')
const Connections = semanticIconComponent('object.conversations')
const Promotion = semanticIconComponent('object.promotion')

/** Slots contain already-targeted actions. They never resolve a Session or grant control. */
export type AgentMenuExtensions = {
  /** Concise recovery beside the identity; complete diagnostics stay in details. */
  observation?: ReactNode
  details?: ReactNode
  identityActions?: ReactNode
  /** The Fork entry and its review; placed in the derived group's official order. */
  controls?: CurrentForkMenuAction | null | undefined
  /** Renders a user's fork-based action through the same Fork controller and receipt. */
  forkAction?: ((action: AgentDerivedAction) => CurrentForkMenuAction | null) | undefined
  workface?: ReactNode
  connections?: ReactNode
}

type DeriveControls = {
  deriveControl?: AgentSessionControl | undefined
  onTakeOver?: (() => void) | undefined
  onLearn?: (() => void) | undefined
  onDerived?: ((action: AgentDerivedAction, reviewedControl?: AgentSessionControl) => void) | undefined
  onCustomize?: (() => void) | undefined
}

export function AgentMenuDerive({ deriveControl, canControl, onTakeOver, onLearn, onDerived, onCustomize, controls, forkAction }: DeriveControls & {
  canControl: boolean; controls: AgentMenuExtensions['controls']; forkAction: AgentMenuExtensions['forkAction']
}) {
  const Menu = useContext(WorkbenchMenuScope)
  // Keep the opened definition and source while the caller qualifies current control.
  const [reviewedControl] = useState(deriveControl)
  const sourceChanged = Boolean(reviewedControl && deriveControl && !sameAgentControl(reviewedControl, deriveControl))
  const [catalogue] = useState(() => agentDeriveMenu(
    resolveAgentDeriveCatalog(useAppStore.getState().config?.agentDerivedActions), 1, 'agent'))
  const [edits, setEdits] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [editor, setEditor] = useState<{ id: string; text: string; issue?: string } | null>(null)
  const reading = useRef<HTMLDivElement>(null)
  const editorInput = useRef<HTMLTextAreaElement>(null)
  const editorId = editor?.id
  useLayoutEffect(() => {
    const area = editorInput.current?.closest('.derive-panel__preview')
    const win = area?.ownerDocument.defaultView
    if (!editorId || !area || !win) return
    editorInput.current?.focus()
    function escapeEdit(event: KeyboardEvent) {
      if (event.key !== 'Escape' || !area?.contains(area.ownerDocument.activeElement)) return
      // The invoking menu handles Escape on the document capture phase.
      event.preventDefault()
      event.stopPropagation()
      closeEditor()
    }
    win.addEventListener('keydown', escapeEdit, true)
    return () => win.removeEventListener('keydown', escapeEdit, true)
  }, [editorId])

  function closeEditor() {
    flushSync(() => setEditor(null))
    reading.current?.focus()
  }
  function applyEdit(action: AgentDerivedAction, text: string) {
    const { id, ...fields } = action
    try {
      const { instruction } = parseAgentDerivedActionFields({ ...fields, instruction: text })
      setEdits(current => new Map(current).set(id, instruction))
      closeEditor()
    } catch (error) {
      setEditor({ id, text, issue: error instanceof Error ? error.message : String(error) })
      editorInput.current?.focus()
    }
  }

  function describe(description: string) {
    return <DeriveInstruction data-derive-preview-focus="" ref={reading} tabIndex={-1}
      aria-label="Action description" role="region">{description}</DeriveInstruction>
  }

  function previewAction(action: AgentDerivedAction, direct: boolean, reason?: string | null) {
    if (editor?.id === action.id) return <>
      <Textarea aria-label="Instruction for this run" data-derive-preview-focus="" ref={editorInput} value={editor.text} readOnly={sourceChanged}
        aria-invalid={editor.issue ? true : undefined} onChange={event => setEditor({ id: editor.id, text: event.currentTarget.value })} />
      {editor.issue ? <p role="alert">{editor.issue}</p> : null}
      {reason ? <p role="status">{reason}</p> : null}
      <div className="derive-panel__editor-actions">
        <Button data-derive-preview-focus="" onClick={closeEditor}>Cancel</Button>
        <Button data-derive-preview-focus="" disabled={sourceChanged} onClick={() => applyEdit(action, editor.text)}>Use edits</Button>
      </div>
    </>
    return <>
      <DeriveInstruction data-derive-preview-focus="" ref={reading} tabIndex={-1}
        aria-label="Full instruction" role="region">{action.instruction}</DeriveInstruction>
      {direct ? <p>Starts with {action.executorId} when all choices are ready. Otherwise, Derive opens for review.</p> : null}
      {reason ? <p role="status">{reason}</p> : null}
      {!sourceChanged ? <>
        {edits.has(action.id) ? <p>Edited for this run</p> : null}
        <div className="derive-panel__editor-actions">
          <Button data-derive-preview-focus="" onClick={() => setEditor({ id: action.id, text: action.instruction })}><Edit aria-hidden="true" size={13} />Edit instruction</Button>
        </div>
      </> : null}
    </>
  }

  // Built-in and custom forks share the original Provider's explanation.
  const unavailable: string[] = []
  let forkReason: string | null = null
  function forkControl(label: string, fork: CurrentForkMenuAction | null | undefined) {
    if (!fork?.unsupported || !fork.reason) return fork?.control
    unavailable.push(label)
    forkReason = fork.reason
    return null
  }
  const entries = catalogue.flatMap<DerivePanelEntry>(item => {
    const nativeFork = item.routes.some(route => route.trigger === 'review-fork')
    if (item.kind === 'custom') {
      if (!canControl) return []
      const { direct } = item
      const edited = edits.get(item.action.id)
      const action = edited === undefined ? item.action : { ...item.action, instruction: edited }
      const fork = nativeFork ? forkAction?.(action) : null
      const control = nativeFork ? forkControl(action.label, fork) : onDerived
        ? <Menu.Item className="tab-context-menu__item" {...deriveTriggerProps} data-derived-action={action.id} onSelect={() => reviewedControl ? onDerived(action, reviewedControl) : onDerived(action)}>
          <DeriveActionLabel icon="action.derived-action">{action.label}{direct ? '' : '…'}</DeriveActionLabel>
          {direct ? <small className="derive-panel__shortcut">Run if ready</small> : null}
        </Menu.Item> : null
      return control ? [{ id: action.id, label: action.label, control, preview: () => previewAction(action, direct, fork?.reason) }] : []
    }
    if (item.kind !== 'built-in') return []
    const onSelect = item.flow === 'takeover' ? onTakeOver : item.flow === 'learning' ? onLearn : undefined
    const control = nativeFork ? forkControl(item.label, controls) : canControl && onSelect
      ? <Menu.Item className="tab-context-menu__item" {...deriveTriggerProps} onSelect={onSelect}><DeriveActionLabel icon={DERIVE_OFFICIAL_ICONS[item.id]}>{item.label}</DeriveActionLabel></Menu.Item> : null
    return control ? [{ ...item, control, preview: () => describe((nativeFork ? controls?.reason : null) ?? item.description) }] : []
  })
  if (unavailable.length) {
    const label = `Unavailable actions (${unavailable.length})`
    entries.push({ id: ':availability', label, previewOnly: true, control:
      <Menu.Item className="tab-context-menu__item tab-context-menu__item--quiet" {...deriveTriggerProps} data-derive-availability="">
        <DeriveActionLabel icon="status.info">{label}</DeriveActionLabel>
        <span className="tab-context-menu__chevron"><Next size={12} /></span>
      </Menu.Item>, preview: () => describe(`${unavailable.join('\n')}\n\n${forkReason}`) })
  }
  if (!entries.length) return null

  return <Menu.Group aria-label="Derived actions" className="agent-menu-derive">
    <DeriveHeading />
    <DerivePanel entries={entries} lockedPreviewId={editorId}
      notice={sourceChanged ? <p role="status">The original Agent or Run changed. Reopen the menu to derive from its current source.</p> : undefined}
      footer={canControl && onCustomize ? <Menu.Item className="tab-context-menu__item tab-context-menu__item--quiet" data-derived-customize="" onSelect={onCustomize}>
        <Customize size={14} /><span>Customize…</span>
      </Menu.Item> : null} />
  </Menu.Group>
}

function AgentMenuIdentity({ name, executionHost, readOnly = false, links }: {
  name: string; executionHost: RegionExecutionHost; readOnly?: boolean; links: ReactNode
}) {
  const Menu = useContext(WorkbenchMenuScope)
  return <div className="agent-region-menu__identity">
    <Menu.Label className="agent-region-menu__summary">
      <strong title={name}>{name}</strong>
      <span>{executionHost.label}{readOnly ? ' · Read-only' : ''}</span>
    </Menu.Label>
    {links}
  </div>
}

/** One Agent menu body for cards, Region context menus and Header More. */
export function AgentMenuContent({ name, executorLabel, sessionId, sessionKind = 'agent', executionHost, readOnly = false,
  links, onHistory, onTakeOver, onLearn, onDerived, deriveControl, onCustomize, onPromote, promotionAvailable, onRestart, onStop, onCloseWorkface, onRefreshObservation, refreshing = false,
  nativeSourceDetails, nativeSourceCheck, nativeSourceRecoveryLabel, refreshPlacement = 'details', extensions = {} }: {
  name: string; executorLabel: string; sessionId: string | undefined; sessionKind?: 'agent' | 'terminal'
  executionHost: RegionExecutionHost; readOnly?: boolean
  links: ReactNode
  onHistory?: (() => void) | undefined; onTakeOver?: (() => void) | undefined; onLearn?: (() => void) | undefined
  deriveControl?: AgentSessionControl | undefined
  /** Starts one user-defined derived action from this exact Agent; absent where none can start here. */
  onDerived?: ((action: AgentDerivedAction, reviewedControl?: AgentSessionControl) => void) | undefined
  onPromote?: (() => void) | undefined
  promotionAvailable?: (() => boolean) | undefined
  onCustomize?: (() => void) | undefined
  onRestart?: (() => void) | undefined; onStop?: (() => void) | undefined
  onCloseWorkface?: (() => void) | undefined
  onRefreshObservation?: (() => void) | undefined; refreshing?: boolean
  refreshPlacement?: 'details' | 'primary'
  nativeSourceDetails?: ReactNode; nativeSourceCheck?: ReactNode
  nativeSourceRecoveryLabel?: string | undefined
  extensions?: AgentMenuExtensions
}) {
  const Menu = useContext(WorkbenchMenuScope)
  const canControl = !readOnly && sessionKind === 'agent'
  const lifecycle = canControl && (onRestart || onStop)
  const refresh = onRefreshObservation ? <Menu.Item className="tab-context-menu__item" disabled={refreshing} onSelect={onRefreshObservation}>
    <Refresh size={14} /><span>{refreshing ? 'Refreshing observation…' : 'Refresh observation'}</span>
  </Menu.Item> : null
  return <>
    <AgentMenuIdentity name={name} executionHost={executionHost} readOnly={readOnly} links={links} />
    {links ? <Menu.Separator className="tab-context-menu__separator" /> : null}
    {extensions.observation}
    {refreshPlacement === 'primary' ? refresh : null}
    {nativeSourceRecoveryLabel ? <>
      <Menu.Label className="agent-region-menu__notice" role="status">
        <Information size={14} /><span>{nativeSourceRecoveryLabel}</span>
      </Menu.Label>
      {nativeSourceCheck}
    </> : null}
    <Menu.Group aria-label="Conversation">
      {extensions.identityActions}
      {canControl && onPromote && promotionAvailable?.() ? <Menu.Item className="tab-context-menu__item" data-agent-promotion onSelect={onPromote}><Promotion size={14} /><span>Promotion…</span></Menu.Item> : null}
      {onHistory ? <Menu.Item className="tab-context-menu__item" onSelect={onHistory}><History size={14} /><span>Conversation history</span></Menu.Item> : null}
      <WorkbenchMenuSubmenu label={sessionKind === 'agent' ? 'Session details' : 'Terminal details'} icon={<Information size={14} />}
        Sub={Menu.Sub} SubTrigger={Menu.SubTrigger} SubContent={Menu.SubContent} Portal={Menu.Portal}
        className="agent-region-menu__details" onFocusCapture={event => { if (event.target === event.currentTarget) event.stopPropagation() }}>
        <Menu.Label className="agent-region-menu__context">
          <span>{name}</span>
          {sessionKind === 'agent' ? <span>Executor: {executorLabel}</span> : null}
          <span>{sessionKind === 'agent' ? 'Session' : 'Terminal'}: {sessionId ?? 'Unknown'}</span>
          <span>Host: {executionHost.label}{executionHost.configured ? '' : executionHost.id ? ' · Not configured' : ''}</span>
          <span>Host ID: {executionHost.id ?? 'Unknown'}</span>
          <span>Directory: {executionHost.cwd || 'Unknown'}</span>
        </Menu.Label>
        {nativeSourceDetails}
        {extensions.details}
        {!nativeSourceRecoveryLabel ? nativeSourceCheck : null}
        {refreshPlacement === 'details' ? refresh : null}
      </WorkbenchMenuSubmenu>
    </Menu.Group>
    {sessionKind === 'agent' ? <AgentMenuDerive canControl={canControl} deriveControl={deriveControl} onTakeOver={onTakeOver} onLearn={onLearn}
      onDerived={onDerived} onCustomize={onCustomize} controls={extensions.controls} forkAction={extensions.forkAction} /> : null}
    {lifecycle ? <Menu.Group aria-label="Session lifecycle">
      <WorkbenchMenuHeading label="Session" icon="object.session" />
      {onRestart ? <Menu.Item className="tab-context-menu__item" onSelect={onRestart}><Restart size={14} /><span>Restart Session…</span></Menu.Item> : null}
      {onStop ? <Menu.Item className="tab-context-menu__item" onSelect={onStop}><Stop size={14} /><span>Stop Agent</span></Menu.Item> : null}
    </Menu.Group> : null}
    {extensions.workface || onCloseWorkface ? <Menu.Group aria-label="Workface">
      <WorkbenchMenuHeading label="Workface" icon="object.workface" />
      {extensions.workface}
      {onCloseWorkface ? <AgentWorkfaceClose onClose={onCloseWorkface} /> : null}
    </Menu.Group> : null}
    {extensions.connections ? <>
      <Menu.Separator className="tab-context-menu__separator" />
      <WorkbenchMenuSubmenu label="Connections" icon={<Connections size={14} />}
        Sub={Menu.Sub} SubTrigger={Menu.SubTrigger} SubContent={Menu.SubContent} Portal={Menu.Portal}>
        {extensions.connections}
      </WorkbenchMenuSubmenu>
    </> : null}
  </>
}
