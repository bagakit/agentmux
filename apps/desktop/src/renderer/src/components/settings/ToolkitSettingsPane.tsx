import { mintObjectId } from '@agentmux/core/object-id'
import { SearchInput } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useSettingsLibraryView } from './use-settings-library-view'
import { useSettingsDetailHeading } from './use-settings-detail-heading'
import { DEFAULT_TOOLKIT_WORKSPACE_PATH, type ToolkitToolConfiguration, type ToolkitConfigurationFields, type ToolkitToolFields } from '@agentmux/core/control'
import { Button } from '@agentmux/client-ui/components/Button'
import { AGENT_OBSERVATION_TOOL_ID, DEFAULT_AGENT_OBSERVATION_PREFERENCES, type AgentObservationPreferences, DEFAULT_MOBILE_CONNECTION_PREFERENCES, MOBILE_CONNECTION_TOOL_ID, type MobileConnectionPreferences, type PerformancePreferences } from '../../../../shared/toolkit-preferences'
import { ToolkitIcon } from '../toolkit/ToolkitIcon'
import type { SettingsNavigationRequest } from '../SettingsNavigation'
import { BuiltinMobileConnectionSettings } from './BuiltinMobileConnectionSettings'
import { BuiltinPerformanceSettings } from './BuiltinPerformanceSettings'
import { BuiltinAgentObservationSettings } from './BuiltinAgentObservationSettings'
import { ToolkitPackageEditor } from './ToolkitPackageEditor'
import { packageFact, toolkitIdentity, useToolkitPackages } from '../toolkit/use-toolkit-packages'
import { ToolkitToolEditor } from './ToolkitToolEditor'
import { useToolkitPaletteDrafts } from './use-toolkit-palette-drafts'
import { LiquidSelectionSurface } from '../LiquidSelectionSurface'
import { isInlineDraft, isPackageDraft, toolkitDraftDirty, toolkitFields, useToolkitDrafts, type ToolkitDraftWriter } from './use-toolkit-drafts'
import { SettingsConceptSummary } from './SettingsConceptSummary'
import './settings-starting-points.css'
const ThemeObjectToolsIcon = semanticIconComponent('object.tool-library')


const ThemeActionInstallPackageIcon = semanticIconComponent('action.install-package')
const ThemeActionCreateToolIcon = semanticIconComponent('action.create-tool')
const ThemeStatusSelectedIcon = semanticIconComponent('status.selected')
const ThemeObjectPerformanceIcon = semanticIconComponent('object.performance')
const ThemeStatusLockedIcon = semanticIconComponent('status.locked')
const ThemeObjectPhoneIcon = semanticIconComponent('object.phone')
const ThemeObjectAgentIcon = semanticIconComponent('toolkit.agent')
const ThemeNavigationBackIcon = semanticIconComponent('navigation.back')
const ThemeActionCreateIcon = semanticIconComponent('action.create')

const workspaceStartingPoint: Partial<ToolkitToolFields> = {
  name: 'Workspace snapshot', enabled: false,
  script: 'console.log(JSON.stringify({ directory: process.cwd(), node: process.version }, null, 2))\n'
}

function shortDirectory(path: string) {
  const segments = path.split(/[\\/]/u).filter(Boolean)
  return { parent: segments.length > 1 ? `${segments.length > 2 ? '…/' : path.startsWith('/') ? '/' : ''}${segments.at(-2)}/` : '', name: segments.at(-1) ?? path }
}

export type ReviewedTool = { kind: 'package' | 'inline'; revision: string }

export function ToolkitSettingsPane({ performance, mobileConnection = DEFAULT_MOBILE_CONNECTION_PREFERENCES, agentObservation = DEFAULT_AGENT_OBSERVATION_PREFERENCES, tools, toolId, navigationRequest, active, writer, onSave, onSaveMobileConnection, onSaveAgentObservation, onRemoveTool, onRunTool }: {
  mobileConnection?: MobileConnectionPreferences
  onSaveMobileConnection?(value: MobileConnectionPreferences, expected: MobileConnectionPreferences): Promise<void>
  agentObservation?: AgentObservationPreferences
  onSaveAgentObservation?(value: AgentObservationPreferences, expected: AgentObservationPreferences): Promise<void>
  performance: PerformancePreferences; tools: readonly ToolkitToolConfiguration[]; toolId?: string | undefined
  navigationRequest?: SettingsNavigationRequest | undefined
  active: boolean; writer: ToolkitDraftWriter
  onSave(performance: PerformancePreferences, expected: PerformancePreferences): Promise<void>
  onRemoveTool(id: string, expected: ToolkitConfigurationFields): Promise<void>
  onRunTool(id: string, reviewed: ReviewedTool): Promise<string>
}) {
  const resource = useToolkitDrafts(tools)
  const palettes = useToolkitPaletteDrafts()
  const metadata = useToolkitPackages(tools, active)
  const [selectedId, setSelectedId] = useState<string | null>(toolId ?? tools[0]?.id ?? null)
  const [query, setQuery] = useState('')
  const { view, narrow, host, editor, rememberFocus, openEditor, returnToLibrary } = useSettingsLibraryView(active, toolId ? 'editor' : 'library')
  const library = useRef<HTMLElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const focusNewName = useRef(false)
  const entries = Object.entries(resource.entries)
  const selected = selectedId !== null && Object.hasOwn(resource.entries, selectedId) ? resource.entries[selectedId] : undefined
  const normalized = query.trim().toLowerCase()
  const identityFor = (id: string, entry: typeof resource.entries[string]) => 'kind' in entry.value ? { id, name: entry.expected ? toolkitIdentity(entry.expected, metadata.packages).name : 'New local extension', icon: entry.expected ? toolkitIdentity(entry.expected, metadata.packages).icon : 'terminal' } : { id, name: entry.value.name.trim() || 'Untitled tool', icon: entry.value.icon }
  const visible = entries.filter(([id,entry]) => `${identityFor(id, entry).name} ${entry.value.workspacePath} ${'kind' in entry.value ? entry.value.packagePath : ''}`.toLowerCase().includes(normalized))
  const showMobileConnection = !normalized || '手机连接 phone mobile connection device official built-in 手机 设备 在线 授权'.includes(normalized)
  const showPerformance = !normalized || 'performance official built-in resource use'.includes(normalized)
  const showAgentObservation = Boolean(onSaveAgentObservation) && (!normalized || 'agent observation official built-in tps token throughput fleet session decode output speed 智能体 观测 吞吐 解码 速度'.includes(normalized))
  const builtIn = selectedId === 'performance' || selectedId === MOBILE_CONNECTION_TOOL_ID || selectedId === AGENT_OBSERVATION_TOOL_ID
  useEffect(() => { if (toolId) { setSelectedId(toolId); openEditor(); setQuery('') } }, [toolId, navigationRequest])
  useLayoutEffect(() => {
    if (!focusNewName.current || !nameInput.current) return
    nameInput.current.focus(); focusNewName.current = false
  }, [selectedId])
  function open(id: string, fromRow = false) { setSelectedId(id); openEditor(fromRow) }
  function add(startingPoint?: Partial<ToolkitToolFields>) {
    if (entries.length >= 128) return
    const id = mintObjectId()
    resource.add(id, { name: '', icon: 'terminal', enabled: true, statusBar: 'icon', workspacePath: DEFAULT_TOOLKIT_WORKSPACE_PATH, script: "console.log('Hello from your toolkit')\n", args: [], actions: [], ...startingPoint })
    focusNewName.current = true; setQuery(''); open(id)
  }
  function install() {
    if (entries.length >= 128) return
    const id = mintObjectId()
    resource.add(id, { kind: 'package', packagePath: '', enabled: true, statusBar: 'icon', workspacePath: DEFAULT_TOOLKIT_WORKSPACE_PATH, args: [] })
    focusNewName.current = true; setQuery(''); open(id)
  }
  function showLibrary(id: string | null) {
    returnToLibrary(() => Array.from(library.current?.querySelectorAll<HTMLButtonElement>('[data-tool-id]') ?? [])
      .find(item => item.dataset.toolId === id) ?? searchInput.current)
  }
  function back() { showLibrary(selectedId) }
  const title = selectedId === 'performance' ? 'Performance' : selectedId === MOBILE_CONNECTION_TOOL_ID ? 'Mobile connection'
    : selectedId === AGENT_OBSERVATION_TOOL_ID ? 'Agent observation'
    : selected?.expected ? toolkitIdentity(selected.expected, metadata.packages).name
    : selected ? 'kind' in selected.value ? 'Install a local extension' : 'New tool' : selectedId !== null ? 'Tool unavailable' : null
  const listStarter = narrow && view === 'library' && !entries.length && !normalized
  const displayedTool = useSettingsDetailHeading(active && narrow && view === 'editor' && title ? {
    title, backLabel: 'Toolkit Library', onBack: back
  } : null)
  const editorBack = displayedTool ? undefined : back
  async function remove(reviewedRevision: string | null) {
    if (!selected || selectedId === null || selected.saving) return false
    if (reviewedRevision !== (selected.expected?.revision ?? null)) {
      throw new Error('The saved tool changed. Review the updated tool before removing it.')
    }
    if (selected.expected) await onRemoveTool(selectedId, toolkitFields(selected.expected))
    resource.forget(selectedId); palettes.forget(selectedId)
    const nextId = entries.find(([id]) => id !== selectedId)?.[0] ?? null
    setSelectedId(nextId); showLibrary(nextId)
    return true
  }
  return <div ref={host} className="settings-pane-stack toolkit-workbench" data-view={view}>
    <header className="settings-pane-toolbar toolkit-workbench__toolbar" onFocusCapture={() => rememberFocus('library')}>
      <p className="toolkit-workbench__intro">{entries.length} custom {entries.length === 1 ? 'tool' : 'tools'}</p>
      <Button type="button" disabled={entries.length >= 128} onClick={install}><ThemeActionInstallPackageIcon size={13} /> Install package</Button>
      <Button type="button" variant="primary" className="toolkit-workbench__create" disabled={entries.length >= 128} onClick={() => add()}><ThemeActionCreateToolIcon size={13} /> New custom tool</Button>
    </header>
    {metadata.error ? <p className="settings-inline-error" role="status">Package files could not be read: {metadata.error} Your configuration and drafts are kept. <Button type="button" onClick={() => void metadata.refresh()}>Refresh files</Button></p> : null}
    <div className="toolkit-workbench__body">
      <section ref={library} className="toolkit-library" aria-label="Toolkit Library" onFocusCapture={() => rememberFocus('library')}>
        <SearchInput className="toolkit-library__search" ref={searchInput} aria-label="Search tools" clearLabel="Clear tool search"
            placeholder="Find a tool…" value={query} onValueChange={setQuery} />
        <div className="toolkit-library__items">
          <LiquidSelectionSurface selected={selectedId} active={active && (!narrow || view === 'library')} targetAttribute="data-tool-id" />
          <p className="toolkit-library__group">Custom</p>
          {visible.map(([id,entry]) => {
            const identity = identityFor(id, entry), path = 'kind' in entry.value ? entry.value.packagePath : entry.value.workspacePath
            const directory = shortDirectory(path), fact = entry.expected ? packageFact(entry.expected, metadata.packages) : undefined
            return <button type="button" className="toolkit-library__item" key={id} data-tool-id={id} aria-pressed={selectedId === id} onClick={() => open(id, true)}>
            <ToolkitIcon icon={identity.icon} size={17} /><span><strong>{identity.name}</strong><small>{'kind' in entry.value ? 'Custom · local package' : entry.value.mode === 'tui' ? 'Custom · TUI' : 'Custom · script'} · {entry.saving || palettes.forTool(id).state === 'saving' ? 'Saving…' : toolkitDraftDirty(entry) || palettes.dirty(id) ? 'Unsaved' : 'Saved'}{entry.value.enabled ? '' : ' · Hidden'}{fact?.availability === 'unavailable' ? ' · Source unavailable' : ''}</small><code title={path}>{path ? <><span className="toolkit-library__parent">{directory.parent}</span><span className="toolkit-library__directory">{directory.name}</span></> : 'Choose a local directory'}</code></span>{selectedId === id ? <ThemeStatusSelectedIcon className="toolkit-library__selected" size={12} aria-label="Selected tool" /> : null}
          </button>})}
          {!visible.length ? <p className="settings-resource-empty">{entries.length ? 'No matching custom tools. Your drafts are kept.' : 'No custom tools yet.'}</p> : null}
          {showPerformance || showMobileConnection || showAgentObservation ? <p className="toolkit-library__group">Built-in</p> : null}
          {showPerformance ? <><button type="button" className="toolkit-library__item" data-tool-id="performance" aria-pressed={selectedId === 'performance'} onClick={() => open('performance', true)}><ThemeObjectPerformanceIcon size={17} /><span><strong>Performance</strong><small>Official · read-only script</small></span><ThemeStatusLockedIcon className="toolkit-library__official" size={12} aria-label="Official tool" /></button></> : null}
          {showMobileConnection ? <button type="button" className="toolkit-library__item" data-tool-id={MOBILE_CONNECTION_TOOL_ID} aria-pressed={selectedId === MOBILE_CONNECTION_TOOL_ID} onClick={() => open(MOBILE_CONNECTION_TOOL_ID, true)}><ThemeObjectPhoneIcon size={17} /><span><strong>Mobile connection</strong><small>Official · Status bar shortcut</small></span><ThemeStatusLockedIcon className="toolkit-library__official" size={12} aria-label="Official tool" /></button> : null}
          {showAgentObservation ? <button type="button" className="toolkit-library__item" data-tool-id={AGENT_OBSERVATION_TOOL_ID} aria-pressed={selectedId === AGENT_OBSERVATION_TOOL_ID} onClick={() => open(AGENT_OBSERVATION_TOOL_ID, true)}><ThemeObjectAgentIcon size={17} /><span><strong>Agent observation</strong><small>Official · Output speed</small></span><ThemeStatusLockedIcon className="toolkit-library__official" size={12} aria-label="Official tool" /></button> : null}
        </div>
      </section>
      <section ref={editor} className="toolkit-workbench__detail" aria-label="Tool details" tabIndex={-1} onFocusCapture={() => rememberFocus('editor')}>
        <div hidden={listStarter || selectedId !== 'performance'} inert={selectedId !== 'performance'}>{displayedTool ? null : <Button type="button" className="toolkit-editor__back" onClick={back}><ThemeNavigationBackIcon size={13} /> Back to tools</Button>}<BuiltinPerformanceSettings titleInHeader={displayedTool} performance={performance} active={active && selectedId === 'performance' && (!narrow || view === 'editor')} onSave={onSave} /></div>
        <div hidden={listStarter || selectedId !== MOBILE_CONNECTION_TOOL_ID} inert={selectedId !== MOBILE_CONNECTION_TOOL_ID}>{displayedTool ? null : <Button type="button" className="toolkit-editor__back" onClick={back}><ThemeNavigationBackIcon size={13} /> Back to tools</Button>}<BuiltinMobileConnectionSettings titleInHeader={displayedTool} preferences={mobileConnection} active={active && selectedId === MOBILE_CONNECTION_TOOL_ID && (!narrow || view === 'editor')} onSave={async (value, expected) => { if (!onSaveMobileConnection) throw new Error('Mobile connection preferences have not loaded. Your draft is kept.'); await onSaveMobileConnection(value, expected) }} /></div>
        {onSaveAgentObservation ? <div hidden={listStarter || selectedId !== AGENT_OBSERVATION_TOOL_ID} inert={selectedId !== AGENT_OBSERVATION_TOOL_ID}>
          {displayedTool ? null : <Button type="button" className="toolkit-editor__back" onClick={back}><ThemeNavigationBackIcon size={13} /> Back to tools</Button>}
          <BuiltinAgentObservationSettings titleInHeader={displayedTool} active={active && selectedId === AGENT_OBSERVATION_TOOL_ID && (!narrow || view === 'editor')} preferences={agentObservation} onSave={onSaveAgentObservation} />
        </div> : null}
        {!listStarter && builtIn ? null : selected && selectedId !== null ? isPackageDraft(selected) ? <ToolkitPackageEditor titleInHeader={displayedTool} key={selectedId} id={selectedId} entry={selected} fact={selected.expected ? packageFact(selected.expected, metadata.packages) : undefined} active={active && (!narrow || view === 'editor')} pathInput={nameInput} save={resource.saveFor(selectedId)} onEdit={patch => resource.edit(selectedId, patch)} onSave={() => void resource.save(selectedId, writer)} onRemove={remove} onRun={() => onRunTool(selectedId, { kind: 'package', revision: selected.expected!.revision })} onBack={editorBack} onRefresh={metadata.refresh} /> : isInlineDraft(selected) ? <ToolkitToolEditor key={selectedId} id={selectedId} entry={selected} active={active && (!narrow || view === 'editor')} nameInput={nameInput} save={resource.saveFor(selectedId)} palette={palettes.forTool(selectedId)} onEdit={patch => resource.edit(selectedId, patch)} onSave={() => { const id = selectedId; void (async () => { if (toolkitDraftDirty(selected) && !await resource.save(id, writer)) return; await palettes.save(id) })() }} onRemove={remove} onRun={definition => onRunTool(definition.id, { kind: 'inline', revision: definition.revision })} onBack={editorBack} /> : null : !listStarter && selectedId !== null ? <section className="toolkit-workbench__empty">
          {editorBack ? <Button type="button" className="toolkit-editor__back" onClick={editorBack}><ThemeNavigationBackIcon size={13} /> Back to tools</Button> : null}
          <ThemeObjectToolsIcon size={28} /><h3>This saved tool is unavailable.</h3><p>The requested tool <code>{selectedId}</code> is not in the current configuration. No other tool has been substituted.</p></section> : <section className="settings-starting-points" aria-label="Tool starting points">
          <SettingsConceptSummary icon="object.tool-library" title="Start from an example"
            description="Adapt the script below or select a built-in tool from the library." />
          <button type="button" className="settings-starting-points__item" disabled={entries.length >= 128}
            data-tool-starting-point="workspace-snapshot" onClick={() => add(workspaceStartingPoint)}>
            <span><strong>Workspace snapshot</strong><code>Node.js</code></span>
            <small>This read-only script reports the working directory and Node.js version as JSON.</small>
            <span className="settings-starting-points__action"><ThemeActionCreateToolIcon size={13} aria-hidden="true" /> Create draft from example</span>
          </button>
          <p className="settings-starting-points__note">Opens a disabled, unsaved draft. Review the script and working directory before saving or running it.</p>
        </section>}
      </section>
    </div>
  </div>
}
