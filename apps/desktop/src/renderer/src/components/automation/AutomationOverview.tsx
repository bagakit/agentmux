import { type ReactElement, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { AutomationWorkbench } from '@agentmux/client-ui/automation'
import '@agentmux/client-ui/automation/styles.css'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { Row } from '@agentmux/automation'
import { automationHomeRef, type ContinuousProgressLoop } from '@agentmux/core/continuous-progress-scheduler'
import { AGENTMUX_CONTROL_SCHEMA_VERSION } from '@agentmux/core/control'
import { mintObjectId } from '@agentmux/core/object-id'
import { api } from '../../lib/api'
import { useAppStore } from '../../store'
import { ScheduleArrangementRow } from '../ScheduleArrangementRow'
import { ContinuousProgressControl } from '../ContinuousProgressControl'
import { useLocalMoteHomes } from '../settings/context/LocalMotePane'
import { DocumentOverlayPortal } from '../WindowOverlayHost'
import { AutomationAgentLink } from './AutomationAgentLink'
import { ResolvedAgentAvatar } from '../AgentAvatar'
import { AgentTarget, agentLabels, agentReference, useAutomationAgents } from './automation-agents'
import { SavedFilters, useSavedFilterEditor } from './SavedFilters'
import { CreateArrangement } from './CreateArrangement'
import { TeamCalendar, TeamRuleFacts, useTeamCalendar } from './TeamCalendar'
import { automationOrigin, automationSession, calendarPageMatches, useAutomationDirectory } from './use-automation-directory'

function matchesDestination(row: Row, record: ContinuousProgressLoop) {
  const hostId = record.hostId === 'local' ? row.ref.hostId : record.hostId
  if (row.targetHostId !== undefined && hostId !== row.targetHostId) return false
  if (record.moteWork) return row.target.kind === 'mote' && row.target.id === automationHomeRef(record.moteWork.mote.spaceId)
  if (record.targetAgentId) return row.target.kind === 'agent' && row.target.id === record.targetAgentId
  return row.target.kind === 'legacy' && row.target.id === record.agentSessionId
}

function OriginalSchedule({ row, scheduleId }: { row: Row; scheduleId: string }) {
  const [record, set] = useState<ContinuousProgressLoop | null>()
  const [issue, fail] = useState('')
  const owner = row.ref.hostId
  useEffect(() => {
    let live = true
    const source = automationOrigin(row.ref)
    if (owner !== 'local' && !source?.runtimeId) {
      fail('The original schedule is unconfirmed. Refresh the original Host.')
      return
    }
    void api.schedule.inspect({ scheduleId }, source).then(({ schedule }) => {
      if (live) set(schedule)
    }, error => { if (live) fail(presentError(error)) })
    return () => { live = false }
  }, [scheduleId, owner, row.ref])
  if (record === undefined) return <p role="status">{issue || 'Checking the original schedule…'}</p>
  if (!record || record.loopId !== scheduleId || !matchesDestination(row, record))
    return <p role="status">The original schedule or its destination is unconfirmed. Refresh the original Host and select the rule again.</p>
  if (owner !== 'local' || record.managedSource || record.taskSource?.kind === 'goal') return <>
    <p className="continuous-progress-control__prompt">{record.prompt}</p>
    <p role="note">{record.managedSource ? 'Manage this heartbeat in the original Mote.' :
      'Use the original Host for edits. Eligible schedules can also be paused or resumed from the selection.'}</p>
  </>
  return <ol className="calendar-schedules__list"><ScheduleArrangementRow schedule={record} quickActions
    now={Date.now()} timezone={Intl.DateTimeFormat().resolvedOptions().timeZone} onReceipt={set} /></ol>
}

type Home = ReturnType<typeof useLocalMoteHomes>['homes'][number]
type HomeIndex = ReadonlyMap<string, Home | undefined>
function indexHomes(homes: readonly Home[]): HomeIndex {
  const index = new Map<string, Home | undefined>()
  for (const home of homes) {
    const key = automationHomeRef(home.target.spaceId)
    index.set(key, index.has(key) ? undefined : home)
  }
  return index
}

function exactHome(homes: HomeIndex, row: Row) {
  if (row.ref.hostId !== 'local' || !row.homeRef) return
  return homes.get(row.homeRef)
}

function Original({ row, homes, onOpenHooks, onExit }: {
  row: Row; homes: HomeIndex; onOpenHooks(field: string): void; onExit(): void
}) {
  const session = useAppStore(s => automationSession(s.sessions, row))
  const [issue, fail] = useState('')
  const { ref } = row
  const home = exactHome(homes, row)
  const goalId = row.goalId
  async function openGoal(id: string) {
    try {
      const result = await useAppStore.getState().executeControl({ schemaVersion: AGENTMUX_CONTROL_SCHEMA_VERSION,
        requestId: mintObjectId(), operation: 'focus', target: { kind: 'goal', goalId: id }, inputPolicy: 'preserve' })
      if (result.operation === 'focus' && result.navigation.state === 'rejected') fail(result.issues.map(i => i.message).join(' '))
      else onExit()
    } catch (error) { fail(presentError(error)) }
  }
  return <>
    <p className="automation-origin">{row.target.label} · {ref.hostId}</p>
    {goalId && ref.hostId === 'local'
      ? <button className="automation-button" onClick={() => void openGoal(goalId)}>Open original Goal</button>
      : ref.kind === 'schedule' ? <OriginalSchedule row={row} scheduleId={ref.scheduleId} />
      : (ref.kind === 'event' || ref.kind === 'recording') && home
      ? <button className="automation-button" onClick={() => {
        try { onOpenHooks(JSON.stringify({ target: home.target, subscriptionId: ref.subscriptionId })) }
        catch (error) { fail(presentError(error)) }
      }}>Open event settings · {home.name}</button>
      : ref.kind === 'progress' && session && ref.hostId === 'local' && !goalId
      ? <ContinuousProgressControl session={session} targetName={row.target.label} selectedRule={ref} />
      : <p role="status">The original target is unavailable in this window. Check it on {ref.hostId}. No target was substituted.</p>}
    {issue && <p role="status">{issue}</p>}
  </>
}

export function AutomationOverview({ onClose, onBack, onOpenHooks, onNavigate = onClose }: {
  onNavigate?(): void; onClose(): void; onBack: (() => void) | undefined; onOpenHooks(field: string): void
}) {
  const calendar = useTeamCalendar()
  const filterEditor = useSavedFilterEditor()
  const { window } = calendar
  const { hosts, batch, refresh, rename, naming, more, historyIssue } = useAutomationDirectory(window)
  const [saved, showSaved] = useState('')
  const [destination, preselect] = useState<Row>()
  const [editor, open] = useState<Row | 'create'>()
  const { homes: localHomes } = useLocalMoteHomes(hosts.some(h => h.hostId === 'local' && h.page?.rows.some(row => row.homeRef)))
  const homes = useMemo(() => indexHomes(localHomes), [localHomes])
  const references = useMemo(() => hosts.flatMap(host => host.page?.rows.flatMap(row => agentReference(row) ?? []) ?? []), [hosts])
  const identify = useAutomationAgents(references)
  const labelFor = useMemo(() => agentLabels(hosts, identify), [hosts, identify])
  const views = useMemo(() => {
    return hosts.map(host => !host.page ? host : ({ ...host, calendarUnavailable: !calendarPageMatches(host.page, window), page: { ...host.page,
      rows: host.page.rows.map(row => {
        // An event's Home owns the subscription, not necessarily its destination.
        // A previous range remains useful for managing rules, never for counting this period.
        if (row.occurrences && !calendarPageMatches(host.page!, window)) row = { ...row, occurrences: undefined }
        const label = row.target.kind === 'mote' ? exactHome(homes, row)?.name : labelFor(row)?.label
        return label ? { ...row, target: { ...row.target, label } } : row
      }) } }))
  }, [hosts, homes, labelFor, window])
  const renderTarget = useMemo(() => (row: Row) => {
    const target = labelFor(row)
    return target && <AgentTarget agent={target.agent} mark={target.mark} />
  }, [labelFor])
  const [unavailable, setUnavailable] = useState('')
  const agentLink = useMemo(() => (row: Row, { filter, tabIndex }: { filter?: ReactElement; tabIndex?: number } = {}) => {
    if (row.target.kind !== 'agent' && row.target.kind !== 'legacy') return
    const agent = labelFor(row)?.agent
    if (!filter && !agent?.presentationId) return
    const ref = agentReference(row)
    const identity = JSON.stringify([row.ref.hostId, automationOrigin(row.ref)?.runtimeId, ref?.hostId, ref?.agentSessionId, filter ? null : agent?.presentationId])
    return <AutomationAgentLink key={identity} row={row} id={agent?.presentationId} filter={filter} tabIndex={tabIndex} onNavigate={onNavigate} onUnavailable={setUnavailable}>
      {agent && <ResolvedAgentAvatar label={agent.name} providerId={agent.providerId} executorId={agent.executorId}
        appearance={agent.appearance} size={filter ? 18 : 14} />}
      {!filter && <span>{row.target.label}</span>}
    </AutomationAgentLink>
  }, [labelFor, onNavigate])
  const targetAction = useMemo(() => (row: Row, filter: ReactElement) => agentLink(row, { filter }), [agentLink])
  useLayoutEffect(() => {
    if (editor && editor !== 'create' && !hosts.some(host => host.hostId === editor.ref.hostId && host.page)) open(undefined)
  }, [editor, hosts])
  return <>
    {saved && <div className="automation-result" role="status">{saved} <button className="automation-button" onClick={() => showSaved('')}>Dismiss</button></div>}
    {historyIssue && <p role="status">Batch history unavailable · {historyIssue}</p>}
    <AutomationWorkbench hosts={views} onRename={rename} naming={naming} renderTarget={renderTarget} renderTargetAction={targetAction} renderAgentLink={agentLink} batch={batch} onCreate={target => { preselect(target); showSaved(''); open('create') }} onManage={open}
      renderSavedFilters={props => <SavedFilters {...props} editor={filterEditor} />}
      calendarTimeZone={calendar.zone} renderCalendar={props => <TeamCalendar {...props} agentLink={agentLink} calendar={calendar} />}
      renderDetail={(row, slot) => <TeamRuleFacts agentLink={agentLink} row={row} slot={slot} zone={calendar.zone} />}
      onClose={onClose} onBack={onBack} onRefresh={refresh} onMore={more} />
    {unavailable && <div role="status" className="automation-result automation-location-issue">
      <span>The original location for {unavailable} is unconfirmed. Refresh and try again.</span>
      <button className="automation-button" onClick={() => { refresh(); setUnavailable('') }}>Refresh</button>
      <button className="automation-button" onClick={() => setUnavailable('')}>Dismiss</button>
    </div>}
    {editor && <Dialog.Root open onOpenChange={value => { if (!value) open(undefined) }}>
      <DocumentOverlayPortal component={Dialog.Portal}>
        <Dialog.Overlay className="dialog-scrim" />
        <Dialog.Content className="dialog-surface automation-window" data-mode="session" aria-describedby={undefined}>
          <div className="automation-window__target">
            <header><Dialog.Title>{editor === 'create' ? 'Schedule message' : editor.title}</Dialog.Title>
              <Dialog.Close className="automation-button">Back</Dialog.Close></header>
            <div className="automation-window__body">
              {editor === 'create' ? <CreateArrangement
                initialAgent={destination?.target.kind === 'agent' && destination.ref.hostId === 'local' && destination.currentAgentSessionId
                  ? automationSession(useAppStore.getState().sessions, destination) : undefined}
                initialHome={destination?.target.kind === 'mote' ? exactHome(homes, destination)?.id : undefined}
                onSaved={() => { showSaved('Message scheduled.'); open(undefined) }}
                onLateSaved={destination => showSaved('Message scheduled for ' + destination + '.')} />
                : <Original row={editor} homes={homes} onExit={onClose} onOpenHooks={onOpenHooks} />}
            </div>
          </div>
        </Dialog.Content>
      </DocumentOverlayPortal>
    </Dialog.Root>}
  </>
}
