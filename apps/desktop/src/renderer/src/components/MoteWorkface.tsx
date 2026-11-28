import { createPortal } from 'react-dom'
import { Button } from '@agentmux/client-ui/components/Button'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { useMoteMainEntry } from '../lib/mote-main-entry'
import { MoteDialogueViewProvider, useMoteDialogueView } from '../lib/mote-dialogue-view'
import { useMoteDefaultConversation } from '../lib/mote-quick-preferences'
import { useShallow } from 'zustand/react/shallow'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type ContextType } from 'react'
import { readThreadQueueEntry, reconcileVisibleMainThreadDeliveries, useAppStore, type AgentSteerQueueEntry } from '../store'
import { requestDesktopFocusWorkfaceReveal } from '../lib/desktop-presentation'
import { MoteWorkfaceContext, useMoteWorkfaceScope, type MoteWorkfaceScope, type MoteRolloverStart } from '../lib/mote-workface'
import { moteMainServicePresentation } from '../lib/mote-main-service'
import { moteRolloverStart } from '../lib/mote-main-rollover'
import { ServiceWindowNotice } from './ServiceWindowNotice'
import { showMoteConversation } from '../lib/mote-conversation-mode'
import { confirmedMoteReference } from '../lib/mote-materials-actions'
import { sessionPresentationById } from '../lib/session-presentation'
import { sameWorkbenchProjectionSelection, type WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { workbenchDisplayReferenceMatches } from '../lib/workbench-resource-display'
import { useMoteSpace } from './MoteSpaceFrame'
import { MoteCooperation } from './MoteCooperation'
import { MoteFirstCooperation } from './MoteFirstCooperation'
import { MoteThreadsPanel } from './MoteThreadsPanel'
import { MoteMainActions } from './MoteMainActions'
import { MoteMainHistory } from './MoteMainHistory'
import { MoteQuickModeDialog } from './MoteQuickMode'
import { openMoteMaterial } from '../lib/mote-materials-actions'
import { MoteConversationStart } from './MoteConversationStart'
import { MoteEntryReading } from './MoteEntryReading'
import { MotePageNavigation } from './MotePageNavigation'
import { MoteCalendar } from './MoteCalendar'
import { MoteStartupStatus } from './MoteStartupStatus'
import { moteEntryDraftKey, useMoteHeldEntryInput } from '../lib/mote-entry-hold'
import { DesktopMotePeriodConversation, MoteSessionConversation } from './MoteSessionConversation'
import type { MoteDialogueLink } from '@agentmux/core/mote-dialogue'
import { sameMoteDefaultConversation, sameMotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { api } from '../lib/api'
import { useWorkbenchDocument } from '../lib/workbench-document'
import { motePresentationContextKey, usePublishMotePresentation } from '../lib/mote-presentation-context'
import { emptyMoteThreadCounts, type MoteExternalKind, type MoteThreadCount, type MoteThreadPage, type MoteWorkingMember } from './MoteThreadNavigation'
import type { MoteThreadView } from '@agentmux/client-ui/components/MoteConversationThreads'
import { MoteActiveWorkShortcut } from './MoteActiveWorkShortcut'
import { MoteDirectThreads } from '@agentmux/client-ui/components/MoteDirectThreads'
import { ComposerSurface, useComposerConnection, type SubmitFrozenComposerInput } from '@agentmux/client-ui/components/ComposerHost'
import { DesktopMoteComposerHost, moteComposerSessionKey } from './MoteComposer'
import { requestPmoTeamsTopicFloatingClose } from '../lib/pmo-teams-topic-floating'

/** Use the existing retained-view context bridge; DOM portals do not inherit the floating shell's React context. */
function MoteComposerPresentation({ value, dialogue, publishKey, children }: {
  value: ContextType<typeof MoteWorkfaceContext>; dialogue: ReturnType<typeof useMoteDialogueView>
  publishKey: string | undefined; children: ReactNode
}) {
  const connection = useComposerConnection()
  const connected = useMemo(() => value?.composer ? { ...value, composer: { ...value.composer, connection } } : value, [value, connection])
  usePublishMotePresentation(publishKey, connected, dialogue)
  return <MoteWorkfaceContext.Provider value={connected}>{children}</MoteWorkfaceContext.Provider>
}

type ShownSelection = WorkbenchProjectionSelection | { workspaceId: string; groupId?: string | null | undefined; tabId?: string | null | undefined; regionId?: string | null | undefined }
function sameSelection(selected: ShownSelection, reference: string): boolean {
  const next = JSON.parse(reference) as { displayWorkspaceId: string; groupId: string; tabId: string; regionId: string }
  return ('displayWorkspaceId' in selected ? selected.displayWorkspaceId : selected.workspaceId) === next.displayWorkspaceId &&
    selected.groupId === next.groupId && selected.tabId === next.tabId && selected.regionId === next.regionId
}

type Props = {
  workspaceId: string; topicId?: string | undefined; floating?: boolean; visible?: boolean; recoverOnOpen?: boolean
  navigationActions?: ReactNode
  onLeaveMember?: (() => void) | undefined
  onTabSelect?: ((tabId: string, groupId?: string) => void) | undefined; children: ReactNode
  onReferenceSelect?: ((reference: WorkbenchProjectionSelection, intent?: 'main' | 'member') => boolean) | undefined
  reference?: WorkbenchProjectionSelection | null | undefined; conversationEntry?: number | undefined; memberEntry?: boolean | undefined; threadsEntry?: import('../lib/pmo-teams-topic-floating').MoteFloatingThreadsEntry | undefined
}
/** This wrapper supplies original object context. The original workbench never unmounts. */
export function MoteWorkface(props: Props) {
  const scope = useMoteWorkfaceScope(props.workspaceId, props.topicId, props.visible ?? true)
  return <MoteDialogueViewProvider scope={scope} active={props.visible ?? true}><MoteWorkfaceBody {...props} scope={scope} /></MoteDialogueViewProvider>
}
function MoteWorkfaceBody({ scope, workspaceId, topicId, floating = false, visible: surfaceVisible = true, recoverOnOpen = surfaceVisible,
  reference, conversationEntry, memberEntry = false, threadsEntry, navigationActions, onLeaveMember, onTabSelect, onReferenceSelect, children }: Props & { scope: MoteWorkfaceScope | null }) {
  const defaults = useMoteDefaultConversation(scope?.topic, scope?.workspace.id ?? workspaceId, surfaceVisible)
  const dialogue = useMoteDialogueView(), frame = useMoteSpace()
  const owner = JSON.stringify([scope?.workspace.hostId, scope?.workspace.id, scope?.workspace.path, scope?.topic.id, scope?.rootPath])
  const [local, setLocal] = useState<{ owner: string; section: 'discussion' | 'threads'; calendarVisit?: 'open' | 'returned'; member: boolean; original: boolean; token?: string; start?: boolean; period?: Extract<MoteDialogueLink, {kind:'main'}>; periodOriginal?: boolean; rollover?: MoteRolloverStart }>({ owner, section: 'discussion', member: false, original: false })
  const [floatingActionsHost, setFloatingActionsHost] = useState<HTMLDivElement | null>(null)
  const [history, setHistory] = useState<{ owner: string; invoker: HTMLElement; source?: Extract<MoteDialogueLink, { kind: 'main' }> } | null>(null)
  const openPreviousMain = useCallback((source: Extract<MoteDialogueLink, { kind: 'main' }>, invoker: HTMLElement) => {
    setHistory({ owner, source, invoker })
  }, [owner])
  const [settings, setSettings] = useState(false)
  const settingsInvoker = useRef<HTMLElement | null>(null), ownerDocument = useWorkbenchDocument()
  // The dialog returns focus to the control that opened it, or to the Main menu trigger for menu actions.
  function openSettings(invoker?: HTMLElement | null) {
    const active = invoker ?? ownerDocument.activeElement
    settingsInvoker.current = active instanceof HTMLElement && active !== active.ownerDocument.body ? active : null
    setSettings(true)
  }
  const currentLocal = local.owner === owner ? local : { owner, section: 'discussion' as const, member: false, original: false }
  // A Calendar visit suspends this local page. Returning keeps its original reader and does not mint a Main entry.
  const calendarOpen = floating && currentLocal.calendarVisit === 'open'
  const visible = surfaceVisible && !calendarOpen
  const sharedFrame = !floating && frame?.topicId === scope?.topic.id ? frame : null
  const [threads, setThreads] = useState({ owner, view: 'members' as MoteThreadPage, externalKind: 'group' as MoteExternalKind, counts: emptyMoteThreadCounts(), working: [] as MoteWorkingMember[], event: undefined as { eventId: string; token: string } | undefined })
  const currentThreads = threads.owner === owner ? threads : { owner, view: 'members' as MoteThreadPage, externalKind: 'group' as MoteExternalKind, counts: emptyMoteThreadCounts(), working: [] as MoteWorkingMember[], event: undefined }
  const threadView = sharedFrame?.threadView ?? currentThreads.view
  const externalKind = sharedFrame?.externalKind ?? currentThreads.externalKind
  const reportCount = useCallback((view: MoteThreadView, count: MoteThreadCount) => {
    setThreads(previous => {
      const current = previous.owner === owner ? previous : { owner, view: 'members' as MoteThreadPage, externalKind: 'group' as MoteExternalKind, counts: emptyMoteThreadCounts(), working: [], event: undefined }
      const retained = count.value === null && count.unavailable && current.counts[view].value !== null ? { ...current.counts[view], unavailable: true } : count
      return JSON.stringify(current.counts[view]) === JSON.stringify(retained) ? current : { ...current, counts: { ...current.counts, [view]: retained } }
    })
  }, [owner])
  const reportMembers = useCallback((count: MoteThreadCount, working: MoteWorkingMember[]) => {
    reportCount('members', count)
    setThreads(previous => previous.owner !== owner || JSON.stringify(previous.working) === JSON.stringify(working) ? previous : { ...previous, working })
  }, [owner, reportCount])
  const section = sharedFrame?.section === 'threads' ? 'threads' : sharedFrame?.section === 'discussion' ? 'discussion' : currentLocal.section
  const memberIntent = section === 'threads' && currentLocal.member
  const selectReference = useCallback((next: WorkbenchProjectionSelection, intent?: 'main' | 'member') => {
    if (onReferenceSelect) return onReferenceSelect(next, intent)
    const state = useAppStore.getState()
    return state.selectMainRegion(next, state.workbenchSpaceSelection)
  }, [onReferenceSelect])
  function showDiscussion() {
    if (memberEntry) onLeaveMember?.()
    dialogue?.refresh()
    setLocal({ owner, section: 'discussion', member: false, original: false, token: crypto.randomUUID() })
    sharedFrame?.select('discussion')
  }
  function showThreads(view: MoteThreadPage = threadView, event?: { eventId: string; token: string }) {
    if (memberEntry) onLeaveMember?.()
    setLocal({ owner, section: 'threads', member: false, original: false })
    setThreads(previous => ({ ...(previous.owner === owner ? previous : currentThreads), owner, view, event }))
    sharedFrame?.selectThreads(view, event)
  }
  function showExternalKind(kind: MoteExternalKind) {
    if (sharedFrame) sharedFrame.selectExternalKind(kind)
    else setThreads(previous => ({ ...(previous.owner === owner ? previous : currentThreads), owner, externalKind: kind }))
  }
  function showNewRound() {
    setLocal({ owner, section: 'discussion', member: false, original: false, start: true })
  }
  const startRollover = useCallback((rollover: MoteRolloverStart) => {
    if (!dialogue?.target || !sameMotePreferencesTarget(rollover.decision.target, dialogue.target)) return false
    setLocal({ owner, section: 'discussion', member: false, original: false, start: true, rollover })
    return true
  }, [owner, dialogue?.target])
  function openMain(next: import('@agentmux/core/mote-preferences').MoteDefaultConversation) {
    if (!scope || !confirmedMoteReference(useAppStore.getState(), scope, { reference: next }) || !selectReference(next, 'main')) return false
    setLocal({ owner, section: 'discussion', member: false, original: false })
    showMoteConversation(scope, { reference: next, floating })
    return true
  }
  function showThread(next: WorkbenchProjectionSelection) {
    if (!scope || !confirmedMoteReference(useAppStore.getState(), scope, { reference: next }) || !selectReference(next, 'member')) return false
    setLocal({ owner, section: 'threads', member: true, original: false })
    sharedFrame?.select('threads', next)
    showMoteConversation(scope, { reference: next, floating })
    return true
  }
  function openOriginalWork(next: WorkbenchProjectionSelection, surface: 'agents' | 'workbench' = 'agents') {
    const state = useAppStore.getState()
    if (!state.selectMainRegion(next, state.workbenchSpaceSelection)) return false
    if (surface === 'agents') {
      state.setFocusView('list')
      const choice = useAppStore.getState().workbenchSpaceSelection
      if (choice) requestDesktopFocusWorkfaceReveal(choice)
    }
    state.setMainSurface(surface)
    if (floating) requestPmoTeamsTopicFloatingClose({ restoreFocus: false })
    return true
  }
  const lastEntry = useRef<string>('')
  useEffect(() => {
    const entry = floating ? `${owner}:${conversationEntry}:${memberEntry}` : `${owner}:${sharedFrame?.navigationRevision}`
    if (lastEntry.current === entry) return
    lastEntry.current = entry
    if (floating && (conversationEntry !== undefined || memberEntry)) {
      setLocal(previous => ({ owner, section: memberEntry ? 'threads' : 'discussion', member: memberEntry, original: false, ...(!memberEntry && previous.owner === owner && previous.token ? { token: previous.token } : {}) }))
    } else if (floating) {
      // The panel can stay mounted while closed. Do not carry a former member into the next preview.
      setLocal(previous => previous.member ? { owner, section: 'discussion', member: false, original: false } : previous)
    } else if (sharedFrame?.section === 'threads') {
      setLocal({ owner, section: 'threads', member: Boolean(sharedFrame.threadReference), original: false })
    } else if (sharedFrame?.section === 'discussion') setLocal({ owner, section: 'discussion', member: false, original: sharedFrame.originalWorkface === true })
  }, [owner, floating, conversationEntry, memberEntry, sharedFrame?.navigationRevision])
  useEffect(() => {
    if (!floating || !threadsEntry) return
    if (threadsEntry.destination === 'main-settings') {
      showThreads('members')
      openSettings()
    } else if (threadsEntry.destination) showThreads(threadsEntry.destination)
    else setLocal({ owner, section: 'threads', member: false, original: false })
  }, [owner, floating, threadsEntry])
  const entryToken = visible && currentLocal.calendarVisit === undefined && recoverOnOpen && section === 'discussion' && !currentLocal.start && !currentLocal.period ? sharedFrame?.entryToken ?? currentLocal.token ??
    (floating && conversationEntry !== undefined && !memberEntry ? `${owner}:${conversationEntry}:${memberEntry}` : undefined) : undefined
  const entryRecovery = useMoteMainEntry({ scope, entryToken, active: visible && section === 'discussion' && !memberIntent })
  const selected = useAppStore(state => floating ? reference : state.workbenchSpaceSelection)
  const selectedFile = useAppStore(state => {
    if (!scope || !selected?.tabId || !selected.regionId) return false
    const tab = state.tabs[selected.tabId], region = tab?.regions[selected.regionId]
    return tab?.topicId === scope.topic.id && region?.kind === 'file' && region.workspaceId === scope.workspace.id
  })
  const main = dialogue?.page?.main
  const currentMain = main?.status === 'ready' && !dialogue?.unavailable && main.identity?.hostId === scope?.workspace.hostId && main.identity?.moteId === scope?.topic.id ? main.current : null
  const mainOccurrence = useAppStore(useShallow(state => currentMain ? {
    region: state.tabs[currentMain.tabId]?.regions[currentMain.regionId],
    session: state.tabs[currentMain.tabId]?.regions[currentMain.regionId]?.kind === 'agent'
      ? sessionPresentationById(state.sessions).get((state.tabs[currentMain.tabId]!.regions[currentMain.regionId] as {sessionId: string}).sessionId) : undefined
  } : null))
  const mainSelection = useRef<{ key: string; selected?: string; chosen?: string; ended?: boolean }>({ key: '' })
  // The selection this entry itself makes is not the person's choice of another occurrence.
  const landing = currentMain ? JSON.stringify({ displayWorkspaceId: currentMain.displayWorkspaceId, groupId: currentMain.groupId, tabId: currentMain.tabId, regionId: currentMain.regionId }) : null
  // One entry may wait for original metadata. The person choosing another occurrence meanwhile wins.
  useEffect(() => {
    const key = JSON.stringify([owner, entryToken, section]), shown = JSON.stringify(selected ?? null)
    if (mainSelection.current.key !== key) mainSelection.current = { key, chosen: shown }
    const attempt = mainSelection.current
    // Before this entry lands, a selection that changed to anything but its own Main is the person's choice; this entry then ends.
    if (attempt.selected === undefined && attempt.chosen !== shown && !(selected && landing && sameSelection(selected, landing))) attempt.ended = true
    if (attempt.ended || !visible || !recoverOnOpen || !entryToken || !scope || section !== 'discussion' || currentLocal.original) return
    const requested = JSON.stringify(currentMain)
    if (currentMain && attempt.selected === undefined) {
      const next = { displayWorkspaceId: currentMain.displayWorkspaceId, groupId: currentMain.groupId, tabId: currentMain.tabId, regionId: currentMain.regionId }
      const session = mainOccurrence?.session
      if (confirmedMoteReference(useAppStore.getState(), scope, { reference: next }) && session?.control.kind === 'agent' &&
          session.control.hostId === currentMain.hostId && session.control.agentSessionId === currentMain.sessionId) {
        const matches = Boolean(selected && sameSelection(selected, JSON.stringify(next)))
        if (matches && !onReferenceSelect || selectReference(next, 'main')) { showMoteConversation(scope, { reference: next, floating }); attempt.selected = requested }
      }
    }
    // Reading, scrolling or typing in this Mote is not a choice of another object, so it does not cancel this entry.
    // An explicit selection of another occurrence, a section change or closing does: the entry key or visibility changes.
  }, [visible, owner, section, main?.roleRevision, currentMain, mainOccurrence, entryToken, currentLocal.original, selectReference, selected, onReferenceSelect])
  // A later role observation does not move the original reading or active draft.
  const retainedReadingMain = useRef<{ owner: string; reference: NonNullable<typeof currentMain>; presentationSessionId?: string | undefined } | null>(null)
  const retained = retainedReadingMain.current?.owner === owner ? retainedReadingMain.current : null
  const inSelectedTab = (candidate: NonNullable<typeof currentMain>) => Boolean(selected && selected.groupId === candidate.groupId && selected.tabId === candidate.tabId &&
    ('displayWorkspaceId' in selected ? selected.displayWorkspaceId : selected.workspaceId) === candidate.displayWorkspaceId)
  const anchor = retained && inSelectedTab(retained.reference) ? retained.reference : currentMain
  const selectedRegionId = selected?.regionId
  const companion = useAppStore(useShallow(state => {
    if (!selectedRegionId || !anchor || !inSelectedTab(anchor)) return null
    const tab = state.tabs[anchor.tabId], region = tab?.regions[selectedRegionId], agent = tab?.regions[anchor.regionId]
    if (agent?.kind !== 'agent' || region?.kind !== 'browser' && region?.kind !== 'file') return null
    const session = sessionPresentationById(state.sessions).get(agent.sessionId)
    return { presentationSessionId: agent.sessionId, observed: Boolean(session),
      matches: session?.control.kind === 'agent' && session.control.hostId === anchor.hostId && session.control.agentSessionId === anchor.sessionId }
  }))
  const matchesSelection = (candidate: NonNullable<typeof currentMain> | null | undefined) => {
    if (!candidate || !inSelectedTab(candidate)) return false
    if (selectedRegionId === candidate.regionId) return true
    return Boolean(companion && anchor?.regionId === candidate.regionId && anchor.hostId === candidate.hostId && anchor.sessionId === candidate.sessionId &&
      (companion.matches || !companion.observed && retained?.presentationSessionId === companion.presentationSessionId))
  }
  if (currentMain && matchesSelection(currentMain)) {
    const session = mainOccurrence?.session
    const presentationSessionId = session?.control.kind === 'agent' && session.control.hostId === currentMain.hostId && session.control.agentSessionId === currentMain.sessionId
      ? session.id : anchor === retained?.reference ? retained.presentationSessionId : undefined
    retainedReadingMain.current = { owner, reference: currentMain, presentationSessionId }
  }
  const retainedMain = retained?.reference
  const readingMain = matchesSelection(currentMain) ? currentMain : matchesSelection(retainedMain) ? retainedMain :
    main?.identity?.hostId === scope?.workspace.hostId && main?.identity?.moteId === scope?.topic.id ? main?.current : null
  const selectedMain = matchesSelection(readingMain)
  // Control already resolves the canonical Space address. A confirmed member
  // has a direct Work entry even while the logical Main source is being read.
  const explicitWorkface = useAppStore(state => {
    const choice = state.workbenchSpaceSelection
    return !floating && scope && state.mainSurface === 'workbench' && state.workbenchNavigationInputPolicy !== null &&
      choice?.workspaceId === workspaceId && choice.topicId === scope.topic.id && choice.groupId && choice.tabId && choice.regionId &&
      state.tabs[choice.tabId]?.regions[choice.regionId] &&
      workbenchDisplayReferenceMatches(state.layouts[choice.workspaceId], { groupId: choice.groupId, tabId: choice.tabId }) ? choice : null
  })
  const observedWorkface = useRef<typeof explicitWorkface>(null)
  const revealWorkface = explicitWorkface !== null && observedWorkface.current !== explicitWorkface && !selectedMain
  useEffect(() => {
    if (revealWorkface) setLocal({ owner, section: 'discussion', member: false, original: true })
    observedWorkface.current = explicitWorkface
  }, [explicitWorkface, owner, revealWorkface])
  const standaloneFile = selectedFile && !selectedMain && section === 'discussion' && !currentLocal.start && !currentLocal.period
  const presentation = currentLocal.original || standaloneFile || revealWorkface ? 'workface' as const : 'conversation' as const
  const showOriginal = !scope || presentation === 'workface' || section === 'threads' && memberIntent ||
    section === 'discussion' && selectedMain && !currentLocal.start && !currentLocal.period
  // Only the original role owner can say there is no current Main. Reading, unknown or an unselected current Main is never the start welcome.
  const roleOwned = main?.status === 'ready' && !dialogue?.unavailable && main.identity?.hostId === scope?.workspace.hostId && main.identity?.moteId === scope?.topic.id
  const entry = !scope || section !== 'discussion' || showOriginal || currentLocal.period ? null : currentLocal.start ? 'welcome' as const
    : roleOwned && !main?.current ? 'welcome' as const : currentMain ? 'current' as const : !dialogue?.page && !dialogue?.issue ? 'reading' as const : 'unconfirmed' as const
  const composerActive = visible && section === 'discussion' && presentation === 'conversation' && !memberIntent && !currentLocal.period
  const inputObservationTarget = dialogue?.target
  useEffect(() => {
    if (composerActive && inputObservationTarget) reconcileVisibleMainThreadDeliveries(inputObservationTarget)
  }, [composerActive, inputObservationTarget])
  const entryHold = useMoteHeldEntryInput(scope ? moteEntryDraftKey(scope) : null, composerActive)
  const selectedCurrentMain = composerActive && showOriginal && readingMain === currentMain ? currentMain : null
  // The open that saved the message hands it to the exact confirmed Main once its Composer is ready.
  const heldOperationId = selectedCurrentMain ? entryHold.held?.operationId : undefined
  const submitHeldInput = entryHold.submit
  const consumeSelectedSubmit = useCallback((submit: SubmitFrozenComposerInput) => {
    if (heldOperationId) submitHeldInput(heldOperationId, submit)
  }, [heldOperationId, submitHeldInput])
  // Only the open that supplied a fresh Main input may continue its local navigation.
  const inputScopeKey = selectedCurrentMain
    ? JSON.stringify([owner, conversationEntry, entryToken, selectedRegionId, selectedCurrentMain, main?.roleRevision, mainOccurrence?.session?.control]) : null
  const inputScope = useMemo(() => inputScopeKey ? {} : null, [inputScopeKey])
  const visitKey = JSON.stringify([owner, visible, section, presentation, entryToken, selectedRegionId, currentLocal.period,
    conversationEntry, sharedFrame?.navigationRevision, currentLocal.start, settings, history?.owner])
  // Returning to the same location starts a different visit. A role/read refresh alone does not.
  const threadVisit = useMemo(() => ({}), [visitKey])
  const [threadInput, setThreadInput] = useState<{ visit: object; sessionId: string; operations: { operationId: string; offset: number; refreshed?: { operationId: string; main: typeof main } }[] } | null>(null)
  const [rolloverInput, setRolloverInput] = useState<{ scope: object; sessionId: string; operationId: string } | null>(null)
  const rolloverTarget = dialogue?.target, roleRevision = main?.roleRevision
  const ownsInput = useCallback((entry: AgentSteerQueueEntry) => !entry.archived && entry.moteMain && rolloverTarget &&
    entry.moteMain.expectedRoleRevision === roleRevision && sameMotePreferencesTarget(entry.moteMain.target, rolloverTarget), [rolloverTarget, roleRevision])
  const noteInputAdmission = useCallback((sessionId: string, operationId: string) => {
    if (!inputScope) return
    const queue = useAppStore.getState().agentSteerQueues[sessionId]
    const location = { operationId, offset: (queue?.length ?? 0) - 1 }
    if (readThreadQueueEntry(queue, location)?.mainThread) {
      setThreadInput(previous => {
        const originals = previous?.visit === threadVisit && previous.sessionId === sessionId ? previous.operations : []
        if (originals.some(item => item.operationId === operationId)) return previous
        return { visit: threadVisit, sessionId, operations: [...originals, location] }
      })
      return
    }
    const overlappingInput = useAppStore.getState().agentSteerQueues[sessionId]?.some(entry => entry.operationId !== operationId &&
      ownsInput(entry) && !entry.inputReceipt && !entry.resumeInputReceipt && !entry.awaitingExplicitSend)
    setRolloverInput(overlappingInput ? null : { scope: inputScope, sessionId, operationId })
  }, [inputScope, ownsInput, threadVisit])
  const threadQueue = useAppStore(state => threadInput?.visit === threadVisit ? state.agentSteerQueues[threadInput.sessionId] : undefined)
  const refreshDialogue = dialogue?.refresh
  useEffect(() => {
    if (!threadInput) return
    let followed = false
    const remaining = threadInput.operations.filter(location => {
      if (threadInput.visit !== threadVisit) return false
      const row = readThreadQueueEntry(threadQueue, location)
      if (!row?.mainThread) return false
      const setup = row.mainThreadSetup
      if (!setup) return !row.archived && !row.inputReceipt && (row.inputIntakeStarted || !row.awaitingExplicitSend)
      if (setup.binding !== 'confirmed' || !setup.reference) return setup.binding === 'unconfirmed'
      if (location.refreshed?.operationId !== setup.operationId) {
        location.refreshed = { operationId: setup.operationId, main }
        refreshDialogue?.()
      }
      if (!currentMain || !sameMoteDefaultConversation(currentMain, setup.reference)) {
        // A fresh owner read may already show another binding. This result can
        // remain in the original queue without retaining an obsolete navigation.
        return main === location.refreshed.main || main?.status !== 'ready' || Boolean(dialogue?.unavailable)
      }
      if (mainOccurrence?.session?.control.kind !== 'agent' || mainOccurrence.session.control.agentSessionId !== currentMain.sessionId) return true
      followed ||= openMain(currentMain)
      return !followed
    })
    if (remaining.length !== threadInput.operations.length)
      setThreadInput(previous => previous !== threadInput ? previous : remaining.length && !followed ? { ...previous, operations: remaining } : null)
  }, [threadInput, threadVisit, threadQueue, refreshDialogue, currentMain, main, dialogue?.unavailable, mainOccurrence, selectReference])
  const rolloverQueue = useAppStore(state => rolloverInput && rolloverInput.scope === inputScope
    ? state.agentSteerQueues[rolloverInput.sessionId] : undefined)
  useEffect(() => {
    if (!rolloverInput) return
    const entry = rolloverQueue?.find(item => item.operationId === rolloverInput.operationId && ownsInput(item))
    if (entry && !entry.mainRollover && !entry.inputReceipt && !entry.resumeInputReceipt) return
    setRolloverInput(current => current === rolloverInput ? null : current)
    if (entry && !rolloverQueue?.some(item => item !== entry && ownsInput(item) && item.mainRollover)) {
      const rollover = moteRolloverStart(rolloverInput.sessionId, entry)
      if (rollover) startRollover(rollover)
    }
  }, [rolloverInput, rolloverQueue, ownsInput, startRollover])
  // An unconfirmed role source sends nothing; the held text returns to the editable draft.
  useEffect(() => { if (entry === 'unconfirmed' && entryHold.held) entryHold.release() }, [entry, entryHold.held, entryHold.release])
  const composerSource = readingMain && showOriginal ? moteComposerSessionKey(readingMain, main?.roleRevision) : entry === 'welcome' ? 'welcome' : 'reading'
  const [pendingCreations, setPendingCreations] = useState<{ owner: string; ids: string[] }>({ owner, ids: [] })
  const pendingOwner = useRef(owner); pendingOwner.current = owner
  const reportPendingCreation = useCallback((ids: string[]) => {
    if (pendingOwner.current === owner) setPendingCreations(previous => previous.owner === owner && JSON.stringify(previous.ids) === JSON.stringify(ids) ? previous : { owner, ids })
  }, [owner])
  const serviceSession = mainOccurrence?.session
  const pendingCreation = pendingCreations.owner === owner && pendingCreations.ids.length > 0
  const recovery = scope && main && entryRecovery.issue && showOriginal && selectedMain && presentation === 'conversation' && section === 'discussion' &&
    readingMain?.hostId === currentMain?.hostId && readingMain?.sessionId === currentMain?.sessionId && serviceSession?.kind === 'agent' &&
    serviceSession.control.hostId === currentMain?.hostId && serviceSession.control.agentSessionId === currentMain?.sessionId &&
    (entryRecovery.status === 'unavailable' || entryRecovery.status === 'unconfirmed') ? entryRecovery.status : null
  const service = recovery && scope && main && entryRecovery.issue
    ? moteMainServicePresentation(recovery, pendingCreation, entryRecovery.issue) : null
  const mainService = service && serviceSession?.kind === 'agent' ? { hostId: serviceSession.control.hostId, agentSessionId: serviceSession.control.agentSessionId,
    runId: serviceSession.control.run.runId, composerHint: service.hint } : undefined
  const inlineRollover = entry === 'welcome' && !calendarOpen ? currentLocal.rollover : undefined
  const context = useMemo(() => scope ? { ...scope, floating, defaultConversation: defaults.conversation, presentation, section, memberIntent, entryToken, bodyVisible: showOriginal && !calendarOpen, mainService,
    inlineRollover: inlineRollover ? { hostId: inlineRollover.decision.reference.hostId, sessionId: inlineRollover.sessionId, operationId: inlineRollover.query.operationId } : undefined,
    composer: { draftKey: moteEntryDraftKey(scope), active: composerActive, reference: readingMain ?? null },
    showOriginalWorkface: () => setLocal(previous => ({ ...previous, owner, original: true })),
    showConversation: showDiscussion, openPreviousMain, startRollover, noteInputAdmission, showThreads, showThread, selectReference,
    selectTab: (tabId: string, groupId: string) => onTabSelect ? onTabSelect(tabId, groupId) : useAppStore.getState().activateTab(workspaceId, groupId, tabId, 'local')
  } : null, [scope, floating, defaults.conversation, presentation, section, memberIntent, entryToken, showOriginal, calendarOpen, owner, selectReference, onTabSelect, workspaceId, openPreviousMain, startRollover, noteInputAdmission,
    composerActive, readingMain, inlineRollover, mainService?.hostId, mainService?.agentSessionId, mainService?.runId, mainService?.composerHint])
  const issue = scope?.issue ?? defaults.issue
  const historyAvailable = visible && section === 'discussion' && presentation === 'conversation' && (!sharedFrame || sharedFrame.section === 'discussion')
  useEffect(() => {
    if (!historyAvailable || history?.owner !== owner) setHistory(null)
  }, [historyAvailable, history?.owner, owner])
  const selectedReference = selected?.groupId && selected.tabId && selected.regionId ? {
    displayWorkspaceId: 'displayWorkspaceId' in selected ? selected.displayWorkspaceId : selected.workspaceId,
    groupId: selected.groupId, tabId: selected.tabId, regionId: selected.regionId
  } : null
  const openSettingsFile = scope ? (path: string) => openMoteMaterial(scope, path, { reference: selectedReference, floating }) : undefined
  const newDiscussion = scope && floating ? <MoteFirstCooperation scope={scope} reference={selectedReference} disclosure language="zh" /> : null
  const mainConversationVisible = section === 'discussion' && showOriginal && !currentLocal.start && !currentLocal.period &&
    currentMain && sameWorkbenchProjectionSelection(selectedReference, currentMain) &&
    mainOccurrence?.session?.control.kind === 'agent' && mainOccurrence.session.control.hostId === currentMain.hostId &&
    mainOccurrence.session.control.agentSessionId === currentMain.sessionId
  const memberConversationVisible = memberIntent || showOriginal && !selectedMain && presentation === 'workface'
  const switcherVisible = visible && !standaloneFile && (sharedFrame?.section === 'discussion' || sharedFrame?.section === 'threads')
  const conversations = scope && (floating || switcherVisible) ? <MoteCooperation scope={scope} active={visible} reference={selectedReference}
    presentation={floating ? 'attention' : 'navigation'} onSelect={showThread} onMembers={reportMembers}
    conversation={floating ? undefined : {
      current: mainConversationVisible ? 'main' : memberConversationVisible ? selectedReference : null,
      onMain: showDiscussion,
      onPrepared: prepared => {
        const choice = useAppStore.getState().workbenchSpaceSelection
        if (!sharedFrame || !choice || !sameSelection(choice, JSON.stringify(prepared))) return false
        sharedFrame.showOriginalWorkface()
        return true
      },
      workspace: selectedReference && (section === 'discussion' || memberIntent) ? { original: currentLocal.original,
        open: () => setLocal(previous => ({ ...previous, owner, original: !previous.original })) } : undefined
    }} /> : null
  const conversationPage = section
  const notice = issue ? <ServiceWindowNotice disclosure={{ scope: JSON.stringify(['mote-context', scope?.workspace.hostId, workspaceId, topicId ?? scope?.topic.id]), id: 'mote-context', occurrence: issue, cause: 'mote-context-observation', visible }} notice={{ kind: 'indeterminate', notice: {
    step: 'Mote context read incomplete', mode: issue, restore: 'Retry this Mote context. Its original Agents and drafts remain available.' } }} /> : null
  const body = <MoteComposerPresentation value={context} dialogue={dialogue}
    publishKey={floating && surfaceVisible && scope ? motePresentationContextKey(scope.topic.id, conversationEntry) : undefined}>
    <div className={`${floating ? 'mote-workface' : 'workbench-context-frame'}${scope ? ' mote-composer-workface' : ''}`} data-mote-workface={scope?.topic.id} data-mote-section={calendarOpen ? 'calendar' : section} data-mote-workface-presentation={scope ? presentation : undefined}>
      {floating && scope ? <MotePageNavigation surface="floating" scope={scope} active={surfaceVisible} onOpenPath={openSettingsFile}
        value={calendarOpen ? 'calendar' : conversationPage} onChange={next => {
          if (next === 'calendar' || calendarOpen && next === conversationPage) {
            setLocal({ ...currentLocal, calendarVisit: next === 'calendar' ? 'open' : 'returned' })
          } else if (next === 'discussion') showDiscussion()
          else showThreads()
        }} actions={<>{calendarOpen ? null : <>{conversations}{memberIntent ? <button type="button" className="mote-main-actions__trigger"
          onClick={() => setLocal(previous => ({ ...previous, owner, original: !previous.original }))}>{currentLocal.original ? '返回成员对话' : '原工作面'}</button> : null}
          <div className="mote-main-slot" ref={setFloatingActionsHost} /></>}{navigationActions}</>} /> : null}
      {floating && scope && currentLocal.calendarVisit !== undefined ? <div className="mote-details__mode" hidden={!calendarOpen} inert={!calendarOpen}>
        <MoteCalendar key={owner} scope={scope} reference={reference} active={surfaceVisible && calendarOpen}
          onSelectDiscussion={next => currentMain && landing && sameSelection(next, landing) ? openMain(currentMain) : showThread(next)} />
      </div> : null}
      {scope && visible && section === 'discussion' && presentation === 'conversation' && dialogue?.page ? <MoteActiveWorkShortcut links={dialogue.page.links} members={currentThreads.working} onOpen={eventId => showThreads('work', { eventId, token: crypto.randomUUID() })} /> : null}
      {dialogue?.target && section === 'discussion' && presentation === 'conversation' && !calendarOpen &&
        <MoteDirectThreads key={JSON.stringify(dialogue.target)} mote={dialogue.target} active={visible}
          read={api.moteGroup.call} readGroup={api.moteGroup.call} />}
      {calendarOpen ? null : notice}
      <div className="mote-composer-stage" hidden={calendarOpen} inert={calendarOpen} data-phase={showOriginal ? 'conversation' : entry === 'welcome' ? 'welcome' : 'reading'}>
      {readingMain && selectedMain && showOriginal && section === 'discussion' && presentation === 'conversation' ? <MoteStartupStatus reference={readingMain} active={visible && (!sharedFrame || sharedFrame.section === 'discussion')} onOpenTerminal={sessionId => {
        if (!selectReference(readingMain, 'main')) return
        useAppStore.getState().setViewMode(sessionId, 'terminal')
        setLocal({ owner, section: 'discussion', member: false, original: true })
        sharedFrame?.select('discussion')
      }} /> : null}
      {selectedMain && currentMain && readingMain?.sessionId !== currentMain.sessionId ? <div className="mote-workface__handoff" role="status">主 Agent 已更换，原对话和草稿保留。<button type="button" onClick={showDiscussion}>返回当前主对话</button></div> : null}
      {service ? <div className="mote-main-service" data-mote-main-service>
        <ServiceWindowNotice notice={{ kind: 'indeterminate', notice: { step: service.title, mode: service.mode, restore: service.restore } }}
          actions={service.action ? <Button type="button" onClick={showNewRound}>{service.label}</Button> : undefined} />
      </div> : null}
      {scope && (floating ? floatingActionsHost : sharedFrame?.actionsHost) ? createPortal(<>
        {!floating ? conversations : null}
        {historyAvailable ? <button type="button" className="mote-main-actions__trigger mote-main-history__trigger" aria-label="主对话历史" title="主对话历史" aria-haspopup="dialog"
          onClick={event => setHistory({ owner, invoker: event.currentTarget })}><SemanticIcon name="object.history" size={16} aria-hidden="true" /><span>历史</span></button> : null}
        <MoteMainActions scope={scope} active={visible && !standaloneFile && section === 'discussion' && (floating || showOriginal) && (!sharedFrame || sharedFrame.section === 'discussion')}
          entryToken={entryToken} presentation="menu" onConfigure={floating ? openSettings : undefined} onCreated={openMain} onStartNew={showNewRound} onOpenCreated={created => { showThread(created) }}
          onOpenWorkspace={floating && selectedReference ? () => setLocal(previous => ({ ...previous, owner, original: !previous.original })) : undefined}
          workspaceLabel={floating ? (currentLocal.original ? '返回对话' : '原工作区') : undefined} menuFooter={newDiscussion}
          onRefresh={dialogue?.refresh} onPendingCreation={reportPendingCreation} onInspectRecovery={recovery === 'unconfirmed' && !pendingCreation ? entryRecovery.inspect : undefined} />
      </>, (floating ? floatingActionsHost : sharedFrame?.actionsHost)!) : null}
      {scope && entry === 'reading' ? <MoteEntryReading scope={scope} active={visible} held={entryHold.held} onRelease={entryHold.release} /> : null}
      {scope && entry === 'current' && currentMain ? <p role="status" className="mote-conversation__issue">{scope.topic.title} 已有当前主对话，原对话和草稿都在。{entryHold.held ? '读取中写下的那条消息会在打开主对话后发出。' : null}<Button type="button" onClick={() => openMain(currentMain)}>打开当前主对话</Button></p> : null}
      {scope && entry === 'unconfirmed' && !main?.current ? <p role="status" className="mote-conversation__issue">主对话的来源尚未确认，不会当作没有主对话而新建。原对话和草稿仍保留，读取中写下的消息没有发出。<Button type="button" onClick={dialogue?.refresh}>重新核对</Button><Button type="button" onClick={() => showThreads()}>查看 Threads</Button></p> : null}
      {scope && entry === 'welcome' ? <MoteConversationStart scope={scope} active={visible} mode={currentLocal.start ? 'new' : 'start'} automatic={currentLocal.rollover}
        held={!currentLocal.start ? entryHold.held : null} onHeldSettled={entryHold.settle}
        onConfigure={openSettings} onOpenMain={openMain} onOpenCreated={created => { showThread(created) }} onOpenPeriod={period => setLocal(previous => ({ ...previous, owner, period, periodOriginal: false }))} /> : null}
      {scope && section === 'discussion' && currentLocal.period && !showOriginal ? <div className="mote-workface__period" data-original-reading={currentLocal.periodOriginal || undefined}><Button type="button" onClick={() => setLocal(previous => {
        if (previous.periodOriginal) return { ...previous, periodOriginal: false }
        const { period, periodOriginal, ...rest } = previous; return rest
      })}>{currentLocal.periodOriginal ? '← 返回这段历史' : '← 返回对话'}</Button>
        {currentLocal.periodOriginal ? <MoteSessionConversation hostId={currentLocal.period.reference.hostId} agentSessionId={currentLocal.period.reference.sessionId} identity="mote-workface-history" active={visible} originalSessionName={scope.topic.title} />
          : <DesktopMotePeriodConversation source={currentLocal.period} visible={visible} name={scope.topic.title} onOpenOriginal={() => setLocal(previous => ({ ...previous, periodOriginal: true }))} />}</div> : null}
      {scope ? <MoteThreadsPanel key={owner} scope={scope} requestedEvent={sharedFrame ? sharedFrame.threadEvent : currentThreads.event} active={visible && section === 'threads' && !memberIntent && presentation !== 'workface'} view={threadView} externalKind={externalKind} counts={currentThreads.counts} onViewChange={showThreads} onSelectCategory={(view, kind) => { if (view === threadView && (!kind || kind === externalKind)) return; if (kind) showExternalKind(kind); showThreads(view) }} onCount={reportCount} onSelect={showThread} onOpenDiscussion={showDiscussion} onOpenOriginal={openOriginalWork}
        onOpenProject={next => openOriginalWork(next, 'workbench')} /> : null}
      {scope && section === 'discussion' && !showOriginal && !currentMain && main?.current ? <p role="status" className="mote-conversation__issue">原主对话的角色或位置尚未确认，原身份、工作和输入仍保留。<Button type="button" onClick={dialogue?.refresh}>重新核对</Button><Button type="button" onClick={() => showThreads()}>查看 Threads</Button></p> : null}
      <div className="mote-workface__original" hidden={!showOriginal} inert={!showOriginal}>{children}</div>
      </div>
      {scope ? <ComposerSurface className="mote-composer-surface" /> : null}
      {scope && historyAvailable && history?.owner === owner ? <MoteMainHistory name={scope.topic.title} initialSource={history.source} invoker={history.invoker} onClose={() => setHistory(null)} /> : null}
      {settings && scope && openSettingsFile ? <MoteQuickModeDialog scope={scope} reference={reference} onOpenPath={openSettingsFile} onClose={() => setSettings(false)} onContinue={showDiscussion} returnFocus={() => settingsInvoker.current?.isConnected ? settingsInvoker.current : null} /> : null}
    </div>
  </MoteComposerPresentation>
  // The workspace also owns borrowed Views when a different Topic is selected.
  // Keep the same provider ancestry when that selection has no logical Mote Main.
  return <DesktopMoteComposerHost scope={scope} sourceKey={composerSource} reference={currentMain} active={composerActive}
    consumeSelectedSubmit={heldOperationId ? consumeSelectedSubmit : undefined}
    placeholder={entryHold.held ? '接着写，下一条在这里' : entry || !showOriginal ? '写下你想聊的事…' : '主对话输入待确认，可继续编辑草稿…'}
    feedback={showOriginal && composerActive ? <div className="mote-conversation__issue" role="status">原主对话的消息工具尚未接通，草稿已保留。 <Button type="button" onClick={showDiscussion}>重新打开主对话</Button></div> : undefined}
    onHold={entry === 'reading' && !entryHold.held ? entryHold.hold : undefined}>{body}</DesktopMoteComposerHost>
}
