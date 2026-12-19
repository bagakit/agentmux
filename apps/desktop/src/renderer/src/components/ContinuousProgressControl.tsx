import { agentScheduleTarget } from '../lib/schedule-draft'
import { mintObjectId } from '@agentmux/core/object-id'
import { Button } from '@agentmux/client-ui/components/Button'
import { usePathDisplay } from '../hooks/usePathDisplay'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { dequal } from 'dequal'
import { continuousProgressRequestDigest, isAgentSchedule, matchesAutomationTarget, progressCreationMatches, sameContinuousProgressTarget, type ContinuousProgressLoop } from '@agentmux/core/continuous-progress-scheduler'
import type { SessionSnapshot } from '../../../shared/contracts'
import { api } from '../lib/api'
import { claimAutomationPreparation } from '../lib/automation-preparation'
import { ContinuousProgressPanel } from './ContinuousProgressPanel'
import { GoalAutomationCard } from './GoalLoopPresentation'
import { ComposerTextarea, TextInput } from '@agentmux/client-ui/input'
import { agentProviderLabel } from '@agentmux/client-ui/components/AgentProviderIcon'
import { CalendarScheduleControl, type CalendarScheduleStatus } from './CalendarScheduleControl'
import { useAppStore } from '../store'
import { resolveAutomationPreferences } from '../../../shared/automation-preferences'
import type { AgentProgressResults } from '@agentmux/core'
import type { ProgressUpdateRequest, ProgressRequest, OriginalContinuousProgressControl } from '../../../shared/continuous-progress'
import { useLauncherState, checkpointLauncherState, initializeLauncherState, observeProgressReceipts, type ProgressDraft } from '../lib/launcher-state'
import { presentError } from '@agentmux/client-ui/error-presentation'

function ProgressWorkspace({ path, hostId }: { path: string; hostId: string }) {
  const label = usePathDisplay()(path, hostId)
  return <dd title={label}>{label}</dd>
}

export type ContinuousProgressStatus = CalendarScheduleStatus
export type ContinuousProgressSession = Pick<Extract<SessionSnapshot, { kind: 'agent' }>, 'hostId' | 'id' | 'control' | 'providerId' | 'workspacePath' | 'label'> & {
  status: Pick<SessionSnapshot['status'], 'state'>
}
type ProgressList = AgentProgressResults['agent.progress.list']
function currentLoops(result: ProgressList, target: ProgressRequest['input']['target']) {
  return result.loops.filter(loop => !isAgentSchedule(loop) && matchesAutomationTarget(loop, target, loop.taskSource?.kind === 'goal' ? undefined : result.agentScope))
}
function recordedProgressRequest(request: ProgressRequest, result: AgentProgressResults[keyof AgentProgressResults]): boolean {
  const loops = 'loops' in result ? result.loops : 'loop' in result ? [result.loop] : []
  if (request.kind === 'create') {
    if ('creationReceipt' in result && result.creationReceipt && progressCreationMatches(result.creationReceipt, request.input)) return true
    return loops.some(loop => progressCreationMatches(loop, request.input))
  }
  const input = request.input
  const scope = 'agentScope' in result ? result.agentScope : undefined
  return loops.some(loop => !isAgentSchedule(loop) && matchesAutomationTarget(loop, input.target, scope) && loop.loopId === input.loopId &&
    loop.lastMutation?.operationId === input.operationId && loop.lastMutation.action === input.action && loop.lastMutation.phase === 'settled' &&
    loop.lastMutation.expectedRevision === (input.expectedLoop.revision ?? 0) && loop.lastMutation.requestDigest === continuousProgressRequestDigest(input))
}

function RetainedProgressRequest({ request, inspect }: {
  request: ProgressRequest
  inspect(request: ProgressRequest): Promise<void>
}) {
  const [checking, setChecking] = useState(false)
  const [issue, setIssue] = useState<string>()
  async function check() {
    setChecking(true)
    setIssue(undefined)
    try { await inspect(request) }
    catch (failure) { setIssue(presentError(failure)) }
    finally { setChecking(false) }
  }
  return <div>
    <p role="status">{request.dispatch === 'prepared' ? 'Not dispatched.' : issue ?? 'Original result remains unconfirmed.'}</p>
    <code>{request.input.operationId}</code>
    <pre className="continuous-progress-control__prompt">{JSON.stringify(request.input, null, 2)}</pre>
    {request.dispatch !== 'prepared' && <Button type="button" disabled={checking} onClick={() => void check()}>
      {checking ? 'Checking…' : 'Check retained request'}
    </Button>}
  </div>
}

/** Read the original Host only for this visible Session consumer; retained forms stay mounted. */
type ContinuousProgressControlProps = {
  targetName?: string | undefined
  selectedRule?: { loopId: string; agentId: string }
  onStatusChange?: (status: ContinuousProgressStatus) => void
  /** Only the detail DOM waits for first use; observation and action state stay mounted. */
  presented?: boolean
  /** Visibility controls presentation work without discarding retained forms. */
  visible?: boolean
} & ({ session: ContinuousProgressSession; original?: never } | { original: OriginalContinuousProgressControl; session?: never })
export function ContinuousProgressControl({ session, original, targetName, selectedRule, onStatusChange, presented = true, visible = presented }: ContinuousProgressControlProps) {
  const target = useMemo(() => original?.target ?? agentScheduleTarget(session!),
  [original?.identity, original?.target.hostId, original?.target.agentSessionId, original?.target.providerId, original?.target.workspacePath,
    session?.control.hostId, session?.control.agentSessionId, session?.providerId, session?.workspacePath])
  const progressApi = original?.port ?? api.continuousProgress
  const targetKey = JSON.stringify([target.hostId, target.agentSessionId, target.providerId, target.workspacePath, ...(original ? [original.identity] : [])])
  const draftKey = 'progress-update:' + targetKey
  const pendingRequest = useLauncherState(state => state.drafts[draftKey]?.progressRequest)
  const previousRequests = useLauncherState(state => state.drafts[draftKey]?.unconfirmedProgressRequests)
  const pendingUpdate = useLauncherState(state => state.drafts[draftKey]?.progressUpdate)
  const previousUpdates = useLauncherState(state => state.drafts[draftKey]?.unconfirmedProgressUpdates)
  const persistenceIssue = useLauncherState(state => state.persistenceIssue)
  const [saveNotice, setSaveNotice] = useState<string>()
  const [conflict, setConflict] = useState(false)
  const editBasis = useRef<ContinuousProgressLoop | undefined>(undefined)
  const [initialDefaults] = useState(() => resolveAutomationPreferences(useAppStore.getState().config?.automation))
  const form = useRef({ target, defaults: initialDefaults })
  if (form.current.target !== target) form.current = { target, defaults: resolveAutomationPreferences(useAppStore.getState().config?.automation) }
  const [loops, setLoops] = useState<ContinuousProgressLoop[]>([])
  const [observedTarget, setObservedTarget] = useState<typeof target>()
  const [failureNotice, setFailureNotice] = useState<{ operationId: string; message: string }>()
  const [observationError, setObservationError] = useState<string>()
  const [actionNotice, setActionNotice] = useState<string>()
  const [busyOperation, setBusyOperation] = useState<string>()
  const [calendarStatus, setCalendarStatus] = useState<ContinuousProgressStatus>('checking')
  const [baseInterval, setInterval] = useState(() => String(initialDefaults.progressIntervalMs / 60_000))
  const [basePrompt, setPrompt] = useState(initialDefaults.progressPrompt)
  const draft = useLauncherState(state => state.drafts[draftKey]?.progressDraft)
  const basis = pendingUpdate ?? draft?.expectedLoop
  const interval = draft?.interval ?? (basis ? String(basis.intervalMs / 60_000) : baseInterval)
  const prompt = draft?.prompt ?? basis?.prompt ?? basePrompt
  const { enabled: bindSource = false, root: sourceRoot = '', id: sourceId = '', readerPath = '' } = draft?.source ?? {}
  const minutes = Number(interval)
  const intervalMs = Math.round(minutes * 60_000)
  const intervalIssue = !interval.trim() || minutes < 1 ? 'Enter at least one minute.'
    : !Number.isSafeInteger(intervalMs) ? 'Enter a shorter interval of at least one minute.' : undefined
  const hadLoop = useRef(false), progressFormElement = useRef<HTMLFormElement>(null)
  const submitButton = useRef<HTMLButtonElement>(null)
  const requestAction = useRef<HTMLButtonElement>(null)
  const requestFocus = useRef<string | undefined>(undefined)
  const pendingOperationId = pendingRequest?.input.operationId
  const pending = (id: string) => pendingOperationId === id || pendingUpdate?.operationId === id
  const busy = !!busyOperation && pending(busyOperation)
  const error = failureNotice && pending(failureNotice.operationId) ? failureNotice.message : undefined
  useLayoutEffect(() => {
    if (!pendingOperationId || requestFocus.current !== pendingOperationId) return
    requestFocus.current = undefined
    const action = requestAction.current
    if (visible && action && action.ownerDocument.activeElement === action.ownerDocument.body) action.focus()
  }, [pendingOperationId, visible])
  const current = useRef(target); current.current = target
  const updates = useRef(0)
  const reads = useRef(new Map<string, Promise<ProgressList>>())
  useEffect(() => {
    updates.current++
    hadLoop.current = false; editBasis.current = undefined
    setLoops([]); setFailureNotice(undefined); setObservationError(undefined); setActionNotice(undefined); setBusyOperation(undefined); setSaveNotice(undefined); setConflict(false)
    setPrompt(form.current.defaults.progressPrompt); setInterval(String(form.current.defaults.progressIntervalMs / 60_000))
    return () => { updates.current++ }
  }, [target])
  useLayoutEffect(() => observeProgressReceipts(draftKey, (kind, saved) => {
    if (selectedRule && (saved.loopId !== selectedRule.loopId || saved.targetAgentId !== selectedRule.agentId)) return
    updates.current++
    setLoops(previous => [...previous.filter(item => item.loopId !== saved.loopId), saved])
    setObservedTarget(target)
    if (kind === 'action') return
    editBasis.current = saved
    setPrompt(saved.prompt)
    setInterval(String(saved.intervalMs / 60_000))
    setConflict(false)
    setSaveNotice(kind === 'create' ? undefined : 'Changes saved. ' + (saved.status === 'paused'
      ? 'Continuous progress remains paused.' : 'The current check keeps its original settings.'))
  }), [draftKey, target, selectedRule?.agentId, selectedRule?.loopId])
  useEffect(() => {
    if (!visible) return
    let alive = true, reading = false, reread = false
    const refresh = async () => {
      if (!alive || document.hidden) return
      if (reading) { reread = true; return }
      reading = true
      let readCut = updates.current
      try {
        const pending = reads.current.get(targetKey)
        if (pending) await pending.catch(() => {})
        if (!alive || document.hidden) return
        const before = updates.current, request = progressApi.list(target); readCut = before
        reads.current.set(targetKey, request)
        try {
          const result = await request
          if (alive && !document.hidden && current.current === target && updates.current === before) {
            setLoops(currentLoops(result, target)); setObservedTarget(target); setObservationError(undefined)
          }
        } finally { if (reads.current.get(targetKey) === request) reads.current.delete(targetKey) }
      } catch (failure) { if (alive && !document.hidden && updates.current === readCut) setObservationError(failure instanceof Error ? failure.message : String(failure)) }
      finally { reading = false; if (reread) { reread = false; void refresh() } }
    }
    void refresh()
    const timer = window.setInterval(() => { void refresh() }, 5000)
    const visibility = () => { void refresh() }
    document.addEventListener('visibilitychange', visibility)
    return () => { alive = false; window.clearInterval(timer); document.removeEventListener('visibilitychange', visibility) }
  }, [target, targetKey, visible, progressApi])
  async function run(operationId: string, action: () => Promise<ContinuousProgressLoop | undefined>, onFailure?: (error: unknown) => void) {
    if (busy) return
    updates.current++
    setBusyOperation(operationId)
    setFailureNotice(undefined)
    try {
      return await action()
    } catch (failure) {
      const held = useLauncherState.getState().drafts[draftKey]
      if (held?.progressRequest?.input.operationId !== operationId && held?.progressUpdate?.operationId !== operationId) return
      onFailure?.(failure)
      if (current.current === target) {
        updates.current++
        setFailureNotice({ operationId, message: presentError(failure) })
      }
    } finally { setBusyOperation(active => active === operationId ? undefined : active) }
  }
  const scopedLoops = observedTarget !== target ? [] : !selectedRule ? loops : loops.filter(item =>
    item.loopId === selectedRule.loopId && item.targetAgentId === selectedRule.agentId && item.taskSource?.kind !== 'goal')
  const goalLoops = scopedLoops.filter(loop => loop.taskSource?.kind === 'goal' && loop.status !== 'stopped')
  const independent = scopedLoops.filter(loop => loop.taskSource?.kind !== 'goal')
  const loop = independent.find(loop => loop.status !== 'stopped')
  const displayed = loop ?? independent.at(-1)
  const incomplete = !pendingUpdate && (!!intervalIssue || !prompt.trim() ||
    (!loop && bindSource && (!sourceRoot.trim() || !sourceId.trim() || !readerPath.trim())))
  useEffect(() => {
    if (!loop) return
    // A late observation may provide the target but must not replace an edited draft or IME preview.
    if (!editBasis.current) editBasis.current = loop
    if (progressFormElement.current?.contains(document.activeElement)) return
    editBasis.current = loop
    setInterval(String(loop.intervalMs / 60_000)); setPrompt(loop.prompt)
  }, [loop])
  useEffect(() => {
    if (loop) { hadLoop.current = true; return }
    if (observedTarget !== target || !hadLoop.current) return
    hadLoop.current = false
    if (progressFormElement.current?.contains(document.activeElement)) return
    const defaults = resolveAutomationPreferences(useAppStore.getState().config?.automation)
    form.current.defaults = defaults
    setInterval(String(defaults.progressIntervalMs / 60_000)); setPrompt(defaults.progressPrompt)
    editBasis.current = undefined
  }, [target, loop?.loopId, observedTarget])
  const status: ContinuousProgressStatus = pendingRequest || error || observationError || displayed?.lastOutcome === 'unknown'
    ? 'unconfirmed' : observedTarget !== target ? 'checking' : loop?.status === 'active' ? 'active' : loop?.status === 'paused' ? 'paused' : displayed ? 'inactive' : 'not-configured'
  const sources = [status, calendarStatus]
  const combinedStatus = original ? (status === 'not-configured' ? 'inactive' : status) : calendarStatus === 'save-unconfirmed' ? calendarStatus
    : sources.includes('unconfirmed') ? 'unconfirmed' : sources.includes('checking') ? 'checking'
    : sources.includes('active') ? 'active' : sources.includes('paused') ? 'paused'
    : sources.includes('inactive') ? 'inactive' : 'not-configured'
  useEffect(() => { onStatusChange?.(combinedStatus) }, [onStatusChange, combinedStatus])
  async function inspectRetainedRequest(request: ProgressRequest) {
    const result = await progressApi.list(request.input.target, request.input.operationId)
    if (!recordedProgressRequest(request, result)) throw new Error('The original operation is still unconfirmed. No action was repeated.')
    if (useLauncherState.getState().clearProgressRequest(draftKey, request)) await checkpointLauncherState()
  }
  async function performRequest(request: ProgressRequest, releasePreparation?: () => void) {
    const captured = target
    try { await initializeLauncherState() }
    catch (failure) { if (current.current === captured) setSaveNotice(presentError(failure)); return }
    if (current.current !== captured) return
    const held = useLauncherState.getState().drafts[draftKey]?.progressRequest
    const submit = submitButton.current
    // Transfer focus only when this submit is still focused as its own request replaces it.
    if (submit && submit.ownerDocument.activeElement === submit) requestFocus.current = request.input.operationId
    if (held || !useLauncherState.getState().setProgressRequest(draftKey, { ...request, dispatch: 'prepared' }, draft)) {
      requestFocus.current = undefined
      setSaveNotice('The original progress request is unconfirmed. Check that operation before another action.'); return
    }
    try {
      await checkpointLauncherState()
      if (!useLauncherState.getState().setProgressRequestDispatch(draftKey, request.input.operationId, 'started')) throw new Error('The original dispatch record could not be retained.')
      await checkpointLauncherState()
    } catch (failure) {
      useLauncherState.getState().setProgressRequestDispatch(draftKey, request.input.operationId, 'prepared')
      if (current.current === captured) setSaveNotice('The original request could not be retained. No action was dispatched. ' + presentError(failure))
      return
    }
    releasePreparation?.()
    if (useLauncherState.getState().drafts[draftKey]?.progressRequest?.input.operationId !== request.input.operationId) return
    return run(request.input.operationId, async () => {
      const result = await (request.kind === 'create' ? progressApi.create(request.input) : progressApi.action(request.input.target,
        request.input.loopId, request.input.action, request.input.expectedLoop, request.input.operationId))
      if (!recordedProgressRequest(request, result)) {
        if (current.current === captured && useLauncherState.getState().drafts[draftKey]?.progressRequest?.input.operationId === request.input.operationId)
          setSaveNotice('The original result remains unconfirmed. Check the original operation before continuing.')
        return
      }
      const local = 'loop' in result && (request.kind === 'action' || sameContinuousProgressTarget(result.loop, captured))
      const settled = useLauncherState.getState().clearProgressRequest(draftKey, request, local ? result.loop : undefined)
      if (!settled) return
      if (settled === 'current' && !local && current.current === captured) setSaveNotice('The Host confirmed the original creation. Current control of this automation is unconfirmed.')
      try { await checkpointLauncherState() }
      catch (failure) { if (current.current === captured) setSaveNotice(presentError(failure)) }
      return settled === 'current' && local ? result.loop : undefined
    })
  }
  async function returnToEditing() {
    const request = useLauncherState.getState().drafts[draftKey]?.progressRequest
    if (busy || !request) return
    const captured = target
    useLauncherState.getState().retainProgressRequest(draftKey, request.input.operationId)
    try { await checkpointLauncherState(); if (current.current === captured) setSaveNotice(request.dispatch === 'prepared' ? 'The original request was not dispatched and is kept below. Edit, then explicitly save a new request.' : 'The original request remains unconfirmed and is kept below. Edit, then explicitly save a new independent request.') }
    catch (failure) { if (current.current === captured) setSaveNotice(presentError(failure)) }
  }
  async function checkOriginalRequest(returnToLoop = false) {
    const request = useLauncherState.getState().drafts[draftKey]?.progressRequest
    if (!request || busy) return
    const captured = target, before = ++updates.current
    setBusyOperation(request.input.operationId)
    // A live observation can update controls, but cannot qualify or delay a stored receipt.
    const refreshCurrent = async () => {
      try {
        const loops = currentLoops(await progressApi.list(captured), captured)
        if (current.current !== captured || updates.current !== before) return
        updates.current++
        setLoops(loops); setObservedTarget(captured); setObservationError(undefined)
        return loops
      } catch (failure) {
        if (current.current === captured && updates.current === before) setObservationError(presentError(failure))
      }
    }
    try {
      const records = progressApi.list(request.input.target, request.input.operationId)
      const latest = refreshCurrent()
      const confirmed = recordedProgressRequest(request, await records)
      const currentLoop = !confirmed && returnToLoop ? (await latest)?.find(value => request.kind === 'create'
        ? value.creationOperationId === request.input.operationId : value.loopId === request.input.loopId) : undefined
      if (confirmed) {
        const settled = useLauncherState.getState().clearProgressRequest(draftKey, request)
        if (!settled) return
        if (settled === 'current' && current.current === captured) setSaveNotice('The original operation was found in Host storage. This is a recovered observation; no action was repeated.')
      } else if (current.current !== captured || useLauncherState.getState().drafts[draftKey]?.progressRequest?.input.operationId !== request.input.operationId) {
        return
      } else if (currentLoop) {
        useLauncherState.getState().retainProgressRequest(draftKey, request.input.operationId)
        setSaveNotice('The original loop is shown. The previous action remains unconfirmed below; it was not repeated.')
      } else setSaveNotice('The original operation remains unconfirmed. Missing records do not prove it was not applied. No action was repeated.')
      await checkpointLauncherState().catch(failure => {
        if (current.current === captured) setSaveNotice(presentError(failure))
      })
    } catch (failure) {
      if (current.current === captured && useLauncherState.getState().drafts[draftKey]?.progressRequest?.input.operationId === request.input.operationId) setSaveNotice(presentError(failure))
    } finally { setBusyOperation(active => active === request.input.operationId ? undefined : active) }
  }
  async function action(kind: 'pause' | 'resume' | 'stop' | 'check') {
    if (!loop || busy) return
    const captured = target
    setActionNotice(kind === 'resume' ? 'Resuming and checking this Agent…' : kind === 'check' ? 'Checking this Agent…' : kind === 'pause' ? 'Pausing automatic progress…' : 'Stopping automatic progress…')
    const result = await performRequest({ kind: 'action', input: { target, loopId: loop.loopId, action: kind, expectedLoop: loop, operationId: mintObjectId() } })
    if (current.current !== captured) return
    setActionNotice(!result ? undefined : kind === 'pause' ? 'Automatic progress paused.' : kind === 'stop' ? 'Automatic progress stopped.'
      : result.lastOutcome === 'unknown' ? 'The check result is unconfirmed. Review the latest decision.'
      : result.status !== 'active' ? 'Automatic progress is paused or stopped. Review the latest decision.'
      : result.lastOutcome === 'sent' ? 'Host accepted the request; a new Agent turn is not yet confirmed.'
      : result.lastOutcome === 'skipped' ? 'Check complete. No continuation prompt was sent.'
      : 'No check outcome was confirmed. Review the current loop status.')
  }
  function editSource(source: NonNullable<ProgressDraft['source']>) {
    editConfiguration({ source })
  }
  function editConfiguration(patch: ProgressDraft) {
    useLauncherState.getState().setProgressDraft(draftKey, patch, editBasis.current)
  }
  const configurationSave = useRef<{ key: string } | undefined>(undefined)
  async function saveConfiguration() {
    if (busy || configurationSave.current?.key === draftKey) return
    if (useLauncherState.getState().drafts[draftKey]?.progressRequest) { if (pendingRequest?.dispatch === 'prepared') await returnToEditing(); else await checkOriginalRequest(); return }
    if (incomplete) return
    const creating = !loop && !pendingUpdate
    const release = creating ? claimAutomationPreparation(draftKey) : undefined
    if (creating && !release) {
      setSaveNotice('Another view started saving this draft. Your edits are kept.')
      return
    }
    const preparation = { key: draftKey }
    configurationSave.current = preparation
    const prepared = () => {
      release?.()
      if (configurationSave.current === preparation) configurationSave.current = undefined
    }
    try {
    setSaveNotice(undefined)
    try { await initializeLauncherState() }
    catch (error) { if (current.current === target) setSaveNotice(presentError(error)); return }
    if (current.current !== target) return
    const restored = useLauncherState.getState().drafts[draftKey]
    const restoredPending = restored?.progressUpdate
    if (restored?.progressRequest || restoredPending?.operationId !== pendingUpdate?.operationId) {
      setSaveNotice('An original save request was restored. Inspect that request before retrying; your current draft is kept.')
      return
    }
    if (!restoredPending && !dequal(restored?.progressDraft, draft)) {
      setSaveNotice('Review the restored settings and save again. Your edits are kept.')
      return
    }
    const captured = target
    const request: ProgressUpdateRequest | undefined = restoredPending ? { ...restoredPending } : loop ? {
      target, loopId: loop.loopId, expectedLoop: draft?.expectedLoop ?? editBasis.current ?? loop,
      intervalMs, prompt, operationId: mintObjectId()
    } : undefined
    if (!request) {
      let inputEpoch:string|undefined
      try{inputEpoch=await (original ? original.readInputEpoch() : api.sessions.readInputEpoch(target.hostId))??undefined}catch{/* Preserve the original request without guessing a storage cut. The final owner decides input. */}
      if(current.current!==captured)return
      await performRequest({ kind: 'create', input: { target, intervalMs, prompt, operationId: mintObjectId(),
        ...(bindSource ? { taskSource: { root: sourceRoot, ownerId: sourceId, readerPath } } : {}), ...(inputEpoch ? { inputEpoch } : {}) } }, prepared)
      return
    }
    const retained = useLauncherState.getState().setProgressUpdate(draftKey, request, draft, restoredPending)
    if (!retained && useLauncherState.getState().drafts[draftKey]?.progressUpdate !== request) {
      setSaveNotice('Check the original request before saving. Your draft is kept.')
      return
    }
    try { await checkpointLauncherState() }
    catch {
      if (useLauncherState.getState().drafts[draftKey]?.progressUpdate !== request) return
      if (!restoredPending) useLauncherState.getState().retainProgressUpdate(draftKey, request, true)
      if (current.current === captured) setSaveNotice(restoredPending
        ? 'The retry could not be saved on this device. The original result is still unconfirmed. Retry when storage is available.'
        : 'The save request could not be retained on this device. No update was dispatched. Your original request is kept below; edit and explicitly save when storage is available.')
      return
    }
    if (useLauncherState.getState().drafts[draftKey]?.progressUpdate !== request) return
    prepared()
    await run(request.operationId, async () => {
      const result = await progressApi.update(request)
      if (useLauncherState.getState().finishProgressUpdate(draftKey, request, result.loop)) return result.loop
    }, failure => {
      const code = (failure as { code?: string })?.code
      // Only an explicit first-attempt rejection proves this request was not applied.
      if (!restoredPending && ['CONTROL_REQUEST_CONFLICT', 'INVALID_CONTROL_REQUEST', 'CONTROL_PERMISSION_DENIED'].includes(code ?? '')) {
        if (useLauncherState.getState().finishProgressUpdate(draftKey, request) && current.current === captured) {
          setConflict(code === 'CONTROL_REQUEST_CONFLICT')
          setSaveNotice(presentError(failure))
        }
      }
    })
    } finally { prepared() }
  }
  async function reviewLatest() {
    const before = ++updates.current
    const isCurrent = () => current.current === target && updates.current === before &&
      useLauncherState.getState().drafts[draftKey]?.progressUpdate === pendingUpdate
    try {
      const latest = currentLoops(await progressApi.list(target), target)
      if (!isCurrent()) return
      const state = useLauncherState.getState()
      if (pendingUpdate && !state.retainProgressUpdate(draftKey, pendingUpdate)) return
      updates.current++; setLoops(latest); setObservedTarget(target)
      editBasis.current = latest.find(value => value.loopId === loop?.loopId)
      const held = useLauncherState.getState().drafts[draftKey]?.progressDraft
      useLauncherState.getState().setProgressDraft(draftKey, { interval, prompt, ...held, expectedLoop: editBasis.current })
      setConflict(false); setSaveNotice('Latest saved settings are available in the automation details. Your draft is kept; save again to apply it.' + (pendingUpdate ? ' The previous save remains unconfirmed below.' : ''))
    } catch (failure) {
      if (isCurrent()) setSaveNotice(presentError(failure))
    }
  }
  const progress = status === 'checking' ? <p className="continuous-progress-control__help" role="status">Checking continuous progress…</p>
    : displayed || status === 'unconfirmed' ? <>
    {status === 'unconfirmed' ? <p className="continuous-progress-control__notice" role="status">Automatic progress is unconfirmed. {observedTarget !== target && !observationError ? 'Waiting for loop status. ' : ''}Manual input follows terminal readiness.{observationError ? ` ${observationError}` : ''}</p> : null}
    <details className="continuous-progress-control__details" data-progress-details="interval" onToggle={event => event.stopPropagation()}>
      <summary><span className="automation-progress__title">Continuous progress</span> <span className="automation-state" data-state={status}>{status === 'unconfirmed' ? 'Unconfirmed' : displayed?.status === 'stopped' ? 'Stopped' : status === 'inactive' ? 'Not enabled' : status === 'active' ? 'Active' : 'Paused'}</span>{displayed ? <><small className="automation-progress__summary">{displayed.prompt.split('\n')[0]}</small><small className="automation-progress__cadence">Every {displayed.intervalMs / 60000} min</small></> : null}</summary>
      <div className="continuous-progress-control__detail-body">
    {displayed ? <ContinuousProgressPanel loop={{ loopId: displayed.loopId, providerLabel: agentProviderLabel(target.providerId),
      executionState: original?.executionState ?? session!.status.state, loopState: displayed.status,
      ...(displayed.status === 'active' && status !== 'unconfirmed' ? { nextCheckAt: displayed.nextCheckAt } : {}),
      ...(displayed.lastTickAt !== undefined ? { lastTickAt: displayed.lastTickAt } : {}),
      ...(displayed.lastDecision ? { lastDecision: displayed.lastDecision } : displayed.lastOutcome === 'sent' ? { lastDecision: 'Host accepted the request; a new Agent turn is not yet confirmed.' } : {}) }}
      unconfirmed={status === 'unconfirmed'}
      notice={error ?? actionNotice}
      disabled={busy || !!pendingRequest} onPause={() => action('pause')} onResume={() => action('resume')} onStop={() => action('stop')} onCheck={() => action('check')} />
      : null}
    {displayed ? <details className="continuous-progress-control__details" data-progress-details="configuration" onToggle={event => event.stopPropagation()}>
      <summary>Saved configuration</summary>
      <div className="continuous-progress-control__detail-body">
        <dl><dt>Check every</dt><dd>{displayed.intervalMs / 60_000} minutes</dd></dl>
        <div><h4>Continuation prompt</h4><p className="continuous-progress-control__prompt">{displayed.prompt}</p></div>
        {displayed.taskSource?.kind === 'goal' ? <dl><dt>Goal</dt><dd>{displayed.taskSource.goalId}</dd><dt>Confirmed scope</dt><dd>r{displayed.taskSource.alignmentRevision}</dd></dl> : displayed.taskSource ? <dl>
          <dt>Feature ID</dt><dd>{displayed.taskSource.ownerId}</dd>
          <dt>Tracker root</dt><dd>{displayed.taskSource.root}</dd>
          <dt>Public Tracker script</dt><dd>{displayed.taskSource.readerPath}</dd>
        </dl> : <p className="continuous-progress-control__help">No task source bound. Periodic continuation only.</p>}
      </div>
    </details> : null}
      </div>
    </details>
  </> : null
  const progressForm = <form ref={progressFormElement} aria-label="Continuous progress setup" onSubmit={event => { event.preventDefault(); if (!conflict) void saveConfiguration() }}>
      <section className="continuous-progress-control__group" aria-label="Continuation settings">
        <label className="continuous-progress-control__interval">Check every (minutes)<TextInput type="number" min="1" step="any" required aria-invalid={!!intervalIssue} value={interval} onChange={event => editConfiguration({ interval: event.target.value })} /></label>
        {intervalIssue ? <p className="continuous-progress-control__notice" role="status">{intervalIssue}</p> : null}
        <label>Continuation prompt<ComposerTextarea syntax="markdown" value={prompt} onValueChange={value => editConfiguration({ prompt: value })} /></label>
      </section>
      <details className="continuous-progress-control__group continuous-progress-control__optional" aria-label="Optional task source" onToggle={event => event.stopPropagation()} hidden={!!loop || !!pendingUpdate}>
        <summary>Task source <span>Optional</span></summary>
        <label><input type="checkbox" checked={bindSource} onChange={event => editSource({ enabled: event.target.checked })} />Bind a read-only Feature Tracker source</label>
        {bindSource ? <div className="continuous-progress-control__source-fields">
          <label>Tracker root<TextInput aria-label="Tracker root" value={sourceRoot} onChange={event => editSource({ root: event.target.value })} /></label>
          <label>Feature ID<TextInput aria-label="Feature ID" value={sourceId} onChange={event => editSource({ id: event.target.value })} /></label>
          <label>Public Tracker script<TextInput aria-label="Public Tracker script" value={readerPath} onChange={event => editSource({ readerPath: event.target.value })} /></label>
        </div> : <p className="continuous-progress-control__help">Periodic continuation only. This loop is not bound to a business task source.</p>}
      </details>
      {(loop || pendingUpdate) && draft?.source ? <details className="continuous-progress-control__details" aria-label="Task source draft" onToggle={event => event.stopPropagation()}>
        <summary>Task source draft</summary>
        <div className="continuous-progress-control__detail-body">
          <p className="continuous-progress-control__help">Kept for a new loop. Saving these settings leaves the current task source unchanged.</p>
          <dl>
            <dt>Feature ID</dt><dd>{sourceId || 'Not entered'}</dd>
            <dt>Tracker root</dt><dd>{sourceRoot || 'Not entered'}</dd>
            <dt>Public Tracker script</dt><dd>{readerPath || 'Not entered'}</dd>
          </dl>
        </div>
      </details> : null}
        {loop ? <p className="continuous-progress-control__help">Applies to future checks. {loop.status === 'paused' ? 'Stays paused.' : 'Stays active.'}</p> : null}
        {[...new Set([saveNotice, persistenceIssue, error, observationError].filter(Boolean))].map(notice => <p key={notice} className="continuous-progress-control__notice" role="status">{notice}</p>)}
        {pendingUpdate && !busy ? <p className="continuous-progress-control__help">Previous save is unconfirmed. Retry saves its original values; your newer draft is kept.</p> : null}
        {pendingUpdate ? <Button type="button" disabled={busy} onClick={() => void reviewLatest()}>Review latest settings</Button> : null}
        {previousUpdates?.length ? <details className="continuous-progress-control__details" onToggle={event => event.stopPropagation()}><summary>Previous unconfirmed saves</summary>
          {previousUpdates.map(request => <div key={request.operationId} className="continuous-progress-control__detail-body"><code>{request.operationId}</code><p>{request.notDispatched ? 'Not dispatched. ' : ''}{request.intervalMs / 60_000} minutes</p><p className="continuous-progress-control__prompt">{request.prompt}</p></div>)}
        </details> : null}
        {conflict ? <Button type="button" onClick={() => void reviewLatest()}>Review latest settings</Button>
          : pendingRequest ? null : <button ref={submitButton} type="submit" formNoValidate={!!pendingUpdate} className="automation-button automation-button--primary automation-submit" disabled={busy || incomplete}>{busy ? 'Saving…' : pendingUpdate ? 'Retry save' : loop ? 'Save changes' : 'Enable continuous progress'}</button>}
      </form>
  if (selectedRule && !displayed) return <p role="status">{observationError ?? (observedTarget === target
    ? 'The original rule is no longer available. Refresh the list to check its current owner.' : 'Checking original rule…')}</p>
  return <div className="continuous-progress-control" data-progress-state={status}>
    {presented ? goalLoops.map(goalLoop => <GoalAutomationCard key={goalLoop.loopId} loop={goalLoop} />) : null}
    {presented && pendingRequest ? <section className="continuous-progress-control__notice" aria-label="Original progress request" role="status">
      <p>{pendingRequest.dispatch === 'prepared' ? 'The original request was not dispatched. Your input is kept.' : `The original ${pendingRequest.kind === 'create' ? 'creation' : pendingRequest.input.action} operation is unconfirmed. Your input is kept.`}</p>
      <button ref={requestAction} type="button" className="automation-button automation-button--primary" disabled={busy}
        onClick={() => void (pendingRequest.dispatch === 'prepared' ? returnToEditing() : checkOriginalRequest())}>{pendingRequest.dispatch === 'prepared' ? 'Keep request and edit' : 'Check original request'}</button>
      {pendingRequest.dispatch !== 'prepared' ? <>
        <Button type="button" disabled={busy} onClick={() => void returnToEditing()}>Keep unknown request and edit</Button>
        <Button type="button" disabled={busy} onClick={() => void checkOriginalRequest(true)}>Return to original loop</Button>
      </> : null}
      <details><summary>Original request</summary><pre className="continuous-progress-control__prompt">{JSON.stringify(pendingRequest.input, null, 2)}</pre></details>
      {saveNotice ? <p>{saveNotice}</p> : null}
    </section> : null}
    {presented && previousRequests?.length ? <details><summary>Retained progress requests</summary>{previousRequests.map(request =>
      <RetainedProgressRequest key={request.input.operationId} request={request} inspect={inspectRetainedRequest} />)}</details> : null}
    {selectedRule ? <>{progress}{loop && !pendingRequest && (!pendingUpdate || pendingUpdate.expectedLoop?.loopId === loop.loopId) && progressForm}</>
      : original ? <>{presented ? progress : null}{presented ? progressForm : null}<p className="continuous-progress-control__help">Calendar schedules are not connected through this original Session route.</p></> : <CalendarScheduleControl target={target} onStatusChange={setCalendarStatus} presented={visible} detailsPresented={presented} unified
      progressConfigured={!!loop}
      progress={presented ? progress : null} progressForm={presented ? progressForm : null} />}
    {presented ? <>
    <details className="continuous-progress-control__details automation-target" data-progress-details="target" onToggle={event => event.stopPropagation()}>
      <summary>Agent details</summary>
      <dl className="continuous-progress-control__detail-body">
        <dt>Sending to</dt><dd>{targetName || original?.label || session?.label}</dd>
        <dt>Provider</dt><dd>{agentProviderLabel(target.providerId)} ({target.providerId})</dd>
        <dt>Host</dt><dd>{target.hostId}</dd>
        <dt>Session</dt><dd>{target.agentSessionId}</dd>
        <dt>Workspace</dt><ProgressWorkspace path={target.workspacePath} hostId={target.hostId} />
      </dl>
    </details>
    </> : null}
  </div>
}
