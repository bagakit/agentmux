import { useCallback, useEffect, useRef, useState } from 'react'
import { mintObjectId } from '@agentmux/core/object-id'
import { spaceCloseDecisions, type SpaceClosePrepare, type SpaceCloseReceipt } from '@agentmux/core/space-close'
import type { SourceWorkbenchCloseDestination, SourceWorkbenchCloseLocations, SourceWorkbenchCloseMember } from '../../../shared/source-workbench-close'
import { assertSourceWorkbenchCloseReceipt } from '../../../shared/source-workbench-close'
import { api } from '../lib/api'
import type { WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { useAppStore } from '../store'
import { preparedCloseConfirmation, lastViewCloseCopy } from '../lib/last-view-close-confirmation'
import { ConfirmationDialog } from '../components/ConfirmationDialog'
import { AgentOperationConfirmation } from '../components/AgentOperationConfirmation'
import { SelectionField } from '../components/SelectionField'
import { sourceWorkbenchCloseReference } from '../lib/source-workbench-close'
import { inspectSourceWorkbenchClose, outstandingSourceClose } from '../lib/source-workbench-close-background'

type Pending = {
  reviewId: number
  destination: SourceWorkbenchCloseDestination; member: SourceWorkbenchCloseMember; subject: string
  onlyMember?: true; background: boolean
  choices: SourceWorkbenchCloseLocations; selected: string
  request?: SpaceClosePrepare; record?: SpaceCloseReceipt; issue?: string | undefined
  applied?: boolean; submitted?: boolean; reviewRequired?: boolean
}
const choiceKey = (location: SourceWorkbenchCloseLocations['locations'][number]) => JSON.stringify(location)

function reviewedClose(value: Pending) {
  const record = value.record
  if (value.applied || value.submitted || value.reviewRequired || record?.phase !== 'prepared' || record.diskDurability !== 'confirmed') return
  return record
}

function closeDecisions(record: SpaceCloseReceipt) {
  return { operationId: record.operationId, expectedPlanDigest: record.planDigest, decisions: spaceCloseDecisions(record.plan) }
}

/** Transient review only. The original Source Main owns every plan and effect. */
export function useSourceWorkbenchClose() {
  const [pending, setPending] = useState<Pending | null>(null), [busy, setBusyState] = useState(false)
  const current = useRef<Pending | null>(null), resolve = useRef<((applied: boolean) => void) | null>(null)
  const nextReview = useRef(0)
  const running = useRef(false)
  const setBusy = useCallback((value: boolean) => { running.current = value; setBusyState(value) }, [])
  useEffect(() => () => { current.current = null; const done = resolve.current; resolve.current = null; done?.(false) }, [])
  const update = useCallback((value: Pending | null) => { current.current = value; setPending(value) }, [])
  const releaseReview = useCallback(() => {
    const done = resolve.current
    resolve.current = null
    update(null)
    setBusy(false)
    return done ?? undefined
  }, [update, setBusy])
  const finish = (applied: boolean) => releaseReview()?.(applied)
  const failed = useCallback((value: Pending, error: unknown) => {
    const issue = error instanceof Error ? error.message : String(error)
    update({ ...value, issue, reviewRequired: Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'SOURCE_CLOSE_REVIEW_REQUIRED') })
    useAppStore.getState().reportError(new Error(`Original close ${value.request?.operationId ?? 'position lookup'} on ${value.destination.hostId}: ${issue}. Keep the original operation; no close was replayed.`), { kind: 'indeterminate' })
  }, [update])
  const prepare = useCallback(async (value: Pending) => {
    const location = value.choices.locations.find(location => choiceKey(location) === value.selected)
    if (!location) return
    const target = value.choices.kind === 'region' ? { kind: 'region' as const, ...location }
      : { kind: 'tab-occurrence' as const, displayWorkspaceId: location.displayWorkspaceId, groupId: location.groupId, tabId: location.tabId }
    const attempt = { ...value, request: { operationId: mintObjectId(), target, keepAgentSessions: true }, issue: undefined }
    const outstanding = attempt.background ? outstandingSourceClose({ destination: attempt.destination, prepared: attempt.request }) : undefined
    if (outstanding) {
      releaseReview()?.(false)
      void inspectSourceWorkbenchClose(outstanding)
      return
    }
    update(attempt); setBusy(true)
    try {
      const { operation } = await api.spaceMounts.call('close', { ...attempt.destination, method: 'space.close.prepare', request: attempt.request, member: attempt.member })
      if (current.current !== attempt) return
      if (!operation) throw Error('The original owner returned no close plan.')
      assertSourceWorkbenchCloseReceipt(operation, attempt.request, attempt.member, attempt.onlyMember)
      update({ ...attempt, record: operation })
      setBusy(false)
    } catch (error) {
      if (current.current === attempt) { failed(attempt, error); setBusy(false) }
    }
  }, [failed, releaseReview, setBusy, update])
  const requestOriginal = useCallback(async (original: Pick<Pending, 'destination' | 'member' | 'onlyMember'>, subject: string): Promise<boolean> => {
    if (resolve.current) return false
    const { destination, member } = original
    const completed = new Promise<boolean>(done => { resolve.current = done })
    const initial: Pending = { ...original, subject, reviewId: ++nextReview.current, background: useAppStore.getState().mainSurface === 'agents',
      choices: { kind: 'tab-occurrence', locations: [] }, selected: '' }
    update(initial); setBusy(true)
    try {
      const choices = await api.spaceMounts.call('closeLocations', { ...destination, member })
      if (current.current !== initial) return await completed
      if (!choices.locations.length) throw Error('The original workface has no confirmed display position. Open its original Desktop and inspect this same Source; its member and inputs are retained.')
      const value = { ...initial, choices, selected: choices.locations.length === 1 ? choiceKey(choices.locations[0]!) : '' }
      update(value)
      if (choices.locations.length === 1) await prepare(value)
      else setBusy(false)
    } catch (error) {
      if (current.current === initial) { failed(initial, error); setBusy(false) }
    }
    return await completed
  }, [failed, prepare, setBusy, update])
  async function request(reference: WorkbenchProjectionSelection, scope: 'tab' | 'region', subject: string): Promise<boolean> {
    let original: ReturnType<typeof sourceWorkbenchCloseReference>
    try { original = sourceWorkbenchCloseReference(useAppStore.getState(), reference, scope) }
    catch (error) { useAppStore.getState().reportError(error); return false }
    return original ? requestOriginal(original, subject) : false
  }
  async function advanceReview(value: Pending | null) {
    if (!value || current.current !== value || running.current) return
    if (value.applied) { finish(true); return }
    if (value.reviewRequired) { finish(false); return }
    if (!value.request) {
      if (value.selected) { await prepare(value); return }
      if (value.issue) finish(false)
      return
    }
    // A Focus review can only reach apply through AgentOperationConfirmation.
    const record = value.background ? undefined : reviewedClose(value)
    const apply = record && closeDecisions(record)
    const review = apply ? { ...value, submitted: true } : value
    if (apply) update(review)
    setBusy(true)
    try {
      const { operation } = apply
        ? await api.spaceMounts.call('close', { ...value.destination, method: 'space.close.apply', request: apply })
        : await api.spaceMounts.call('close', { ...value.destination, method: 'space.close.inspect', request: { operationId: value.request.operationId } })
      if (current.current !== review) return
      if (!operation) throw Error('The original close operation is not yet confirmed. Keep this same operation and check its original owner.')
      assertSourceWorkbenchCloseReceipt(operation, value.request, value.member, value.onlyMember)
      update({ ...value, submitted: operation.phase !== 'prepared', record: operation, applied: operation.outcome === 'applied' && operation.diskDurability === 'confirmed', issue: operation.issue })
      setBusy(false)
    } catch (error) {
      if (current.current === review) { failed({ ...value, submitted: Boolean(apply || value.submitted) }, error); setBusy(false) }
    }
  }
  // Original receipt IDs live in the original Desktop namespace. Do not borrow
  // same-SID local names, Session facts or drafts for its human confirmation.
  const confirmation = pending?.record ? preparedCloseConfirmation(pending.record, { sessions: [], timelines: {}, agentNames: {} }) : null
  const copy = confirmation ? lastViewCloseCopy(confirmation, pending?.choices.kind === 'region' ? 'split' : 'tab') : null
  const plan = pending && reviewedClose(pending)
  const ready = Boolean(plan)
  const choosing = pending && !pending.request && pending.choices.locations.length > 1
  const terminalEffect = ready && pending?.record?.plan.projection.resources.some(resource => resource.kind === 'session' && resource.control.kind === 'terminal')
  const selectedPosition = pending?.choices.locations.find(location => choiceKey(location) === pending.selected)
  const dialogCopy = {
    title: choosing ? 'Choose the original position' : pending?.applied ? 'Original view closed' : pending?.reviewRequired ? 'Original position changed' : ready ? copy?.title ?? 'Close the original workface?' : pending?.request ? 'Original close status' : 'Original position unavailable',
    description: pending?.applied ? 'The selected original position was closed. Retained Agent sessions and any other original positions remain available.' : ready ? (copy?.description ?? 'Review and close the selected original workface.') + (terminalEffect ? ' This also stops the original Terminal process shown in this workface.' : '') : pending?.issue ?? (pending?.record ? `Original close is ${pending.record.outcome}. Check its original owner before another close.` : 'Select the exact original display position before closing.'),
    subject: pending?.subject ?? '',
    confirmLabel: pending?.applied ? 'Done' : pending?.reviewRequired ? 'Return to workface' : choosing ? 'Review close' : ready ? copy?.confirmLabel ?? 'Close' : pending?.request ? 'Check original status' : 'Done',
    feedback: choosing ? <SelectionField label="Original position" missingOptionLabel="Choose a position" value={pending.selected} options={pending.choices.locations.map(location => ({ value: choiceKey(location), label: `${location.displayWorkspaceId} · ${location.groupId}`, description: `Tab ${location.tabId} · Region ${location.regionId}` }))} onValueChange={selected => update({ ...pending, selected })} /> : pending?.request ? <>
      {selectedPosition ? <p className="confirmation-dialog__description">Original position: {selectedPosition.displayWorkspaceId} · {selectedPosition.groupId}<br />Tab {selectedPosition.tabId}{pending.choices.kind === 'region' ? ` · Region ${selectedPosition.regionId}` : ''}</p> : null}
      <details className="confirmation-dialog__description"><summary>Operation details</summary><p>{pending.request.operationId}</p></details>
    </> : undefined
  }
  const intent = choosing || pending?.applied ? 'neutral' : 'danger'
  const confirmDisabled = Boolean(choosing && !pending.selected)
  const dialog = pending?.background
    ? <AgentOperationConfirmation key={pending.reviewId} {...dialogCopy} intent={intent} release={releaseReview}
      step={pending.request && plan && !busy ? { kind: 'confirm', decide: () => {
        if (current.current !== pending || running.current || !pending.request) return null
        return { kind: 'source-close', close: { destination: pending.destination, member: pending.member,
          prepared: pending.request, name: pending.subject, ...(pending.onlyMember ? { onlyMember: true } : {}), apply: closeDecisions(plan) } }
      } } : { kind: 'review', busy, confirmDisabled, applied: pending.applied === true, advance: () => void advanceReview(pending) }} />
    : <ConfirmationDialog {...dialogCopy} open={pending !== null} busy={busy}
      confirmDisabled={confirmDisabled} intent={intent}
      onCancel={() => { if (!busy) finish(Boolean(pending?.applied)) }}
      onConfirm={() => void advanceReview(pending)} />
  return { request, requestOriginal, dialog, busy }
}
