import { createSourceNoticeSelector, type BindingNotice } from '../lib/source-binding-notices'
import { Tabs } from '@agentmux/client-ui/components/Tabs'
import { getModalOverlayContainer, ModalAttachmentDismissal } from '@agentmux/client-ui/components/Modal'
import { useWorkbenchDocument } from '../lib/workbench-document'
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { autoUpdate, computePosition, offset, shift, size } from '@floating-ui/dom'
import { dequal } from 'dequal'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { ACTIVITY_RETENTION_LIMIT, notificationEventIdentity, projectNotifications, useAppStore, type NotificationEvent, type NotificationEventObject } from '../store'
import { useReadReceipts, useServiceNotices, type ServiceNoticeItem, serviceNoticeFingerprint } from '../lib/use-service-notices'
import { selectDisplacedAgentNotices, displacedAgentStepOutcome } from '../lib/control-spatial-commit'
import { classifyServiceNotice, serviceNoticeToRender, serviceNoticeAriaLive } from '../lib/service-window-notice'
import { NotificationGroup } from './NotificationGroup'
import { groupNotifications, notificationCategories, notificationTimestamp, type NotificationCategory, type NotificationFilter, type NotificationSection, type NotificationSubject } from '../lib/notification-center'
import { createSessionServiceNoticeSelector } from '../lib/session-service-notices'
import { agentStatusRefreshAt } from '../lib/agent-status-decay'
import { observeAgentSession } from '../lib/agent-observation'
import { onlyAgentSessionClockChanged, sessionPresentationReplacementPosition } from '../lib/session-presentation'
import type { SessionSnapshot } from '../../../shared/contracts'
import { runEndedByRuntimeRestart, sessionExitPresentation } from '../lib/session-recovery-banner'
import { SessionRunEndedActions } from './SessionRunEndedActions'
import { DORMANT_AGENT_INPUT_NOTICES, dormantByRecoveryPolicy } from '../lib/continuity-supervision'
import { runServiceProjection, useRunServiceHealthChanges } from '../lib/run-service-projection'
import { agentLifecycleFailureNotice } from '../lib/agent-lifecycle-feedback'
import { SettingsNavigation } from './SettingsNavigation'
import { executorsForHost, hostExecutorInventoryMatches } from '../lib/executors'
import { RUNTIME_ENDPOINT_INBOX, runtimeEndpointNotice } from '../lib/runtime-endpoint-notice'
import { notificationPreview } from '../lib/notification-preview'
import { compactNotificationIdentity } from '../lib/notification-read-identity'
import { registerNotificationReader, type ObservedNotificationEntry, type NotificationProjection, type NotificationProjectionSection } from '../lib/notification-observation'
import type { AgentMuxClientNotificationSubject } from '@agentmux/core/control'
import { useMoteHeartbeatNoticeReadings } from '../lib/mote-heartbeat-reading'
import { moteHeartbeatNotice } from '../lib/mote-heartbeat-notice'
import { useStorageRecoveryNotice } from '../lib/use-storage-recovery-notice'
import { api } from '../lib/api'
import type { BrowserHistoryPersistence } from '@agentmux/browser/operations'

const ThemeObjectNotificationsIcon = semanticIconComponent('object.notifications')
const ThemeNavigationCollapseIcon = semanticIconComponent('action.close')

// Cached views outlive their render; a closure built there would retain that render's whole Session array.
function openSessionAction(label: string, sessionId: string, selectSession: (sessionId: string) => unknown): NonNullable<ServiceNoticeItem['action']> {
  return { label: `Open ${label} Session`, run: () => selectSession(sessionId) }
}

function eventTimeDetails(event: NotificationEvent) {
  const first = notificationTimestamp(event.firstObservedAt, 'Received')
  const last = notificationTimestamp(event.lastObservedAt, 'Last received')
  return [first ? `First received: ${first.dateTime}` : undefined,
    last && last.dateTime !== first?.dateTime ? `Last received: ${last.dateTime}` : undefined].filter(Boolean).join('\n')
}
function operationDetails(record: NotificationEvent) {
  const original = record.context?.runtimeOperation
  return original ? `Host: ${original.hostId}\nSession: ${original.agentSessionId}\nOperation: ${original.lifecycle.operationId ?? 'unconfirmed'}\nLifecycle operation: ${original.lifecycle.lifecycleOperationId}\n` +
    `Lifecycle: ${original.lifecycle.kind}; phase: ${original.lifecycle.phase}` +
    (original.lifecycle.expectedRun ? `\nExpected Run: ${original.lifecycle.expectedRun.runId}` : '\nRun: unconfirmed') +
    (original.resolvedAt === undefined ? '' : `\nOriginal operation confirmed: ${new Date(original.resolvedAt).toISOString()}`) : undefined
}
function priorDetails(record: NotificationEvent) {
  return record.previousObservations?.map(prior =>
    `Earlier observation (${new Date(prior.observedAt).toISOString()}):\n${prior.message}`).join('\n\n')
}

function historyProvenance(event: NotificationEvent) {
  const subject = event.context?.subject
  const origin = event.context?.event, object = origin?.object
  return [origin ? `Source: ${origin.source}\nEvent: ${origin.key}` : undefined,
    object ? `Object: ${object.kind} ${object.id}${object.hostId ? `\nHost: ${object.hostId}` : ''}${object.workspaceId ? `\nWorkspace: ${object.workspaceId}` : ''}` : undefined,
    subject?.kind === 'agent' ? `Session: ${subject.agentSessionId}\nHost: ${subject.hostId}\nRun: ${subject.run.runId}` : undefined,
    operationDetails(event), eventTimeDetails(event), priorDetails(event)].filter(Boolean).join('\n')
}

function NotificationHistoryDetail({ event }: { event: NotificationEvent }) {
  const provenance = historyProvenance(event)
  return <><p>{event.message}</p>{provenance ? <p className="notification-item__provenance">{provenance}</p> : null}</>
}

// Its window listeners outlive individual renders; this scope keeps them from retaining the notice render.
function useBellPopoverPosition(open: boolean, document: ReturnType<typeof useWorkbenchDocument>, triggerRef: RefObject<HTMLButtonElement | null>, detailsRef: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const trigger = triggerRef.current, details = detailsRef.current
    if (!open || !trigger || !details) return
    // The explicit popover belongs to its bell. Overlaying the workface never
    // resizes its editors or makes another Region's input height the anchor.
    let disposed = false
    const update = async () => {
      const { x, y } = await computePosition(trigger, details, {
        strategy: 'fixed', placement: 'top-end', middleware: [offset(6), shift({ padding: 8 }), size({ padding: 8,
          apply({ availableHeight }) {
            if (!disposed) details.style.maxHeight = `${Math.max(0, Math.min(480, availableHeight))}px`
          }
        })]
      })
      if (!disposed) Object.assign(details.style, { left: `${x}px`, top: `${y}px`, visibility: 'visible' })
    }
    const stopPosition = autoUpdate(trigger, details, () => { void update() })
    return () => {
      disposed = true
      stopPosition()
      for (const property of ['left', 'top', 'max-height', 'visibility']) details.style.removeProperty(property)
    }
  }, [open, document])
}

// The inbox also uses these facts outside the projected notices, for displaced
// Sessions, event labels and navigation. Ended Runs carry their own actions.
function sameNoticeOwner(before: SessionSnapshot, current: SessionSnapshot): boolean {
  return before.kind === current.kind && before.id === current.id && before.hostId === current.hostId &&
    before.control === current.control && before.label === current.label &&
    !runEndedByRuntimeRestart(before) && !runEndedByRuntimeRestart(current)
}

function createNoticeSessionsSelector(project: (session: SessionSnapshot, observed?: ReturnType<typeof observeAgentSession>) => ServiceNoticeItem[]) {
  let previous: WeakRef<SessionSnapshot[]> | undefined
  let presented: { sessions: SessionSnapshot[] } | undefined
  let rows: ServiceNoticeItem[][] | undefined
  let projectedAt = 0, refreshAt = Infinity

  // The clock and the row share one Core observation, including its child roster.
  function read(session: SessionSnapshot, now: number) {
    if (session.kind !== 'agent') return project(session)
    const observed = observeAgentSession(session, now)
    refreshAt = Math.min(refreshAt, agentStatusRefreshAt(session, now, observed))
    return project(session, observed)
  }

  function select({ sessions }: { sessions: SessionSnapshot[] }) {
    const before = previous?.deref()
    const now = Date.now()
    const fresh = projectedAt <= now && now < refreshAt
    if (presented && before === sessions && (!rows || fresh)) return presented
    previous = new WeakRef(sessions)
    if (presented && rows && before && fresh) {
      const slot = sessionPresentationReplacementPosition(before, sessions)
      if (slot !== undefined) {
        const prior = before[slot]!, current = sessions[slot]!
        // A full Session can advance activity, binding and usage together.
        // Reproject the one changed owner, including its new expiry, before
        // deciding whether another inbox commit is necessary.
        if (sameNoticeOwner(prior, current) &&
          (onlyAgentSessionClockChanged(prior, current) || dequal(rows[slot], read(current, now)))) return presented
      }
    }
    rows = undefined
    return presented = { sessions }
  }

  // Collect the full inbox only on render, never once per batched Store publication.
  function collect(snapshot: { sessions: SessionSnapshot[] }) {
    if (snapshot !== presented) return snapshot.sessions.map(session => project(session))
    projectedAt = Date.now()
    refreshAt = Infinity
    return rows = snapshot.sessions.map(session => read(session, projectedAt))
  }

  return { select, collect }
}

function storageSubject(id: string) {
  if (id === 'workbench-save') return 'Workbench storage'
  if (id === 'storage-recovery') return 'Backups'
  if (id === 'browser-history') return 'Browser history'
  if (id === 'local-runtime-connection') return 'Local Node'
  if (id.startsWith('name-save:') || id.startsWith('name-edit:')) return 'Name change'
  return 'Storage'
}

/** One window-level inbox. Reading a service notice never changes its owner's current facts. */
export function GlobalSystemNotices({ nativeOverlayWarning }: { nativeOverlayWarning?: string | undefined } = {}) {
  const document = useWorkbenchDocument()
  const window = document.defaultView!
  const runServiceVersion = useRunServiceHealthChanges()
  const warning = useAppStore((state) => state.environmentWarning)
  const [browserHistoryIssue, setBrowserHistoryIssue] = useState<BrowserHistoryPersistence | null>(null)
  useEffect(() => {
    let current = true, observed = false
    const dispose = api.browser.onHistoryPersistence(status => { observed = true; setBrowserHistoryIssue(status) })
    void api.browser.historyPersistence().then(status => { if (current && !observed) setBrowserHistoryIssue(status) }).catch(() => {})
    return () => { current = false; dispose() }
  }, [])
  const appIconIssue = useAppStore(state => state.appIconIssue)
  const nameMetadataWarning = useAppStore(state => state.sessionNameMetadataWarning)
  const hosts = useAppStore((state) => state.runtimeOwnershipWarnings)
  const endpointWarnings = useAppStore((state) => state.runtimeEndpointWarnings)
  const config = useAppStore((state) => state.config)
  const startupAgents = useAppStore(state => state.startupAgentAvailability)
  const detections = useAppStore(state => state.executorDetections)
  const inventories = useAppStore(state => state.hostExecutorInventories)
  const detectExecutors = useAppStore(state => state.detectExecutors)
  const settings = useContext(SettingsNavigation)
  const tabs = useAppStore((state) => state.tabs)
  const bindingItems = useAppStore(useMemo(() => createSourceNoticeSelector(useAppStore.getState), []))
  const displacedIds = useAppStore((state) => state.displacedAgentSessionIds)
  const loading = useAppStore((state) => state.loading)
  const selectSession = useAppStore((state) => state.selectSession)
  const sessionServiceNotices = useMemo(() => createSessionServiceNoticeSelector(), [])
  const sessionNoticeViews = useMemo(() => new WeakMap<ServiceNoticeItem, ServiceNoticeItem>(), [selectSession])
  const queues = useAppStore((state) => state.agentSteerQueues)
  const sending = useAppStore((state) => state.agentSteerInFlight)
  const noticeSessions = useMemo(() => {
    const unobservedHosts = new Set<string>(), disconnectedHosts = new Set<string>()
    for (const warning of endpointWarnings ?? []) {
      if (warning.observationOrigin !== undefined) unobservedHosts.add(warning.hostId)
      if (warning.scope !== 'observation' && warning.availability !== 'connected') disconnectedHosts.add(warning.hostId)
    }
    return createNoticeSessionsSelector((session, observed) => {
      const items = sessionServiceNotices(session, queues[session.id], sending[session.id],
        runServiceProjection.read(session), !unobservedHosts.has(session.control.hostId), observed)
      const disconnected = disconnectedHosts.has(session.hostId)
      const dormant = dormantByRecoveryPolicy(session)
      // The original work surface keeps notices and Resume for Sessions waiting under recovery policy.
      return !disconnected && !dormant ? items : items.filter(item =>
        (!disconnected || item.id !== 'connection') && (!dormant || DORMANT_AGENT_INPUT_NOTICES.has(item.id)))
    })
  }, [queues, sending, endpointWarnings, runServiceVersion, sessionServiceNotices])
  const presentation = useAppStore(noticeSessions.select)
  const { sessions } = presentation
  const noticeRows = useMemo(() => noticeSessions.collect(presentation), [presentation, noticeSessions])
  const workbenchSaveWarning = useAppStore(state => state.workbenchSaveWarning)
  const retryWorkbenchSave = useAppStore(state => state.retryWorkbenchSave)
  const workbenchSaveWarningOwner = useAppStore(state => state.workbenchSaveWarningOwner)
  const recoveryNotice = useStorageRecoveryNotice()
  const nameSaveUnconfirmed = useAppStore(state => state.nameSaveUnconfirmed)
  const confirmNameSave = useAppStore(state => state.confirmNameSave)
  const nameEditFailure = useAppStore(state => state.nameEditFailure)
  const reviewNameEdit = useAppStore(state => state.reviewNameEdit)
  const desktopNavigationNotice = useAppStore(state => state.desktopNavigationNotice)
  const events = useAppStore(state => state.notificationEvents)
  const projection = useMemo(() => projectNotifications(events), [events])
  const hasLaunchFailures = projection.current.some(record => record.context?.lifecycle?.step === 'launch')
  const launcherTabs = useMemo(() => new Map(hasLaunchFailures
    ? Object.values(tabs).flatMap(tab => Object.keys(tab.regions).map(regionId => [regionId, tab] as const)) : []), [tabs, hasLaunchFailures])
  const currentError = useAppStore(state => state.error)
  const errorDismissed = useAppStore(state => state.errorDismissed)
  const errorContext = useAppStore(state => state.errorNoticeContext)
  const currentWorkflowErrorId = useMemo(() => currentError &&
    (!errorDismissed || errorContext?.startupSessionSnapshot || errorContext?.startupProviderCatalog) &&
    !errorContext?.lifecycle && !errorContext?.cause ? notificationEventIdentity(currentError, errorContext) : null,
  [currentError, errorDismissed, errorContext])
  const clearReadEvents = useAppStore(state => state.clearReadNotificationEvents)
  const notRetained = useAppStore(state => state.notificationEventsNotRetained)
  // Window records have no complete startup snapshot. Only reading facts persist across restarts.
  const eventReceiptFacts = useMemo(() => Object.fromEntries(events.map(event => [event.id, 'read'])), [events])
  const eventInbox = useReadReceipts('global:events', eventReceiptFacts, !loading, false)
  const workflowNotices = useMemo((): ServiceNoticeItem[] => currentWorkflowErrorId && currentError &&
    !events.some(event => event.id === currentWorkflowErrorId) ? [{ id: 'current', cause: currentWorkflowErrorId, notice: {
      kind: 'indeterminate', notice: { step: errorContext?.summary ?? 'Operation needs attention',
        mode: currentError, restore: 'Review the original operation before retrying.' }
    } }] : [], [currentWorkflowErrorId, currentError, events, errorContext?.summary])
  const currentErrorInbox = useServiceNotices('global:workflow', workflowNotices, !loading)
  const id = useId()
  const [open, setOpen] = useState(false)
  const [section, setSection] = useState<NotificationSection>('current')
  const [category, setCategory] = useState<NotificationFilter>('all')
  const triggerRef = useRef<HTMLButtonElement>(null)
  const detailsRef = useRef<HTMLDivElement>(null)
  useBellPopoverPosition(open, document, triggerRef, detailsRef)
  const environment: ServiceNoticeItem[] = warning ? [{ id: 'shell', notice: {
    kind: 'process-degraded', notice: {
      step: 'Local shell environment is incomplete', mode: warning,
      restore: 'Check your shell startup scripts, then restart AgentMux and create a new Agent or terminal. Existing processes keep their original environment.'
    }
  } }] : []
  const ownership: ServiceNoticeItem[] = hosts?.length ? [{ id: 'ownership', notice: {
    kind: 'process-degraded', notice: {
      step: 'Runtime launch record is unavailable',
      mode: `Connected to the compatible Runtime on ${[...hosts].sort().join(', ')}. Existing Agents remain usable; the shared daemon will not be terminated to repair this record.`,
      restore: 'You can continue working. A new launch record will be saved when AgentMux next starts a daemon; restarting the app is not required.'
    }
  } }] : []
  const displaced = useMemo(() => (displacedIds.length ? selectDisplacedAgentNotices(sessions, tabs, displacedIds) : []).flatMap((item): ServiceNoticeItem[] => {
    const notice = serviceNoticeToRender(classifyServiceNotice(displacedAgentStepOutcome(item.label)))
    return notice ? [{ id: item.agentSessionId, notice,
      action: { label: 'Give it a place', run: () => selectSession(item.agentSessionId) } }] : []
  }), [sessions, tabs, displacedIds, selectSession])
  // Keep each owner's receipts through its unknown startup projection. Displaced IDs are durable;
  // missing Session facts during recovery cannot prove that their placement problem resolved.
  const agentChecks = useMemo((): ServiceNoticeItem[] => {
    const agentHost = config?.hosts.find(host => host.id === startupAgents?.hostId)
    const inventory = agentHost ? inventories[agentHost.id] : undefined
    const failedAgents = executorsForHost(config, agentHost?.id, detections, inventory)
      .filter(executor => executor.detection?.state === 'error' || executor.detection?.state === 'checking' && executor.detection.detail)
    const hostFailure = agentHost && hostExecutorInventoryMatches(inventory, agentHost) && inventory.detail
    const agentFailures = hostFailure ? [inventory.detail!] : failedAgents.map(executor => `${executor.label}: ${executor.detection?.detail ?? 'The executable check did not complete.'}`)
    return agentHost && agentFailures.length ? [{
      id: agentHost.id, cause: JSON.stringify([agentHost, agentFailures]), notice: { kind: 'indeterminate', notice: {
        step: 'Agent availability check needs attention',
        mode: `${agentHost.label}: ${agentFailures.join(' ')} Existing Sessions and launch actions remain available.`,
        restore: 'Check these Agent commands again on the same environment.'
      } }, action: { label: 'Check Agents again', run: () => { void detectExecutors(agentHost.id) } }
    }] : []
  }, [config, startupAgents?.hostId, detections, inventories, detectExecutors])
  const agentChecksInbox = useServiceNotices('global:startup-agent-availability', agentChecks, !loading)
  const environmentInbox = useServiceNotices('global:environment', environment, warning !== undefined)
  const ownershipInbox = useServiceNotices('global:runtime-ownership', ownership, hosts !== undefined)
  const nameMetadataInbox = useServiceNotices('global:session-names', nameMetadataWarning ? [{
    id: 'metadata', cause: nameMetadataWarning.code, notice: {kind: 'indeterminate', notice: {
      step: 'Reading saved Session names', mode: nameMetadataWarning.message, restore: nameMetadataWarning.recovery
    }}
  }] : [], !loading)
  const endpoints: ServiceNoticeItem[] = (endpointWarnings ?? []).map((warning) => runtimeEndpointNotice(warning,
    config?.hosts.find((host) => host.id === warning.hostId)?.label ?? warning.hostId,
    hostId => settings?.openHost(hostId)))
  // Each event confirms only its own Host and step. The Store settles that receipt before React batches renders.
  const endpointInbox = useServiceNotices(RUNTIME_ENDPOINT_INBOX, endpoints, endpointWarnings !== undefined, false)
  // An unresolved connection remains visible even after its notification is read.
  // The existing owner observation controls its lifetime, not a second UI timer.
  const connectionWarnings = (endpointWarnings ?? []).filter(item => item.observationOrigin !== undefined)
  const connectionLabels = connectionWarnings.map(item =>
    `${config?.hosts.find(host => host.id === item.hostId)?.label ?? item.hostId}: ${item.step}`)
  const displacedKnown = !loading && displacedIds.every((sessionId) => sessions.some((session) => session.id === sessionId))
  const displacedInbox = useServiceNotices('global:displaced-agents', displaced, displacedKnown)
  const { sessionNotices, sessionOwners } = useMemo(() => {
    const sessionOwners = new Map<string, (typeof sessions)[number]>()
    const sessionNotices = noticeRows.flatMap((items, index) => items.map(item => {
      const session = sessions[index]!
      let view = sessionNoticeViews.get(item)
      if (!view) {
        view = { ...item, id: JSON.stringify([session.hostId, session.id, item.id]),
          action: openSessionAction(session.label, session.id, selectSession) }
        sessionNoticeViews.set(item, view)
      }
      sessionOwners.set(view.id, session)
      return view
    }))
    return { sessionNotices, sessionOwners }
  }, [sessions, noticeRows, sessionNoticeViews, selectSession])
  const sessionInbox = useServiceNotices('global:sessions', sessionNotices, !loading)
  const endedSessions = useMemo(() => sessions.filter((session): session is Extract<typeof sessions[number], { kind: 'agent' }> =>
    session.kind === 'agent' && runEndedByRuntimeRestart(session) && !dormantByRecoveryPolicy(session)), [sessions])
  const endedRunKey = (session: typeof endedSessions[number]) => JSON.stringify([session.control.hostId, session.id, session.control.run.runId])
  const endedRunFacts = useMemo(() => Object.fromEntries(endedSessions.map(session => [endedRunKey(session), 'runtime-restart'])), [endedSessions])
  const endedRunInbox = useReadReceipts('global:ended-runs', endedRunFacts, !loading)
  const storage: ServiceNoticeItem[] = workbenchSaveWarning ? [{ id: 'workbench-save', notice: {
    kind: 'indeterminate', notice: {
      step: 'Saving the workbench is unconfirmed',
      mode: 'Your current layout and drafts remain visible. Agent input was not disabled by this save request.',
      restore: `${workbenchSaveWarning} Restore storage access, then retry saving before quitting or updating.`
    }
  }, action: settings && workbenchSaveWarningOwner === 'local-storage'
    ? { label: 'Open Diagnostics & recovery', run: () => settings.open('diagnostics-recovery') }
    : { label: 'Retry saving', run: () => { void retryWorkbenchSave() } } }] : []
  if (nameSaveUnconfirmed) storage.push({ id: `name-save:${nameSaveUnconfirmed.operationId}`, notice: {
    kind: 'indeterminate', notice: { step: 'Name applied · disk confirmation unknown',
      mode: 'The applied name and your running Agent remain available.',
      restore: nameSaveUnconfirmed.message }
  }, action: { label: 'Confirm saved name', run: () => { void confirmNameSave() } } })
  if (nameEditFailure) storage.push({ id: `name-edit:${nameEditFailure.operationId}`, notice: {
    kind: 'indeterminate', notice: { step: 'Name edit has no confirmed result',
      mode: 'The current name and your running Agent remain available.',
      restore: nameEditFailure.message }
  }, action: { label: 'Review current name', run: () => { void reviewNameEdit() } } })
  if (recoveryNotice) storage.push(recoveryNotice)
  if (browserHistoryIssue) storage.push({ id: 'browser-history', notice: {
    kind: 'process-degraded', notice: { step: 'Browser activity history needs attention',
      mode: browserHistoryIssue.message,
      restore: browserHistoryIssue.kind === 'write' ? 'Restore storage access. Pending history will be saved automatically. Open pages remain available.'
        : 'Restore access to the history store, then reopen AgentMux to read the original history.' }
  }, ...(browserHistoryIssue.kind === 'write' ? { action: { label: 'Retry saving Browser history', run: () => {
    void api.browser.historyPersistence(true).catch(error => useAppStore.getState().reportError(error))
  } } } : {}) })
  const storageInbox = useServiceNotices('global:workbench-save', storage, true)
  const navigationInbox = useServiceNotices('global:desktop-navigation', desktopNavigationNotice ? [{
    id: 'desktop-navigation', notice: { kind: 'indeterminate', notice: {
      step: desktopNavigationNotice.step, mode: desktopNavigationNotice.message, restore: desktopNavigationNotice.recovery
    } }
  }] : [], true)
  const chrome: ServiceNoticeItem[] = nativeOverlayWarning ? [{
    id: 'floating-chrome', notice: { kind: 'process-degraded', notice: {
      step: 'Native floating content needs attention', mode: nativeOverlayWarning,
      restore: 'Close and reopen the floating panel. Existing Browser pages and Agents remain available.'
    } }
  }] : []
  if (appIconIssue) chrome.push({
    id: 'app-icon', notice: { kind: 'process-degraded', notice: {
      step: 'System App icon needs attention', mode: appIconIssue,
      restore: 'Choose and save another App icon in Settings → Appearance, then reselect your preferred icon to retry. Reopening AgentMux also reapplies the saved choice.'
    } }, ...(settings ? { action: { label: 'Open Appearance', run: () => settings.open('appearance') } } : {})
  })
  const chromeInbox = useServiceNotices('global:native-chrome', chrome, appIconIssue !== undefined)
  const moteReadings = useMoteHeartbeatNoticeReadings()
  const moteNotices = useMemo(() => moteReadings.flatMap(source => { const item = moteHeartbeatNotice(source); return item ? [item] : [] }), [moteReadings])
  // Mounted readers are a partial view. Closing one never prunes the original
  // episode's shared read receipt or authorizes its schedule to resume.
  const moteInbox = useServiceNotices('global:mote-heartbeats', moteNotices, moteReadings.every(source => !source.unavailable), false)
  // Notification delivery bookkeeping only: one latest announced episode per
  // related Mote, never another schedule/health record or a history of polls.
  const announcedMotes = useRef(new Map<string, string>())
  const [moteAnnouncement, setMoteAnnouncement] = useState<{ ids: string[]; text: string } | null>(null)
  const unreadMoteIds = new Set(moteInbox.unread.map(item => item.id))
  const unreadMoteKey = JSON.stringify([...unreadMoteIds])
  useEffect(() => {
    const fresh = moteNotices.filter(item => unreadMoteIds.has(item.id) && announcedMotes.current.get(JSON.stringify(item.target)) !== item.id)
    if (!fresh.length) {
      if (moteAnnouncement && !moteAnnouncement.ids.some(id => unreadMoteIds.has(id))) setMoteAnnouncement(null)
      return
    }
    for (const item of fresh) announcedMotes.current.set(JSON.stringify(item.target), item.id)
    setMoteAnnouncement({ ids: fresh.map(item => item.id), text: fresh.map(item => `${item.label}: ${item.notice.notice.step}.`).join(' ') })
  }, [moteNotices, unreadMoteKey, moteAnnouncement])
  const bindingInbox = useServiceNotices('global:source-bindings', bindingItems, !loading)
  const inboxes = [agentChecksInbox, environmentInbox, ownershipInbox, nameMetadataInbox, endpointInbox, displacedInbox, sessionInbox, storageInbox, chromeInbox, navigationInbox, currentErrorInbox, moteInbox, bindingInbox]
  const notices = inboxes.flatMap((inbox) => inbox.notices)
  const currentCount = notices.length + projection.current.length + endedSessions.length
  const unread = inboxes.reduce((total, inbox) => total + inbox.unread.length, eventInbox.unread.length + endedRunInbox.unread.length)
  const available = inboxes.every((inbox) => inbox.available)
  const unreadEventIds = useMemo(() => new Set(eventInbox.unread), [eventInbox.unread])
  const readEvents = useMemo(() => open ? projection.history.filter(event => !unreadEventIds.has(event.id)).length : 0,
    [open, projection.history, unreadEventIds])
  const latestUnreadEvent = useMemo(() => {
    for (let index = events.length - 1; index >= 0; index--) {
      const event = events[index]!
      if (unreadEventIds.has(event.id)) return event
    }
  }, [events, unreadEventIds])
  const unreadFailure = useMemo(() => events.some(event => unreadEventIds.has(event.id) && event.context?.kind === 'agent-broken'),
    [events, unreadEventIds])
  const announcement = useMemo(() => latestUnreadEvent
    ? notificationPreview(latestUnreadEvent.context?.summary ?? latestUnreadEvent.message, 'announcement') : '',
  [latestUnreadEvent?.context?.summary, latestUnreadEvent?.message])
  const liveVolume = serviceNoticeAriaLive(latestUnreadEvent?.context?.kind ?? 'indeterminate')
  function navigationAction(action: NonNullable<ServiceNoticeItem['action']>) {
    return { label: action.label, run() { action.run(); detailsRef.current?.hidePopover?.() } }
  }
  function buildEntries(requested?: NotificationProjectionSection): NotificationProjection {
    const currentEntries: ObservedNotificationEntry[] = []
    const historyEntries: ObservedNotificationEntry[] = []
    const sessionsByIdentity = new Map(sessions.filter(session => session.kind === 'agent')
      .map(session => [JSON.stringify([session.control.hostId, session.control.agentSessionId]), session]))
    const sessionIdentity = (session: (typeof sessions)[number] | undefined): AgentMuxClientNotificationSubject => session
      ? { kind: session.kind, hostId: session.control.hostId, ...(session.kind === 'agent' ? { agentSessionId: session.control.agentSessionId } : {}), runId: session.control.run.runId }
      : { kind: 'unknown' }
    const sourceSubjects = (scope: string, item: ServiceNoticeItem): AgentMuxClientNotificationSubject => {
      if (scope === 'global:mote-heartbeats') {
        const original = moteNotices.find(notice => notice.id === item.id)!.target
        return { kind: 'zone', hostId: original.expectedResource.hostId, workspaceId: original.expectedResource.workspaceId,
          objectKey: compactNotificationIdentity(JSON.stringify(original)) }
      }
      if (scope === 'global:workflow') return { kind: 'unknown' }
      if (scope === 'global:sessions') return sessionIdentity(sessionOwners.get(item.id))
      if (scope === 'global:displaced-agents') return sessionIdentity(sessions.find(session => session.id === item.id))
      if (scope === 'global:startup-agent-availability') return { kind: 'host', hostId: item.id }
      if (scope === RUNTIME_ENDPOINT_INBOX) return { kind: 'host', hostId: endpointWarnings![endpoints.findIndex(source => source.id === item.id)]!.hostId }
      return { kind: 'application' }
    }
    const sources = ['startup-agent-availability', 'environment', 'runtime-ownership', 'session-names', 'runtime-endpoints',
      'displaced-agents', 'sessions', 'workbench-save', 'native-chrome', 'desktop-navigation', 'workflow', 'events', 'runtime-endpoints'] as const
    const unavailableSources: NotificationProjection['unavailableSources'] = inboxes.flatMap((inbox, index) => inbox.available ? [] : [sources[index]!])
    if (loading) unavailableSources.push('events')
    const eventPresentation = (event: NotificationEvent) => ({
      timestamp: notificationTimestamp(event.lastObservedAt ?? event.firstObservedAt, (event.occurrences ?? 1) > 1 ? 'Last received' : 'Received'),
      occurrences: event.occurrences
    })
    const objectSubject = (object: NotificationEventObject): NotificationSubject => {
      const names: Record<NotificationEventObject['kind'], string> = {
        application: 'Application', host: 'Connection', workspace: 'Workspace', document: 'Document',
        browser: 'Browser', 'tab-group': 'Tab Group', tab: 'Tab', region: 'Region', zone: 'Zone'
      }
      const label = object.kind === 'host' ? config?.hosts.find(host => host.id === object.id)?.label
        : object.kind === 'workspace' ? config?.workspaces.find(workspace => workspace.id === object.id)?.name
        : object.kind === 'tab' ? tabs[object.id]?.name
        : object.kind === 'application' && object.id === 'desktop' ? 'AgentMux' : undefined
      return { key: JSON.stringify(['object', object.kind, object.id, object.hostId, object.workspaceId]),
        label: label ?? names[object.kind], context: label ? names[object.kind] : object.id }
    }
    const append = (inbox: typeof environmentInbox, group: NotificationCategory,
      subject: (item: ServiceNoticeItem) => NotificationSubject, actionLabel?: string, entries = inbox.notices) => {
      const unreadIds = new Set(inbox.unread.map(item => item.id))
      for (const item of entries) currentEntries.push({
        id: JSON.stringify([inbox.scope, item.id]), noticeId: item.id, category: group, subject: subject(item), kind: item.notice.kind,
        title: item.summary?.step ?? item.notice.notice.step,
        impact: item.summary?.mode ?? item.notice.notice.mode,
        get detail() { return item.detail ?? [item.notice.notice.step, item.notice.notice.mode, item.notice.notice.restore].join('\n') },
        observation: { source: sources[inboxes.indexOf(inbox)]!, subject: sourceSubjects(inbox.scope, item),
          get version() { return JSON.stringify([serviceNoticeFingerprint(item), item.notice, item.summary, ...(item.detail === undefined ? [] : [item.detail])]) }, ...(item.observedAt === undefined ? {} : { observedAt: item.observedAt }) },
        unread: unreadIds.has(item.id), onRead: () => inbox.acknowledge([item]), timestamp: notificationTimestamp(item.observedAt),
        action: item.action ? navigationAction({ ...item.action, label: actionLabel ?? item.action.label }) : undefined
      })
    }
    if (requested !== 'activity') {
      const system = (key: string, label: string) => () => ({ key, label })
      append(agentChecksInbox, 'system', item => ({ key: JSON.stringify(['host-agents', item.id]), label: 'Agent commands', context: config?.hosts.find(host => host.id === item.id)?.label ?? item.id }))
      append(environmentInbox, 'system', system('environment', 'Local environment'))
      append(ownershipInbox, 'system', system('runtime', 'Runtime'))
      append(nameMetadataInbox, 'system', system('session-names', 'Saved Session names'))
      const endpointSubjects = new Map(endpoints.map((item, index) => [item.id, endpointWarnings![index]!.hostId]))
      append(endpointInbox, 'connections', item => {
        const hostId = endpointSubjects.get(item.id)!
        return { key: JSON.stringify(['host', hostId]), label: config?.hosts.find(host => host.id === hostId)?.label ?? hostId }
      })
      for (const category of ['connections', 'agents'] as const) {
        const notices = bindingItems.filter(item => item.category === category)
        if (notices.length) append(bindingInbox, category, item => ({
          key: item.id, label: (item as BindingNotice).label }), undefined, notices)
      }
      append(displacedInbox, 'agents', item => {
        const session = sessions.find(session => session.id === item.id)
        return { key: JSON.stringify(['displaced', session?.control.hostId, item.id]), label: session?.label ?? 'Retained Session' }
      })
      append(sessionInbox, 'agents', item => { const session = sessionOwners.get(item.id)!; return { key: JSON.stringify(['agent', session.control.hostId, session.id, session.control.run.runId]), label: session.label, context: config?.hosts.find(host => host.id === session.control.hostId)?.label ?? session.control.hostId } }, 'View Session')
      append(moteInbox, 'operations', item => {
        const original = moteNotices.find(notice => notice.id === item.id)!
        return { key: JSON.stringify(['mote-heartbeat', original.target]), label: original.label, context: 'Mote heartbeat' }
      })
      for (const session of endedSessions) {
        const key = endedRunKey(session)
        const presentation = sessionExitPresentation(session)!
        currentEntries.push({ id: `ended-run:${key}`, noticeId: `ended-run:${key}`, category: 'agents', kind: 'healthy',
          subject: { key: JSON.stringify(['agent', session.control.hostId, session.id, session.control.run.runId]), label: session.label },
          title: presentation.title,
          detail: `${presentation.detail} The original Session, saved history and unsent draft are kept.`,
          observation: { source: 'sessions', subject: sessionIdentity(session), version: key, observedAt: session.status.observedAt },
          unread: endedRunInbox.unread.includes(key), onRead: () => endedRunInbox.acknowledge([key]),
          timestamp: notificationTimestamp(session.status.observedAt),
          action: navigationAction({ label: 'View Session', run: () => selectSession(session.id) }),
          actions: <SessionRunEndedActions key={key} session={session} /> })
      }
      append(storageInbox, 'operations', item => ({ key: JSON.stringify(['storage', item.id]), label: storageSubject(item.id) }))
      append(chromeInbox, 'system', system('window', 'Application window'))
      append(navigationInbox, 'operations', system('navigation', 'Workspace navigation'))
      append(currentErrorInbox, 'operations', item => ({ key: JSON.stringify(['workflow', item.id]), label: 'Original operation', context: 'Object not recorded' }))
      for (const record of projection.current) {
        const operation = record.context?.runtimeOperation
        const lifecycle = record.context?.lifecycle
        const notice = lifecycle ? agentLifecycleFailureNotice(lifecycle, record.message, record.context?.storageCapacity) : {
          kind: 'indeterminate' as const, notice: {
            step: record.context?.summary ?? 'Operation needs attention', mode: record.message,
            restore: 'Review the original operation before retrying.'
          }
        }
        const subject = lifecycle?.step === 'resume' ? lifecycle.subject : record.context?.subject
        const session = subject?.kind === 'agent' ? sessionsByIdentity.get(JSON.stringify([subject.hostId, subject.agentSessionId]))
          : operation ? sessionsByIdentity.get(JSON.stringify([operation.hostId, operation.agentSessionId])) : undefined
        const launcher = lifecycle?.step === 'launch' ? launcherTabs.get(lifecycle.regionId) : undefined
        const source = lifecycle?.step === 'launch'
          ? `Region ${lifecycle.regionId} · Tab ${launcher?.id ?? lifecycle.tabId}`
          : subject?.kind === 'agent' ? `Host ${subject.hostId} · Session ${subject.agentSessionId} · Run ${subject.run.runId}` : operationDetails(record)
        const target: NotificationSubject = subject?.kind === 'agent'
          ? { key: JSON.stringify(['agent', subject.hostId, subject.agentSessionId, subject.run.runId]), label: session?.label ?? subject.agentSessionId, context: config?.hosts.find(host => host.id === subject.hostId)?.label ?? subject.hostId }
          : lifecycle?.step === 'launch'
            ? { key: JSON.stringify(['region', lifecycle.tabId, lifecycle.regionId]), label: launcher?.name ?? 'Original launch location', context: `Region ${lifecycle.regionId}` }
            : operation ? { key: JSON.stringify(['agent', operation.hostId, operation.agentSessionId]), label: session?.label ?? operation.agentSessionId,
              context: config?.hosts.find(host => host.id === operation.hostId)?.label ?? operation.hostId }
              : { key: record.id, label: 'Original operation', context: 'Object not recorded' }
        currentEntries.push({ ...eventPresentation(record), id: record.id, noticeId: record.id, category: subject?.kind === 'agent' || operation ? 'agents' : 'operations', subject: target,
          kind: notice.kind, title: notice.notice.step, impact: notice.notice.mode,
          get detail() { return [source, eventTimeDetails(record), priorDetails(record), notice.notice.step, notice.notice.mode, notice.notice.restore].filter(Boolean).join('\n') },
          observation: { source: 'events', get version() { return JSON.stringify(record) }, observedAt: record.lastObservedAt ?? record.firstObservedAt,
            subject: subject?.kind === 'agent' ? { kind: 'agent', hostId: subject.hostId, agentSessionId: subject.agentSessionId, runId: subject.run.runId }
              : operation ? { kind: 'agent', hostId: operation.hostId, agentSessionId: operation.agentSessionId,
                ...(operation.lifecycle.operationId ? { operationId: operation.lifecycle.operationId } : {}), ...(operation.lifecycle.expectedRun ? { runId: operation.lifecycle.expectedRun.runId } : {}) }
                : lifecycle?.step === 'launch' ? { kind: 'region', regionId: lifecycle.regionId, tabId: lifecycle.tabId } : { kind: 'unknown' } },
          unread: unreadEventIds.has(record.id), onRead: () => eventInbox.acknowledge([record.id]),
          action: session ? navigationAction({ label: 'View Session', run: () => { void selectSession(session.id) } }) : undefined
        })
      }
    }
    for (const event of requested === 'current' ? [] : [...projection.history].reverse()) {
      const operation = event.context?.runtimeOperation
      const subject = event.context?.subject
      const session = subject?.kind === 'agent' ? sessionsByIdentity.get(JSON.stringify([subject.hostId, subject.agentSessionId]))
        : operation ? sessionsByIdentity.get(JSON.stringify([operation.hostId, operation.agentSessionId])) : undefined
      const origin = event.context?.event, object = origin?.object
      const category: NotificationCategory = origin?.source === 'desktop-notifications' ? 'system'
        : origin?.source === 'spatial' ? 'operations' : origin?.source === 'agent-attention' ? 'agents'
        : object?.kind === 'host' ? 'connections' : object?.kind === 'application' ? 'system'
        : !object && (subject?.kind === 'agent' || operation) ? 'agents' : 'operations'
      historyEntries.push({ ...eventPresentation(event), id: event.id, eventId: event.id,
        category,
        subject: object ? objectSubject(object) : subject?.kind === 'agent'
          ? { key: JSON.stringify(['agent', subject.hostId, subject.agentSessionId, subject.run.runId]), label: session?.label ?? subject.agentSessionId, context: config?.hosts.find(host => host.id === subject.hostId)?.label ?? subject.hostId }
          : operation ? { key: JSON.stringify(['agent', operation.hostId, operation.agentSessionId]), label: session?.label ?? operation.agentSessionId,
            context: config?.hosts.find(host => host.id === operation.hostId)?.label ?? operation.hostId }
            : { key: event.id, label: 'Operation', context: 'Object not recorded' },
        kind: event.context?.kind ?? 'indeterminate',
        title: event.context?.summary ?? (event.context?.kind === 'agent-broken' ? 'Agent stopped unexpectedly' : event.message),
        detail: event.message, summary: event.context?.summary,
        observation: { source: 'events', get version() { return JSON.stringify(event) }, observedAt: event.lastObservedAt ?? event.firstObservedAt, get provenance() { return historyProvenance(event) },
          subject: subject?.kind === 'agent' ? { kind: 'agent', hostId: subject.hostId, agentSessionId: subject.agentSessionId, runId: subject.run.runId }
            : operation ? { kind: 'agent', hostId: operation.hostId, agentSessionId: operation.agentSessionId,
              ...(operation.lifecycle.operationId ? { operationId: operation.lifecycle.operationId } : {}), ...(operation.lifecycle.expectedRun ? { runId: operation.lifecycle.expectedRun.runId } : {}) }
            : object ? { kind: object.kind, objectKey: compactNotificationIdentity(JSON.stringify([object.kind, object.id, object.hostId, object.workspaceId])), ...(object.hostId ? { hostId: object.hostId } : {}), ...(object.workspaceId ? { workspaceId: object.workspaceId } : {}),
              ...(object.kind === 'host' ? { hostId: object.id } : object.kind === 'workspace' ? { workspaceId: object.id } : object.kind === 'tab' ? { tabId: object.id } : object.kind === 'region' ? { regionId: object.id } : {}) } : { kind: 'unknown' } },
        impact: event.context?.summary ? event.message : undefined,
        children: <NotificationHistoryDetail event={event} />,
        unread: unreadEventIds.has(event.id), onRead: () => eventInbox.acknowledge([event.id]),
        action: session ? navigationAction({ label: 'View Session', run: () => { void selectSession(session.id) } }) : undefined
      })
    }
    return { current: currentEntries, activity: historyEntries, unavailableSources, activityNotRetained: notRetained }
  }
  useLayoutEffect(() => registerNotificationReader(buildEntries))
  const visible = open ? buildEntries(section === 'history' ? 'activity' : 'current') : null
  const entries = (section === 'current' ? visible?.current : visible?.activity) ?? []
  const shown = entries.filter(entry => category === 'all' || entry.category === category)
  const groups = groupNotifications(shown)
  const shownUnread = shown.filter(entry => entry.unread)
  function markShownRead() {
    const ids = new Set(shownUnread.map(entry => entry.id))
    for (const inbox of inboxes) inbox.acknowledge(inbox.notices.filter(item => ids.has(JSON.stringify([inbox.scope, item.id]))))
    endedRunInbox.acknowledge(endedSessions.map(endedRunKey).filter(key => ids.has(`ended-run:${key}`)))
    eventInbox.acknowledge(events.filter(event => ids.has(event.id)).map(event => event.id))
  }
  return <div className="global-system-notices">
    <span className="global-system-notices__announcement" role="status" aria-live="polite" data-mote-heartbeat-announcement>
      {moteAnnouncement && moteAnnouncement.ids.some(id => unreadMoteIds.has(id)) ? <span key={JSON.stringify(moteAnnouncement.ids)}>{moteAnnouncement.text} Review system notifications for details.</span> : null}
    </span>
    <span className="global-system-notices__announcement" role={liveVolume === 'assertive' ? 'alert' : 'status'} aria-live={liveVolume}>
      {latestUnreadEvent ? `${announcement}. Review system notifications for details.` : ''}
    </span>
    {connectionWarnings.length ? <button type="button" className="global-system-notices__connection"
      aria-label={`Unconfirmed connection observation: ${connectionLabels.join('; ')}. View details`}
      title={connectionWarnings.map((item, index) => `${connectionLabels[index]}\n${item.message}`).join('\n\n')}
      aria-expanded={open} aria-controls={id} popoverTarget={id} popoverTargetAction="show"
      onClick={() => { setSection('current'); setCategory('connections') }}>
      <span className="global-system-notices__connection-dot" aria-hidden="true" />
      <span className="global-system-notices__connection-label">Unconfirmed · {connectionLabels[0]}{connectionWarnings.length > 1 ? ` +${connectionWarnings.length - 1}` : ''}</span>
    </button> : null}
    <button ref={triggerRef} type="button" className="global-system-notices__trigger" data-unread={unread > 0}
      data-attention={unreadFailure ? 'failure' : 'quiet'}
      aria-label={`System notifications: ${unread} unread, ${currentCount} current, ${projection.history.length} recent events`}
      aria-expanded={open} aria-controls={id} title="System notifications"
      popoverTarget={id} popoverTargetAction="toggle">
      <ThemeObjectNotificationsIcon size={14} aria-hidden="true" />
      {unread ? <span className="global-system-notices__badge" aria-hidden="true">{unread}</span> : null}
    </button>
    <div ref={detailsRef} id={id} popover="auto" className="global-system-notices__details" aria-label="System notifications"
      data-state={open ? 'open' : 'closed'}
      onToggle={(event) => { if (event.target === event.currentTarget) setOpen(event.newState === 'open') }}>
      {open ? <>
        <div className="global-system-notices__heading">
          <strong>Notifications</strong>
          <Tabs className="global-system-notices__tabs" aria-label="Notification view" value={section} onValueChange={setSection}
            options={([['current', 'Current', currentCount], ['history', 'Activity', projection.history.length]] as const).map(([value, label, total]) => ({
              value,
              panelId: `${id}-content`,
              button: { id: `${id}-${value}`, 'data-section': value },
              label: <>{label}<span>{total}</span></>
            }))} />
          <button type="button" className="icon-button" aria-label="Collapse system notifications" title="Close notifications"
            popoverTarget={id} popoverTargetAction="hide"><ThemeNavigationCollapseIcon size={16} /></button>
        </div>
        <div className="global-system-notices__filters" role="group" aria-label="Notification category">
          {Object.entries(notificationCategories).map(([value, label]) => <button type="button" key={value}
            data-category={value} aria-pressed={category === value} onClick={() => setCategory(value as NotificationFilter)}>{label}</button>)}
        </div>
        <div className="global-system-notices__content" id={`${id}-content`} role="tabpanel" tabIndex={0}
          aria-labelledby={`${id}-${section}`} aria-label={section === 'current' ? 'Current issues' : 'Recent events'}>
          {groups.map(group => <NotificationGroup key={group.id} group={group} />)}
          {!shown.length ? <div className="global-system-notices__empty"><ThemeObjectNotificationsIcon size={24} />
            <strong>{category !== 'all' ? 'No notifications in this category' : section === 'current' ? 'No current issues' : 'No recent activity'}</strong>
            <p>{category !== 'all' ? 'Choose another category to review its notifications.' : section === 'current' ? 'New service issues will appear here. Past events stay in Activity.' : 'New events will appear here with their original details.'}</p>
          </div> : null}
          {!available ? <p className="global-system-notices__observation">Some sources are still being checked. Existing notices are kept.</p> : null}
          {section === 'history' && notRetained ? <p className="global-system-notices__observation global-system-notices__retention">{`${notRetained === 1 ? '1 earlier event was' : `${notRetained} earlier events were`} not kept across all categories. Activity keeps up to ${ACTIVITY_RETENTION_LIMIT}, removing read events first.`}</p> : null}
        </div>
        <div className="global-system-notices__footer">
          <span>{shownUnread.length ? `${shownUnread.length} unread in this view` : 'All read in this view'}</span>
          <div>{section === 'history' && readEvents ? <button type="button" onClick={clearReadEvents} title="Clear read activity across all categories">Clear all read activity</button> : null}
            {shownUnread.length ? <button type="button" onClick={markShownRead}>Mark shown read</button> : null}</div>
        </div>
      </> : null}
    </div>
    <ModalAttachmentDismissal active={Boolean(open && detailsRef.current && getModalOverlayContainer(detailsRef.current))} targetRef={detailsRef}
      onOwnerRemoved={() => detailsRef.current?.hidePopover()}
      onEscapeKeyDown={event => { if (event.defaultPrevented) return; event.preventDefault(); detailsRef.current?.hidePopover() }} />
  </div>
}
