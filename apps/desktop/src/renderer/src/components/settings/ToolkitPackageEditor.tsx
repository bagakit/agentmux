import { Switch, TextInput, Textarea } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useId, useRef, useState, type RefObject } from 'react'
import type { ToolkitPackageConfiguration, ToolkitPackageFields, ToolkitScript } from '@agentmux/core/control'
import { Button } from '@agentmux/client-ui/components/Button'
import { api } from '../../lib/api'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { ToolkitIcon } from '../toolkit/ToolkitIcon'
import type { ToolkitPackageDescriptor } from '../toolkit/use-toolkit-packages'
import { ConfirmationDialog } from '../ConfirmationDialog'
import { LiquidSelectionSurface } from '../LiquidSelectionSurface'
import { SettingsSaveBar } from './SettingsSaveBar'
import { toolkitDraftDirty, type ToolkitDraft, type useToolkitDrafts } from './use-toolkit-drafts'
import { ToolkitWorkingDirectoryField, useToolkitWorkingDirectory } from './ToolkitWorkingDirectoryField'

const ThemeNavigationBackIcon = semanticIconComponent('navigation.back')
const ThemeActionStartIcon = semanticIconComponent('action.start')
const ThemeObjectPackageIcon = semanticIconComponent('object.package')
const ThemeObjectSourceCodeIcon = semanticIconComponent('object.source-code')
const ThemeActionRefreshIcon = semanticIconComponent('action.refresh')
const ThemeActionCopyIcon = semanticIconComponent('action.copy')
const ThemeActionAddArgumentIcon = semanticIconComponent('action.add-argument')
const ThemeActionRemoveArgumentIcon = semanticIconComponent('action.remove-argument')
const ThemeActionCancelIcon = semanticIconComponent('action.cancel')
const ThemeActionRemoveIcon = semanticIconComponent('action.remove')


export function ToolkitPackageEditor({ id, entry, fact, active, pathInput, save, onEdit, onSave, onRemove, onRun, onBack, onRefresh, titleInHeader }: {
  id: string; entry: ToolkitDraft<ToolkitPackageFields, ToolkitPackageConfiguration>; fact?: ToolkitPackageDescriptor | undefined
  active: boolean; pathInput: RefObject<HTMLInputElement | null>; save: ReturnType<ReturnType<typeof useToolkitDrafts>['saveFor']>
  onEdit(patch: Partial<ToolkitPackageFields>): void; onSave(): void; onRemove(reviewedRevision: string | null): Promise<boolean>
  titleInHeader?: boolean
  onRun(): Promise<string>; onBack?: (() => void) | undefined; onRefresh(): Promise<void>
}) {
  const uid = useId(), epoch = useRef(0)
  const [source, setSource] = useState<ToolkitScript | null>(null), [sourceOpen, setSourceOpen] = useState(false)
  const [sourceError, setSourceError] = useState(''), [operationError, setOperationError] = useState(''), [feedback, setFeedback] = useState('')
  const [deleteRevision, setDeleteRevision] = useState<string | null>(null), [busy, setBusy] = useState(false)
  useEffect(() => { if (!active) setDeleteRevision(null) }, [active])
  const tool = entry.value, dirty = toolkitDraftDirty(entry)
  const directory = useToolkitWorkingDirectory(tool.workspacePath)
  const directorySaveError = save.errorField === 'workspacePath' ? save.error : ''
  const name = fact?.name ?? id, icon = fact?.icon ?? 'terminal'
  useEffect(() => { ++epoch.current; setSource(null); setSourceError(''); setSourceOpen(false) }, [id, entry.expected?.revision])
  useEffect(() => { if (!active) ++epoch.current }, [active])
  async function readSource() {
    if (!active || !entry.expected) return
    const generation = ++epoch.current
    try {
      const script = await api.toolkit.script(id)
      if (generation !== epoch.current) return
      if (script.toolId !== id) throw new Error('The source belongs to another tool.')
      setSource(script); setSourceError('')
    } catch (cause) { if (generation === epoch.current) setSourceError(presentError(cause)) }
  }
  async function refresh() { await onRefresh(); if (sourceOpen) await readSource() }
  async function operate(operation: () => Promise<string | void>) {
    if (busy) return
    setBusy(true); setOperationError(''); setFeedback('')
    try { const notice = await operation(); if (notice) setFeedback(notice) }
    catch (cause) { setOperationError(presentError(cause)) }
    finally { setBusy(false) }
  }
  return <section className="toolkit-editor toolkit-package" data-tool-editor={id} data-tool-package={id} aria-label={`Configure ${name}`}>
    <header className="toolkit-editor__heading">
      {onBack ? <Button type="button" className="toolkit-editor__back" onClick={onBack}><ThemeNavigationBackIcon size={13} /> Back to tools</Button> : null}
      <span className="toolkit-editor__metadata"><span>Custom · local extension</span><span className="toolkit-editor__status" data-dirty={dirty}>{entry.saving ? 'Saving…' : dirty ? 'Unsaved' : 'Saved'}</span></span>
      <Button type="button" className="toolkit-editor__run" disabled={dirty || entry.saving || !entry.expected || !tool.enabled || busy || entry.missing} onClick={() => void operate(onRun)}><ThemeActionStartIcon size={13} /> Run</Button>
    </header>
    <div className="toolkit-package__identity"><span><ToolkitIcon icon={icon} size={24} /></span><div>{titleInHeader ? null : <h3>{entry.expected ? name : 'Install a local extension'}</h3>}<p>{entry.expected ? 'Loaded from your local package files' : 'Choose a directory containing manifest.json and its scripts.'}</p></div></div>
    {entry.missing ? <p className="settings-inline-error" role="status">This saved tool was removed. Your draft is kept.</p> : null}
    {fact?.reason ? <p className="settings-inline-error" role="status">{fact.reason} {fact.availability === 'unavailable' ? 'Configuration is kept. Existing executions remain in the status bar.' : ''}</p> : null}
    <div className="toolkit-editor__fields">
      <label><span><ThemeObjectPackageIcon size={13} /> Package directory</span><TextInput ref={pathInput} aria-label="Package directory" aria-required="true" aria-invalid={!tool.packagePath.trim() || undefined} aria-describedby={`${uid}-package-hint`} value={tool.packagePath} onChange={event => onEdit({ packagePath: event.target.value })} placeholder="Absolute local package directory" /><small id={`${uid}-package-hint`}>manifest.json supplies the name, icon, entry script and action buttons.</small></label>
    </div>
    {entry.expected ? <section className="toolkit-package__source" aria-label="Local package files">
      <header><span><ThemeObjectSourceCodeIcon size={14} /> Editable source files</span><Button type="button" onClick={() => void refresh()}><ThemeActionRefreshIcon size={13} /> Refresh files</Button></header>
      <p>Edit files in this directory with your editor. Changes apply to the next explicit run; an existing execution keeps its captured files.</p>
      <code>{entry.expected.packagePath}/manifest.json</code>
      <div className="toolkit-package__source-actions"><Button type="button" onClick={() => void operate(async () => { await api.ui.writeClipboardText(entry.expected!.packagePath); return 'Package directory copied.' })}><ThemeActionCopyIcon size={13} /> Copy directory</Button><Button type="button" onClick={() => { setSourceOpen(value => !value); if (!sourceOpen) void readSource() }}><ThemeObjectSourceCodeIcon size={13} /> {sourceOpen ? 'Hide entry script' : 'View entry script'}</Button></div>
      {sourceOpen && active ? <div className="toolkit-package__preview">{sourceError ? <p className="settings-inline-error" role="status">{sourceError}</p> : source ? <><code>{source.path}</code><Textarea className="toolkit-result__script" aria-label="Current local entry script" value={source.text} readOnly /><small>Current file · read only here. Edit the file in your package directory.</small></> : <p className="settings-hint">Reading entry script…</p>}</div> : null}
    </section> : null}
    <div className="toolkit-editor__fields">
      <ToolkitWorkingDirectoryField directory={directory} saveError={directorySaveError} active={active} onChange={workspacePath => onEdit({ workspacePath })} />
      <label className="toolkit-editor__toggle"><span><strong>Show in status bar</strong><small>Turning this off prevents new runs. Existing executions keep their captured version.</small></span><Switch checked={tool.enabled} onChange={event => onEdit({ enabled: event.target.checked })} /></label>
      <label className="toolkit-editor__toggle"><span><strong>Run at startup</strong><small>When enabled, run once as AgentMux starts. Creating or enabling this tool also runs it. Turn off to run manually.</small></span><Switch aria-label="Run at startup" checked={tool.autoStart !== false} onChange={event => onEdit({ autoStart: event.target.checked })} /></label>
      <label className="toolkit-editor__toggle"><span><strong>Show script metric</strong><small>Reads the optional status metric from the saved result.</small></span><Switch checked={tool.showStatusMetric ?? false} onChange={event => onEdit({ showStatusMetric: event.target.checked })} /></label>
      <fieldset className="toolkit-settings__layout"><legend>Status bar appearance</legend><div className="toolkit-settings__choices"><LiquidSelectionSurface selected={tool.statusBar} active={active} targetAttribute="data-settings-target" />{(['icon', 'label'] as const).map(value => <label key={value} data-settings-target={value} data-selected={tool.statusBar === value}><input type="radio" name={`${uid}-layout`} value={value} checked={tool.statusBar === value} onChange={() => onEdit({ statusBar: value })} /><ToolkitIcon icon={icon} size={16} />{value === 'icon' ? 'Icon' : 'Icon and name'}</label>)}</div></fieldset>
      <details className="toolkit-editor__arguments"><summary>Arguments <span>· {tool.args.length || 'optional'}</span></summary><p className="settings-hint">Separate values passed to the entry script. No shell expansion.</p>{tool.args.map((arg, index) => <div className="toolkit-argument" key={index}><label htmlFor={`${uid}-arg-${index}`}>Argument {index + 1}</label><TextInput id={`${uid}-arg-${index}`} value={arg} onChange={event => onEdit({ args: tool.args.map((value, i) => i === index ? event.target.value : value) })} /><Button type="button" aria-label={`Remove argument ${index + 1}`} onClick={() => onEdit({ args: tool.args.filter((_, i) => i !== index) })}><ThemeActionRemoveArgumentIcon size={13} /></Button></div>)}<Button type="button" disabled={tool.args.length >= 32} onClick={() => onEdit({ args: [...tool.args, ''] })}><ThemeActionAddArgumentIcon size={13} /> Add argument</Button></details>
    </div>
    <p className="settings-hint">Scripts run as your local user with access to local files and the network. Source edits apply to the next execution.</p>
    {feedback ? <p className="settings-hint" role="status">{feedback}</p> : null}{operationError ? <p className="settings-inline-error" role="alert">{operationError}</p> : null}
    <footer className="toolkit-editor__footer"><Button type="button" disabled={entry.saving || busy} onClick={() => entry.expected ? setDeleteRevision(entry.expected.revision) : void onRemove(null)}>{entry.expected ? <><ThemeActionRemoveIcon size={13} /> Delete tool</> : <><ThemeActionCancelIcon size={13} /> Cancel installation</>}</Button><SettingsSaveBar save={directorySaveError ? { ...save, error: '' } : save} dirty={dirty} blocked={entry.missing ? 'this saved tool was removed.' : !tool.packagePath.trim() ? 'choose the package directory.' : directory.invalid ? 'review the working directory.' : undefined} label={entry.expected ? 'Save preferences' : 'Install package'} onSave={onSave} /></footer>
    <ConfirmationDialog open={active && deleteRevision !== null} title="Remove this tool?" subject={name} description="Remove its configuration and status bar entry. Your local package files are kept. An active or unconfirmed execution prevents removal." confirmLabel="Delete tool" busy={busy} onCancel={() => setDeleteRevision(null)} onConfirm={() => void operate(async () => { try { await onRemove(deleteRevision) } finally { setDeleteRevision(null) } })} />
  </section>
}
