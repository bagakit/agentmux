import { useCallback, useEffect, useRef, useState } from 'react'
import { mintObjectId } from '@agentmux/core/object-id'
import { spaceCloseDecisions, type SpaceClosePrepare, type SpaceCloseReceipt } from '@agentmux/core/space-close'
import type { SourceWorkbenchCloseDestination, SourceWorkbenchCloseLocations, SourceWorkbenchCloseMember } from '../../../shared/source-workbench-close'
import { assertSourceWorkbenchCloseReceipt } from '../../../shared/source-workbench-close'
import { api } from '../lib/api'
import type { WorkbenchProjectionSelection } from '../lib/workbench-projection'
import { useAppStore } from '../store'
import { preparedCloseConfirmation, lastViewCloseCopy } from '../lib/last-view-close-confirmation'
import { AgentOperationConfirmation } from '../components/AgentOperationConfirmation'
import { SelectionField } from '../components/SelectionField'
import { sourceWorkbenchCloseReference } from '../lib/source-workbench-close'
import { inspectSourceWorkbenchClose, outstandingSourceClose } from '../lib/source-workbench-close-background'
import { spaceMountKey } from '../../../shared/space-mount'

type Pending = {
  reviewId: number
  destination: SourceWorkbenchCloseDestination; member: SourceWorkbenchCloseMember; subject: string
  onlyMember?: true
  choices: SourceWorkbenchCloseLocations; selected: string
  request?: SpaceClosePrepare; record?: SpaceCloseReceipt; issue?: string | undefined
  reviewRequired?: boolean
}
const choiceKey = (location: SourceWorkbenchCloseLocations['locations'][number]) => JSON.stringify(location)

function reviewedClose(value: Pending) {
  const record = value.record
  if (value.reviewRequired || record?.phase !== 'prepared' || record.outcome !== 'prepared' || record.diskDurability !== 'confirmed') return
  return record
}

function closeDecisions(record: SpaceCloseReceipt) {
  return { operationId: record.operationId, expectedPlanDigest: record.planDigest, decisions: spaceCloseDecisions(record.plan) }
}

/** Transient review only. The original Source Main owns every plan and effect. */
export function useSourceWorkbenchClose() {
  const [pending, setPending] = useState<Pending | null>(null), [busy, setBusyState] = useState(false)
  const current = useRef<Pending | null>(null)
  const completion = useRef<{ done(applied: boolean): void; waitForReceipt: boolean } | null>(null)
  const nextReview = useRef(0)
  const running = useRef(false)
  const setBusy = useCallback((value: boolean) => { running.current = value; setBusyState(value) }, [])
  useEffect(() => () => { current.current = null; completion.current?.done(false); completion.current = null }, [])
  const update = useCallback((value: Pending | null) => { current.current = value; setPending(value) }, [])
  const releaseReview = useCallback(() => {
    const original = completion.current
    completion.current = null
    update(null)
    setBusy(false)
    if (original?.waitForReceipt) return original.done
    original?.done(false)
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
    const outstanding = outstandingSourceClose({ ...value, prepared: attempt.request })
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
  const requestOriginal = useCallback((original: Pick<Pending, 'destination' | 'member' | 'onlyMember'>, subject: string, waitForReceipt = false): Promise<boolean> => {
    if (completion.current) return Promise.resolve(false)
    const { destination, member } = original
    const completed = new Promise<boolean>(done => { completion.current = { done, waitForReceipt } })
    const initial: Pending = { ...original, subject, reviewId: ++nextReview.current,
      choices: { kind: 'tab-occurrence', locations: [] }, selected: '' }
    update(initial); setBusy(true)
    void api.spaceMounts.call('closeLocations', { ...destination, member }).then(async choices => {
      if (current.current !== initial) return
      if (!choices.locations.length) throw Error('The original workface has no confirmed display position. Open its original Desktop and inspect this same Source; its member and inputs are retained.')
      const value = { ...initial, choices, selected: choices.locations.length === 1 ? choiceKey(choices.locations[0]!) : '' }
      update(value)
      if (choices.locations.length === 1) await prepare(value)
      else setBusy(false)
    }).catch(error => {
      if (current.current === initial) { failed(initial, error); setBusy(false) }
    })
    return completed
  }, [failed, prepare, setBusy, update])
  async function request(reference: WorkbenchProjectionSelection, scope: 'tab' | 'region', subject: string, waitForReceipt = false): Promise<boolean> {
    let original: ReturnType<typeof sourceWorkbenchCloseReference>
    try { original = sourceWorkbenchCloseReference(useAppStore.getState(), reference, scope) }
    catch (error) { useAppStore.getState().reportError(error); return false }
    return original ? requestOriginal(original, subject, waitForReceipt) : false
  }
  async function advanceReview(value: Pending | null) {
    if (!value || current.current !== value || running.current) return
    if (closeApplied(value.record)) { finish(true); return }
    if (value.reviewRequired) { finish(false); return }
    if (!value.request) {
      if (value.selected) { await prepare(value); return }
      if (value.issue) finish(false)
      return
    }
    setBusy(true)
    try {
      const { operation } = await api.spaceMounts.call('close', { ...value.destination, method: 'space.close.inspect', request: { operationId: value.request.operationId } })
      if (current.current !== value) return
      if (!operation) throw Error('The original close operation is not yet confirmed. Keep this same operation and check its original owner.')
      assertSourceWorkbenchCloseReceipt(operation, value.request, value.member, value.onlyMember)
      update({ ...value, record: operation, issue: operation.issue })
      setBusy(false)
    } catch (error) {
      if (current.current === value) { failed(value, error); setBusy(false) }
    }
  }
  // Original receipt IDs live in the original Desktop namespace. Do not borrow
  // same-SID local names, Session facts or drafts for its human confirmation.
  const confirmation = pending?.record ? preparedCloseConfirmation(pending.record, { sessions: [], timelines: {}, agentNames: {} }) : null
  const copy = confirmation ? lastViewCloseCopy(confirmation, pending?.choices.kind === 'region' ? 'split' : 'tab') : null
  const plan = pending && reviewedClose(pending)
  const ready = Boolean(plan)
  const applied = closeApplied(pending?.record)
  const choosing = pending && !pending.request && pending.choices.locations.length > 1
  const terminalEffect = ready && pending?.record?.plan.projection.resources.some(resource => resource.kind === 'session' && resource.control.kind === 'terminal')
  const selectedPosition = pending?.choices.locations.find(location => choiceKey(location) === pending.selected)
  const dialogCopy = {
    title: choosing ? 'Choose the original position' : applied ? 'Original view closed' : pending?.reviewRequired ? 'Original position changed' : ready ? copy?.title ?? 'Close the original workface?' : pending?.request ? 'Original close status' : 'Original position unavailable',
    description: applied ? 'The selected original position was closed. Retained Agent sessions and any other original positions remain available.' : ready ? (copy?.description ?? `Close the selected ${plan?.plan.target.kind === 'region' ? 'split' : 'tab position'}. Any Agent sessions stay available.`) + (terminalEffect ? ' This also stops the original Terminal process shown in this workface.' : '') : pending?.issue ?? (pending?.record ? `Original close is ${pending.record.outcome}. Check its original owner before another close.` : 'Select the exact original display position before closing.'),
    subject: pending?.subject ?? '',
    confirmLabel: applied ? 'Done' : pending?.reviewRequired ? 'Return to workface' : choosing ? 'Review close' : ready ? copy?.confirmLabel ?? 'Close' : pending?.request ? 'Check original status' : 'Done',
    feedback: choosing ? <SelectionField label="Original position" missingOptionLabel="Choose a position" value={pending.selected} options={pending.choices.locations.map(location => ({ value: choiceKey(location), label: `${location.displayWorkspaceId} · ${location.groupId}`, description: `Tab ${location.tabId} · Region ${location.regionId}` }))} onValueChange={selected => update({ ...pending, selected })} /> : pending?.request ? <>
      {selectedPosition ? <p className="confirmation-dialog__description">Original position: {selectedPosition.displayWorkspaceId} · {selectedPosition.groupId}<br />Tab {selectedPosition.tabId}{pending.choices.kind === 'region' ? ` · Region ${selectedPosition.regionId}` : ''}</p> : null}
      <details className="confirmation-dialog__description"><summary>Operation details</summary><p>{pending.request.operationId}</p></details>
    </> : undefined
  }
  const intent = ready ? 'danger' : 'neutral'
  const confirmDisabled = Boolean(choosing && !pending.selected)
  const dialog = pending
    ? <AgentOperationConfirmation key={pending.reviewId} {...dialogCopy} intent={intent} release={releaseReview}
      step={pending.request && plan && !busy ? { kind: 'confirm', decide: () => {
        if (current.current !== pending || running.current || !pending.request) return null
        const sourceName = useAppStore.getState().mountedSpaceObservations[spaceMountKey(pending.destination.reference)]?.snapshot?.scope.space?.name
        return { kind: 'source-close', close: { destination: pending.destination, member: pending.member,
          prepared: pending.request, name: pending.subject, ...(sourceName ? { sourceName } : {}),
          ...(pending.onlyMember ? { onlyMember: true } : {}), apply: closeDecisions(plan) } }
      } } : { kind: 'review', busy, confirmDisabled, applied, advance: () => void advanceReview(pending) }} />
    : null
  return { request, requestOriginal, dialog }
}

function closeApplied(record: SpaceCloseReceipt | undefined): boolean {
  return record?.outcome === 'applied' && record.diskDurability === 'confirmed'
}
