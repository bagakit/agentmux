import { mintObjectId } from '@agentmux/core/object-id'
import { Switch, TextInput } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { lazy, Suspense, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { ToolkitAction, ToolkitToolDefinition, ToolkitToolFields, ToolkitInlineToolConfiguration } from '@agentmux/core/control'
import { Button } from '@agentmux/client-ui/components/Button'
import { TuiToolkitSettings } from '../toolkit/TuiToolkitResult'
import { ToolkitIcon } from '../toolkit/ToolkitIcon'
import { ToolkitIconPicker } from '../toolkit/ToolkitIconPicker'
import { LiquidSelectionSurface } from '../LiquidSelectionSurface'
import { SettingsSaveBar } from './SettingsSaveBar'
import { ConfirmationDialog } from '../ConfirmationDialog'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { toolkitDraftDirty, type ToolkitDraft, type useToolkitDrafts } from './use-toolkit-drafts'
import { ToolkitWorkingDirectoryField, useToolkitWorkingDirectory } from './ToolkitWorkingDirectoryField'
import { ToolkitTerminalAppearance } from './ToolkitTerminalAppearance'
import type { ToolkitPaletteDraft } from './use-toolkit-palette-drafts'
import './settings-toolkit-editor.css'

const ThemeNavigationBackIcon = semanticIconComponent('navigation.back')
const ThemeActionStartIcon = semanticIconComponent('action.start')
const ThemeObjectSourceCodeIcon = semanticIconComponent('object.source-code')
const ThemeActionCancelIcon = semanticIconComponent('action.cancel')
const ThemeActionRemoveIcon = semanticIconComponent('action.remove')
const ThemeActionAddOperationIcon = semanticIconComponent('action.add-operation')
const ThemeActionAddArgumentIcon = semanticIconComponent('action.add-argument')
const ThemeActionRemoveArgumentIcon = semanticIconComponent('action.remove-argument')


const ScriptEditor = lazy(() => import('./ToolkitScriptEditor'))

export function ToolkitToolEditor({ id, entry, active, nameInput, save, palette, onEdit, onSave, onRemove, onRun, onBack }: {
  id: string; entry: ToolkitDraft<ToolkitToolFields, ToolkitInlineToolConfiguration>; active: boolean; nameInput: RefObject<HTMLInputElement | null>
  save: ReturnType<ReturnType<typeof useToolkitDrafts>['saveFor']>
  palette?: ToolkitPaletteDraft
  onEdit(patch: Partial<ToolkitToolFields>): void; onSave(): void; onBack?: (() => void) | undefined
  onRemove(reviewedRevision: string | null): Promise<boolean>; onRun(definition: ToolkitToolDefinition): Promise<string>
}) {
  const uid = useId()
  const [deleteRevision, setDeleteRevision] = useState<string | null>(null)
  const [confirmTui, setConfirmTui] = useState(false)
  useEffect(() => { if (!active) setDeleteRevision(null) }, [active])
  const [removing, setRemoving] = useState(false)
  const [executing, setExecuting] = useState(false)
  const [runFeedback, setRunFeedback] = useState('')
  const [operationError, setOperationError] = useState('')
  const [actionId, setActionId] = useState<string | null>(null)
  const [displayOpen, setDisplayOpen] = useState(false)
  const actionLabel = useRef<HTMLInputElement>(null)
  const focusAction = useRef(false)
  const dirty = toolkitDraftDirty(entry) || Boolean(palette?.dirty)
  const saving = save.saving || palette?.state === 'saving'
  const feedback = { ...save, saving, error: save.error || palette?.error || '',
    state: palette?.state === 'saved' && !dirty ? 'saved' as const : save.state }
  const tool = entry.value
  const directory = useToolkitWorkingDirectory(tool.workspacePath)
  const directorySaveError = save.errorField === 'workspacePath' ? save.error : ''
  const tui = tool.mode === 'tui'
  const actions = tool.actions ?? []
  const action = actionId === null ? null : actions.find(item => item.id === actionId)
  const args = displayOpen ? tool.display?.args ?? [] : actionId === null ? tool.args : action?.args ?? []
  const scriptTitle = displayOpen ? 'Display script' : actionId === null ? tui ? 'Shell command' : 'Main script' : action?.label.trim() || 'Action script'
  const missingName = !tool.name.trim()
  const missingFields = [
    ...(missingName ? ['a name'] : []),
    ...(!tui && !tool.script.trim() ? ['a main script'] : []),
    ...(actions.some(item => !item.label.trim()) ? ['a label for each result action'] : []),
    ...(actions.some(item => !item.script.trim()) ? ['a script for each result action'] : []),
    ...(tool.display && !tool.display.script.trim() ? ['a display script'] : [])
  ]
  const invalid = missingFields.length > 0
  useLayoutEffect(() => {
    if (!focusAction.current || !active || !actionLabel.current) return
    focusAction.current = false; actionLabel.current.focus()
  }, [actionId, active])
  function editScript(patch: Partial<Pick<ToolkitAction, 'label' | 'script' | 'args'>>) {
    if (displayOpen && tool.display) onEdit({ display: { ...tool.display, ...patch } })
    else if (actionId === null) onEdit(patch)
    else if (action) onEdit({ actions: actions.map(item => item.id === actionId ? { ...item, ...patch } : item) })
  }
  function chooseAction(next: string) { focusAction.current = true; setDisplayOpen(false); setActionId(next) }
  function addAction() {
    if (actions.length >= 16) return
    const next = mintObjectId()
    onEdit({ actions: [...actions, { id: next, label: '', script: "console.log('Action ready')\n", args: [] }] })
    chooseAction(next)
  }
  function changeMode(mode: 'script' | 'tui') {
    if (mode === 'tui' && (actions.length || tool.display)) { setConfirmTui(true); return }
    applyMode(mode)
  }
  function applyMode(mode: 'script' | 'tui') {
    setActionId(null); setDisplayOpen(false); setConfirmTui(false)
    onEdit({ mode, ...(mode === 'tui' ? { actions: [], ...(tool.display ? { display: null } : {}) } : {}),
      ...(!entry.expected && tool.script === "console.log('Hello from your toolkit')\n" && mode === 'tui' ? { script: '' } : {}) })
  }
  async function run() {
    if (!entry.expected || dirty || entry.saving || executing) return
    setExecuting(true); setOperationError(''); setRunFeedback('')
    try { setRunFeedback(await onRun(entry.expected)) }
    catch (cause) { setOperationError(presentError(cause)) }
    finally { setExecuting(false) }
  }
  async function remove() {
    setRemoving(true); setOperationError('')
    try { if (await onRemove(deleteRevision)) setDeleteRevision(null) }
    catch (cause) { setOperationError(presentError(cause)); setDeleteRevision(null) }
    finally { setRemoving(false) }
  }
  return <section className="toolkit-editor" data-tool-editor={id} aria-label={`Edit ${tool.name.trim() || 'new tool'}`}>
    <header className="toolkit-editor__heading">
      {onBack ? <Button type="button" className="toolkit-editor__back" onClick={onBack}><ThemeNavigationBackIcon size={13} /> Back to tools</Button> : null}
      <span className="toolkit-editor__metadata"><span>Custom tool · {tui ? 'TUI' : 'JavaScript ESM'}</span><span className="toolkit-editor__status" data-dirty={dirty}>{saving ? 'Saving…' : dirty ? 'Unsaved' : 'Saved'}</span></span>
      {!tui ? <Button type="button" className="toolkit-editor__run" disabled={dirty || entry.saving || !entry.expected || !tool.enabled || executing || entry.missing} onClick={() => void run()}><ThemeActionStartIcon size={13} /> {executing ? 'Starting…' : !displayOpen && actionId === null ? 'Run' : 'Run main script'}</Button> : null}
    </header>
    {entry.missing ? <p className="settings-inline-error" role="status">The saved tool is no longer available. Your draft is kept.</p> : null}
    <div className="toolkit-editor__identity">
      <ToolkitIconPicker icon={tool.icon} onChange={icon => onEdit({ icon })} />
      <label className="toolkit-editor__name"><span>Name <small>Required</small></span><TextInput aria-required="true" aria-invalid={missingName || undefined} ref={nameInput} value={tool.name} onChange={event => onEdit({ name: event.target.value })} placeholder="Workspace summary" /></label>
    </div>
    <fieldset className="toolkit-editor__mode"><legend>Tool type</legend>
      {(['script', 'tui'] as const).map(mode => <label key={mode}><input type="radio" name={`${uid}-mode`} value={mode} checked={(tool.mode ?? 'script') === mode} onChange={() => changeMode(mode)} /><span>{mode === 'tui' ? 'TUI · interactive terminal' : 'Script · text and results'}</span></label>)}
    </fieldset>
    <ToolkitWorkingDirectoryField directory={directory} saveError={directorySaveError} active={active} onChange={workspacePath => onEdit({ workspacePath })} />
    {displayOpen || actionId !== null ? <div className="toolkit-editor__action-heading">
      <Button type="button" onClick={() => { setActionId(null); setDisplayOpen(false) }}><ThemeNavigationBackIcon size={13} /> Main script</Button>
      {displayOpen ? <p className="settings-hint">Runs once when the tool is displayed, including a hover that opens its panel. Refresh runs it again. Use a script that is safe to repeat.</p> : action ? <label><span>Action button label</span><TextInput ref={actionLabel} aria-required="true" aria-invalid={!action.label.trim() || undefined} value={action.label} onChange={event => editScript({ label: event.target.value })} placeholder="Refresh identity" /></label> : <p className="settings-inline-error" role="status">This action is no longer in the current draft. Choose the main script or another action.</p>}
    </div> : null}
    <section className="toolkit-editor__script" aria-label={tui ? 'Shell command' : displayOpen ? 'Display JavaScript script' : actionId === null ? 'JavaScript script' : 'Action JavaScript script'}>
      <header><span><ThemeObjectSourceCodeIcon size={13} /> {scriptTitle}</span><span>{tui ? 'Shell' : 'JavaScript'}</span></header>
      {active && (displayOpen ? Boolean(tool.display) : actionId === null || action) ? <Suspense fallback={<p className="settings-hint">Opening script editor…</p>}><ScriptEditor key={JSON.stringify([id, displayOpen, actionId])} id={id} actionId={actionId} display={displayOpen} mode={tool.mode ?? 'script'} value={displayOpen ? tool.display!.script : actionId === null ? tool.script : action!.script} onChange={script => editScript({ script })} /></Suspense> : null}
    </section>
    <p className="settings-hint">{tui ? 'Leave blank to open the Host’s default interactive shell. Runs at startup when selected below. Closing its panel keeps it running. Saving changes does not restart the current terminal.' : displayOpen ? 'Save to enable evaluation when displayed. This script runs as your local user with the same file and network access as the main script.' : actionId === null ? `${dirty ? 'Save before running. ' : ''}Runs as your local user. Creating or enabling a tool with Run at startup selected runs it. Editing an existing script and hovering do not run it.` : 'Save the tool to publish this action. Run it from a confirmed result in the status bar.'}</p>
    {tui && palette ? <ToolkitTerminalAppearance toolId={id} draft={palette} /> : null}
    {!tui ? <details className="toolkit-editor__result-actions">
      <summary>Result actions <span>· {actions.length || 'optional'}</span></summary>
      <p className="settings-hint">Buttons shown with a confirmed result. Each action runs its saved script in this tool’s fixed directory.</p>
      <div className="toolkit-action-list">
        {actions.map(item => <div className="toolkit-action-list__row" key={item.id}>
          <button type="button" aria-pressed={actionId === item.id} data-toolkit-edit-action={item.id} onClick={() => chooseAction(item.id)}><ThemeObjectSourceCodeIcon size={13} /><span>{item.label.trim() || 'Untitled action'}</span></button>
          <Button type="button" aria-label={`Remove action ${item.label.trim() || 'Untitled action'}`} onClick={() => { onEdit({ actions: actions.filter(value => value.id !== item.id) }); if (actionId === item.id) setActionId(null) }}><ThemeActionRemoveIcon size={13} /></Button>
        </div>)}
      </div>
      <Button type="button" disabled={actions.length >= 16} onClick={addAction}><ThemeActionAddOperationIcon size={13} /> Add action</Button>
    </details> : null}
    {entry.expected ? <TuiToolkitSettings definition={entry.expected} active={active} /> : null}
    <details className="toolkit-editor__scope"><summary>Local execution scope</summary><p>Your script can read and write local files, environment variables and the network. It uses your current user account; it is not sandboxed.</p></details>
    <div className="toolkit-editor__fields">
      <label className="toolkit-editor__toggle"><span><strong>Show in status bar</strong><small>Hide the entry and prevent new runs when off. An existing run keeps its captured version.</small></span><Switch checked={tool.enabled} onChange={event => onEdit({ enabled: event.target.checked })} /></label>
      <label className="toolkit-editor__toggle"><span><strong>Run at startup</strong><small>When enabled, run once as AgentMux starts. Creating or enabling this tool also runs it. Turn off to run manually.</small></span><Switch aria-label="Run at startup" checked={tool.autoStart !== false} onChange={event => onEdit({ autoStart: event.target.checked })} /></label>
      {!tui ? <div className="toolkit-editor__display">
        <label className="toolkit-editor__toggle"><span><strong>Show script metric</strong><small>Reads the optional status metric from the saved result.</small></span><Switch checked={tool.showStatusMetric ?? false} onChange={event => onEdit({ showStatusMetric: event.target.checked })} /></label>
        <label className="toolkit-editor__toggle"><span><strong>Evaluate when displayed</strong><small>Run a separate display script when its panel opens. Turning this off removes the saved script on save. Switch it back on here to restore the draft.</small></span><Switch aria-label="Evaluate when displayed" checked={Boolean(tool.display)} onChange={event => { onEdit({ display: event.target.checked ? entry.pausedDisplay ?? { script: "console.log('Display ready')\n", args: [] } : null }); if (!event.target.checked) setDisplayOpen(false) }} /></label>
        {tool.display ? <button type="button" className="small-button" aria-pressed={displayOpen} onClick={() => { setActionId(null); setDisplayOpen(true) }}><ThemeObjectSourceCodeIcon size={13} /> Edit display script</button> : null}
      </div> : null}
      <fieldset className="toolkit-settings__layout"><legend>Status bar appearance</legend><div className="toolkit-settings__choices">
        <LiquidSelectionSurface selected={tool.statusBar} active={active} targetAttribute="data-settings-target" />
        {(['icon', 'label'] as const).map(value => <label key={value} data-settings-target={value} data-selected={tool.statusBar === value}>
          <input type="radio" name={`${uid}-layout`} value={value} checked={tool.statusBar === value} onChange={() => onEdit({ statusBar: value })} />
          <ToolkitIcon icon={tool.icon} size={16} />{value === 'icon' ? 'Icon' : 'Icon and name'}
        </label>)}
      </div></fieldset>
      {(displayOpen ? Boolean(tool.display) : actionId === null || action) ? <details className="toolkit-editor__arguments"><summary>{displayOpen ? 'Display arguments' : actionId === null ? 'Arguments' : 'Action arguments'} <span>{args.length ? `· ${args.length}` : '· optional'}</span></summary>
        <p className="settings-hint">{tui ? tool.script.trim() ? 'Passed as separate shell positional arguments: $1, $2, and so on. Quote them in your command to preserve spaces.' : 'Passed directly to the Host’s default shell as separate arguments.' : 'Each argument is a separate value. No shell expansion or interpolation.'}</p>
        {args.map((arg, index) => <div className="toolkit-argument" key={index}><label htmlFor={`${uid}-arg-${index}`}>Argument {index + 1}</label><TextInput id={`${uid}-arg-${index}`} value={arg} onChange={event => editScript({ args: args.map((value, i) => i === index ? event.target.value : value) })} /><Button type="button" aria-label={`Remove argument ${index + 1}`} onClick={() => editScript({ args: args.filter((_, i) => i !== index) })}><ThemeActionRemoveArgumentIcon size={13} /></Button></div>)}
        <Button type="button" disabled={args.length >= 32} onClick={() => editScript({ args: [...args, ''] })}><ThemeActionAddArgumentIcon size={13} /> Add argument</Button>
      </details> : null}
    </div>
    {runFeedback ? <p className="settings-hint" role="status">{runFeedback}</p> : null}
    {operationError ? <p className="settings-inline-error" role="alert">{operationError}</p> : null}
    <footer className="toolkit-editor__footer">
      {invalid ? <p className="toolkit-editor__save-requirements" role="status">To save this tool, add {new Intl.ListFormat('en', { style: 'long', type: 'conjunction' }).format(missingFields)}.</p> : null}
      <Button type="button" disabled={saving || removing} onClick={() => entry.expected ? setDeleteRevision(entry.expected.revision) : void remove()}>{entry.expected ? <><ThemeActionRemoveIcon size={13} /> Delete tool</> : <><ThemeActionCancelIcon size={13} /> Cancel new tool</>}</Button>
      <SettingsSaveBar save={directorySaveError ? { ...feedback, error: palette?.error ?? '' } : feedback} dirty={dirty} blocked={entry.missing ? 'the saved tool is no longer available.' : directory.invalid ? 'review the working directory.' : invalid ? `add ${new Intl.ListFormat('en', { style: 'long', type: 'conjunction' }).format(missingFields)}.` : undefined} label="Save tool" onSave={onSave} />
    </footer>
    <ConfirmationDialog open={active && confirmTui} title="Switch this tool to TUI?" subject={tool.name} description="The main script is kept. Result actions and the display script will be removed from this draft. Update the command for the shell before saving." confirmLabel="Switch to TUI" onCancel={() => setConfirmTui(false)} onConfirm={() => applyMode('tui')} />
    <ConfirmationDialog open={active && deleteRevision !== null} title="Delete this tool?" subject={tool.name} description="Remove the saved tool and its status bar entry. A running or unconfirmed execution prevents deletion." confirmLabel="Delete tool" busy={removing} onCancel={() => setDeleteRevision(null)} onConfirm={() => void remove()} />
  </section>
}
