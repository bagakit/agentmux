import { sameMotePreferencesTarget, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { MoteScheduleThreadChoice } from './MoteScheduleThreadChoice'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { Button } from '@agentmux/client-ui/components/Button'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { mintObjectId } from '@agentmux/core/object-id'
import { parseScheduleRpcParams, validateScheduleRpcResult } from '@agentmux/core/schedule-rpc'
import type { ContinuousProgressLoop, ScheduleCatalogEntry } from '@agentmux/core'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../lib/api'
import { useScheduleOperation } from '../lib/schedule-controller'
import { useLauncherState } from '../lib/launcher-state'
import type { ScheduleSubscriptionDraft } from '../lib/schedule-draft'
import { ScheduleOperationNotice } from './ScheduleOperationNotice'
import { scheduleRuleLabel } from './ScheduleArrangementRow'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import '../styles/mote-calendar-subscriptions.css'

const Close = semanticIconComponent('action.close')
const Schedule = semanticIconComponent('object.schedule')
const Search = semanticIconComponent('action.search')
const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const sourceOptions = [{ value: 'all', text: 'All schedules' }, { value: 'official', text: 'Official' }, { value: 'third-party', text: 'Third-party' }] as const
const key = (value: ScheduleCatalogEntry['reference']) => JSON.stringify([value.pluginId, value.scheduleId, value.version, value.digest])
export function ScheduleSubscriptionDialog({ draftKey, records, mote, timezone, trigger, onClose, onReceipt }: {
  draftKey: string
  records: readonly ContinuousProgressLoop[]
  mote: { target: MotePreferencesTarget | null; title: string; path?: string | undefined }
  timezone: string
  trigger: RefObject<HTMLButtonElement | null>
  onClose(): void
  onReceipt(schedule: ContinuousProgressLoop): void
}) {
  const dialog = useRef<HTMLDivElement>(null)
  const operation = useScheduleOperation(draftKey, onReceipt, () => {
    useLauncherState.getState().setScheduleDraft(draftKey, { subscriptionForm: undefined })
    if (dialog.current?.isConnected) onClose()
  })
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof api.schedule.catalog>>>()
  const [error, setError] = useState<string>()
  const [formError, setFormError] = useState<string>()
  const [refresh, setRefresh] = useState(0)
  const [search, setSearch] = useState('')
  const [sourceFilter, setSourceFilter] = useState<(typeof sourceOptions)[number]['value']>('all')
  const saved = useLauncherState(state => state.drafts[draftKey]?.schedule?.subscriptionForm)
  const [fallback] = useState<ScheduleSubscriptionDraft>(() => ({ thread: 'reuse', cadence: 'default', clock: '09:00', weekday: 1, minutes: '60', zone: timezone }))
  const form = saved ?? fallback
  const { selected, thread = 'reuse', cadence, clock, weekday, minutes, zone } = form
  const update = (patch: Partial<ScheduleSubscriptionDraft>) => useLauncherState.getState().setScheduleDraft(draftKey, { subscriptionForm: { ...form, ...patch } })
  const searchField = useRef<HTMLInputElement>(null)
  const confirmationHeading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    let current = true
    setError(undefined)
    void api.schedule.catalog().then(result => {
      if (current) setCatalog(validateScheduleRpcResult('schedule.catalog', result, {}))
    }).catch(failure => { if (current) setError(presentError(failure)) })
    return () => { current = false }
  }, [refresh])
  useEffect(() => {
    if (selected) confirmationHeading.current?.focus()
    else searchField.current?.focus()
  }, [selected])

  const target = mote.target
  const normalized = search.trim().toLocaleLowerCase()
  const definitions = (catalog?.definitions ?? []).filter(entry => (sourceFilter === 'all' || sourceFilter === entry.source) &&
    (!normalized || [entry.title, entry.description, entry.reference.pluginId].some(value => value.toLocaleLowerCase().includes(normalized))))
  const subscribed = (entry: ScheduleCatalogEntry) => records.some(schedule => schedule.status !== 'stopped' &&
    schedule.subscription && key(schedule.subscription.definition.reference) === key(entry.reference) &&
    target && schedule.moteWork?.kind === 'internal' && sameMotePreferencesTarget(schedule.moteWork.mote, target))

  async function subscribe() {
    if (!target || !selected) return
    const timing = cadence === 'default' ? undefined : cadence === 'every' ? { everyMs: Number(minutes) * 60_000 } :
      { calendar: { kind: cadence, time: clock, timezone: zone, ...(cadence === 'weekly' ? { weekday } : {}),
        policies: { gap: 'skip', fold: 'earlier', monthEnd: 'clamp', overdue: 'latest' } } }
    try {
      const params = parseScheduleRpcParams('schedule.subscribe', { mote: { target, thread }, definition: selected.reference, operationId: mintObjectId(), ...(timing ? { timing } : {}) })
      setFormError(undefined)
      await operation.perform({ action: 'subscribe', params })
    } catch (failure) {
      setFormError(presentError(failure))
    }
  }
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <DocumentOverlayPortal component={Dialog.Portal}>
      <Dialog.Overlay className="dialog-scrim schedule-subscription-dialog__overlay" />
      <Dialog.Content ref={dialog} className="dialog-surface schedule-subscription-dialog" aria-busy={operation.busy}
        onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus({ preventScroll: true }) }}>
        <header className="schedule-subscription-dialog__heading">
          <Dialog.Title>{selected && !operation.pending ? 'Configure subscription' : 'Subscribe to a schedule'}</Dialog.Title>
          <Dialog.Close className="icon-button" aria-label="Close schedule subscriptions"><Close size={16} aria-hidden /></Dialog.Close>
        </header>
        <Dialog.Description className="schedule-subscription-dialog__description">Choose a schedule and how this Mote will organize its work.</Dialog.Description>
        <ScheduleOperationNotice operation={operation} />
        {selected && !operation.pending ? <form className="schedule-subscription-dialog__form" onSubmit={event => { event.preventDefault(); void subscribe() }}>
          <div className="schedule-subscription-dialog__setup">
          <aside className="schedule-subscription-dialog__preview">
            <span className="schedule-subscription-dialog__mark" data-source={selected.source}><Schedule size={19} aria-hidden /></span>
            <h3 ref={confirmationHeading} tabIndex={-1}>{selected.title}</h3>
            <p>{selected.description}</p>
            <small>{selected.source === 'official' ? 'AgentMux' : selected.reference.pluginId} · {selected.reference.version}</small>
            {mote.path ? <details className="schedule-subscription-dialog__scope">
              <summary>Execution directory</summary><code>{mote.path}</code>
            </details> : null}
          </aside>
          <div className="schedule-subscription-dialog__fields">
          <div className="schedule-subscription-dialog__mote"><small>Mote</small><strong>{mote.title}</strong></div>
          {!target ? <p role="status">The original Mote is unconfirmed. You can still browse the catalog.</p> : null}
          <MoteScheduleThreadChoice value={thread} onChange={thread => update({ thread })} />
          <label>Timing<select value={cadence} onChange={event => update({ cadence: event.target.value as typeof cadence })}>
            <option value="default">Default · {scheduleRuleLabel(selected.defaultTiming)}</option>
            <option value="daily">Every day</option><option value="weekly">Every week</option><option value="every">Repeat by interval</option>
          </select></label>
          {cadence === 'every' ? <label>Interval in minutes<input type="number" min="1" step="1" required value={minutes} onChange={event => update({ minutes: event.target.value })} /></label> : null}
          {cadence === 'weekly' ? <label>Weekday<select value={weekday} onChange={event => update({ weekday: Number(event.target.value) })}>
            {weekdays.map((day, index) => <option key={day} value={index + 1}>{day}</option>)}
          </select></label> : null}
          {cadence === 'daily' || cadence === 'weekly' ? <div className="schedule-subscription-dialog__time">
            <label>Time<input type="time" required value={clock} onChange={event => update({ clock: event.target.value })} /></label>
            <label>Time zone<input required value={zone} onChange={event => update({ zone: event.target.value })} /></label>
          </div> : null}
          {formError ? <p role="alert">{formError}</p> : null}
          </div></div>
          <footer><Button type="button" onClick={() => { update({ selected: undefined }); setFormError(undefined) }}>Back</Button>
            <Button type="submit" variant="primary" disabled={!target || operation.busy}>{subscribed(selected) ? 'Add another schedule' : 'Confirm subscription'}</Button>
          </footer>
        </form> : !operation.pending ? <div className="schedule-subscription-dialog__list">
          <div className="schedule-subscription-dialog__search"><Search size={16} aria-hidden />
          <input ref={searchField} type="search" aria-label="Search schedule definitions" placeholder="Search schedules or publishers" value={search} onChange={event => setSearch(event.target.value)} /></div>
          <div className="schedule-subscription-dialog__sources" role="group" aria-label="Schedule sources">
            {sourceOptions.map(source => <button key={source.value} type="button" aria-pressed={sourceFilter === source.value}
              onClick={() => setSourceFilter(source.value)}>{source.text}</button>)}
          </div>
          {error || catalog?.issues.length ? <div role="status">
            {error ? <p>{error}</p> : catalog?.issues.map((issue, index) => <p key={index}>{issue}</p>)}
            <Button type="button" onClick={() => setRefresh(value => value + 1)}>Refresh catalog</Button>
          </div> : null}
          {!catalog && !error ? <p role="status">Reading the schedule catalog…</p> : null}
          {catalog && !definitions.length ? <p>No matching schedules.</p> : null}
          {(['official', 'third-party'] as const).map(source => {
            const entries = definitions.filter(entry => entry.source === source)
            return entries.length ? <section key={source}>
              {sourceFilter === 'all' ? <h3>{source === 'official' ? 'Official' : 'Third-party'}</h3> : null}
              <ul>{entries.map(entry => <li key={key(entry.reference)}>
                <span className="schedule-subscription-dialog__mark" data-source={entry.source}><Schedule size={17} aria-hidden /></span>
                <div><strong>{entry.title}</strong><p>{entry.description}</p>
                  {source === 'third-party' ? <small>{entry.reference.pluginId} · {entry.reference.version}</small> : null}</div>
                <Button type="button" onClick={() => update({ selected: entry, cadence: 'default' })} aria-label={`Subscribe to ${entry.title}`}>{subscribed(entry) ? 'Subscribed' : 'Subscribe'}</Button>
              </li>)}</ul>
            </section> : null
          })}
        </div> : null}
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}
