import { dequal } from 'dequal'
import { parseAgentScheduleTiming } from '@agentmux/core/schedule'
import { sameMotePreferencesTarget, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { Button } from '@agentmux/client-ui/components/Button'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { mintObjectId } from '@agentmux/core/object-id'
import { parseScheduleRpcParams, validateScheduleRpcResult } from '@agentmux/core/schedule-rpc'
import type { ContinuousProgressLoop, ScheduleCatalogEntry, ScheduleCategory } from '@agentmux/core'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../lib/api'
import { useScheduleOperation } from '../lib/schedule-controller'
import { useLauncherState } from '../lib/launcher-state'
import { scheduleDefinitionKey as definitionKey, scheduleDraftFor, subscriptionDrafts, type ScheduleSubscriptionDraft } from '../lib/schedule-draft'
import { PreviousScheduleRequests, ScheduleOperationNotice } from './ScheduleOperationNotice'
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

function SubscriptionOptions({ entry, draft, locked, busy, canSubscribe, error, formRef, onChange, onSubmit }: {
  entry: ScheduleCatalogEntry; draft: ScheduleSubscriptionDraft; locked: boolean; busy: boolean; canSubscribe: boolean; error?: string | undefined
  formRef: RefObject<HTMLFormElement | null>
  onChange(patch: Partial<ScheduleSubscriptionDraft>): void
  onSubmit(): void
}) {
  const { cadence, thread = 'reuse', weekday, clock, zone, minutes } = draft
  return <form ref={formRef} className="schedule-subscription-dialog__options" aria-label={`Customize ${entry.title}`}
    onSubmit={event => { event.preventDefault(); onSubmit() }}>
    {entry.source === 'official' ? <small className="schedule-subscription-dialog__version">Definition v{entry.reference.version}</small> : null}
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
    </fieldset>
    {error ? <p className="schedule-subscription-dialog__field-error" role="alert">{error}</p> : null}
    <Button type="submit" variant="primary" aria-disabled={!canSubscribe || undefined} aria-busy={busy || undefined}>
      {busy ? 'Saving…' : 'Subscribe with these settings'}
    </Button>
  </form>
}

type SubscriptionDialogProps = {
  draftKey: string
  recordsComplete: boolean
  onRefreshRecords(): void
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
}
type EntryProps = Pick<SubscriptionDialogProps, 'draftKey' | 'mote' | 'avatar' | 'care' | 'onManageCare' | 'onReceipt' | 'onView' | 'timezone' | 'recordsComplete'> & {
  entry?: ScheduleCatalogEntry
  entryKey: string
  label: string
  subscribed?: ContinuousProgressLoop[] | undefined
  expanded: boolean
  onExpand(): void
  onAnnounce(message: string): void
  draft?: ScheduleSubscriptionDraft | undefined
}

function SubscriptionRow({ draftKey, entryKey, entry, label, draft, expanded, subscribed, mote, avatar, timezone, care, recordsComplete,
  onManageCare, onReceipt, onView, onExpand, onAnnounce }: EntryProps) {
  const [error, setError] = useState<string>()
  const [selectedId, setSelectedId] = useState<string>()
  const count = subscribed?.length ?? 0
  const original = count === 1 ? subscribed![0] : subscribed?.find(record => record.loopId === selectedId)
  const directSubmit = useRef<HTMLButtonElement>(null)
  const customForm = useRef<HTMLFormElement>(null)
  const savedView = useRef<HTMLButtonElement>(null)
  const focusSavedId = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    if (!focusSavedId.current || original?.loopId !== focusSavedId.current || !savedView.current) return
    focusSavedId.current = undefined
    savedView.current.focus({ preventScroll: true })
  }, [original])
  const saveDraft = (subscriptionForm: ScheduleSubscriptionDraft | undefined) =>
    useLauncherState.getState().setScheduleDraft(draftKey, { subscriptionForm }, entryKey)
  const operation = useScheduleOperation(draftKey, onReceipt, (schedule, request) => {
    if (request.action !== 'subscribe') return
    const active = (customForm.current ?? directSubmit.current)?.ownerDocument.activeElement
    if (active && (directSubmit.current === active || customForm.current?.contains(active))) {
      focusSavedId.current = schedule.loopId
      setSelectedId(schedule.loopId)
    }
    const held = scheduleDraftFor(useLauncherState.getState().drafts[draftKey]?.schedule, entryKey)
    const form = held?.subscriptionForm
    if (form && held.pending?.params.operationId === request.params.operationId &&
        (form.thread ?? 'reuse') === request.params.mote?.thread && dequal(subscriptionTiming(form), request.params.timing)) saveDraft(undefined)
    setError(undefined)
    onAnnounce(`${schedule.subscription?.definition.title ?? label} subscribed.`)
  }, entryKey)
  const retained = useLauncherState(state => scheduleDraftFor(state.drafts[draftKey]?.schedule, entryKey)?.unconfirmedCreations)
  const requests = <>
    <ScheduleOperationNotice operation={operation} />
    {operation.pending?.action === 'subscribe' && !operation.busy && <div className="calendar-schedules__notice">
      <p>The original may still take effect. Subscribing again creates a separate rule.</p>
      <Button type="button" onClick={() => void operation.keepCreation()}>Keep original and subscribe separately</Button>
    </div>}
    <PreviousScheduleRequests requests={retained} operation={operation} />
  </>
  if (!entry) {
    const reference = operation.pending?.action === 'subscribe' ? operation.pending.params.definition : undefined
    return <div className="schedule-subscription-dialog__message" role="group" aria-label={label}>
      <strong>{label}</strong> {reference && <small>{reference.pluginId} · v{reference.version}</small>}
      {requests}
    </div>
  }
  const definition = entry
  const locked = operation.busy || !!operation.pending
  const blocked = !mote.target || locked
  const managed = entry.management === 'mote-heartbeat'
  const defaults: ScheduleSubscriptionDraft = { selected: entry, thread: 'reuse', cadence: 'default', clock: '09:00', weekday: 1, minutes: '60', zone: timezone }
  const options = draft ?? defaults
  const custom = expanded ? subscriptionTiming(options) : undefined
  const parsed = custom ? confirmedPreviewTiming(custom) : undefined
  const invalid = Boolean(custom && !parsed)
  const timing = managed ? care.schedule : expanded ? parsed ?? entry.defaultTiming : count ? original : entry.defaultTiming

  async function subscribe(form?: ScheduleSubscriptionDraft) {
    if (!mote.target || blocked) return
    const timing = subscriptionTiming(form)
    try {
      const params = parseScheduleRpcParams('schedule.subscribe', { mote: { target: mote.target, thread: form?.thread ?? 'reuse' },
        definition: definition.reference, operationId: mintObjectId(), ...(timing ? { timing } : {}) })
      setError(undefined)
      await operation.perform({ action: 'subscribe', params })
    } catch (failure) { setError(presentError(failure)) }
  }
  const addLabel = recordsComplete ? `Subscribe to ${entry.title}` : `Add a new ${entry.title} subscription`
  return <li data-expanded={expanded || undefined} className="schedule-subscription-dialog__entry">
    <div className="schedule-subscription-dialog__row">
      <ScheduleThumbnail entry={entry} timing={timing} avatar={avatar} showTiming={!invalid && !!timing} />
      <div className="schedule-subscription-dialog__summary">
        <div className="schedule-subscription-dialog__name"><h4>{entry.title}</h4>
          {!managed && count ? <span className="schedule-subscription-dialog__subscribed"><Check size={13} aria-hidden />
            {count > 1 ? `${count} subscriptions` : original?.status === 'paused' ? 'Paused' : 'Subscribed'}</span> : null}
        </div><p>{entry.description}</p>
      </div>
      <div className="schedule-subscription-dialog__meta">
        {managed ? <span title={care.detail}>{care.label}</span> : null}
        {invalid ? <span>Check timing</span> : timing ? <span><Schedule size={13} aria-hidden />{scheduleRuleLabel(timing)}</span> : null}
        <span>{entry.source === 'official' ? managed ? `Official · v${entry.reference.version}` : 'Official'
          : `${entry.reference.pluginId} · v${entry.reference.version}`}</span>
      </div>
      <div className="schedule-subscription-dialog__actions">
        {managed ? <Button type="button" aria-label="Manage automatic care" className="schedule-subscription-dialog__view"
          disabled={!mote.target} onClick={event => onManageCare(event.currentTarget)}>Manage</Button> : <>
          <Button type="button" className="schedule-subscription-dialog__options-button" aria-expanded={expanded}
            aria-label={count ? `Add another ${entry.title} subscription` : `Options for ${entry.title}`} disabled={locked}
            onClick={() => { setError(undefined); onExpand() }}>{count ? 'Add another' : 'Options'}<Chevron size={13} aria-hidden /></Button>
          {count > 1 ? <select aria-label={`Choose ${entry.title} subscription`} value={original?.loopId ?? ''}
            onChange={event => setSelectedId(event.currentTarget.value)}>
            <option value="">Choose subscription</option>
            {subscribed!.map(record => <option key={record.loopId} value={record.loopId}>{scheduleRuleLabel(record)} · {record.loopId}</option>)}
          </select> : null}
          {count ? <Button ref={savedView} type="button" className="schedule-subscription-dialog__view" disabled={!original}
            aria-label={`View ${entry.title} subscription`} onClick={() => original && onView(original)}>View</Button> : !expanded ?
            <Button ref={directSubmit} type="button" className="schedule-subscription-dialog__subscribe" disabled={!mote.target}
              aria-disabled={locked || undefined} aria-label={addLabel}
              onClick={() => void subscribe()} aria-busy={operation.busy || undefined}>{operation.busy ? 'Saving…' : recordsComplete ? 'Subscribe' : 'Add new'}</Button> : null}
        </>}
      </div>
    </div>
    {expanded && !managed ? <SubscriptionOptions entry={entry} draft={options} locked={locked} busy={operation.busy} canSubscribe={!blocked}
      error={error} formRef={customForm} onChange={patch => saveDraft({ ...options, ...patch })} onSubmit={() => void subscribe(options)} /> : null}
    {error && !expanded ? <p className="schedule-subscription-dialog__field-error" role="alert">{error}</p> : null}
    {requests}
  </li>
}

export function ScheduleSubscriptionDialog({ draftKey, records, mote, avatar, timezone, trigger, care, onManageCare, onClose, onReceipt, onView,
  recordsComplete, onRefreshRecords }: SubscriptionDialogProps) {
  const searchField = useRef<HTMLInputElement>(null)
  const viewing = useRef(false)
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof api.schedule.catalog>>>()
  const [catalogError, setCatalogError] = useState<string>()
  const [refresh, setRefresh] = useState(0)
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState<ScheduleCategory | 'all'>('all')
  const [announcement, setAnnouncement] = useState('')
  const stored = useLauncherState(state => state.drafts[draftKey]?.schedule)
  const persistenceIssue = useLauncherState(state => state.persistenceIssue)
  const drafts = useMemo(() => subscriptionDrafts(stored), [stored])
  const [expanded, setExpanded] = useState<string | null>()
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
  const noMatches = Boolean(catalog && !groups.length)
  const visible = new Set(groups.flatMap(group => group.entries.map(entry => definitionKey(entry.reference))))
  const hidden = Object.entries(drafts).filter(([key, value]) =>
    (value.pending?.action === 'subscribe' || value.unconfirmedCreations?.length) && !visible.has(key))
  function view(record: ContinuousProgressLoop) { viewing.current = true; onView(record) }
  function row(key: string, label: string, entry?: ScheduleCatalogEntry) {
    return <SubscriptionRow key={key} entryKey={key} label={label} {...(entry ? { entry } : {})} subscribed={subscriptions.get(key)}
      draftKey={draftKey} mote={mote} avatar={avatar} timezone={timezone} care={care} recordsComplete={recordsComplete}
      draft={drafts[key]?.subscriptionForm} expanded={expanded === key} onExpand={() => setExpanded(expanded === key ? null : key)}
      onManageCare={onManageCare} onReceipt={onReceipt} onView={view} onAnnounce={message => {
        setAnnouncement(message)
        setExpanded(previous => previous === key ? null : previous)
      }} />
  }

  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <DocumentOverlayPortal component={Dialog.Portal}>
      <Dialog.Overlay className="dialog-scrim schedule-subscription-dialog__overlay" />
      <Dialog.Content className="dialog-surface schedule-subscription-dialog"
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
          {!target ? <p className="schedule-subscription-dialog__message" role="status">This Mote could not be confirmed. Reopen its Calendar to subscribe.</p> : null}
          {persistenceIssue ? <p className="schedule-subscription-dialog__message" role="status">{persistenceIssue}</p> : null}
          {!recordsComplete ? <div className="schedule-subscription-dialog__message" role="status">
            Existing subscriptions are unconfirmed. <Button type="button" onClick={onRefreshRecords}>Check subscriptions</Button>
          </div> : null}
          {hidden.map(([key, draft]) => row(key, draft.subscriptionForm?.selected?.title ??
            (draft.pending?.action === 'subscribe' ? draft.pending.params.definition.scheduleId : key)))}
          {catalogError || catalog?.issues.length ? <div className="schedule-subscription-dialog__message" role="status">
            {catalogError ? <p>{catalogError}</p> : catalog?.issues.map(issue => <p key={issue}>{issue}</p>)}
            <Button type="button" onClick={() => setRefresh(value => value + 1)}>Refresh catalog</Button>
          </div> : null}
          {!catalog && !catalogError ? <p className="schedule-subscription-dialog__message" role="status">Loading schedules…</p> : null}
          <p className={noMatches ? 'schedule-subscription-dialog__message' : 'schedule-subscription-dialog__announcement'}
            role="status">{noMatches ? 'No matching schedules.' : announcement}</p>
          {groups.map(({ value, label, entries }) => (
            <section key={value} className="schedule-subscription-dialog__group">
              {selected === 'all' ? <h3>{label}</h3> : null}
              <ul>
                {entries.map(entry => row(definitionKey(entry.reference), entry.title, entry))}
              </ul>
            </section>
          ))}
        </div>
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}
