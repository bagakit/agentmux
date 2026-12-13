import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { dequal } from 'dequal'
import type { AutomationAgentScope, ContinuousProgressLoop } from '@agentmux/core/continuous-progress-scheduler'
import type { ScheduleParamsMap } from '@agentmux/core'
import { matchesScheduleList, type MoteScheduleScope, type ScheduleOccurrenceEdit, scheduleMatchesCreation, scheduleMatchesOccurrenceEdit, scheduleMatchesSubscription, validateScheduleRpcResult } from '@agentmux/core/schedule-rpc'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from './api'
import { useLauncherState, checkpointLauncherState, initializeLauncherState } from './launcher-state'
import { scheduleDraftFor, type ScheduleRequest, type ScheduleFormDraft } from './schedule-draft'

export type ScheduleQuery = Exclude<ScheduleParamsMap['schedule.list'], { self: true }>
const noSchedules: readonly ContinuousProgressLoop[] = []
function mergeSchedules(previous: readonly ContinuousProgressLoop[], incoming: readonly ContinuousProgressLoop[]) {
  if (!incoming.length) return previous
  const result = new Map(previous.map(record => [record.loopId, record]))
  let changed = false
  for (const record of incoming) {
    const held = result.get(record.loopId)
    if (!held || (record.revision ?? 0) > (held.revision ?? 0) ||
      record.revision === held.revision && (record.lastTickAt ?? 0) >= (held.lastTickAt ?? 0) && !dequal(record, held)) {
      result.set(record.loopId, record)
      changed = true
    }
  }
  return changed ? [...result.values()] : previous
}

type ScheduleRead = { concurrent: readonly ContinuousProgressLoop[]; promise: Promise<void> }
type ScheduleProjection = {
  key: string
  records: readonly ContinuousProgressLoop[]
  confirmedScope?: Extract<MoteScheduleScope, { status: 'confirmed' }> | undefined
  agentScope?: AutomationAgentScope | undefined
  observed?: boolean
  directoryIssue?: string | undefined
  readError?: string
}

/** One exact query and its last observation. Persisted arrangements stay with the Host. */
export function useScheduleRecords(query: ScheduleQuery | undefined, enabled: boolean) {
  const key = JSON.stringify(query), current = useRef(key); current.current = key
  const reading = useRef(new Map<string, ScheduleRead>())
  const [held, setHeld] = useState<ScheduleProjection>()
  const projection = held?.key === key ? held : undefined
  const confirmedScope = useRef(projection?.confirmedScope); confirmedScope.current = projection?.confirmedScope
  const agentScope = useRef(projection?.agentScope); agentScope.current = projection?.agentScope
  const [refresh, setRefresh] = useState(0)
  const accept = useCallback((record: ContinuousProgressLoop) => {
    if (!key || current.current !== key) return
    const exact = JSON.parse(key) as ScheduleQuery
    if (!matchesScheduleList(record, exact, confirmedScope.current, agentScope.current)) {
      if (exact.target && record.targetAgentId) {
        // A creation can establish this Agent binding after the last list receipt.
        // Read the current scope before applying the already confirmed arrangement.
        setRefresh(value => value + 1)
        return
      }
      throw new Error('The Host returned another arrangement target. Original input is kept.')
    }
    const pending = reading.current.get(key)
    if (pending) pending.concurrent = mergeSchedules(pending.concurrent, [record])
    setHeld(previous => previous?.key === key
      ? { ...previous, records: mergeSchedules(previous.records, [record]) }
      : { key, records: [record] })
  }, [key])
  useEffect(() => {
    if (!enabled || !key) return
    const exact = JSON.parse(key) as ScheduleQuery
    let alive = true, cut = 0, queued = false
    const read = (waitForPrevious: boolean) => {
      if (!alive || document.hidden) return
      const pending = reading.current.get(key)
      if (pending) {
        if (waitForPrevious && !queued) {
          queued = true
          void pending.promise.then(() => { queued = false; read(true) })
        }
        return
      }
      const started = cut, flight: ScheduleRead = { concurrent: [], promise: Promise.resolve() }
      const isCurrent = () => alive && current.current === key && !document.hidden && started === cut
      reading.current.set(key, flight)
      flight.promise = Promise.resolve().then(async () => {
        if (!isCurrent()) return
        const schedules: ContinuousProgressLoop[] = []
        let moteScope: MoteScheduleScope | undefined
        let selectedAgentScope: AutomationAgentScope | undefined
        const publish = (finished: boolean, readError?: string) => {
          const incoming = schedules.slice(), observedScope = moteScope, observedAgent = selectedAgentScope
          setHeld(previous => {
            const prior = previous?.key === key ? previous : undefined
            if (!finished && !readError && prior?.observed) return prior
            // Only a complete previous list with a newer receipt for every row supersedes
            // a failed first page. A continuation or another row can still be unconfirmed.
            if (readError && !cursor && prior?.observed && flight.concurrent.length) {
              const received = new Set(flight.concurrent)
              if (prior.records.every(record => received.has(record))) return prior
            }
            const partial = observedScope?.status === 'unconfirmed'
            const ids = finished ? new Set(incoming.map(record => record.loopId)) : undefined
            const retained = prior?.records
            const selected = ids ? retained?.filter(record => ids.has(record.loopId) || partial && !record.moteWork) : retained
            const preserved = selected?.length === retained?.length ? retained ?? [] : selected ?? []
            const confirmed = observedScope?.status === 'confirmed' ? observedScope : prior?.confirmedScope
            const confirmedAgent = finished ? observedAgent : observedAgent ?? prior?.agentScope
            const concurrent = flight.concurrent.filter(record => matchesScheduleList(record, exact, confirmed, confirmedAgent))
            return { key, records: mergeSchedules(mergeSchedules(preserved, incoming), concurrent),
              observed: finished, confirmedScope: confirmed, agentScope: confirmedAgent, directoryIssue: partial ? observedScope?.reason : undefined,
              ...(readError ? { readError } : {}) }
          })
        }
        let cursor: string | undefined
        try {
          do {
            const page = await api.schedule.list(cursor ? { ...exact, cursor } : exact)
            if (!isCurrent()) return
            moteScope = page.moteScope
            selectedAgentScope = page.agentScope
            schedules.push(...page.schedules)
            if (!cursor && page.nextCursor) publish(false)
            cursor = page.nextCursor
          } while (cursor)
          publish(true)
        } catch (error) {
          if (isCurrent()) publish(false, presentError(error))
        }
      }).finally(() => { reading.current.delete(key) })
    }
    read(true)
    const foreground = () => { cut++; read(true) }
    document.addEventListener('visibilitychange', foreground)
    const timer = window.setInterval(() => read(false), 5000)
    return () => { alive = false; window.clearInterval(timer); document.removeEventListener('visibilitychange', foreground) }
  }, [key, enabled, refresh])
  const records = projection?.records ?? noSchedules
  const readError = projection?.readError, error = readError ?? projection?.directoryIssue
  return { records, observed: records.length > 0 || projection?.observed === true,
    complete: projection?.observed === true && !error,
    arrangementsRead: projection?.observed === true && !readError,
    error, readError, accept, refresh: () => setRefresh(value => value + 1) }
}

function sameRequest(a: ScheduleRequest | undefined, b: ScheduleRequest) {
  return a?.action === b.action && a.params.operationId === b.params.operationId
}
function creationSettled(record: ContinuousProgressLoop) {
  return record.pause?.reason !== 'preparation' || record.lastMutation !== undefined || record.lastTickId !== undefined
}
function requestMatches(request: ScheduleRequest, record: ContinuousProgressLoop): boolean {
  if (request.action === 'create') return scheduleMatchesCreation(record, request.params) && creationSettled(record)
  if (request.action === 'subscribe') return scheduleMatchesSubscription(record, request.params) && creationSettled(record)
  if (request.action === 'editOccurrence') return false
  return record.loopId === request.params.scheduleId && record.lastMutation?.operationId === request.params.operationId &&
    record.lastMutation.action === request.action && record.lastMutation.expectedRevision === request.params.expectedRevision &&
    (!('phase' in record.lastMutation) || record.lastMutation.phase !== 'prepared') &&
    record.revision === request.params.expectedRevision + 1 &&
    record.status === (request.action === 'resume' ? 'active' : request.action === 'pause' ? 'paused' : 'stopped')
}

// These are pre-write refusals for these methods only. A conflict on a retry
// cannot disprove an earlier write whose acknowledgement was lost.
function refusedBeforeWrite(action: ScheduleRequest['action'], code: unknown) {
  switch (action) {
    case 'create': return code === 'SCHEDULE_NO_FUTURE_OCCURRENCE' || code === 'SCHEDULE_CHECK_IN_EXISTS'
    case 'subscribe': return code === 'SCHEDULE_NO_FUTURE_OCCURRENCE' || code === 'SCHEDULE_DEFINITION_UNAVAILABLE'
    case 'editOccurrence': return code === 'SCHEDULE_OCCURRENCE_CONFLICT' || code === 'SCHEDULE_OCCURRENCE_UNAVAILABLE' ||
      code === 'SCHEDULE_OCCURRENCE_OPERATION_CONFLICT' || code === 'SCHEDULE_NO_FUTURE_OCCURRENCE' || code === 'SCHEDULE_REVISION_CONFLICT'
    default: return code === 'SCHEDULE_REVISION_CONFLICT' || code === 'SCHEDULE_CANCELLED'
  }
}

// The launcher draft is shared by Calendar, Session and Automation. Until the
// first checkpoint resolves, no other view may dispatch this new creation.
// Keep the submitted form identity across a retry from another view. Capturing
// the newer draft on retry would clear its prompt on the older operation's receipt.
const creations = new WeakMap<ScheduleRequest, { preparing: boolean; submitted: ScheduleFormDraft | undefined }>()

async function expiredCreationRefused(request: ScheduleRequest, code: unknown) {
  if (request.action !== 'create' || request.params.calendar?.kind !== 'once' || code !== 'SCHEDULE_NO_FUTURE_OCCURRENCE') return false
  // The connected Host serializes creates and checks the operation before
  // rejecting an expired time. Recheck that operation on the same user RPC
  // route (the execution target may be remote). A missing row alone proves nothing.
  const query = { operationId: request.params.operationId }
  const receipt = validateScheduleRpcResult('schedule.inspect', await api.schedule.inspect(query), query)
  if (receipt.schedule) throw new Error('The Host still has a record for this operation. Check the original request before retrying.')
  return true
}

/** One original UI operation per arrangement/form. Unknown work never blocks other rows. */
export function useScheduleOperation(draftKey: string, accept: (record: ContinuousProgressLoop) => void,
  onConfirmed?: (record: ContinuousProgressLoop, request: ScheduleRequest, current: boolean) => void, entryKey?: string, showPersistenceIssue = true) {
  const pending = useLauncherState(state => scheduleDraftFor(state.drafts[draftKey]?.schedule, entryKey)?.pending)
  const persistenceIssue = useLauncherState(state => !showPersistenceIssue || entryKey ? undefined : state.persistenceIssue)
  const [busyKey, setBusyKey] = useState<string>(), [issue, setIssue] = useState<{ key: string; message: string; rejectedEdit?: ScheduleOccurrenceEdit | undefined }>()
  const alive = useRef(true), flight = useRef<{ key: string } | null>(null), current = useRef(draftKey)
  useLayoutEffect(() => {
    current.current = draftKey
    alive.current = true
    return () => { alive.current = false }
  }, [draftKey])
  const remember = (request: ScheduleRequest) => useLauncherState.getState().setScheduleDraft(draftKey, { pending: request }, entryKey)
  const isCurrent = () => alive.current && current.current === draftKey
  const setError = (message: string | undefined, rejectedEdit?: ScheduleOccurrenceEdit) => {
    if (isCurrent()) setIssue(message ? { key: draftKey, message, rejectedEdit } : undefined)
  }
  // Receipt settlement belongs to the original draft, even when its view has
  // closed. Release the key and the exact submitted form in one store change.
  const finish = (request: ScheduleRequest, submitted?: ScheduleFormDraft) => {
    const state = useLauncherState.getState()
    const draft = state.drafts[draftKey]?.schedule
    if (!sameRequest(scheduleDraftFor(draft, entryKey)?.pending, request)) return false
    const clear = submitted && draft?.form === submitted && request.action === 'create' &&
      (submitted.context ? submitted.prompt + '\n\n' + submitted.context : submitted.prompt) === request.params.prompt
    state.setScheduleDraft(draftKey, { pending: undefined,
      ...(clear && { form: { ...submitted, prompt: '', open: false } }) }, entryKey)
    return true
  }
  async function perform(request: ScheduleRequest): Promise<ContinuousProgressLoop | null> {
    const submitted = request.action === 'create' ? useLauncherState.getState().drafts[draftKey]?.schedule?.form : undefined
    try { await initializeLauncherState() } catch (error) { setError(presentError(error)); return null }
    if (!isCurrent()) return null
    const original = scheduleDraftFor(useLauncherState.getState().drafts[draftKey]?.schedule, entryKey)?.pending
    if (flight.current?.key === draftKey) return null
    if (pending && !sameRequest(original, pending)) return null
    if (original && creations.get(original)?.preparing) return null
    if (original && !sameRequest(original, request)) { setError('An original arrangement request remains unconfirmed. Inspect that request before submitting another.'); return null }
    const token = { key: draftKey }; flight.current = token; setBusyKey(draftKey); setError(undefined)
    if(original)request=original
    try {
      if(!original&&(request.action==='create'||request.action==='subscribe')&&request.params.target&&request.params.inputEpoch===undefined){
        let inputEpoch:string|undefined
        try{inputEpoch=await api.sessions.readInputEpoch(request.params.target.hostId)??undefined}catch{/* Keep this exact original request with missing qualification; never guess or renew it on retry. */}
        if (inputEpoch !== undefined) request = request.action === 'create'
          ? { action: 'create', params: { ...request.params, inputEpoch } }
          : { action: 'subscribe', params: { ...request.params, inputEpoch } }
      }
      if(!isCurrent())return null
      // The same target may also be open in Calendar or a Session. Recheck after
      // the asynchronous input-epoch read before claiming the shared draft.
      const held = scheduleDraftFor(useLauncherState.getState().drafts[draftKey]?.schedule, entryKey)?.pending
      if (held && !sameRequest(held, request)) {
        setError('Another request is pending for this target. Check the original before saving.')
        return null
      }
      const firstSave = !original && request.action === 'create' ? { preparing: true, submitted } : undefined
      if (firstSave) creations.set(request, firstSave)
      try {
        if (!remember(request)) throw new Error('The original request could not be saved on this device.')
        await checkpointLauncherState()
      } catch (failure) {
        if (firstSave && submitted && finish(request)) {
          setError('The request was not sent. Your draft is kept. Review it and save again. ' + presentError(failure))
          return null
        }
        throw failure
      } finally {
        if (firstSave) firstSave.preparing = false
      }
      let receipt
      try {
        receipt = request.action === 'create' ? await api.schedule.create(request.params)
          : request.action === 'subscribe' ? await api.schedule.subscribe(request.params)
            : request.action === 'editOccurrence' ? await api.schedule.editOccurrence(request.params)
              : await api.schedule[request.action](request.params)
      } catch (failure) {
        const code = failure instanceof Error && 'code' in failure ? failure.code : undefined
        const refused = original && request.action !== 'editOccurrence'
          ? await expiredCreationRefused(request, code) : refusedBeforeWrite(request.action, code)
        if (refused && finish(request)) {
          setError(presentError(failure), request.action === 'editOccurrence' ? request.params : undefined)
          if (code === 'SCHEDULE_REVISION_CONFLICT' && 'scheduleId' in request.params && isCurrent()) {
            try {
              const result = await api.schedule.inspect({ scheduleId: request.params.scheduleId })
              if (isCurrent() && result.schedule?.loopId === request.params.scheduleId) accept(result.schedule)
            } catch { /* Keep the refusal visible. A subsequent refresh can recover the arrangement. */ }
          }
          return null
        }
        throw failure
      }
      validateScheduleRpcResult(request.action === 'editOccurrence' ? 'schedule.occurrence.edit' : `schedule.${request.action}`, receipt, request.params)
      if ((request.action === 'create' || request.action === 'subscribe') && !creationSettled(receipt.schedule)) {
        throw new Error('The Host is still preparing this arrangement. Check the original request before retrying.')
      }
      if (request.action === 'create') {
        const creation = creations.get(request)
        if (!finish(request, creation ? creation.submitted : submitted)) return receipt.schedule
        onConfirmed?.(receipt.schedule, request, isCurrent())
        if (isCurrent()) accept(receipt.schedule)
      } else {
        if (isCurrent()) {
          accept(receipt.schedule)
          if (onConfirmed) onConfirmed(receipt.schedule, request, true)
          else if (original?.action === 'editOccurrence') setError('Original edit confirmed. The current arrangement is shown.')
        }
        finish(request)
      }
      return receipt.schedule
    } catch (failure) {
      setError(presentError(failure))
      return null
    }
    finally { if (flight.current === token) { flight.current = null; if (isCurrent()) setBusyKey(undefined) } }
  }
  async function inspect() {
    const request = scheduleDraftFor(useLauncherState.getState().drafts[draftKey]?.schedule, entryKey)?.pending
    if (!request || flight.current?.key === draftKey) return
    const token = { key: draftKey }; flight.current = token; setBusyKey(draftKey)
    try {
      const receipt = await api.schedule.inspect({ operationId: request.params.operationId })
      const sameIdentity = receipt.schedule && (request.action === 'create' || request.action === 'subscribe'
        ? receipt.schedule.creationOperationId === request.params.operationId && matchesScheduleList(receipt.schedule, request.params.mote ? { mote: request.params.mote.target } : { target: request.params.target })
        : receipt.schedule.loopId === request.params.scheduleId)
      if (sameIdentity && isCurrent()) accept(receipt.schedule!)
      if (sameIdentity && request.action === 'editOccurrence' && scheduleMatchesOccurrenceEdit(receipt.occurrenceEdit, request.params)) {
        setError('The original edit was recorded. The current arrangement is shown. Retry to confirm the original save.')
      } else setError(sameIdentity && requestMatches(request, receipt.schedule!)
        ? 'The Host now shows the requested state. The original save receipt is still unconfirmed; retry retains the same operation.'
        : 'The original operation is still unconfirmed. Its request and saved arrangement are kept.')
    } catch (failure) { setError(presentError(failure)) }
    finally { if (flight.current === token) { flight.current = null; if (isCurrent()) setBusyKey(undefined) } }
  }
  const feedback = issue?.key === draftKey ? issue : undefined
  return { pending, busy: busyKey === draftKey, error: feedback?.message ?? persistenceIssue ?? undefined, rejectedEdit: feedback?.rejectedEdit, perform, inspect }
}
