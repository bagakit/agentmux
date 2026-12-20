import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { Button } from '@agentmux/client-ui/components/Button'
import type { TerminalThemeId, WorkspaceRecord } from '../../../shared/contracts'
import { DESKTOP_ACTIONS } from '../../../shared/desktop-actions'
import { useAppStore } from '../store'
import { EMPTY_LAUNCHER_DRAFT, useLauncherState, type LauncherSection, type LauncherSectionMode } from '../lib/launcher-state'
import type { NoteCreationReceipt } from '../lib/note-creation'
import { InlineComposer } from '@agentmux/client-ui/components/InlineComposer'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BrowserAddressInput, type BrowserAddressInputHandle } from './BrowserAddressInput'
import { TerminalView } from './TerminalView'
import { useWorkbenchBrowserPresentation } from '../lib/workbench-presentation'
import type { WarmTerminalPreview } from '../lib/warm-terminal-preview'
import { ServiceWindowNotice } from './ServiceWindowNotice'
import { openLauncherTerminal, type LauncherProjectTools } from '../lib/launcher-project-tools'

const ThemeObjectTerminalIcon = semanticIconComponent('object.terminal')
const ThemeObjectBrowserIcon = semanticIconComponent('object.browser')
const ThemeObjectNoteIcon = semanticIconComponent('object.note')
const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')
const ThemeActionCreateNoteIcon = semanticIconComponent('action.create-note')
const ThemeActionCreateTabIcon = semanticIconComponent('action.create-tab')
const ThemeActionSubmitIcon = semanticIconComponent('action.submit')
const ThemeActionCollapseIcon = semanticIconComponent('action.collapse')
const ThemeNavigationDownIcon = semanticIconComponent('navigation.down')
const ThemeActionCloseIcon = semanticIconComponent('action.close')


type UtilityKind = 'terminal' | 'browser' | 'note'
export function LauncherSecondarySurfaces({ workspace, locationName, workspacePath: renderPath, tabGroupId, launcherRef, launcherId, materializeLauncher, sections, onSectionChange, warmPreview, terminalThemeId, terminalFontSize, visible, busy, onRun, projectTools }: {
  projectTools: LauncherProjectTools
  workspace: WorkspaceRecord | undefined
  locationName?: string | undefined
  workspacePath?: string | undefined
  tabGroupId: string
  launcherRef: { tabId: string; regionId: string } | undefined
  launcherId: string
  materializeLauncher?: (() => { tabId: string; regionId: string } | undefined) | undefined
  sections: Record<LauncherSection, LauncherSectionMode>
  onSectionChange(section: LauncherSection, mode: LauncherSectionMode): void
  warmPreview: WarmTerminalPreview
  terminalThemeId: TerminalThemeId | undefined
  terminalFontSize: number
  visible: boolean
  busy: UtilityKind | 'agent' | null
  onRun(kind: UtilityKind, action: () => Promise<unknown>): Promise<void>
}) {
  const draft = useLauncherState(state => state.drafts[launcherId] ?? EMPTY_LAUNCHER_DRAFT)
  const writeDraft = useLauncherState(state => state.setDraft)
  const promoteWarmTerminal = useAppStore(state => state.promoteWarmTerminal)
  const retryWarmTerminal = useAppStore(state => state.retryWarmTerminal)
  const warmSession = warmPreview.session
  const warmPending = warmPreview.pending
  const createBrowser = useAppStore(state => state.createBrowser)
  const createNote = useAppStore(state => state.createNote)
  const revealCreatedNote = useAppStore(state => state.revealCreatedNote)
  const retryCreatedNote = useAppStore(state => state.retryCreatedNote)
  const { projection, active: presentationActive } = useWorkbenchBrowserPresentation()
  const browserInput = useRef<BrowserAddressInputHandle>(null)
  const [browserClosing, setBrowserClosing] = useState(false)
  const browserCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const browserRow = useRef<HTMLElement>(null)
  const sectionToggles = useRef<Partial<Record<UtilityKind, HTMLButtonElement>>>({})
  const restoreEntries = useRef<Partial<Record<UtilityKind, HTMLButtonElement>>>({})
  const pendingFocus = useRef<{ kind: UtilityKind; mode: LauncherSectionMode; origin: HTMLElement; launcherId: string } | null>(null)
  function changeSection(kind: UtilityKind, mode: LauncherSectionMode, origin: HTMLElement) {
    pendingFocus.current = { kind, mode, origin, launcherId }
    onSectionChange(kind, mode)
  }
  useLayoutEffect(() => {
    const request = pendingFocus.current
    if (!request) return
    if (!visible || !presentationActive || request.launcherId !== launcherId) { pendingFocus.current = null; return }
    if (sections[request.kind] !== request.mode || (request.kind === 'browser' && browserClosing)) return
    const target = request.mode === 'hidden' ? restoreEntries.current[request.kind] : sectionToggles.current[request.kind]
    if (!target) return
    pendingFocus.current = null
    // A later navigation or focus choice wins over the end of the short Browser exit.
    if (document.activeElement === request.origin || document.activeElement === document.body) target.focus()
  }, [sections.browser, sections.note, sections.terminal, browserClosing, visible, presentationActive, launcherId])
  function cancelBrowserClose() {
    if (browserCloseTimer.current) clearTimeout(browserCloseTimer.current)
    browserCloseTimer.current = null
    setBrowserClosing(false)
  }
  // Only the short visual exit is local. The existing section owner receives the final intent.
  function collapseBrowser(origin: HTMLElement) {
    cancelBrowserClose()
    changeSection('browser', 'collapsed', origin)
    if (!visible || !presentationActive || document.hidden || browserRow.current?.closest('[hidden], [inert]') || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return
    }
    const token = getComputedStyle(browserRow.current!).getPropertyValue('--dur-enter').trim()
    const duration = /^(\d+(?:\.\d+)?|\.\d+)(ms|s)$/.exec(token)
    const milliseconds = duration ? Number(duration[1]) * (duration[2] === 's' ? 1000 : 1) : 0
    if (milliseconds <= 0) return
    setBrowserClosing(true)
    browserCloseTimer.current = setTimeout(() => {
      browserCloseTimer.current = null
      setBrowserClosing(false)
    }, milliseconds)
  }
  useEffect(() => {
    cancelBrowserClose()
    return () => { if (browserCloseTimer.current) clearTimeout(browserCloseTimer.current) }
  }, [workspace?.id, launcherId, visible, presentationActive])
  useEffect(() => { if (sections.browser !== 'collapsed') cancelBrowserClose() }, [sections.browser])
  useEffect(() => {
    if (!visible || !presentationActive || (sections.browser !== 'expanded' && !browserClosing)) return
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    const stop = () => { if (document.hidden || reduced.matches) cancelBrowserClose() }
    reduced.addEventListener('change', stop)
    document.addEventListener('visibilitychange', stop)
    return () => { reduced.removeEventListener('change', stop); document.removeEventListener('visibilitychange', stop) }
  }, [visible, presentationActive, sections.browser, browserClosing])
  const [inputHistoryNotice, setInputHistoryNotice] = useState<string | null>(null)
  function setDraft(field: 'browser' | 'note', value: string) { writeDraft(launcherId, field, value) }
  const disabled = !workspace || busy !== null
  const terminalDisabled = disabled || (!projectTools.terminal && !projectTools.warmTerminal)
  const browserDisabled = disabled || !projectTools.browser
  const noteDisabled = disabled || !projectTools.note
  function openTerminal() { void onRun('terminal', async () => {
    if (!workspace || terminalDisabled) return
    if (projectTools.terminal) return openLauncherTerminal(launcherId, projectTools.terminal, workspace.path)
    const target = materializeLauncher ? materializeLauncher() : launcherRef
    if (materializeLauncher && !target) return
    return promoteWarmTerminal(tabGroupId, target, renderPath)
  }) }
  function checkWarmTerminal() {
    if (workspace && projectTools.warmTerminal) void onRun('terminal', () => retryWarmTerminal(workspace.id, launcherId, false, renderPath))
  }
  function openBrowser(submittedAddress: string) { void onRun('browser', async () => {
    if (browserDisabled) return
    const target = materializeLauncher ? materializeLauncher() : launcherRef
    if (materializeLauncher && !target) return
    return createBrowser(tabGroupId, target, submittedAddress.trim() || 'about:blank')
  }) }
  function consumeNote(receipt: NoteCreationReceipt | undefined, transferred?: typeof draft) {
    if (receipt?.status !== 'written' || !receipt.revealed) return
    const current = useLauncherState.getState().drafts[launcherId]
    if (!current || current.note !== receipt.draft) return
    // The Group keeps the copy made at transfer. A Region keeps the exact
    // submitted intent until the next edit, even across a restart.
    if (current === transferred || current.noteDraftIntent === receipt.intentId) setDraft('note', '')
  }
  function openNote(content?: string) {
    void onRun('note', async () => {
      const target = materializeLauncher ? materializeLauncher() : launcherRef
      if (materializeLauncher && !target) return
      const noteProjection = materializeLauncher ? undefined : projection
      const references = projection?.selection.filter(reference => reference.displayWorkspaceId === projection.displayWorkspaceId && reference.tabId === launcherRef?.tabId && reference.regionId === launcherRef.regionId)
      if (noteProjection && references?.length !== 1) throw new Error('The exact Note display Group is unconfirmed. Its original draft is retained.')
      const transferred = materializeLauncher ? useLauncherState.getState().drafts[launcherId] : undefined
      const receipt = await createNote(noteProjection ? references![0]!.groupId : tabGroupId, target, content, noteProjection)
      if (content !== undefined) consumeNote(receipt, transferred)
    })
  }
  function recoverNote(retry: boolean) {
    void onRun('note', async () => {
      const receipt = await (retry ? retryCreatedNote(launcherId, projection) : revealCreatedNote(launcherId, projection))
      consumeNote(receipt)
    })
  }
  const labels = { terminal: 'Terminal', browser: 'Browser', note: 'Note' }
  const icons = { terminal: ThemeObjectTerminalIcon, browser: ThemeObjectBrowserIcon, note: ThemeObjectNoteIcon }
  const hasNoteDraft = Boolean(draft.note)
  const actions = { terminal: openTerminal, note: () => openNote(hasNoteDraft ? draft.note : undefined) }
  function header(kind: UtilityKind) {
    const Icon = icons[kind], expanded = sections[kind] === 'expanded'
    return <header className="launcher-utility__head">
      <span><Icon size={14} /><strong>{labels[kind]}</strong>{kind === 'terminal' && expanded && !warmSession ? <small>{warmPending ? 'Preparing shell…' : warmPreview.state === 'unconfirmed' ? 'Check connection' : 'Open in tab'}</small> : null}</span>
      <span className="launcher-section-actions">
        {kind !== 'browser' && !(kind === 'note' && expanded && !hasNoteDraft) ? <button type="button" className="icon-button" disabled={kind === 'terminal' ? terminalDisabled : noteDisabled} aria-label={kind === 'note' ? hasNoteDraft ? 'Save and open note draft' : 'Create blank note' : kind === 'terminal' && warmSession ? 'Open reusable Terminal in tab' : `Open ${labels[kind]}`}
          title={kind === 'note' ? hasNoteDraft ? 'Save & open current draft' : 'Create blank note' : 'Open in tab'} data-agentmux-action={kind === 'terminal' ? DESKTOP_ACTIONS.claimReusableTerminal : DESKTOP_ACTIONS.createNote}
          data-agentmux-session-id={kind === 'terminal' ? warmSession?.id : undefined} onClick={actions[kind]}>{busy === kind ? <ThemeStatusLoadingIcon size={13} animation="spin" /> : kind === 'note' ? <ThemeActionCreateNoteIcon size={13} /> : <ThemeActionCreateTabIcon size={13} />}</button> : null}
        <button type="button" className="icon-button" ref={element => { if (element) sectionToggles.current[kind] = element; else delete sectionToggles.current[kind] }} aria-label={`${expanded ? 'Collapse' : 'Expand'} ${labels[kind]}`} title={expanded ? 'Collapse' : 'Expand'} onClick={event => expanded ? changeSection(kind, 'collapsed', event.currentTarget) : onSectionChange(kind, 'expanded')}>{expanded ? <ThemeActionCollapseIcon size={13} /> : <ThemeNavigationDownIcon size={13} />}</button>
        <IconButton type="button" aria-label={`Close ${labels[kind]}`} title={`Close ${labels[kind]}`} onClick={event => changeSection(kind, 'hidden', event.currentTarget)}><ThemeActionCloseIcon size={13} /></IconButton>
      </span>
    </header>
  }
  return <>
    <div className="launch-surface__alt">
      <div className="launch-surfaces-stack">
        {sections.terminal !== 'hidden' ? <section className="launcher-utility launch-terminal" data-section="terminal" data-mode={sections.terminal}>
          {header('terminal')}
          {sections.terminal === 'expanded' ? projectTools.warmTerminal && warmSession && terminalThemeId && workspace ? <div className="launch-terminal__body"><TerminalView session={warmSession} themeId={terminalThemeId} fontSize={terminalFontSize} interactiveResize={false} visible={visible} autoFocus={false} linkOrigin={{ workspaceId: workspace.id, tabGroupId }} /></div> : <div className="launcher-terminal-pending">
            {warmPreview.creation?.issue ? <ServiceWindowNotice title="Shell connection needs checking" notice={{ kind: 'indeterminate', notice: {
              step: warmPreview.creation.issue.controlFailure.disposition === 'not_applied' ? 'Shell creation was not applied' : 'Shell creation is unconfirmed',
              mode: `${warmPreview.creation.issue.message} ${warmPreview.creation.issue.controlFailure.disposition === 'not_applied' ? 'The Host confirmed this request was not applied.' : 'The original shell may already be running.'} Host · ${warmPreview.creation.request.hostId} · ${warmPreview.creation.request.workspacePath}. Code · ${warmPreview.creation.issue.code}${warmPreview.creation.issue.detail ? ` · ${warmPreview.creation.issue.detail}` : ''}. Request · ${warmPreview.creation.request.createOperationId}.`,
              restore: 'Check the original request again, or open that same Terminal in a tab.'
            } }} summary={{ step: 'Shell connection needs checking', mode: 'Your original request and task input are kept.', restore: 'Check again to reconnect the same shell.' }} actions={<div className="launcher-terminal-recovery-actions"><Button type="button" disabled={terminalDisabled || warmPending} onClick={checkWarmTerminal}>{warmPending ? 'Checking…' : 'Check again'}</Button><Button type="button" disabled={terminalDisabled} onClick={openTerminal}>Open Terminal</Button></div>} /> : <><span>{terminalDisabled && !busy ? 'Reopen the project to confirm the original Terminal directory.' : draft.projectTerminal ? 'The original Terminal request is kept. Check it to open the same shell.' : warmPending ? 'Preparing a reusable host shell…' : warmPreview.state === 'ready' ? 'The shell is connected. Open it in a tab while its display settings load.' : 'Open a Terminal in this project to start a shell.'}</span>
            <Button type="button" disabled={terminalDisabled} onClick={openTerminal}>{draft.projectTerminal ? 'Check Terminal' : 'Open Terminal'}</Button></>}
          </div> : null}
        </section> : null}
        <div className="launch-surface-quick-grid">
          {sections.browser !== 'hidden' ? <section ref={browserRow} className="launcher-utility launcher-browser" data-section="browser" data-mode={sections.browser} data-closing={browserClosing || undefined}>
            {sections.browser === 'expanded' || browserClosing ? <form className="launcher-browser-input" onSubmit={event => { event.preventDefault(); if (!browserDisabled && !browserClosing) browserInput.current?.submit() }}><ThemeObjectBrowserIcon size={15} aria-label="Browser" /><span className="launcher-browser-field" inert={browserClosing}><BrowserAddressInput ref={browserInput} aria-label="Browser address or search" value={draft.browser} disabled={busy === 'browser' || browserClosing} submitDisabled={browserDisabled || browserClosing} placeholder="Search or enter a URL" historyTarget={projectTools.browser && workspace ? { kind: 'workspace', workspaceId: workspace.id } : null} onValueChange={value => setDraft('browser', value)} onSubmit={openBrowser} onHistoryNotice={setInputHistoryNotice} onDeferredHistoryFailure={message => useAppStore.getState().reportError(message, { kind: 'process-degraded' })} /></span><IconButton type="submit" disabled={browserDisabled || browserClosing} data-agentmux-action={DESKTOP_ACTIONS.openBrowser} aria-label="Go to Browser address or search" title="Open address or search"><ThemeActionSubmitIcon size={14} /></IconButton><span className="launcher-section-actions"><IconButton type="button" aria-label="Collapse Browser" title="Collapse Browser" onClick={event => collapseBrowser(event.currentTarget)}><ThemeActionCollapseIcon size={13} /></IconButton><IconButton type="button" aria-label="Close Browser" title="Close Browser" onClick={event => { cancelBrowserClose(); changeSection('browser', 'hidden', event.currentTarget) }}><ThemeActionCloseIcon size={13} /></IconButton></span></form> : header('browser')}
            {!projectTools.browser && sections.browser === 'expanded' ? <p className="launcher-persistence-notice" role="status">Open Browser on the project device. The address is kept here.</p> : null}
            {inputHistoryNotice ? <p className="launcher-persistence-notice" role="status">{inputHistoryNotice}</p> : null}
          </section> : null}
          {sections.note !== 'hidden' ? <section className="launcher-utility" data-section="note" data-mode={sections.note}>{header('note')}
            {sections.note === 'expanded' ? <><div className="composer launcher-note-composer"><InlineComposer aria-label="Note draft" value={draft.note} onValueChange={value => setDraft('note', value)} disabled={false} autoFocus={false} onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing && !noteDisabled) { event.preventDefault(); openNote(draft.note) } }} placeholder="Capture a thought…" /></div><footer className="launcher-note-actions"><span title={locationName ?? workspace?.name}>Note · {locationName ?? workspace?.name ?? 'Current workspace'}</span><Button type="button" disabled={noteDisabled} onClick={actions.note}>{busy === 'note' ? 'Saving…' : hasNoteDraft ? 'Save & open note' : 'Create blank note'}</Button></footer></> : null}
            {!projectTools.note && sections.note === 'expanded' ? <p className="launcher-persistence-notice" role="status">Save Notes on the project device. Your draft is kept here.</p> : null}
            {draft.noteCreation && !draft.noteCreation.revealed ? <div role="status" className="launcher-persistence-notice"><span>{draft.noteCreation.issue ?? 'The Note creation result is awaiting confirmation. Its original identity and draft remain retained.'}</span>{draft.noteCreation.status === 'error' ? <Button type="button" disabled={noteDisabled} onClick={() => recoverNote(true)}>Retry same Note</Button> : draft.noteCreation.path ? <Button type="button" disabled={noteDisabled} onClick={() => recoverNote(false)}>Check / open same Note</Button> : null}</div> : null}
            {draft.noteCreation?.legacyConversion ? <details className="launcher-persistence-notice"><summary>Original Note creation before Markdown conversion</summary><code>{draft.noteCreation.legacyConversion.path}</code>
              <p>Original result: {draft.noteCreation.legacyConversion.write?.status ?? 'pending'}. Format conversion does not confirm or replay this original write.</p><pre>{draft.noteCreation.legacyConversion.content}</pre></details> : null}
          </section> : null}
        </div>
      </div>
    </div>
    {(['terminal', 'browser', 'note'] as const).some(kind => sections[kind] === 'hidden') ? <div className="launcher-restores" aria-label="Restore hidden surfaces">{(['terminal', 'browser', 'note'] as const).filter(kind => sections[kind] === 'hidden').map(kind => { const Icon = icons[kind]; return <button type="button" className="launcher-restore" ref={element => { if (element) restoreEntries.current[kind] = element; else delete restoreEntries.current[kind] }} key={kind} aria-label={`Restore ${labels[kind]}`} onClick={() => onSectionChange(kind, 'expanded')}><Icon size={14} />{labels[kind]}<ThemeNavigationDownIcon size={12} /></button> })}</div> : null}
  </>
}
