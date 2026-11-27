import { useContext, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { Button } from '@agentmux/client-ui/components/Button'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { Textarea } from '@agentmux/client-ui/input'
import type { AgentSessionControl } from '../../../shared/contracts'
import { sameAgentControl } from '../lib/agent-menu-target'
import { parseAgentDerivedActionFields, resolveAgentDerivedActions, supportsAgentDerivedActionSources, type AgentDerivedAction } from '@agentmux/core/agent-derived-actions'
import { useAppStore } from '../store'
import type { RegionExecutionHost } from '../lib/region-execution-host'
import { DerivePanel, DerivePreviewButton } from './DerivePanel'
import { WorkbenchMenuScope } from './WorkbenchMenuScope'
import { WorkbenchMenuSubmenu } from './WorkbenchMenuSubmenu'

const TakeOver = semanticIconComponent('action.take-over')
const PassOn = semanticIconComponent('action.pass-on-experience')
const Derived = semanticIconComponent('action.derived-action')
const Customize = semanticIconComponent('object.derived-actions')
const History = semanticIconComponent('object.history')
const Information = semanticIconComponent('status.info')
const Restart = semanticIconComponent('action.restart-session')
const Stop = semanticIconComponent('action.stop')
const Close = semanticIconComponent('action.close')
const Refresh = semanticIconComponent('action.refresh')
const Connections = semanticIconComponent('object.conversations')
const Promotion = semanticIconComponent('object.promotion')

/** Slots contain already-targeted actions. They never resolve a Session or grant control. */
export type AgentMenuExtensions = {
  context?: ReactNode
  /** Concise recovery beside the identity; complete diagnostics stay in details. */
  observation?: ReactNode
  details?: ReactNode
  identityActions?: ReactNode
  /** The Fork entry and its review; placed in the derived group's official order. */
  controls?: ReactNode
  /** Renders a user's fork-based action through the same Fork controller and receipt. */
  forkAction?: ((action: AgentDerivedAction) => ReactNode) | undefined
  workspace?: ReactNode
  connections?: ReactNode
  maintenance?: ReactNode
}

type DeriveControls = {
  deriveControl?: AgentSessionControl | undefined
  onTakeOver?: (() => void) | undefined
  onLearn?: (() => void) | undefined
  onDerived?: ((action: AgentDerivedAction, reviewedControl?: AgentSessionControl) => void) | undefined
  onCustomize?: (() => void) | undefined
}

type DeriveEntry = {
  id: string; label: string; description: string; action?: AgentDerivedAction; control: ReactNode
}

function AgentMenuDerive({ deriveControl, canControl, onTakeOver, onLearn, onDerived, onCustomize, controls, forkAction }: DeriveControls & {
  canControl: boolean; controls: ReactNode; forkAction: AgentMenuExtensions['forkAction']
}) {
  const Menu = useContext(WorkbenchMenuScope)
  // The invoking menu unmounts on close. Its review keeps the action definition
  // it opened with while the callers continue to qualify the current source.
  const [reviewedControl] = useState(deriveControl)
  const sourceChanged = Boolean(reviewedControl && deriveControl && !sameAgentControl(reviewedControl, deriveControl))
  const [catalogue] = useState(() => resolveAgentDerivedActions(useAppStore.getState().config?.agentDerivedActions)
    .map(item => item.kind === 'custom' ? { ...item, action: { ...item.action } } : item))
  const [previewId, setPreviewId] = useState<string | null>(null)
  const [edits, setEdits] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [editor, setEditor] = useState<{ id: string; text: string; issue?: string } | null>(null)
  const sourceAction = useRef<HTMLElement>(null)
  const previewRegionId = useId()
  const preview = useRef<HTMLElement>(null)
  const reading = useRef<HTMLDivElement>(null)
  const editorInput = useRef<HTMLTextAreaElement>(null)
  const editorId = editor?.id
  useLayoutEffect(() => {
    const area = preview.current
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

  const entries = catalogue.flatMap<DeriveEntry>(item => {
    if (item.kind === 'custom') {
      if (!canControl || !supportsAgentDerivedActionSources(item.action, 1)) return []
      const edited = edits.get(item.action.id)
      const action = edited === undefined ? item.action : { ...item.action, instruction: edited }
      const control = action.base === 'fork' ? forkAction?.(action) : onDerived
        ? <Menu.Item className="tab-context-menu__item" data-derived-action={action.id} onSelect={() => reviewedControl ? onDerived(action, reviewedControl) : onDerived(action)}>
          <Derived size={14} /><span>{action.label}…</span>
        </Menu.Item> : null
      return control ? [{ id: action.id, label: action.label, description: action.instruction, action, control }] : []
    }
    const control = item.id === 'fork' ? controls : item.id === 'take-over' && canControl && onTakeOver
      ? <Menu.Item className="tab-context-menu__item" onSelect={onTakeOver}><TakeOver size={14} /><span>{item.label}</span></Menu.Item>
      : item.id === 'pass-on-experience' && canControl && onLearn
        ? <Menu.Item className="tab-context-menu__item" onSelect={onLearn}><PassOn size={14} /><span>{item.label}</span></Menu.Item> : null
    return control ? [{ ...item, control }] : []
  })
  const active = entries.find(entry => entry.id === previewId) ?? entries[0]
  if (!active) return null
  const activeAction = active.action
  const editing = editor?.id === active.id ? editor : null

  function closeEditor() {
    // Restore the reading region before handing keyboard focus back to it.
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
  function previewKey(event: ReactKeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape') return
    event.stopPropagation()
    if (event.key === 'ArrowLeft' && event.target === reading.current) {
      event.preventDefault()
      sourceAction.current?.focus()
    }
    if (event.key === 'Tab') {
      event.preventDefault()
      const targets = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-derive-preview-focus]'))
      const index = targets.indexOf(event.target as HTMLElement)
      const next = targets[index + (event.shiftKey ? -1 : 1)] ?? sourceAction.current
      next?.focus()
    }
  }

  return <>
    <Menu.Separator className="tab-context-menu__separator" />
    <Menu.Group aria-label="Derived actions" className="agent-menu-derive">
      <Menu.Label className="agent-menu-derive__heading"><Derived aria-hidden="true" size={14} />Derive</Menu.Label>
      <DerivePanel actions={<>
        {sourceChanged ? <p role="status">The original Agent or Run changed. Reopen the menu to derive from its current source.</p>
          : entries.map(entry => <div key={entry.id} className="derive-panel__action-row"
          onPointerEnter={event => { if (event.pointerType === 'mouse' && !editing) setPreviewId(entry.id) }}
          onFocus={event => {
            if (event.target.matches('[role="menuitem"]')) {
              sourceAction.current = event.target
              if (!editing) setPreviewId(entry.id)
            }
          }} onKeyDown={event => {
            if (event.key === 'ArrowRight' && (event.target as HTMLElement).matches('[role="menuitem"]')) {
              event.preventDefault()
              event.stopPropagation()
              sourceAction.current = event.target as HTMLElement
              const target = editorInput.current ?? reading.current
              target?.focus()
            }
          }}>
          <div data-derive-previewing={entry.id === active.id || undefined}>{entry.control}</div>
          <DerivePreviewButton label={entry.label} previewId={previewRegionId} expanded={entry.id === active.id}
            tabIndex={-1} disabled={Boolean(editing)} onClick={event => {
              sourceAction.current = event.currentTarget
              flushSync(() => setPreviewId(entry.id))
              reading.current?.focus()
            }} />
        </div>)}
        {canControl && onCustomize ? <Menu.Item className="tab-context-menu__item tab-context-menu__item--quiet" data-derived-customize="" onSelect={onCustomize}>
          <Customize size={14} /><span>Customize…</span>
        </Menu.Item> : null}
      </>} preview={<section ref={preview} id={previewRegionId} className="agent-menu-derive__preview" aria-label="Action preview" onKeyDown={previewKey}>
        <strong className="derive-panel__title">{active.label}</strong>
        {!editing && <div className="derive-panel__instruction" data-derive-preview-focus="" ref={reading} tabIndex={-1}
          aria-label={activeAction ? 'Full instruction' : 'Action description'} role="region" key={active.id}>{active.description}</div>}
        {editing && activeAction ? <>
          <Textarea aria-label="Instruction for this run" data-derive-preview-focus="" ref={editorInput} value={editing.text} readOnly={sourceChanged}
            aria-invalid={editing.issue ? true : undefined} onChange={event => setEditor({ id: editing.id, text: event.currentTarget.value })} />
          {editing.issue ? <p role="alert">{editing.issue}</p> : null}
          <div className="agent-menu-derive__editor-actions">
            <Button data-derive-preview-focus="" onClick={closeEditor}>Cancel</Button>
            <Button data-derive-preview-focus="" disabled={sourceChanged} onClick={() => applyEdit(activeAction, editing.text)}>Use edits</Button>
          </div>
        </> : activeAction && !sourceChanged ? <>
          {edits.has(active.id) ? <p>Edited for this run</p> : null}
          <div className="agent-menu-derive__editor-actions">
            <Button data-derive-preview-focus="" onClick={() => setEditor({ id: active.id, text: active.description })}><Customize aria-hidden="true" size={13} />Edit instruction</Button>
          </div>
        </> : null}
      </section>} />
    </Menu.Group>
  </>
}

/** One Agent menu body for cards, Region context menus and Header More. */
export function AgentMenuContent({ name, executorLabel, sessionId, sessionKind = 'agent', executionHost, readOnly = false,
  links, onHistory, onTakeOver, onLearn, onDerived, deriveControl, onCustomize, onPromote, promotionAvailable, onRestart, onStop, onCloseWorkface, onRefreshObservation, refreshing = false,
  nativeSourceDetails, nativeSourceCheck, refreshPlacement = 'maintenance', extensions = {} }: {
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
  refreshPlacement?: 'maintenance' | 'primary'
  nativeSourceDetails?: ReactNode; nativeSourceCheck?: ReactNode
  extensions?: AgentMenuExtensions
}) {
  const Menu = useContext(WorkbenchMenuScope)
  const canControl = !readOnly && sessionKind === 'agent'
  const lifecycle = canControl && (onRestart || onStop) || onCloseWorkface
  const refresh = onRefreshObservation ? <Menu.Item className="tab-context-menu__item" disabled={refreshing} onSelect={onRefreshObservation}>
    <Refresh size={14} /><span>{refreshing ? 'Refreshing observation…' : 'Refresh observation'}</span>
  </Menu.Item> : null
  const maintenance = nativeSourceCheck || refreshPlacement === 'maintenance' && refresh || extensions.maintenance
  return <>
    {extensions.context}
    {extensions.context ? <Menu.Separator className="tab-context-menu__separator" /> : null}
    <div className="agent-region-menu__identity">
      <Menu.Label className="agent-region-menu__summary">
        <strong title={name}>{name}</strong>
        <span>{executionHost.label}{readOnly ? ' · Read-only' : ''}</span>
      </Menu.Label>
      {links}
    </div>
    {links ? <Menu.Separator className="tab-context-menu__separator" /> : null}
    {extensions.observation}
    {refreshPlacement === 'primary' ? refresh : null}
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
      </WorkbenchMenuSubmenu>
    </Menu.Group>
    {sessionKind === 'agent' ? <AgentMenuDerive canControl={canControl} deriveControl={deriveControl} onTakeOver={onTakeOver} onLearn={onLearn}
      onDerived={onDerived} onCustomize={onCustomize} controls={extensions.controls} forkAction={extensions.forkAction} /> : null}
    {lifecycle ? <>
      <Menu.Separator className="tab-context-menu__separator" />
      <Menu.Group aria-label="Session lifecycle">
        {canControl && onRestart ? <Menu.Item className="tab-context-menu__item" onSelect={onRestart}><Restart size={14} /><span>Restart Session…</span></Menu.Item> : null}
        {canControl && onStop ? <Menu.Item className="tab-context-menu__item" onSelect={onStop}><Stop size={14} /><span>Stop Agent</span></Menu.Item> : null}
        {onCloseWorkface ? <Menu.Item className="tab-context-menu__item" onSelect={onCloseWorkface}><Close size={14} /><span>Close workface…</span></Menu.Item> : null}
      </Menu.Group>
    </> : null}
    {extensions.workspace ? <>
      <Menu.Separator className="tab-context-menu__separator" />
      <Menu.Group aria-label="Workspace">{extensions.workspace}</Menu.Group>
    </> : null}
    {extensions.connections || maintenance ? <>
      <Menu.Separator className="tab-context-menu__separator" />
      {extensions.connections ? <WorkbenchMenuSubmenu label="Connections" icon={<Connections size={14} />}
        Sub={Menu.Sub} SubTrigger={Menu.SubTrigger} SubContent={Menu.SubContent} Portal={Menu.Portal}>
        {extensions.connections}
      </WorkbenchMenuSubmenu> : null}
      {maintenance ? <WorkbenchMenuSubmenu label="Maintenance" icon={<Refresh size={14} />}
        Sub={Menu.Sub} SubTrigger={Menu.SubTrigger} SubContent={Menu.SubContent} Portal={Menu.Portal}>
        {nativeSourceCheck}
        {refreshPlacement === 'maintenance' ? refresh : null}
        {extensions.maintenance}
      </WorkbenchMenuSubmenu> : null}
    </> : null}
  </>
}
