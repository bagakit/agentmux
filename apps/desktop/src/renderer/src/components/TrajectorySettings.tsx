import { useContext, useEffect, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ContinuousProgressTarget, ScheduleCatalogEntry } from '@agentmux/core'
import { sameMotePreferencesTarget, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { mintObjectId } from '@agentmux/core/object-id'
import { isPersonalTrajectory, parseScheduleRpcParams, validateScheduleRpcResult } from '@agentmux/core/schedule-rpc'
import { automationCalendarTimezone, resolveAutomationPreferences } from '../../../shared/automation-preferences'
import { api } from '../lib/api'
import { useLauncherState } from '../lib/launcher-state'
import { useScheduleOperation, useScheduleRecords } from '../lib/schedule-controller'
import { agentScheduleTarget, type ScheduleSubscriptionDraft } from '../lib/schedule-draft'
import { recoveryPresentation } from '../lib/session-presentation'
import { useAppStore } from '../store'
import { SettingsNavigation } from './SettingsNavigation'
import { ScheduleArrangementRow } from './ScheduleArrangementRow'
import { PreviousScheduleRequests, ScheduleOperationNotice } from './ScheduleOperationNotice'
import { SubscriptionOptions, subscriptionTiming } from './ScheduleSubscriptionOptions'
import { useLocalMoteHomes } from './settings/context/LocalMotePane'

type Home = ReturnType<typeof useLocalMoteHomes>['homes'][number]
type Observer = { target: ContinuousProgressTarget; revision: string }

async function readMain(home: MotePreferencesTarget): Promise<Observer> {
  const { main } = await api.moteDialogue.read({ target: home, kind: 'main' })
  if (!sameMotePreferencesTarget(main.target, home) || main.status !== 'ready' || !main.roleRevision || main.current?.hostId !== 'local')
    throw new Error(main.issue || 'Open this Mote and confirm its local Main conversation.')
  const session = recoveryPresentation(useAppStore.getState().sessions, main.current.hostId, main.current.sessionId)
  if (!session) throw new Error('The original Main session is unavailable. Open this Mote and check again.')
  return { target: agentScheduleTarget(session), revision: main.roleRevision }
}

async function offeredTimeline() {
  const catalog = validateScheduleRpcResult('schedule.catalog', await api.schedule.catalog(), {})
  const entries = catalog.definitions.filter(item => item.source === 'official' && isPersonalTrajectory(item.reference))
  if (entries.length !== 1) throw new Error('The official personal timeline definition is unavailable on this Host.')
  return entries[0]!
}

function MainSchedule({ home }: { home: Home }) {
  const [refresh, setRefresh] = useState(0)
  const [main, setMain] = useState<Observer>()
  const [entry, setEntry] = useState<ScheduleCatalogEntry>()
  const [issue, setIssue] = useState<string>()
  const [formError, setFormError] = useState<string>()
  const [checking, setChecking] = useState(false)
  const alive = useRef(false)
  const [timezone] = useState(() => automationCalendarTimezone(resolveAutomationPreferences(useAppStore.getState().config?.automation)))
  const draftKey = 'personal-timeline:' + home.id
  const draft = useLauncherState(state => state.drafts[draftKey]?.schedule?.subscriptionForm)
  const retained = useLauncherState(state => state.drafts[draftKey]?.schedule?.unconfirmedCreations)
  const schedules = useScheduleRecords(main && { target: main.target }, true)
  const operation = useScheduleOperation(draftKey, schedules.accept)
  const existing = schedules.records.filter(item => !item.moteWork && item.subscription &&
    item.subscription.definition.source === 'official' && isPersonalTrajectory(item.subscription.definition.reference))
  const active = existing.some(item => item.status !== 'stopped')
  const locked = operation.busy || !!operation.pending || checking
  const form: ScheduleSubscriptionDraft = draft ?? { cadence: 'default', clock: '09:00', weekday: 1, minutes: '60', zone: timezone }

  useEffect(() => {
    alive.current = true
    let current = true
    const report = (cause: unknown) => { if (current) setIssue(presentError(cause)) }
    setIssue(undefined)
    void readMain(home.target).then(value => { if (current) setMain(value) }, report)
    void offeredTimeline().then(value => { if (current) setEntry(value) }, report)
    return () => { current = false; alive.current = false }
  }, [home.id, refresh])

  async function subscribe() {
    if (!main || !entry || locked || active || issue || !schedules.complete || home.archived) return
    let params
    try {
      const timing = subscriptionTiming(form)
      params = parseScheduleRpcParams('schedule.subscribe', {
        target: main.target, definition: entry.reference, operationId: mintObjectId(), ...(timing && { timing })
      })
    } catch (cause) { setFormError(presentError(cause)); return }
    setFormError(undefined)
    setChecking(true)
    try {
      const confirmed = await readMain(home.target)
      if (!alive.current) return
      if (JSON.stringify(confirmed) !== JSON.stringify(main)) throw new Error('The Main changed. Refresh and check the intended observer before subscribing.')
      await operation.perform({ action: 'subscribe', params })
    } catch (cause) { if (alive.current) setIssue(presentError(cause)) }
    finally { if (alive.current) setChecking(false) }
  }

  function retry() {
    setMain(undefined); setEntry(undefined); setRefresh(n => n + 1); schedules.refresh()
  }
  return <>
    {main && <p>Local Main · <code>{main.target.agentSessionId}</code></p>}
    {issue || schedules.error ? <div className="trajectory-status" role="alert">
      <p>{issue ?? schedules.error}</p><Button disabled={checking} onClick={retry}>Check again</Button>
    </div> : (!main || !schedules.observed || !entry) && <p role="status">Checking Main and schedules…</p>}
    {existing.length > 0 && <ul className="calendar-schedules__list">{existing.map(item =>
      <ScheduleArrangementRow key={item.loopId} schedule={item} timezone={timezone} now={Date.now()}
        onReceipt={schedules.accept} calendarSummary quickActions />)}</ul>}
    {!active && !operation.pending && !home.archived && main && entry && !issue && schedules.complete &&
      <SubscriptionOptions direct entry={entry} draft={form} error={formError} locked={locked} busy={operation.busy || checking}
        canSubscribe={!locked} onSubmit={() => void subscribe()}
        onChange={patch => useLauncherState.getState().setScheduleDraft(draftKey, { subscriptionForm: { ...form, ...patch } })} />}
    {operation.pending?.action === 'subscribe' && <p>Original request for Main <code>{operation.pending.params.target?.agentSessionId}</code></p>}
    <ScheduleOperationNotice operation={operation} />
    {operation.pending?.action === 'subscribe' && !operation.busy && <div className="trajectory-status">
      <p>The original request may still take effect. A separate subscription may run twice.</p>
      <Button onClick={() => void operation.keepCreation()}>Keep request and configure separately</Button>
    </div>}
    <PreviousScheduleRequests requests={retained} operation={operation} />
  </>
}

export function TrajectorySettings({ initial }: { initial?: MotePreferencesTarget | null | undefined }) {
  const { homes, directory, retry } = useLocalMoteHomes(true)
  const navigation = useContext(SettingsNavigation)
  const [choice, setChoice] = useState<string>()
  const home = choice ? homes.find(item => item.id === choice)
    : initial ? homes.find(item => sameMotePreferencesTarget(initial, item.target)) : undefined
  return <div className="recall-daily-stream trajectory-settings">
    <section className="trajectory-content" aria-label="Timeline settings">
      <h3>Choose an observer</h3>
      <p>The private Main records a third-person account from all context it receives. Later imports and corrections appear under the original event date.</p>
      <label>Local Mote
        <NativeSelect value={home?.id ?? ''} title={home?.path} onChange={event => setChoice(event.target.value)}>
          <option disabled value="">Choose a Mote</option>
          {homes.map(item => <option key={item.id} value={item.id}>{item.name} · {item.path}{item.archived ? ' (archived)' : ''}</option>)}
        </NativeSelect>
      </label>
      {directory.error || !homes.length || (!home && (choice || initial)) ? <div className="trajectory-status" role="status">
        <p>{directory.error ?? (directory.reading ? 'Loading Motes…' : homes.length ? 'The original Mote is unavailable. Choose another observer.' : 'Open a local Mote with a Main conversation first.')}</p>
        {retry && <Button disabled={directory.reading} onClick={retry}>Refresh Motes</Button>}
      </div> : null}
      <p>Subscribing grants no new access. Choose sources and history separately. Revoking access keeps saved reports.</p>
      {navigation ? <div className="trajectory-access">
        <Button onClick={() => navigation.open('context-sources')}>Sources</Button>
        <Button onClick={() => navigation.open('context-access', undefined, home && JSON.stringify({ target: home.target }))}>Access &amp; Permissions</Button>
      </div> : <p>Settings → Human Context → Access &amp; Permissions</p>}
      {home?.archived && <p role="status">Restore this archived Mote before creating a schedule.</p>}
      {home && <MainSchedule key={home.id} home={home} />}
    </section>
  </div>
}
