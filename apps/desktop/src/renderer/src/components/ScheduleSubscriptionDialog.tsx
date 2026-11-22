import { parseAgentScheduleTiming } from '@agentmux/core/schedule'
import { sameMotePreferencesTarget, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { Button } from '@agentmux/client-ui/components/Button'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { mintObjectId } from '@agentmux/core/object-id'
import { parseScheduleRpcParams, validateScheduleRpcResult } from '@agentmux/core/schedule-rpc'
import type { ContinuousProgressLoop, ScheduleCatalogEntry, ScheduleCategory } from '@agentmux/core'
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../lib/api'
import { useScheduleOperation } from '../lib/schedule-controller'
import { useLauncherState } from '../lib/launcher-state'
import type { ScheduleSubscriptionDraft } from '../lib/schedule-draft'
import { ScheduleOperationNotice } from './ScheduleOperationNotice'
import { scheduleRuleLabel } from './ScheduleArrangementRow'
import { ScheduleThumbnail } from './ScheduleThumbnail'
import { BrandIcon } from './BrandIcon'
import { MoteScheduleThreadChoice } from './MoteScheduleThreadChoice'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import '../styles/mote-calendar-subscriptions.css'

const Close = semanticIconComponent('action.close')
const Search = semanticIconComponent('action.search')
const Chevron = semanticIconComponent('navigation.down')
const Check = semanticIconComponent('status.completed')
const Schedule = semanticIconComponent('object.schedule')
const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const categories = [
  { value: 'general', label: 'General' },
  { value: 'agentmux', label: 'AgentMux' },
  { value: 'scenario', label: 'Scenarios' }
] as const satisfies readonly { value: ScheduleCategory; label: string }[]
const categoryOf = (entry: ScheduleCatalogEntry) => entry.category ?? (entry.source === 'official' ? 'general' : 'scenario')
const definitionKey = ({ pluginId, scheduleId, version, digest }: ScheduleCatalogEntry['reference']) =>
  JSON.stringify([pluginId, scheduleId, version, digest])

function subscriptionTiming(draft?: ScheduleSubscriptionDraft) {
  if (!draft || draft.cadence === 'default') return undefined
  const { cadence, clock, zone, weekday, minutes } = draft
  return cadence === 'every' ? { everyMs: Number(minutes) * 60_000 } : {
    calendar: { kind: cadence, time: clock, timezone: zone, ...(cadence === 'weekly' ? { weekday } : {}),
      policies: { gap: 'skip', fold: 'earlier', monthEnd: 'clamp', overdue: 'latest' } }
  }
}

function confirmedPreviewTiming(timing: NonNullable<ReturnType<typeof subscriptionTiming>>) {
  try { return parseAgentScheduleTiming(timing) }
  catch { return undefined }
}

function SubscriptionOptions({ entry, draft, locked, busy, canSubscribe, error, onChange, onSubmit }: {
  entry: ScheduleCatalogEntry; draft: ScheduleSubscriptionDraft; locked: boolean; busy: boolean; canSubscribe: boolean; error?: string | undefined
  onChange(patch: Partial<ScheduleSubscriptionDraft>): void
  onSubmit(): void
}) {
  const { cadence, thread = 'reuse', weekday, clock, zone, minutes } = draft
  return <form className="schedule-subscription-dialog__options" aria-label={`Customize ${entry.title}`}
    onSubmit={event => { event.preventDefault(); onSubmit() }}>
    <fieldset disabled={locked}>
      <div className="schedule-subscription-dialog__fields">
        <label>Repeat
          <select aria-label="Repeat frequency" value={cadence} onChange={event => onChange({ cadence: event.currentTarget.value as typeof cadence })}>
            <option value="default">{scheduleRuleLabel(entry.defaultTiming)} (default)</option>
            <option value="daily">Daily at a set time</option><option value="weekly">Weekly at a set time</option>
            <option value="every">Fixed interval</option>
          </select>
        </label>
        <MoteScheduleThreadChoice value={thread} onChange={thread => onChange({ thread })} />
        {cadence === 'weekly' ? <label className="schedule-subscription-dialog__weekday">Day of week<select value={weekday}
          onChange={event => onChange({ weekday: Number(event.currentTarget.value) })}>
          {weekdays.map((day, index) => <option key={day} value={index + 1}>{day}</option>)}
        </select></label> : null}
        {cadence === 'every' ? <label>Interval (minutes)<input type="number" min="1" step="1" required value={minutes}
          onChange={event => onChange({ minutes: event.currentTarget.value })} /></label> : null}
        {cadence === 'daily' || cadence === 'weekly' ? <div className="schedule-subscription-dialog__time">
          <label>Time<input type="time" required value={clock} onChange={event => onChange({ clock: event.currentTarget.value })} /></label>
          <label>Time zone<input required value={zone} onChange={event => onChange({ zone: event.currentTarget.value })} /></label>
        </div> : null}
      </div>
      {error ? <p className="schedule-subscription-dialog__field-error" role="alert">{error}</p> : null}
      <Button type="submit" variant="primary" disabled={!canSubscribe}>{busy ? 'Saving…' : 'Subscribe with these settings'}</Button>
    </fieldset>
  </form>
}

export function ScheduleSubscriptionDialog({ draftKey, records, mote, avatar, timezone, trigger, care, onManageCare, onClose, onReceipt, onView }: {
  draftKey: string
  records: readonly ContinuousProgressLoop[]
  mote: { target: MotePreferencesTarget | null; title: string }
  avatar?: ReactNode
  timezone: string
  trigger: RefObject<HTMLButtonElement | null>
  care: { label: string; detail: string; schedule?: ContinuousProgressLoop }
  onManageCare(control: HTMLButtonElement): void
  onClose(): void
  onReceipt(schedule: ContinuousProgressLoop): void
  onView(schedule: ContinuousProgressLoop): void
}) {
  const searchField = useRef<HTMLInputElement>(null)
  const viewing = useRef(false)
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof api.schedule.catalog>>>()
  const [catalogError, setCatalogError] = useState<string>()
  const [formError, setFormError] = useState<{ key: string; message: string }>()
  const [refresh, setRefresh] = useState(0)
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState<ScheduleCategory | 'all'>('all')
  const [announcement, setAnnouncement] = useState('')
  const saved = useLauncherState(state => state.drafts[draftKey]?.schedule?.subscriptionForm)
  const defaults: ScheduleSubscriptionDraft = { thread: 'reuse', cadence: 'default', clock: '09:00', weekday: 1, minutes: '60', zone: timezone }
  const saveDraft = (draft: ScheduleSubscriptionDraft | undefined) =>
    useLauncherState.getState().setScheduleDraft(draftKey, { subscriptionForm: draft })
  const operation = useScheduleOperation(draftKey, onReceipt, (schedule, request) => {
    if (request.action !== 'subscribe') return
    const held = useLauncherState.getState().drafts[draftKey]?.schedule?.subscriptionForm
    if (held?.selected && definitionKey(held.selected.reference) === definitionKey(request.params.definition)) saveDraft(undefined)
    setAnnouncement(`${schedule.subscription?.definition.title ?? 'Schedule'} subscribed.`)
  })

  useEffect(() => {
    let current = true
    setCatalogError(undefined)
    void api.schedule.catalog().then(result => {
      if (current) setCatalog(validateScheduleRpcResult('schedule.catalog', result, {}))
    }).catch(failure => { if (current) setCatalogError(presentError(failure)) })
    return () => { current = false }
  }, [refresh])

  const target = mote.target
  const subscriptions = useMemo(() => {
    const confirmed = new Map<string, ContinuousProgressLoop[]>()
    if (!target) return confirmed
    for (const record of records) {
      if (record.status === 'stopped' || !record.subscription || record.moteWork?.kind !== 'internal' ||
          !sameMotePreferencesTarget(record.moteWork.mote, target)) continue
      const key = definitionKey(record.subscription.definition.reference)
      const held = confirmed.get(key)
      if (held) held.push(record)
      else confirmed.set(key, [record])
    }
    return confirmed
  }, [records, target])
  const normalized = search.trim().toLocaleLowerCase()
  const definitions = catalog?.definitions ?? []
  const available = categories.filter(({ value }) => definitions.some(entry => categoryOf(entry) === value))
  const selected = available.some(({ value }) => value === category) ? category : 'all'
  const groups = available.filter(({ value }) => selected === 'all' || value === selected).map(({ value, label }) => ({
    value, label, entries: definitions.filter(entry => categoryOf(entry) === value &&
      (!normalized || [entry.title, entry.description, entry.reference.pluginId].some(text => text.toLocaleLowerCase().includes(normalized))))
  })).filter(group => group.entries.length)
  const locked = operation.busy || !!operation.pending
  const blocked = !target || locked
  const pendingDefinition = operation.pending?.action === 'subscribe' ? operation.pending.params.definition : undefined

  async function subscribe(entry: ScheduleCatalogEntry, draft?: ScheduleSubscriptionDraft) {
    if (!target || blocked) return
    const timing = subscriptionTiming(draft)
    try {
      const params = parseScheduleRpcParams('schedule.subscribe', { mote: { target, thread: draft?.thread ?? 'reuse' },
        definition: entry.reference, operationId: mintObjectId(), ...(timing ? { timing } : {}) })
      setAnnouncement('')
      setFormError(undefined)
      await operation.perform({ action: 'subscribe', params })
    } catch (failure) {
      setFormError({ key: definitionKey(entry.reference), message: presentError(failure) })
    }
  }

  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <DocumentOverlayPortal component={Dialog.Portal}>
      <Dialog.Overlay className="dialog-scrim schedule-subscription-dialog__overlay" />
      <Dialog.Content className="dialog-surface schedule-subscription-dialog" aria-busy={operation.busy}
        onOpenAutoFocus={event => { event.preventDefault(); searchField.current?.focus() }}
        onCloseAutoFocus={event => { event.preventDefault(); if (!viewing.current) trigger.current?.focus({ preventScroll: true }) }}>
        <header className="schedule-subscription-dialog__heading">
          <span className="schedule-subscription-dialog__symbol"><BrandIcon size={32} /></span>
          <div>
            <Dialog.Title>Subscribe to schedules</Dialog.Title>
            <Dialog.Description>For <strong>{mote.title}</strong> · New subscriptions reuse a dedicated thread by default.</Dialog.Description>
          </div>
          <Dialog.Close className="icon-button" aria-label="Close schedule subscriptions"><Close size={17} aria-hidden /></Dialog.Close>
        </header>

        <div className="schedule-subscription-dialog__toolbar">
          <label className="schedule-subscription-dialog__search">
            <Search size={16} aria-hidden />
            <input ref={searchField} type="search" aria-label="Search schedules" placeholder="Search schedules" value={search}
              onChange={event => {
                const next = event.currentTarget.value
                if (!search.trim() && next.trim()) setCategory('all')
                setSearch(next)
              }} />
          </label>
          {available.length > 1 ? <div className="schedule-subscription-dialog__categories" role="group" aria-label="Schedule category">
            <button type="button" aria-pressed={selected === 'all'} onClick={() => setCategory('all')}>All</button>
            {available.map(({ value, label }) => <button key={value} type="button" aria-pressed={selected === value}
              onClick={() => setCategory(value)}>{label}</button>)}
          </div> : null}
        </div>

        <div className="schedule-subscription-dialog__body">
          <span className="schedule-subscription-dialog__announcement" role="status">{announcement}</span>
          {!target ? <p className="schedule-subscription-dialog__message" role="status">This Mote could not be confirmed. Reopen its Calendar to subscribe.</p> : null}
          {!operation.busy ? <ScheduleOperationNotice operation={operation} /> : null}
          {catalogError || catalog?.issues.length ? <div className="schedule-subscription-dialog__message" role="status">
            {catalogError ? <p>{catalogError}</p> : catalog?.issues.map(issue => <p key={issue}>{issue}</p>)}
            <Button type="button" onClick={() => setRefresh(value => value + 1)}>Refresh catalog</Button>
          </div> : null}
          {!catalog && !catalogError ? <p className="schedule-subscription-dialog__message" role="status">Loading schedules…</p> : null}
          {catalog && !groups.length ? <p className="schedule-subscription-dialog__message">No matching schedules.</p> : null}
          {groups.map(({ value, label, entries }) => (
            <section key={value} className="schedule-subscription-dialog__group">
              {selected === 'all' ? <h3>{label}</h3> : null}
              <ul>
                {entries.map(entry => {
                  const key = definitionKey(entry.reference)
                  const managed = entry.management === 'mote-heartbeat'
                  const subscribed = subscriptions.get(key)
                  const original = subscribed?.at(-1)
                  const count = subscribed?.length ?? 0
                  const expanded = !managed && saved?.selected && definitionKey(saved.selected.reference) === key
                  const error = formError?.key === key ? formError.message : undefined
                  const saving = operation.busy && pendingDefinition && definitionKey(pendingDefinition) === key
                  const draftTiming = expanded && saved ? subscriptionTiming(saved) : undefined
                  const parsed = draftTiming ? confirmedPreviewTiming(draftTiming) : undefined
                  const timing = parsed ?? (managed ? care.schedule : original) ?? entry.defaultTiming
                  return <li key={key} data-expanded={expanded || undefined} className="schedule-subscription-dialog__entry">
                    <div className="schedule-subscription-dialog__row">
                      <ScheduleThumbnail entry={entry} timing={timing} avatar={avatar} />
                      <div className="schedule-subscription-dialog__summary">
                        <div className="schedule-subscription-dialog__name">
                          <h4>{entry.title}</h4>
                          {managed ? null : original ? <span className="schedule-subscription-dialog__subscribed"><Check size={13} aria-hidden />{count > 1 ? `${count} subscriptions` : original.status === 'paused' ? 'Paused' : 'Subscribed'}</span> : null}
                        </div>
                        <p>{entry.description}</p>
                      </div>
                      <div className="schedule-subscription-dialog__meta">
                        {managed ? <span title={care.detail}>{care.label}</span> : null}
                        {!managed || care.schedule ? <span><Schedule size={13} aria-hidden />{scheduleRuleLabel(timing)}</span> : null}
                        {entry.source === 'third-party' ? <span>{entry.reference.pluginId} · v{entry.reference.version}</span> : null}
                      </div>
                      <div className="schedule-subscription-dialog__actions">
                        {managed ? <Button type="button" aria-label="Manage automatic care" className="schedule-subscription-dialog__view"
                          disabled={!target} onClick={event => onManageCare(event.currentTarget)}>Manage</Button> : <>
                        <Button type="button" className="schedule-subscription-dialog__options-button" aria-expanded={Boolean(expanded)}
                          aria-label={original ? `Add another ${entry.title} subscription` : `Options for ${entry.title}`} disabled={locked} onClick={() => {
                            setFormError(undefined)
                            saveDraft(expanded ? undefined : { ...defaults, selected: entry })
                          }}>{original ? 'Add another' : 'Options'}<Chevron size={13} aria-hidden /></Button>
                        {original ? <Button type="button" className="schedule-subscription-dialog__view" aria-label={`View ${entry.title} subscription`} title={count > 1 ? 'View the latest subscription' : undefined}
                          onClick={() => { viewing.current = true; onView(original) }}>View</Button> : !expanded ?
                          <Button type="button" className="schedule-subscription-dialog__subscribe" disabled={blocked} aria-label={`Subscribe to ${entry.title}`}
                            onClick={() => void subscribe(entry)} aria-busy={saving || undefined}>{saving ? 'Saving…' : 'Subscribe'}</Button> : null}
                        </>}
                      </div>
                    </div>
                    {expanded && saved ? <SubscriptionOptions entry={entry} draft={saved} locked={locked} busy={operation.busy} canSubscribe={!blocked} error={error}
                      onChange={patch => saveDraft({ ...saved, ...patch })} onSubmit={() => void subscribe(entry, saved)} /> : null}
                    {error && !expanded ? <p className="schedule-subscription-dialog__field-error" role="alert">{error}</p> : null}
                  </li>
                })}
              </ul>
            </section>
          ))}
        </div>
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}
