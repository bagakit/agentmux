import type { MoteWorkfaceScope } from './mote-workface'
import type { MoteScheduleThreadPolicy } from '@agentmux/core/schedule-rpc'
import type { ContinuousProgressLoop, ContinuousProgressTarget } from '@agentmux/core/continuous-progress-scheduler'
import type { ScheduleCatalogEntry, ScheduleParamsMap } from '@agentmux/core'
import type { AgentScheduleCheckInPolicy } from '@agentmux/core/schedule'
import { dequal } from 'dequal'

/** Keys are shared with the original Calendar and Session consumers across entry points. */
export function moteScheduleScope({ workspace, topic }: MoteWorkfaceScope) {
  return JSON.stringify([workspace.hostId, workspace.id, workspace.path, topic.id])
}

export function agentScheduleTarget(session: { control: Pick<ContinuousProgressTarget, 'hostId' | 'agentSessionId'>; providerId: string; workspacePath: string }): ContinuousProgressTarget {
  return { hostId: session.control.hostId, agentSessionId: session.control.agentSessionId,
    providerId: session.providerId, workspacePath: session.workspacePath }
}

/** An unsent/frozen UI request, never a schedule or delivery fact. */
export type ScheduleRequest =
  | { action: 'create'; params: ScheduleParamsMap['schedule.create'] }
  | { action: 'subscribe'; params: ScheduleParamsMap['schedule.subscribe'] }
  | { action: 'editOccurrence'; params: ScheduleParamsMap['schedule.occurrence.edit'] }
  | { action: 'pause' | 'resume' | 'cancel'; params: ScheduleParamsMap['schedule.pause'] }
export type ScheduleFormDraft = {
  open: boolean
  timing: 'calendar' | 'afterMs' | 'everyMs'
  kind: 'once' | 'daily' | 'weekly' | 'monthly' | 'yearly'
  timezone: string; time: string; date: string | undefined
  weekday: string; day: string; month: string; fold: 'earlier' | 'later'
  delay: string; delayUnit: 'seconds' | 'minutes' | 'hours'
  prompt: string; displayTitle?: string; checkIn: boolean; checkInPolicy: AgentScheduleCheckInPolicy; context?: string
  target?: ContinuousProgressTarget | undefined
  thread?: MoteScheduleThreadPolicy
}
export type ScheduleSubscriptionDraft = {
  selected?: ScheduleCatalogEntry | undefined
  thread?: MoteScheduleThreadPolicy
  cadence: 'default' | 'daily' | 'weekly' | 'every'
  clock: string
  weekday: number
  minutes: string
  zone: string
}
export type ScheduleCreation = ScheduleParamsMap['schedule.create' | 'schedule.subscribe']
export type SubscriptionEntryDraft = {
  pending?: ScheduleRequest | undefined
  subscriptionForm?: ScheduleSubscriptionDraft | undefined
  unconfirmedCreations?: ScheduleCreation[]
}

export type ScheduleDraft = SubscriptionEntryDraft & {
  form?: ScheduleFormDraft | undefined
  /** The exact form claimed at submission. Survives JSON hydration, never sent to the Host. */
  formOperationId?: string | undefined
  subscriptions?: Record<string, SubscriptionEntryDraft>
}
export const scheduleOccurrenceDraftKey = (record: Pick<ContinuousProgressLoop, 'hostId' | 'loopId'>) =>
  'schedule-occurrence:' + JSON.stringify([record.hostId, record.loopId])

export const scheduleDefinitionKey = ({ pluginId, scheduleId, version, digest }: ScheduleCatalogEntry['reference']) =>
  JSON.stringify([pluginId, scheduleId, version, digest])

/** Include the original single subscription slot with its own definition on read. */
export function subscriptionDrafts(draft: ScheduleDraft | undefined): Record<string, SubscriptionEntryDraft> {
  const entries = { ...draft?.subscriptions }
  const form = draft?.subscriptionForm
  if (form?.selected) {
    const key = scheduleDefinitionKey(form.selected.reference)
    entries[key] = { ...entries[key], subscriptionForm: form }
  }
  const pending = draft?.pending
  if (pending?.action === 'subscribe') {
    const key = scheduleDefinitionKey(pending.params.definition)
    entries[key] = { ...entries[key], pending }
  }
  return entries
}

export function scheduleDraftFor(draft: ScheduleDraft | undefined, entryKey?: string) {
  if (!entryKey || !draft) return draft
  const entry = draft.subscriptions?.[entryKey]
  const pending = draft.pending?.action === 'subscribe' && scheduleDefinitionKey(draft.pending.params.definition) === entryKey ? draft.pending : undefined
  const form = draft.subscriptionForm?.selected && scheduleDefinitionKey(draft.subscriptionForm.selected.reference) === entryKey ? draft.subscriptionForm : undefined
  return pending || form ? { ...entry, ...(pending ? { pending } : {}), ...(form ? { subscriptionForm: form } : {}) } : entry
}

/** Opening or closing the form does not edit the arrangement. */
export function sameScheduleInput(a: ScheduleFormDraft, b: ScheduleFormDraft) {
  return a === b || dequal({ ...a, open: b.open }, b)
}

export function patchScheduleDraft(draft: ScheduleDraft | undefined, patch: Partial<ScheduleDraft>, entryKey?: string): ScheduleDraft {
  if (!entryKey) {
    const next = { ...draft, ...patch }
    // Once edited, even reverting to the submitted values cannot give an old
    // receipt ownership again.
    if (next.formOperationId) {
      const edited = patch.form && draft?.form && !sameScheduleInput(draft.form, patch.form)
      if (next.pending?.params.operationId !== next.formOperationId || !next.form || edited) delete next.formOperationId
    }
    return next
  }
  const subscriptions = subscriptionDrafts(draft)
  const entry = { ...subscriptions[entryKey], ...patch }
  if (entry.subscriptionForm || entry.pending || entry.unconfirmedCreations?.length) subscriptions[entryKey] = entry
  else delete subscriptions[entryKey]
  return { ...draft, ...(draft?.pending?.action === 'subscribe' ? { pending: undefined } : {}),
    ...(draft?.subscriptionForm?.selected ? { subscriptionForm: undefined } : {}), subscriptions }
}
