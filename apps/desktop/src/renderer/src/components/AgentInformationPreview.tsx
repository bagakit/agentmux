import { useWorkbenchDocument } from '../lib/workbench-document'
import { useWorkbenchWindowRevision, workbenchDocuments, workbenchDocumentVisible } from '../lib/workbench-window-registry'
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { FocusContext } from '../lib/focus-context'
import type { FocusGoalLinks } from '../lib/focus-goal-links'
import type { FocusContextIdentity } from '../lib/focus-context-identity'
import { agentInformationPreview, type AgentInformationPreview } from '../lib/agent-information-preview'
import { useWorkbenchPresentationActive } from '../lib/workbench-presentation'
import { WorkbenchTopology } from './WorkbenchTopology'
import { agentBookmarks } from '../lib/agent-bookmarks'
import { AgentInformationReader } from './AgentInformationReader'
import { useAppStore } from '../store'
import { resolveFocusPreviewTrigger } from '../../../shared/focus-preferences'
import { useAgentPreviewIntent } from '../lib/use-agent-preview-intent'
import { SettingsNavigation } from './SettingsNavigation'
import { PointerRestGateContext } from '../lib/pointer-rest-gate'

// The preference is shared by all invokers. An unrelated Store update never visits them.
const triggerListeners = new Set<() => void>()
let releaseTrigger: (() => void) | undefined
const previewTriggerSnapshot = (state = useAppStore.getState()) => resolveFocusPreviewTrigger(state.config?.focus?.previewTrigger)
function subscribePreviewTrigger(listener: () => void) {
  triggerListeners.add(listener)
  releaseTrigger ??= useAppStore.subscribe((state, previous) => {
    if (state.config !== previous.config && previewTriggerSnapshot(state) !== previewTriggerSnapshot(previous)) {
      for (const notify of triggerListeners) notify()
    }
  })
  return () => {
    triggerListeners.delete(listener)
    if (!triggerListeners.size) { releaseTrigger?.(); releaseTrigger = undefined }
  }
}

/** Mounted once by App, outside transient, filtered and retained surface trees. */
export function AgentInformationPreviewHost() {
  const settings = useContext(SettingsNavigation)
  useWorkbenchWindowRevision()
  const observedDocuments = useRef<readonly Document[]>([])
  const nextDocuments = [...new Set([document, ...workbenchDocuments()])]
  if (nextDocuments.length !== observedDocuments.current.length || nextDocuments.some((doc, index) => observedDocuments.current[index] !== doc)) observedDocuments.current = nextDocuments
  const documents = observedDocuments.current
  const requests = useSyncExternalStore(agentInformationPreview.subscribe, agentInformationPreview.getAll)
  const bookmarks = useSyncExternalStore(agentBookmarks.subscribe, agentBookmarks.get)
  useEffect(() => { void agentBookmarks.retry() }, [])
  useLayoutEffect(() => { agentInformationPreview.restore(bookmarks.bookmarks, document) }, [bookmarks.bookmarks])
  useEffect(() => {
    const cancel = () => agentInformationPreview.cancelIntent()
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') cancel() }
    for (const doc of documents) {
      doc.addEventListener('keydown', escape); doc.addEventListener('pointerdown', cancel, true); doc.addEventListener('visibilitychange', cancel)
      doc.defaultView?.addEventListener('scroll', cancel, true); doc.defaultView?.addEventListener('resize', cancel)
    }
    return () => {
      cancel()
      for (const doc of documents) {
        doc.removeEventListener('keydown', escape); doc.removeEventListener('pointerdown', cancel, true); doc.removeEventListener('visibilitychange', cancel)
        doc.defaultView?.removeEventListener('scroll', cancel, true); doc.defaultView?.removeEventListener('resize', cancel)
      }
    }
  }, [documents])
  useLayoutEffect(() => () => {
    agentInformationPreview.detach()
  }, [])
  return <>{requests.map(request => <AgentInformationReader key={request.id} request={request} />)}{bookmarks.persistenceIssue ? <div className="agent-bookmarks-issue" role="status">{bookmarks.persistenceIssue.message}
    {settings ? <button type="button" onClick={() => settings.open('diagnostics-recovery')}>Open Diagnostics &amp; recovery</button> : null}
    <button type="button" onClick={() => void agentBookmarks.retry()}>Retry bookmarks</button></div> : null}</>
}

/** Each surface retains its own primary action; only a bounded reading intent is shared. */
export function useAgentInformationPreview(context: FocusContext | undefined, requested: boolean, identity: FocusContextIdentity | undefined, goalLinks: FocusGoalLinks | undefined,
  openWorkface: () => void, options?: { readingKey?: 'ArrowRight'; readingBranch?: AgentInformationPreview['readingBranch']; resolveContext?: (() => FocusContext | undefined) | undefined; resolveIdentity?: (() => FocusContextIdentity | undefined) | undefined }) {
  const document = useWorkbenchDocument()
  const active = useWorkbenchPresentationActive(), enabled = requested && active && Boolean(context || options?.resolveContext)
  const previewTrigger = useSyncExternalStore(subscribePreviewTrigger, previewTriggerSnapshot, previewTriggerSnapshot)
  const anchor = useRef<HTMLButtonElement>(null), token = useRef({}).current, gate = useContext(PointerRestGateContext)
  const invoker = useRef({ hasContext: Boolean(context), pointerInside: false, focus: null as 'press' | 'read' | null })
  const intent = useAgentPreviewIntent(() => show(), previewTrigger, enabled)
  const departure = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const restoringFocus = useRef(false), id = useId()
  const subscribeOpen = useCallback((notify: () => void) => agentInformationPreview.subscribeOpen(token, notify), [token])
  const open = useSyncExternalStore(subscribeOpen, () => agentInformationPreview.openState(token), () => undefined)
  const close = useCallback(() => {
    intent.cancel(); clearTimeout(departure.current)
    agentInformationPreview.dismiss(token)
  }, [token, intent.cancel])
  function keepOpen() { clearTimeout(departure.current) }
  function releasePointer() { if (invoker.current.focus === 'press') invoker.current.focus = null }
  function cancelHover() {
    invoker.current.pointerInside = false
    if (anchor.current) gate.leave(anchor.current)
  }
  function suppressRestoredFocus() {
    restoringFocus.current = true
    queueMicrotask(() => { restoringFocus.current = false })
  }
  function show(enterReading = false) {
    intent.cancel(); keepOpen()
    const trigger = anchor.current
    // Only the transient peek needs an available visible invoker; Agent actions stay independent.
    if (!enabled || !trigger?.isConnected || trigger.closest('[inert]') || !workbenchDocumentVisible(document)) return false
    const currentContext = options?.resolveContext ? options.resolveContext() : context
    if (!currentContext) return false
    return agentInformationPreview.show({ token, id, context: currentContext, identity: options?.resolveIdentity ? options.resolveIdentity() : identity, goalLinks, anchor: trigger, openWorkface, enterReading, keepOpen, readingBranch: options?.readingBranch,
      restoreFocus() {
        if (!trigger.isConnected || trigger.closest('[inert]')) return
        suppressRestoredFocus(); trigger.focus({ preventScroll: true })
      } })
  }
  function read() {
    const reader = document.getElementById(id)?.querySelector<HTMLElement>('.agent-information-reader__reading')
    if (reader) { intent.cancel(); keepOpen(); reader.focus({ preventScroll: true }); return true }
    return show(true)
  }
  function showSoon() { intent.cancel(); keepOpen(); if (enabled && previewTrigger !== 'keyboard' && agentInformationPreview.schedule(token, intent.cancel)) intent.schedule() }
  // A pointer entry on a moving surface waits for its rest, then reads this render's intent.
  const latestShowSoon = useRef(showSoon); latestShowSoon.current = showSoon
  const pointerShowSoon = () => { if (anchor.current) gate.enter(anchor.current, () => latestShowSoon.current()) }
  function hideSoon() {
    intent.cancel(); keepOpen()
    departure.current = setTimeout(() => {
      if (document.getElementById(id)?.contains(document.activeElement) || document.activeElement === anchor.current) return
      close()
    }, 160)
  }
  useLayoutEffect(() => close, [close, document, enabled, previewTrigger, context?.kind, context?.id, context?.hostId,
    context?.control?.hostId, context?.control?.agentSessionId, context?.access?.identity.runtimeId, context?.access?.identity.agentSessionId])
  useLayoutEffect(() => {
    agentInformationPreview.cancelIntent(token)
    if (context) agentInformationPreview.noteContent(token, context)
  }, [token, context?.id, context?.hostId, context?.runId, context?.nativeSessionId, context?.access?.observation, context?.name, context?.state, context?.detail,
    context?.recap?.text, context?.recap?.source, context?.recap?.origin, context?.recap?.reading?.text,
    context?.recap?.reading?.truncated, context?.workspacePath, context?.originAddress])
  const readingSource = open && context?.access ? context : undefined
  useLayoutEffect(() => {
    if (context?.access) agentInformationPreview.noteSourceObservation(token, context)
  }, [readingSource, context?.nativeSubagents, context?.nativeSessionId, context?.runId, token])
  // Metadata becoming readable must follow the actual held input on this invoker.
  // A cached relationship highlight cannot create a new reading intent.
  useLayoutEffect(() => {
    const becameAvailable = !invoker.current.hasContext && Boolean(context)
    invoker.current.hasContext = Boolean(context)
    if (!becameAvailable || !enabled || previewTrigger === 'keyboard') return
    const trigger = anchor.current
    if (trigger === document.activeElement && invoker.current.focus === 'read') show()
    else if (invoker.current.pointerInside) pointerShowSoon()
  }, [Boolean(context), enabled, document])
  const position = identity?.tabs.some(tab => tab.regions.length > 1) ? <span className="focus-context__position"
    aria-label={`${identity.occurrenceCount} confirmed ${identity.occurrenceCount === 1 ? 'position' : 'positions'}`}
    onPointerEnter={close} onPointerLeave={event => {
      if (event.relatedTarget && (event.relatedTarget as Node).nodeType && anchor.current?.contains(event.relatedTarget as Node)) pointerShowSoon()
    }}><WorkbenchTopology tabs={identity.tabs} interactive={false} enabled={enabled && !open} /></span> : undefined
  return { anchor, position, describedBy: open ? id : undefined, close, read, suppressRestoredFocus,
    triggerEvents: { 'aria-keyshortcuts': enabled ? options?.readingKey ?? 'ArrowDown' : undefined,
      'data-agent-preview-open': open === 'temporary' || undefined,
      onPointerEnter: () => { invoker.current.pointerInside = true; pointerShowSoon() },
      onPointerLeave: () => { releasePointer(); cancelHover(); hideSoon() },
      // A press consumes hover. Its browser focus can outlast the click and the metadata request.
      onPointerDown: () => { invoker.current.focus = 'press'; cancelHover(); close() },
      onPointerUp: releasePointer, onPointerCancel: releasePointer,
      // A tap can focus via mousedown after pointerout. Map gestures consume its bubble phase.
      onMouseDownCapture: () => { invoker.current.focus = 'press' }, onMouseUpCapture: releasePointer,
      onFocus: () => {
        if (previewTrigger !== 'keyboard' && !restoringFocus.current && invoker.current.focus !== 'press') {
          invoker.current.focus = 'read'
          show()
        }
      },
      onBlur: () => { invoker.current.focus = null; hideSoon() },
      onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => {
        if (event.key !== (options?.readingKey ?? 'ArrowDown') || !enabled) return
        if (read()) event.preventDefault()
      } }
  }
}
