import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { dequal } from 'dequal'
import type { AutomationAgentScope, ContinuousProgressLoop } from '@agentmux/core/continuous-progress-scheduler'
import type { ScheduleParamsMap } from '@agentmux/core'
import { matchesScheduleList, type MoteScheduleScope, type ScheduleOccurrenceEdit, scheduleMatchesCreation, scheduleMatchesOccurrenceEdit, scheduleMatchesSubscription, validateScheduleRpcResult } from '@agentmux/core/schedule-rpc'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from './api'
import { useLauncherState, checkpointLauncherState, initializeLauncherState } from './launcher-state'
import { scheduleDraftFor, type ScheduleCreation, type ScheduleRequest } from './schedule-draft'
import { claimAutomationPreparation } from './automation-preparation'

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

const scheduleChanges = new Set<() => void>()
export function observeScheduleChanges(listener: () => void) {
  scheduleChanges.add(listener)
  return () => { scheduleChanges.delete(listener) }
}

function notifyScheduleChange() {
  for (const changed of scheduleChanges) changed()
}

/** A manual or conflict read can discover another client's change on the connected Host. */
export async function inspectOriginalSchedule(scheduleId: string) {
  const query = { scheduleId }
  const receipt = validateScheduleRpcResult('schedule.inspect', await api.schedule.inspect(query), query)
  if (receipt.schedule) notifyScheduleChange()
  return receipt
}

/** One original UI operation per arrangement/form. Unknown work never blocks other rows. */
export function useScheduleOperation(draftKey: string, accept: (record: ContinuousProgressLoop) => void,
  onConfirmed?: (record: ContinuousProgressLoop, request: ScheduleRequest, current: boolean) => void, entryKey?: string, showPersistenceIssue = true) {
  const pending = useLauncherState(state => scheduleDraftFor(state.drafts[draftKey]?.schedule, entryKey)?.pending)
  const preparationKey = entryKey ? JSON.stringify([draftKey, entryKey]) : draftKey
  const persistenceIssue = useLauncherState(state => !showPersistenceIssue || entryKey ? undefined : state.persistenceIssue)
  const [busyKey, setBusyKey] = useState<string>(), [issue, setIssue] = useState<{
    key: string; operationId: string | undefined; message: string; rejectedEdit?: ScheduleOccurrenceEdit | undefined
  }>()
  const alive = useRef(true), flight = useRef<{ key: string; operationId?: string; cancelPreparation?: () => void } | null>(null), current = useRef(draftKey)
  const operationId = pending?.params.operationId
  useLayoutEffect(() => {
    if (flight.current?.operationId && flight.current.operationId !== operationId) {
      flight.current = null
      setBusyKey(undefined)
    }
    setIssue(previous => previous?.operationId === operationId ? previous : undefined)
  }, [operationId])
  useLayoutEffect(() => {
    current.current = draftKey
    alive.current = true
    return () => {
      alive.current = false
      flight.current?.cancelPreparation?.()
      flight.current = null
    }
  }, [draftKey])
  const isCurrent = () => alive.current && current.current === draftKey
  const currentPending = () => scheduleDraftFor(useLauncherState.getState().drafts[draftKey]?.schedule, entryKey)?.pending
  const setError = (message: string | undefined, rejectedEdit?: ScheduleOccurrenceEdit) => {
    if (isCurrent()) setIssue(message ? { key: draftKey, operationId: currentPending()?.params.operationId, message, rejectedEdit } : undefined)
  }
  // Receipt settlement belongs to the original draft, even when its view has
  // closed. Release the key and the exact submitted form in one store change.
  const finish = (request: ScheduleRequest, created = false) => {
    const state = useLauncherState.getState()
    const draft = state.drafts[draftKey]?.schedule
    const entry = scheduleDraftFor(draft, entryKey)
    if (!sameRequest(entry?.pending, request)) {
      const retained = entry?.unconfirmedCreations
      if (created && retained?.some(item => item.operationId === request.params.operationId)) {
        state.setScheduleDraft(draftKey, { unconfirmedCreations: retained.filter(item => item.operationId !== request.params.operationId) }, entryKey)
        return 'retained'
      }
      return false
    }
    const submitted = created && draft?.formOperationId === request.params.operationId && draft.form
    // Only sourced forms must suppress a frozen initial message on reopen.
    // A completed ordinary form must not seed the next message or repeat rule.
    state.setScheduleDraft(draftKey, { pending: undefined,
      ...(submitted && { form: submitted.context ? { ...submitted, prompt: '', displayTitle: '', open: false } : undefined }) }, entryKey)
    return created && !submitted && draft?.form ? 'edited' : 'current'
  }
  async function perform(request: ScheduleRequest): Promise<ContinuousProgressLoop | null> {
    if (flight.current?.key === draftKey) return null
    const release = claimAutomationPreparation(preparationKey)
    if (!release) {
      setError('This request is already being prepared in another view. Check the original before saving again.')
      return null
    }
    const token: NonNullable<typeof flight.current> = { key: draftKey, cancelPreparation: release }
    flight.current = token
    setBusyKey(draftKey)
    setError(undefined)
    try {
      const submitted = request.action === 'create' ? useLauncherState.getState().drafts[draftKey]?.schedule?.form : undefined
      await initializeLauncherState()
      if (!isCurrent() || flight.current !== token) return null
      const hydrated = useLauncherState.getState().drafts[draftKey]?.schedule
      const original = scheduleDraftFor(hydrated, entryKey)?.pending
      if (pending && !sameRequest(original, pending)) return null
      if (original && !sameRequest(original, request)) { setError('An original arrangement request remains unconfirmed. Inspect that request before submitting another.'); return null }
      if (!original && submitted && submitted !== hydrated?.form) {
        setError('The saved arrangement draft was restored. Review its contents before saving.')
        return null
      }
      if (original) request = original
      if (!original && (request.action === 'create' || request.action === 'subscribe') && request.params.inputEpoch === undefined) {
        const hostId = request.params.mote ? request.params.mote.target.expectedResource.hostId : request.params.target.hostId
        let inputEpoch: string | undefined
        try { inputEpoch = await api.sessions.readInputEpoch(hostId) ?? undefined }
        catch { /* Keep the original missing qualification. Never guess or renew it on retry. */ }
        if (inputEpoch !== undefined) request = request.action === 'create'
          ? { action: 'create', params: { ...request.params, inputEpoch } }
          : { action: 'subscribe', params: { ...request.params, inputEpoch } }
      }
      if (!isCurrent() || flight.current !== token) return null
      const state = useLauncherState.getState()
      const draft = state.drafts[draftKey]?.schedule
      const held = scheduleDraftFor(draft, entryKey)?.pending
      if (held && (!original || !sameRequest(held, request))) {
        setError('Another request is pending for this target. Check the original before saving.')
        return null
      }
      const firstSave = !original
      const operationId = request.params.operationId
      delete token.cancelPreparation
      try {
        const claim = firstSave && submitted && draft?.form === submitted
        if (!state.setScheduleDraft(draftKey, { pending: request, ...(claim && { formOperationId: operationId }) }, entryKey)) {
          throw new Error('The original request could not be saved on this device.')
        }
        await checkpointLauncherState()
      } catch (failure) {
        // A failed retry checkpoint says nothing about the original dispatch.
        if (firstSave && finish(request)) {
          setError('The request was not sent. Review it and try again. ' + presentError(failure))
          return null
        }
        throw failure
      }
      release()
      if (!sameRequest(currentPending(), request)) return null
      token.operationId = operationId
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
              const { schedule } = await inspectOriginalSchedule(request.params.scheduleId)
              if (isCurrent() && schedule) accept(schedule)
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
      if (request.action === 'create' || request.action === 'subscribe' && !sameRequest(currentPending(), request)) {
        const settlement = finish(request, true)
        if (!settlement) return receipt.schedule
        if (settlement === 'current' || settlement === 'edited' && !isCurrent()) onConfirmed?.(receipt.schedule, request, isCurrent())
        else if (settlement === 'edited') setError('The original arrangement was saved. Your later edits are kept.')
        if (isCurrent()) accept(receipt.schedule)
      } else {
        // Another view may already have confirmed this operation and released the editor.
        if (!sameRequest(currentPending(), request)) return receipt.schedule
        if (isCurrent()) {
          accept(receipt.schedule)
          if (onConfirmed) onConfirmed(receipt.schedule, request, true)
          else if (original?.action === 'editOccurrence') setError('Original edit confirmed. The current arrangement is shown.')
        }
        if (!finish(request)) return receipt.schedule
      }
      notifyScheduleChange()
      return receipt.schedule
    } catch (failure) {
      if (flight.current === token && (!token.operationId || sameRequest(currentPending(), request))) setError(presentError(failure))
      return null
    }
    finally {
      release()
      if (flight.current === token) { flight.current = null; if (isCurrent()) setBusyKey(undefined) }
    }
  }
  async function keepCreation(onKept?: () => void) {
    if (!pending || flight.current) return
    const state = useLauncherState.getState()
    const draft = scheduleDraftFor(state.drafts[draftKey]?.schedule, entryKey)
    const original = draft?.pending
    if (!draft || !original || !sameRequest(original, pending) || (original.action !== 'create' && original.action !== 'subscribe')) return
    const release = claimAutomationPreparation(preparationKey)
    if (!release) {
      setError('The original request is still being saved. Check it before editing separately.')
      return
    }
    try {
      setError(undefined)
      if (!state.setScheduleDraft(draftKey, {
        pending: undefined, unconfirmedCreations: [...(draft.unconfirmedCreations ?? []), original.params]
      }, entryKey)) return
      onKept?.()
      await checkpointLauncherState()
    } catch (failure) { setError(presentError(failure)) }
    finally { release() }
  }
  async function inspectSaved(previous: ScheduleCreation) {
    const retained = () => scheduleDraftFor(useLauncherState.getState().drafts[draftKey]?.schedule, entryKey)
      ?.unconfirmedCreations?.includes(previous)
    if (!retained()) return
    const request: ScheduleRequest = 'definition' in previous
      ? { action: 'subscribe', params: previous } : { action: 'create', params: previous }
    const { schedule } = await api.schedule.inspect({ operationId: previous.operationId })
    if (!retained()) return
    if (!schedule || !requestMatches(request, schedule)) return 'The original save is still unconfirmed. No request was repeated.'
    notifyScheduleChange()
    if (isCurrent()) accept(schedule)
    return 'The Host has a matching arrangement. No request was repeated.'
  }
  async function inspect() {
    const request = currentPending()
    if (!request || flight.current?.key === draftKey) return
    const token = { key: draftKey, operationId: request.params.operationId }
    flight.current = token; setBusyKey(draftKey)
    try {
      const receipt = await api.schedule.inspect({ operationId: request.params.operationId })
      const sameIdentity = receipt.schedule && (request.action === 'create'
        ? scheduleMatchesCreation(receipt.schedule, request.params)
        : request.action === 'subscribe' ? scheduleMatchesSubscription(receipt.schedule, request.params)
          : receipt.schedule.loopId === request.params.scheduleId)
      const matched = sameIdentity && (request.action === 'editOccurrence'
        ? scheduleMatchesOccurrenceEdit(receipt.occurrenceEdit, request.params) : requestMatches(request, receipt.schedule!))
      if (matched) notifyScheduleChange()
      if (flight.current !== token) return
      if (sameIdentity && isCurrent()) accept(receipt.schedule!)
      if (matched && request.action === 'editOccurrence') {
        setError('The original edit was recorded. The current arrangement is shown. Retry to confirm the original save.')
      } else setError(matched
        ? 'The Host now shows the requested state. The original save receipt is still unconfirmed; retry retains the same operation.'
        : 'The original operation is still unconfirmed. Its request and saved arrangement are kept.')
    } catch (failure) { if (flight.current === token) setError(presentError(failure)) }
    finally { if (flight.current === token) { flight.current = null; if (isCurrent()) setBusyKey(undefined) } }
  }
  const feedback = issue?.key === draftKey ? issue : undefined
  return { pending, busy: busyKey === draftKey, error: feedback?.message ?? persistenceIssue ?? undefined, rejectedEdit: feedback?.rejectedEdit, perform, inspect, inspectSaved, keepCreation }
}
