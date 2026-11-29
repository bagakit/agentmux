import { Button } from '@agentmux/client-ui/components/Button'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { useWorkbenchDocument } from '../lib/workbench-document'
import { sessionPresentationById } from '../lib/session-presentation'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { agentProviderLabel } from '@agentmux/client-ui/components/AgentProviderIcon'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { useShallow } from 'zustand/react/shallow'
import { DEFAULT_MOTE_PRESENCE, moteExecutorPriority, mergeMoteQuickChoices, moteMinutesToMs, parseMotePreferencesSaveParams, sameMotePreferencesTarget, type MoteQuickChoices, type MotePresenceReading } from '@agentmux/core/mote-preferences'
import { MOTE_QUICK_MODE_PATH, type MoteQuickDefaults } from '@agentmux/host/mote-model'
import type { MoteWorkfaceScope } from '../lib/mote-workface'
import type { WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { readMoteQuickDefaults, saveMoteQuickDefaults, adoptMoteHeartbeatGuidance, type SavedMoteQuickMode } from '../lib/mote-quick-mode'
import { checkpointLauncherState, initializeLauncherState, useLauncherInputReady, useLauncherState } from '../lib/launcher-state'
import { restoredMoteQuickDraft } from '../lib/mote-quick-draft'
import type { MoteQuickPreferencesSaveParams } from '@agentmux/core/mote-preferences'
import { moteConversationLabel, useMoteDefaultConversation } from '../lib/mote-quick-preferences'
import { executorsForHost } from '../lib/executors'
import { executorDetectionLabel } from '../lib/executor-detection'
import { fileNavigationSelection, useAppStore } from '../store'
import { MoteBehaviorAction } from './MoteBehaviorDialog'
import { Switch } from '@agentmux/client-ui/input'
import { MoteExecutorSettings, MoteSettingsFiles, MoteSettingsPortrait } from './MoteSettingsSections'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import { api } from '../lib/api'
import { moteConnectionTarget } from '../lib/mote-connection-default'
import { useMoteSpace } from './MoteSpaceFrame'
import { MoteHeartbeatCheckStatus, MoteHeartbeatStatus } from './MoteHeartbeatStatus'
import { useMoteHeartbeatReading } from '../lib/mote-heartbeat-reading'
import { moteHeartbeatInputMatchesCheck, moteHeartbeatReadingMatchesSource, moteHeartbeatReadingPresentation } from '../lib/mote-heartbeat-presentation'
import { OriginalInputWaitingControl } from './OriginalInputWaitingControl'
import { originalInputExplanation } from '../lib/original-input-presentation'
import type { AgentInputSubmissionReceipt, AgentPromptSubmissionRecord } from '@agentmux/core'
import { agentPromptSubmissionOutcome } from '@agentmux/core/mote-dialogue'
import type { ContinuousProgressLoop } from '@agentmux/core/continuous-progress-scheduler'
import { sameMoteHeartbeatReference } from '../lib/mote-heartbeat-report'

const Next = semanticIconComponent('navigation.next')
const Heartbeat = semanticIconComponent('object.heartbeat')
const Interval = semanticIconComponent('object.schedule')
const ThemeObjectAgentIcon = semanticIconComponent('object.agent')
const ThemeObjectConversationIcon = semanticIconComponent('object.conversation')
const ThemeActionCloseIcon = semanticIconComponent('action.close')
const ThemeFileTextIcon = semanticIconComponent('file.text')


function revealIntervalError(body: HTMLDivElement | null, input: HTMLInputElement | null, error: HTMLParagraphElement | null) {
  if (!body || !input || !error) return
  const viewport = body.getBoundingClientRect()
  const roomAboveInput = input.getBoundingClientRect().top - viewport.top
  const clippedError = error.getBoundingClientRect().bottom - viewport.bottom
  if (roomAboveInput < 0) body.scrollTop += Math.floor(roomAboveInput)
  else if (clippedError > 0) body.scrollTop += Math.min(Math.floor(roomAboveInput), Math.ceil(clippedError))
}

type ResumeRequest = { ownerHostId: string; scheduleId: string; expectedRevision: number; operationId: string }

function useMoteHostExecutors(hostId: string, observeAvailability = false) {
  const { config, inventory } = useAppStore(useShallow(state => ({
    config: state.config, inventory: state.hostExecutorInventories[hostId]
  })))
  const usesLocalDetection = observeAvailability && config?.hosts.find(host => host.id === hostId)?.kind === 'local'
  const detections = useAppStore(state => usesLocalDetection ? state.executorDetections : undefined)
  return useMemo(() => executorsForHost(config, hostId, detections ?? {}, inventory), [config, hostId, detections, inventory])
}

export function MoteQuickMode({ scope, active, onEdit, onOpenPath }: {
  scope: MoteWorkfaceScope; active: boolean
  onEdit(entry: 'priority' | 'care', button: HTMLButtonElement): void
  onOpenPath(path: string): Promise<unknown>
}) {
  const careDescription = useId()
  const saved = scope.topic.quickMode, defaults = saved?.status === 'saved' ? saved.defaults : {}
  const resolved = useMoteDefaultConversation(scope.topic, scope.workspace.id, active)
  const [executorId, ...remainingExecutors] = moteExecutorPriority(defaults)
  const executorLabel = useMoteHostExecutors(scope.workspace.hostId).find(item => item.id === executorId)?.label ?? executorId
  const preferencesKnown = saved?.status === 'saved' || saved?.status === 'missing'
  const executorPriority = executorLabel ?? (preferencesKnown ? 'Choose an Executor' : 'Not yet confirmed')
  const conversationLabel = useAppStore(state => defaults.conversation ? moteConversationLabel(state, defaults.conversation) : undefined)
  const currentConversation = defaults.conversation ? conversationLabel ?? 'Conversation linked'
    : preferencesKnown ? executorId ? 'Will start when you message' : 'Set an Executor to start' : 'Not yet confirmed'
  const heartbeat = useMoteHeartbeatReading(scope, active)
  const care = moteHeartbeatReadingPresentation(heartbeat.saved, heartbeat.unavailable)
  const careEntry = <button className="mote-quick-mode__row" type="button" aria-label="Automatic care" aria-describedby={careDescription}
    aria-haspopup="dialog" data-mote-settings-entry="care" data-mote-care={care.state} onClick={event => onEdit('care', event.currentTarget)}>
    <Heartbeat size={15} aria-hidden /><span>Automatic care</span><strong id={careDescription}>{care.label}</strong><Next size={14} aria-hidden />
  </button>
  return <section className="mote-quick-mode" aria-label="Cooperation preferences">
    <button className="mote-quick-mode__row" type="button" aria-haspopup="dialog" data-mote-settings-entry="priority"
      onClick={event => onEdit('priority', event.currentTarget)}>
      <ThemeObjectAgentIcon size={15} aria-hidden /><span>Executor priority</span>
      <strong>{executorPriority}{remainingExecutors.length ? ' +' + remainingExecutors.length : ''}</strong><Next size={14} aria-hidden />
    </button>
    <div className="mote-quick-mode__row mote-quick-mode__current">
      <ThemeObjectConversationIcon size={15} aria-hidden /><span>Current conversation</span><strong>{currentConversation}</strong>
    </div>
    <MoteHeartbeatStatus scope={scope} reading={heartbeat.saved?.maintenance} reports={heartbeat.saved?.reports} loading={heartbeat.loading} onOpenPath={onOpenPath}
      unavailable={heartbeat.unavailable} issue={heartbeat.issue} onRefresh={heartbeat.refresh} summaryEntry={careEntry} />
    {resolved.issue ? <p role="status" className="mote-details__issue">{resolved.issue}</p> : null}
  </section>
}

export function MoteQuickModeDialog({ scope, reference, onOpenPath, onClose, returnFocus, onContinue, focusHeartbeat = false, expandPriority = false, originalHeartbeat, view, heartbeatCheck }: {
  scope: MoteWorkfaceScope; reference?: WorkbenchProjectionSelection | null | undefined
  onOpenPath(path: string): Promise<unknown>; onClose(): void; returnFocus(): HTMLElement | null
  onContinue?: (() => void) | undefined
  focusHeartbeat?: boolean
  expandPriority?: boolean
  view?: 'care' | undefined
  originalHeartbeat?: { ownerHostId: string; schedule: ContinuousProgressLoop } | undefined
  heartbeatCheck?: { initial: MotePresenceReading | null; openSettings(): void } | undefined
}) {
  const ownerDocument = useWorkbenchDocument()
  const space = useMoteSpace()
  const liveHeartbeat = useMoteHeartbeatReading(scope, true)
  const draftTarget = JSON.stringify(moteConnectionTarget(scope, useAppStore.getState().spaceZoneBindings) ?? [scope.workspace.hostId, scope.workspace.path, scope.topic.id])
  // Open the same care editor as Calendar. A resume already started from full
  // settings stays with that editor and all its original, visible draft fields.
  const [careOnly] = useState(() => view === 'care' && !(focusHeartbeat && useLauncherState.getState().drafts['mote-quick:' + draftTarget]?.moteQuick?.resume))
  const draftKey = (careOnly ? 'mote-care:' : 'mote-quick:') + draftTarget
  const pendingRequest = useLauncherState(state => state.drafts[draftKey]?.moteQuick?.pending)
  const inputReady = useLauncherInputReady()
  const inputIssue = useLauncherState(state => originalHeartbeat || heartbeatCheck || inputReady ? null : state.persistenceIssue)
  const retained = originalHeartbeat || heartbeatCheck || !inputReady ? undefined : useLauncherState.getState().drafts[draftKey]?.moteQuick
  const [initialDraft] = useState(() => restoredMoteQuickDraft(retained))
  const restored = useRef(initialDraft)
  const restoredAtOpen = useRef(inputReady)
  const heartbeatFirst = focusHeartbeat || careOnly || Boolean(originalHeartbeat)
  const [draftRestoreIssue, setDraftRestoreIssue] = useState(Boolean(retained && !initialDraft))
  const [saved, setSaved] = useState<SavedMoteQuickMode | null>(null), [draft, setDraft] = useState<MoteQuickDefaults>(() => restored.current?.draft ?? (scope.topic.quickMode?.status === 'saved' ? scope.topic.quickMode.defaults : {}))
  const hostExecutors = useMoteHostExecutors(scope.workspace.hostId, !originalHeartbeat && !heartbeatCheck && !careOnly)
  const executorChoices = saved?.choices?.executors
  const priorityChoices = useMemo(() => {
    const inventory = new Map(hostExecutors.map(executor => [executor.id, executor]))
    return (executorChoices ?? []).map(choice => {
      const observed = inventory.get(choice.id)
      const detection = observed?.providerId === choice.providerId && observed.label === choice.name ? observed.detection : undefined
      const status = executorDetectionLabel(detection)
      // Preferences and executable checks are independent observations of the Host.
      const availability = detection?.state === 'ready' || detection?.state === 'missing' ? `Last check: ${status}` : status
      return { ...choice, description: `${agentProviderLabel(choice.providerId)} · ${availability}` }
    })
  }, [executorChoices, hostExecutors])
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [attempt, setAttempt] = useState(0)
  const [readIssue, setReadIssue] = useState<string | null>(null)
  const [saveIssue, setSaveIssue] = useState<string | null>(null)
  const [careIssue, setCareIssue] = useState<string | null>(null)
  const [fileIssue, setFileIssue] = useState<{ file: string; message: string } | null>(null)
  const fileRequest = useRef<object | null>(null)
  const [intervalChecked, setIntervalChecked] = useState(false)
  const intervalInput = useRef<HTMLInputElement>(null)
  const intervalError = useRef<HTMLParagraphElement>(null)
  const settingsBody = useRef<HTMLDivElement>(null)
  const revealNewIntervalError = useRef(false)
  const [minutes, setMinutes] = useState(restored.current?.minutes ?? String((draft.presence ?? DEFAULT_MOTE_PRESENCE).intervalMs / 60000))
  const [rolloverKind, setRolloverKind] = useState<'keep-current' | 'idle'>(restored.current?.rolloverKind ?? draft.conversationRollover?.kind ?? 'keep-current')
  const [rolloverMinutes, setRolloverMinutes] = useState(restored.current?.rolloverMinutes ?? (draft.conversationRollover?.kind === 'idle' ? String(draft.conversationRollover.idleMs / 60000) : ''))
  const presence = draft.presence ?? DEFAULT_MOTE_PRESENCE
  const invalidInterval = (minutes !== '' || intervalChecked) && moteMinutesToMs(minutes, { wholeMinutes: true }) === null
  const defaultMinutes = String(DEFAULT_MOTE_PRESENCE.intervalMs / 60000)
  const [originalSchedule, setOriginalSchedule] = useState(originalHeartbeat?.schedule)
  const [originalSafeInput, setOriginalSafeInput] = useState<MotePresenceReading['input']>(() => {
    const initial = heartbeatCheck?.initial?.input
    return initial && sameMoteHeartbeatReference(initial.reference, originalHeartbeat?.schedule.lastInputRef) ? initial : undefined
  })
  const liveMaintenance = liveHeartbeat.saved?.maintenance
  const maintenance: MotePresenceReading | undefined = originalSchedule ? { status: originalSchedule.status === 'active' ? 'active' : 'paused', schedule: originalSchedule, issue: null, ...(originalSafeInput ? { input: originalSafeInput } : {}) }
    : saved?.maintenance?.schedule?.loopId === liveMaintenance?.schedule?.loopId && !liveHeartbeat.unavailable &&
      (liveMaintenance?.schedule?.revision ?? 0) >= (saved?.maintenance?.schedule?.revision ?? 0) ? liveMaintenance : saved?.maintenance
  const resumeRequest = useRef<ResumeRequest | null>(restored.current?.resume ?? null)
  const [resuming, setResuming] = useState(false)
  const [preparedResume, setPreparedResume] = useState<string | null>(null)
  const resumeLabel = resumeRequest.current?.operationId === preparedResume ? 'Retry original resume' : 'Inspect original resume'
  const [inputReading, setInputReading] = useState<{ identity: string; hostId: string; input: AgentInputSubmissionReceipt | null; record: AgentPromptSubmissionRecord | null }>()
  const inputIdentity = (schedule: NonNullable<MotePresenceReading['schedule']>) => JSON.stringify([schedule.loopId, schedule.hostId, schedule.agentSessionId,
    schedule.providerId, schedule.workspacePath, schedule.revision, schedule.managedSource?.sourceId, schedule.managedSource?.revision, schedule.pause?.episodeId, schedule.lastTickId,
    schedule.pendingCompletion?.operationId ?? null, schedule.pendingCompletion?.condition?.expectedRun.runId ?? null, schedule.lastInputRef ?? null])
  const originalInput = maintenance?.schedule && inputReading?.identity === inputIdentity(maintenance.schedule) ? inputReading : undefined
  const checkedMissingKey = !originalHeartbeat && originalInput !== undefined && maintenance?.schedule?.status === 'paused' &&
    maintenance.schedule.lastOutcome === 'unknown' && !maintenance.schedule.pendingCompletion && !maintenance.schedule.lastInputRef && moteHeartbeatReadingMatchesSource(saved)
  const form = useRef(draft); form.current = draft
  const edited = useRef(Boolean(restored.current)), lifetime = useRef<object>({}), content = useRef<HTMLDivElement>(null), id = useId()
  const latestDraft = useRef({ draft, minutes, rolloverKind, rolloverMinutes, saved, accepted: false })
  latestDraft.current = { ...latestDraft.current, draft, minutes, rolloverKind, rolloverMinutes, saved }
  function retainDraft(input?: MoteQuickPreferencesSaveParams) {
    if (originalHeartbeat || heartbeatCheck || draftRestoreIssue) return
    const current = latestDraft.current
    const held = useLauncherState.getState().drafts[draftKey]?.moteQuick?.pending
    const requested = input && parseMotePreferencesSaveParams(input) as MoteQuickPreferencesSaveParams | undefined
    if (requested && held && JSON.stringify(requested) !== JSON.stringify(held.input))
      throw Error('The original settings request changed. Its complete input and your later draft are kept.')
    const pending = requested ? { input: requested } : held
    if (!useLauncherState.getState().setMoteQuickDraft(draftKey, { draft: current.draft, minutes: current.minutes,
      rolloverKind: current.rolloverKind, rolloverMinutes: current.rolloverMinutes, ...(pending ? { pending } : {}),
      ...(resumeRequest.current ? { resume: resumeRequest.current } : {}) })) throw Error('Your original settings input could not be retained. No new request was sent.')
  }
  async function readOriginalDraft(epoch: object) {
    if (!useLauncherState.persist.hasHydrated()) await initializeLauncherState()
    const held = useLauncherState.getState().drafts[draftKey]?.moteQuick
    if (held && !restoredMoteQuickDraft(held)) throw Error('The saved original request could not be decoded.')
    return lifetime.current === epoch
  }
  function syncRequest() {
    const pending = useLauncherState.getState().drafts[draftKey]?.moteQuick?.pending?.input
    const target = moteConnectionTarget(scope, useAppStore.getState().spaceZoneBindings)
    if (pending && (!target || !sameMotePreferencesTarget(pending.target, target))) throw Error('The retained request belongs to another original Mote resource. Its input and your draft are kept.')
    if (saved) { if (pending) saved.pending = pending; else delete saved.pending }
    return pending
  }
  function settleRequest(operationId: string | undefined, clearDraft = false) {
    const held = useLauncherState.getState().drafts[draftKey]?.moteQuick
    if (!operationId || held?.pending?.input.operationId !== operationId) return
    const { pending: _pending, ...draft } = held
    useLauncherState.getState().setMoteQuickDraft(draftKey, clearDraft && !draft.resume ? undefined : draft)
  }
  async function retainRequest(input: MoteQuickPreferencesSaveParams, epoch: object) {
    if (lifetime.current !== epoch) throw Error('The original view changed. Its retained request and later draft are kept.')
    retainDraft(input)
    await checkpointLauncherState()
    if (lifetime.current !== epoch) throw Error('The original view changed. Its retained request and later draft are kept.')
  }
  useLayoutEffect(() => {
    if (originalHeartbeat || heartbeatCheck || draftRestoreIssue) return
    if (!inputReady) {
      if (edited.current) useLauncherState.getState().stageUnreadMoteQuickEdits(draftKey, { draft, minutes, rolloverKind, rolloverMinutes })
      return
    }
    if (!restoredAtOpen.current) {
      restoredAtOpen.current = true
      const held = useLauncherState.getState().drafts[draftKey]?.moteQuick
      restored.current = restoredMoteQuickDraft(held)
      if (held && !restored.current) { setDraftRestoreIssue(true); return }
      if (restored.current) {
        const prior = restored.current
        resumeRequest.current = prior.resume ?? null
        if (!edited.current) {
          edited.current = true
          form.current = prior.draft
          setDraft(prior.draft); setMinutes(prior.minutes)
          setRolloverKind(prior.rolloverKind); setRolloverMinutes(prior.rolloverMinutes)
          return
        }
      }
    }
    if (!latestDraft.current.accepted && (edited.current || saved?.pending || resumeRequest.current)) {
      try { retainDraft() } catch (error) { setSaveIssue(presentError(error)) }
    }
  }, [draftKey, draft, minutes, rolloverKind, rolloverMinutes, saved, busy, inputReady, draftRestoreIssue])
  useLayoutEffect(() => {
    if (invalidInterval && revealNewIntervalError.current && ownerDocument.activeElement === intervalInput.current) {
      revealIntervalError(settingsBody.current, intervalInput.current, intervalError.current)
    }
    revealNewIntervalError.current = false
  }, [invalidInterval, ownerDocument])
  useLayoutEffect(() => () => { fileRequest.current = null }, [])
  useLayoutEffect(() => {
    const epoch = {}; lifetime.current = epoch
    if (heartbeatCheck) return () => { lifetime.current = {} }
    const navigation = fileNavigationSelection(useAppStore.getState()); let moved = false
    const unsubscribe = useAppStore.subscribe(state => { if (fileNavigationSelection(state) !== navigation) moved = true })
    setLoading(true); setReadIssue(null)
    if (originalHeartbeat) {
      void api.schedule.inspect({ scheduleId: originalHeartbeat.schedule.loopId }, originalHeartbeat.ownerHostId).then(result => {
        if (lifetime.current !== epoch) return
        if (!result.schedule || result.schedule.loopId !== originalHeartbeat.schedule.loopId) throw Error('The original reminder’s arrangement is unconfirmed. Its identity and retained input are kept.')
        if (originalInspectionChanged(result.schedule)) setReadIssue('The owner now reports a different pause or input. This reminder keeps its original input for inspection; your current heartbeat is separate.')
        else { setOriginalSchedule(result.schedule); if (sameMoteHeartbeatReference(result.input?.reference, originalHeartbeat.schedule.lastInputRef)) setOriginalSafeInput(result.input) }
      }).catch(cause => { if (lifetime.current === epoch) setReadIssue(presentError(cause)) })
        .finally(() => { unsubscribe(); if (lifetime.current === epoch) setLoading(false) })
      return () => { lifetime.current = {}; unsubscribe() }
    }
    // File discovery remains usable while the local draft owner recovers.
    void initializeLauncherState().catch(() => { /* The original Launcher publishes the read failure. */ })
    void readMoteQuickDefaults(scope, false).then(source => {
      if (lifetime.current !== epoch) return
      setSaved(previous => { const pending = previous?.pending ?? restored.current?.pending?.input; return pending ? { ...source, pending } : source })
      if (moved) throw new Error('Your selection changed during the read. Your choices are kept; reread the settings.')
      if (source.issue) setReadIssue(source.issue)
      else if (!edited.current) {
        form.current = source.defaults; setDraft(source.defaults); setMinutes(String((source.defaults.presence ?? DEFAULT_MOTE_PRESENCE).intervalMs / 60000))
        setRolloverKind(source.defaults.conversationRollover?.kind ?? 'keep-current')
        setRolloverMinutes(source.defaults.conversationRollover?.kind === 'idle' ? String(source.defaults.conversationRollover.idleMs / 60000) : '')
      }
      if (!source.issue && !careOnly) void readMoteQuickDefaults(scope, 'executors').then(discovery => {
        if (lifetime.current !== epoch) return
        if (discovery.issue || !discovery.choices) throw new Error(discovery.issue ?? 'The original choices are unconfirmed. Reread this Mote’s settings.')
        setSaved(previous => previous && previous.source?.resource && source.source?.resource &&
          JSON.stringify(previous.source.resource) === JSON.stringify(source.source.resource)
          ? { ...previous, choices: mergeMoteQuickChoices(previous.choices, discovery.choices!) } : previous)
      }).catch(cause => {
        const failure: MoteQuickChoices = { executors: [], conversations: null, destinations: null, issues: { executors: presentError(cause) } }
        if (lifetime.current === epoch) setSaved(previous => previous ? { ...previous, choices: mergeMoteQuickChoices(previous.choices, failure) } : previous)
      })
    }).catch(cause => { if (lifetime.current === epoch) { setSaved(previous => previous?.pending ? previous : null); setReadIssue(presentError(cause)) } })
      .finally(() => { unsubscribe(); if (lifetime.current === epoch) setLoading(false) })
    return () => { lifetime.current = {}; unsubscribe() }
  }, [attempt, careOnly])
  const update = (next: MoteQuickDefaults) => { edited.current = true; form.current = next; setDraft(next) }
  function originalInspectionChanged(record: ContinuousProgressLoop) {
    const original = originalHeartbeat!.schedule
    if (record.loopId !== original.loopId || (['hostId', 'agentSessionId', 'providerId', 'workspacePath'] as const).some(field => record[field] !== original[field]))
      throw Error('The original heartbeat target is unconfirmed. Its reminder and original input are kept.')
    const changedSource = record.managedSource?.sourceId !== original.managedSource?.sourceId || record.managedSource?.revision !== original.managedSource?.revision
    const sameInput = sameMoteHeartbeatReference(record.lastInputRef, original.lastInputRef)
    if (heartbeatCheck) {
      const knownRevision = originalSchedule?.revision ?? original.revision
      if (knownRevision !== undefined && (record.revision === undefined || record.revision < knownRevision)) return true
      if (knownRevision !== undefined && !changedSource && sameInput && moteHeartbeatInputMatchesCheck(original) &&
          moteHeartbeatInputMatchesCheck(record) && !record.pause && !record.pendingCompletion &&
          record.lastOutcome !== undefined && record.lastOutcome !== 'unknown') return false
    }
    return record.pause?.episodeId !== original.pause?.episodeId || record.pendingCompletion?.operationId !== original.pendingCompletion?.operationId ||
      record.pendingCompletion?.condition?.expectedRun.runId !== original.pendingCompletion?.condition?.expectedRun.runId ||
      changedSource || !sameInput
  }
  async function confirmCurrentHeartbeat(schedule: ContinuousProgressLoop, ownerHostId: string) {
    const current = await readMoteQuickDefaults(scope, false), record = current.maintenance?.schedule
    const resource = current.source?.resource, originalResource = saved?.source?.resource
    if (current.issue || !record || !moteHeartbeatReadingMatchesSource(current) || inputIdentity(record) !== inputIdentity(schedule) ||
        !resource || !originalResource || resource.hostId !== ownerHostId ||
        (['hostId', 'workspaceId', 'workspacePath', 'zoneId', 'zonePath', 'path'] as const).some(field => resource[field] !== originalResource[field]))
      throw Error('This Mote’s main role or original heartbeat changed. Your original input is kept. Refresh the current settings before resuming.')
  }
  async function resumeHeartbeat() {
    if (resuming || draftRestoreIssue) return
    const schedule = saved?.maintenance?.schedule, configuredHostId = saved?.source?.resource?.hostId
    const epoch = lifetime.current
    let dispatched = false
    setResuming(true); setCareIssue(null); setPreparedResume(null)
    try {
      if (!await readOriginalDraft(epoch)) return
      const existing = useLauncherState.getState().drafts[draftKey]?.moteQuick?.resume ?? resumeRequest.current
      if (!existing && (!schedule || !configuredHostId || !Number.isSafeInteger(schedule.revision))) return
      const original = existing ?? { ownerHostId: configuredHostId!, scheduleId: schedule!.loopId, expectedRevision: schedule!.revision!, operationId: crypto.randomUUID() }
      const retryPrepared = existing?.operationId === preparedResume
      dispatched = Boolean(existing)
      if (!existing) await confirmCurrentHeartbeat(schedule!, original.ownerHostId)
      if (lifetime.current !== epoch) return
      const { ownerHostId, ...input } = original
      resumeRequest.current = original
      retainDraft(); await checkpointLauncherState()
      if (lifetime.current !== epoch) return
      dispatched = true
      const result = existing && !retryPrepared ? await api.schedule.inspect({ operationId: input.operationId }, ownerHostId) : await api.schedule.resume(input, ownerHostId)
      if (lifetime.current !== epoch) return
      if (!result.schedule || result.schedule.loopId !== original.scheduleId) throw new Error('The original resume is unconfirmed. Its request is kept; inspect it again.')
      const mutation = result.schedule.lastMutation
      if (mutation && 'phase' in mutation && mutation.phase === 'prepared') {
        if (mutation.action !== 'resume' || mutation.operationId !== input.operationId || mutation.expectedRevision !== input.expectedRevision)
          throw new Error('The original resume is unconfirmed. Its request is kept; inspect it again.')
        setPreparedResume(input.operationId)
        setCareIssue('This resume is still pending. You can retry the original request.')
        return
      }
      resumeRequest.current = null
      retainDraft()
      setSaved(previous => previous ? { ...previous, maintenance: { status: result.schedule!.status === 'active' ? 'active' : 'paused', schedule: result.schedule, issue: null } } : previous)
    } catch (cause) {
      if (!dispatched && lifetime.current === epoch) setInputReading(undefined)
      if (lifetime.current === epoch) setCareIssue(presentError(cause))
    }
    finally { if (lifetime.current === epoch) setResuming(false) }
  }
  async function inspectHeartbeat() {
    const schedule = maintenance?.schedule, ownerHostId = originalHeartbeat?.ownerHostId ?? saved?.source?.resource?.hostId, epoch = lifetime.current
    if (!schedule || !ownerHostId || resuming) return
    if (!originalHeartbeat) setInputReading(undefined)
    setResuming(true); setCareIssue(null)
    try {
      if (!originalHeartbeat) await confirmCurrentHeartbeat(schedule, ownerHostId)
      if (lifetime.current !== epoch) return
      const result = await api.schedule.inspect({ scheduleId: schedule.loopId }, ownerHostId)
      if (!result.schedule || result.schedule.loopId !== schedule.loopId) throw Error('The original schedule is unconfirmed. Its identity and input are kept.')
      if (!originalHeartbeat && inputIdentity(result.schedule) !== inputIdentity(schedule)) throw Error('The original heartbeat changed during inspection. Refresh its current settings; the earlier input remains kept.')
      const changed = originalHeartbeat ? originalInspectionChanged(result.schedule) : false
      const pending = originalHeartbeat ? originalHeartbeat.schedule.pendingCompletion : result.schedule.pendingCompletion
      const control = pending?.condition ? { kind: 'agent' as const, hostId: schedule.hostId, agentSessionId: schedule.agentSessionId, run: pending.condition.expectedRun } : null
      const key = pending?.condition ? { kind: 'prompt' as const, agentSessionId: schedule.agentSessionId, expectedRun: pending.condition.expectedRun, submissionId: pending.operationId } : null
      const usePendingKey = !schedule.lastInputRef || Boolean(heartbeatCheck && !moteHeartbeatInputMatchesCheck(schedule))
      const [input, record] = control && key && usePendingKey ? await Promise.all([api.sessions.inspectInput(control, key), api.sessions.inspectSubmission(control, key)]) : [null, null]
      if (lifetime.current !== epoch) return
      setInputReading({ identity: inputIdentity(originalHeartbeat?.schedule ?? result.schedule), hostId: schedule.hostId, input, record })
      if (originalHeartbeat && changed) setCareIssue(heartbeatCheck
        ? '原安排已记录其他暂停或输入。这里继续保留本次原记录。'
        : 'The owner now reports a different pause or input. This reminder keeps its original input for inspection; your current heartbeat is separate.')
      else if (originalHeartbeat) setOriginalSchedule(result.schedule)
      else setSaved(previous => previous ? { ...previous, maintenance: { status: result.schedule!.status === 'active' ? 'active' : 'paused', schedule: result.schedule!, ...(result.input ? { input: result.input } : {}), issue: previous.maintenance?.issue ?? null } } : previous)
      if (originalHeartbeat && (!changed || heartbeatCheck) && sameMoteHeartbeatReference(result.input?.reference, originalHeartbeat.schedule.lastInputRef)) {
        setOriginalSafeInput(previous => heartbeatCheck && previous?.status === 'confirmed' && result.input?.status === 'unconfirmed' ? previous : result.input)
      }
    } catch (cause) { if (lifetime.current === epoch) setCareIssue(presentError(cause)) }
    finally { if (lifetime.current === epoch) setResuming(false) }
  }
  const continueToConversation = onContinue ?? (space?.topicId === scope.topic.id ? () => space.select('discussion') : undefined)
  const confirmedSettings = saved && !saved.issue
  const savedPresence = saved?.defaults.presence ?? DEFAULT_MOTE_PRESENCE
  const changed = confirmedSettings && (presence.enabled !== savedPresence.enabled ||
    minutes !== String(savedPresence.intervalMs / 60000) ||
    JSON.stringify(moteExecutorPriority(draft)) !== JSON.stringify(moteExecutorPriority(saved.defaults)))
  const originalMain = confirmedSettings ? saved.defaults.conversation : scope.topic.quickMode?.status === 'saved' ? scope.topic.quickMode.defaults.conversation : undefined
  const mainSession = useAppStore(state => {
    if (!originalMain) return undefined
    const region = state.tabs[originalMain.tabId]?.regions[originalMain.regionId]
    const candidate = region?.kind === 'agent' ? sessionPresentationById(state.sessions).get(region.sessionId) : undefined
    return candidate?.kind === 'agent' && candidate.control.kind === 'agent' && candidate.control.hostId === originalMain.hostId &&
      candidate.control.agentSessionId === originalMain.sessionId ? candidate : undefined
  })
  const currentConversation = originalMain ? mainSession?.label || 'Conversation linked'
    : !confirmedSettings ? loading ? 'Checking conversation…' : 'Conversation not yet confirmed'
      : saved.defaults.executorId ? 'Your first message will start a conversation.'
        : 'Set an Executor to start a conversation with your first message.'
  const originalRunState = mainSession?.runUnobserved ? undefined : mainSession?.processState
  const mainStatus = originalRunState === 'running' ? 'Run active' : originalRunState === 'exited' ? 'Run ended' :
    originalRunState === 'interrupted' ? 'Run interrupted' : 'Run status unconfirmed'
  const firstConversation = !heartbeatFirst && confirmedSettings && !originalMain && Boolean(draft.executorId) && Boolean(continueToConversation)
  async function save() {
    if (busy || !saved || draftRestoreIssue) return
    const editedValues = form.current, epoch = lifetime.current
    const { conversation: _main, conversationRollover: _policy, ...values } = editedValues
    const submitted = { ...values, ...(saved.defaults.conversation ? { conversation: saved.defaults.conversation } : {}),
      ...(saved.defaults.conversationRollover ? { conversationRollover: saved.defaults.conversationRollover } : {}) }
    const current = () => lifetime.current === epoch && form.current === editedValues
    let operationId: string | undefined, preserveDraft = false
    setBusy(true); setSaveIssue(null)
    try {
      if (!await readOriginalDraft(epoch)) return
      const pending = syncRequest(); operationId = pending?.operationId
      if (!pending && moteMinutesToMs(minutes, { wholeMinutes: true }) === null) {
        setIntervalChecked(true)
        intervalInput.current?.focus({ preventScroll: true })
        if (intervalError.current) revealIntervalError(settingsBody.current, intervalInput.current, intervalError.current)
        else revealNewIntervalError.current = true
        return
      }
      preserveDraft = Boolean(pending && (JSON.stringify(pending.values) !== JSON.stringify(submitted) ||
        minutes !== String((pending.values.presence ?? DEFAULT_MOTE_PRESENCE).intervalMs / 60000) ||
        rolloverKind !== (pending.values.conversationRollover?.kind ?? 'keep-current') ||
        rolloverMinutes !== (pending.values.conversationRollover?.kind === 'idle' ? String(pending.values.conversationRollover.idleMs / 60000) : '')))
      const write = await saveMoteQuickDefaults(scope, pending?.values ?? submitted, saved, onOpenPath, current, reference, undefined, async input => { operationId = input.operationId; await retainRequest(input, epoch) })
      settleRequest(operationId, current() && !preserveDraft)
      if (current() && !preserveDraft) { latestDraft.current.accepted = true; onClose(); if (firstConversation) continueToConversation?.() }
      else if (lifetime.current === epoch) setSaved({ ...saved, document: write.source.document, defaults: write.source.defaults,
        source: { resource: write.source.resource, result: write.source.document ? { status: 'read', document: write.source.document } : { status: 'deleted' } } })
    }
    catch (cause) {
      if (!saved.pending) restored.current = undefined
      if (lifetime.current === epoch) setSaveIssue(presentError(cause))
    }
    finally {
      try { if (!saved.pending) settleRequest(operationId) }
      catch (cause) { if (lifetime.current === epoch) setSaveIssue(presentError(cause)) }
      finally { if (lifetime.current === epoch) setBusy(false) }
    }
  }
  async function adopt() {
    if (!saved || busy || originalHeartbeat || draftRestoreIssue) return
    const epoch = lifetime.current
    let operationId: string | undefined
    setBusy(true); setCareIssue(null)
    try {
      if (!await readOriginalDraft(epoch)) return
      operationId = syncRequest()?.operationId
      await adoptMoteHeartbeatGuidance(scope, saved, () => lifetime.current === epoch, async input => { operationId = input.operationId; await retainRequest(input, epoch) })
      settleRequest(operationId)
      if (lifetime.current !== epoch) return
      restored.current = undefined
      retainDraft()
      if (lifetime.current === epoch) { liveHeartbeat.refresh(); setAttempt(value => value + 1) }
    } catch (error) { if (lifetime.current === epoch) { if (!saved.pending) restored.current = undefined; setCareIssue(presentError(error)) } }
    finally {
      try { if (!saved.pending) settleRequest(operationId) }
      catch (cause) { if (lifetime.current === epoch) setCareIssue(presentError(cause)) }
      finally { if (lifetime.current === epoch) setBusy(false) }
    }
  }
  const guidance = maintenance?.guidance
  async function openFile(file: string) {
    const request = {}
    fileRequest.current = request
    setFileIssue(null)
    try {
      const opened = await onOpenPath(scope.rootPath + '/' + file)
      if (fileRequest.current !== request) return
      if (opened) onClose()
      else setFileIssue({ file, message: `Could not confirm that ${file} opened. Your draft is kept.` })
    } catch (cause) {
      if (fileRequest.current === request) setFileIssue({ file, message: presentError(cause) })
    }
  }
  const fileFeedback = fileIssue ? <div className="mote-settings__feedback mote-settings__file-feedback">
    <p role="status">{fileIssue.message}</p>
    <Button type="button" onClick={() => void openFile(fileIssue.file)}>Retry opening {fileIssue.file}</Button>
  </div> : null
  const heartbeat = (
        <fieldset tabIndex={-1} className="mote-quick-mode__heartbeat"><legend className="mote-settings__heading">{originalHeartbeat || careOnly ? 'Schedule' : 'Automatic care'}</legend>
          <MoteHeartbeatStatus scope={scope} reading={maintenance} reports={liveHeartbeat.saved?.reports} onOpenPath={onOpenPath} unavailable={originalHeartbeat ? loading || Boolean(readIssue || careIssue) : !moteHeartbeatReadingMatchesSource(saved)} loading={loading}
            issue={careIssue ?? (originalHeartbeat ? readIssue : null)} onRefresh={() => { setCareIssue(null); liveHeartbeat.refresh(); setAttempt(value => value + 1) }} settings={!originalHeartbeat}
            actions={<>{!originalHeartbeat && !pendingRequest?.input.action && guidance?.adoptedRevision !== guidance?.availableRevision && guidance ? <Button type="button" title="Applies to future checks. Keeps the interval and pause." disabled={busy || loading} onClick={() => void adopt()}>Use updated guidance</Button> : null}{!originalHeartbeat && pendingRequest?.input.action ? <Button type="button" variant="primary" disabled={busy || loading} onClick={() => void adopt()}>Check original adoption</Button> : null}{!originalHeartbeat && resumeRequest.current ? <Button type="button" disabled={resuming} onClick={() => void resumeHeartbeat()}>{resuming ? 'Checking original schedule…' : resumeLabel}</Button>
              : maintenance?.schedule?.lastOutcome === 'unknown' ? <>{!checkedMissingKey ? <Button type="button" variant="primary" disabled={resuming} onClick={() => void inspectHeartbeat()}>{resuming ? 'Checking…' : 'Check original delivery'}</Button> : null}
                {checkedMissingKey ? <div className="mote-heartbeat__issue" role="status"><p>Its earlier delivery remains unknown. Resuming can send a due check immediately.</p>
                  {presence.enabled ? <Button type="button" variant="primary" disabled={resuming} onClick={() => void resumeHeartbeat()}>Resume future checks</Button> : null}</div> : null}</>
              : originalHeartbeat ? <Button type="button" disabled={resuming} onClick={() => void inspectHeartbeat()}>Inspect original arrangement</Button>
              : resumeRequest.current || maintenance?.schedule?.status === 'paused' && presence.enabled ? <Button type="button" disabled={resuming}
                onClick={() => void resumeHeartbeat()}>{resuming ? 'Checking original schedule…' : 'Resume saved heartbeat'}</Button> : null}</>}
            detailsActions={<>{originalInput && !originalInput.input && !originalInput.record ? <p>The original input was not observed in this read. That does not prove it was never sent.</p> : originalInput?.input ? <><p>{originalInputExplanation(originalInput.input.status, originalInput.input.control.waiting).title}</p>{!originalHeartbeat ? <OriginalInputWaitingControl hostId={originalInput.hostId} receipt={originalInput.input} onRefresh={inspectHeartbeat} /> : null}</> : originalInput?.record ? <p>{originalInputExplanation(agentPromptSubmissionOutcome(originalInput.record)).title}</p> : null}
              {originalInput?.record ? <p>{originalInput.record.semanticIdle ? 'The original input returned idle. This does not confirm completed work.' : 'Native processing is not confirmed by this receipt.'}</p> : null}
              {!originalHeartbeat && !checkedMissingKey && maintenance?.schedule?.lastOutcome === 'unknown' && presence.enabled ? <><p>Resuming can send a due check immediately. It preserves any retained original input and does not confirm whether an earlier unknown delivery was sent.</p><Button type="button" disabled={resuming} onClick={() => void resumeHeartbeat()}>{resumeRequest.current ? resumeLabel : 'Resume saved heartbeat'}</Button></> : null}</>}
            controls={originalHeartbeat ? undefined : <>
          <label className="mote-settings__row"><Heartbeat size={15} aria-hidden /><span>Check in automatically</span>
            <Switch aria-label="Check in automatically" checked={presence.enabled}
              onChange={event => update({ ...form.current, presence: { ...presence, enabled: event.target.checked } })} /></label>
          <label className="mote-settings__row mote-quick-mode__interval" htmlFor={id + '-interval'}>
            <Interval size={15} aria-hidden /><span>Check interval</span>
            <input ref={intervalInput} id={id + '-interval'} aria-label="Heartbeat interval (minutes)" type="number" inputMode="numeric" min="1" step="1" value={minutes}
              aria-invalid={invalidInterval || undefined} aria-describedby={invalidInterval ? id + '-interval-error' : id + '-interval-default'}
              onBlur={() => setIntervalChecked(true)}
              onChange={event => {
                const value = event.target.value
                setMinutes(value)
                const intervalMs = moteMinutesToMs(value, { wholeMinutes: true })
                revealNewIntervalError.current = !invalidInterval && intervalMs === null && (value !== '' || intervalChecked)
                update(intervalMs === null ? { ...form.current } : { ...form.current, presence: { ...presence, intervalMs } })
              }} /><span aria-hidden="true">min</span>
          </label>
          {invalidInterval ? <p ref={intervalError} id={id + '-interval-error'} className="mote-settings__field-error" role="alert">Enter a whole number of minutes, at least 1.</p>
            : <p id={id + '-interval-default'} className="mote-settings__pause-note" hidden={!minutes || minutes === defaultMinutes}>Default interval: {defaultMinutes} min</p>}
          {maintenance?.schedule?.status === 'paused' ? <p className="mote-settings__pause-note">Saving keeps the current pause.</p> : null}
          </>} />
        </fieldset>
  )
  const readOnlyChecking = originalHeartbeat ? resuming : liveHeartbeat.loading
  const pendingDelivery = originalInput?.input?.status ?? (originalInput?.record ? agentPromptSubmissionOutcome(originalInput.record) : undefined)
  const legacyDelivery = pendingDelivery === 'admitted' ? 'native-admitted'
    : pendingDelivery === 'terminal-confirmed' || pendingDelivery === 'not-applied' ? pendingDelivery : undefined
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}><DocumentOverlayPortal component={Dialog.Portal}>
    <Dialog.Overlay className="dialog-scrim mote-behavior-overlay" />
    <Dialog.Content ref={content} className="dialog-surface mote-quick-mode-dialog" aria-busy={heartbeatCheck ? readOnlyChecking : loading || busy}
      data-heartbeat-only={careOnly || Boolean(originalHeartbeat) || Boolean(heartbeatCheck)} data-mote-heartbeat-check={Boolean(heartbeatCheck) || undefined}
      onOpenAutoFocus={event => { event.preventDefault(); content.current?.querySelector<HTMLElement>(heartbeatCheck ? '.mote-heartbeat-check h3' : heartbeatFirst ? '.mote-quick-mode__heartbeat' : '.mote-behavior-header h2')?.focus() }}
      onCloseAutoFocus={event => { event.preventDefault(); const node = returnFocus(), active = ownerDocument.activeElement
        if (node?.isConnected && (active === ownerDocument.body || active === node || !active?.isConnected || content.current?.contains(active))) node.focus({ preventScroll: true }) }}>
      <header className="mote-behavior-header">
        {!originalHeartbeat || heartbeatCheck ? <MoteSettingsPortrait scope={scope} /> : null}
        <div>
          <Dialog.Title tabIndex={-1}>{heartbeatCheck ? '自动巡查' : originalHeartbeat ? 'Original heartbeat' : careOnly ? 'Automatic care' : 'Mote settings'}</Dialog.Title>
          <Dialog.Description>
            <span title={scope.topic.title}>{scope.topic.title}</span>
            {!heartbeatCheck && (originalHeartbeat ? ' · From this reminder' : changed ? <span className="mote-settings__dirty"> · Unsaved changes</span> : null)}
          </Dialog.Description>
        </div>
        <MoteBehaviorAction label={heartbeatCheck ? '关闭巡查核对' : careOnly ? 'Close automatic care' : originalHeartbeat ? 'Close original heartbeat' : 'Close Mote settings'} onClick={onClose}><ThemeActionCloseIcon size={16} /></MoteBehaviorAction>
      </header>
      <div ref={settingsBody} className="mote-quick-mode-dialog__body">
        {heartbeatCheck ? <MoteHeartbeatCheckStatus reading={originalHeartbeat ? maintenance : liveMaintenance}
          checking={readOnlyChecking} checked={Boolean(inputReading)} unavailable={liveHeartbeat.unavailable || Boolean(careIssue || readIssue)}
          issue={careIssue ?? readIssue ?? liveHeartbeat.issue ?? heartbeatCheck.initial?.issue} legacyDelivery={legacyDelivery} /> : <>
        {heartbeatFirst ? heartbeat : null}
        {!originalHeartbeat && !careOnly ? <section aria-label="Conversation settings">
          <h3 className="mote-settings__heading">Conversation</h3>
          <div className="mote-settings__group">
            <MoteExecutorSettings defaults={draft} choices={priorityChoices} startExpanded={expandPriority || !draft.executorId}
              missingChoiceDescription={executorChoices ? 'Configuration unavailable' : undefined} onChange={update} />
            <div className="mote-settings__row mote-quick-mode__main" data-run-state={originalMain ? originalRunState ?? 'unknown' : undefined}>
              <ThemeObjectConversationIcon size={15} aria-hidden />
              <div><span>Current conversation</span><strong title={originalMain?.sessionId}>{currentConversation}</strong>
                {originalMain ? <span className="mote-quick-mode__run-state">{confirmedSettings ? mainStatus : 'Last confirmed conversation'}</span> : null}
              </div>
              {originalMain && continueToConversation ? <Button type="button" onClick={() => { onClose(); continueToConversation() }}>Open discussion</Button> : null}
            </div>
          </div>
        </section> : null}
        {!heartbeatFirst ? heartbeat : null}
        {!careOnly && !loading && saved && !saved.issue && (!saved.choices || saved.choices.executors === null) ? <p role="status" className="mote-details__hint">Reading the remaining choices. Your saved settings can still be edited.</p> : null}
        {saved?.choices?.issues ? <div role="status" className="mote-details__issue">{Object.values(saved.choices.issues).join(' ')}<Button type="button" onClick={() => setAttempt(value => value + 1)}>Reread choices</Button></div> : null}
        {!originalHeartbeat && !careOnly ? <MoteSettingsFiles onOpen={openFile} issueFile={fileIssue?.file} feedback={fileFeedback} /> : null}
        </>}
      </div>
      <footer className="mote-quick-mode-dialog__footer">
        {heartbeatCheck ? <>
          <Button type="button" onClick={heartbeatCheck.openSettings}>巡查设置</Button>
          <Button type="button" variant="primary" disabled={readOnlyChecking}
            onClick={originalHeartbeat ? () => { setReadIssue(null); void inspectHeartbeat() } : liveHeartbeat.refresh}>重新核对</Button>
        </> : originalHeartbeat ? <Button type="button" onClick={onClose}>Close</Button> : <>
          {loading ? <p className="mote-settings__progress" role="status">Reading settings…</p> : null}
          {readIssue || inputIssue || draftRestoreIssue || saveIssue || careOnly && fileFeedback ? <div className="mote-quick-mode-dialog__feedback">
            {readIssue ? <div className="mote-settings__feedback"><p role="status">{readIssue}</p>
              <Button type="button" onClick={() => setAttempt(value => value + 1)}>Reread</Button>
            </div> : null}
            {inputIssue ? <div className="mote-settings__feedback"><p role="status">{inputIssue}</p>
              <Button type="button" onClick={() => void initializeLauncherState().catch(() => {})}>Reread draft</Button>
            </div> : null}
            {draftRestoreIssue ? <div className="mote-settings__feedback"><p role="status">The saved original request could not be decoded. Its stored input and your Agent are kept; no replacement request will be sent.</p></div> : null}
            {saveIssue ? <div className="mote-settings__feedback"><p role="status">{saveIssue}</p>
              {!pendingRequest && !loading && !readIssue ? <Button type="button" onClick={() => { setSaveIssue(null); setAttempt(value => value + 1) }}>Reread</Button> : null}
            </div> : null}
            {careOnly ? fileFeedback : null}
          </div> : null}
          {pendingRequest?.input.action ? <span>Check the pending guidance update under Automatic care.</span> : null}
          {careOnly ? <IconButton type="button" title="Inspect MOTE.md" aria-label="Inspect MOTE.md" onClick={() => void openFile(MOTE_QUICK_MODE_PATH)}><ThemeFileTextIcon size={15} /></IconButton> : null}
          <Button type="button" onClick={onClose}>Cancel</Button>
          {!pendingRequest?.input.action ? <Button type="button" variant="primary" disabled={loading || busy || !saved || Boolean(saved.issue) || draftRestoreIssue} onClick={() => void save()}>{busy ? 'Saving…' : pendingRequest ? 'Check original save' : firstConversation ? 'Save and continue' : 'Save'}</Button> : null}
        </>}
      </footer>
    </Dialog.Content>
  </DocumentOverlayPortal></Dialog.Root>
}
