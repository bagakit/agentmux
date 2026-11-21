import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { ContinuousProgressTarget } from '@agentmux/core'
import { Button } from '@agentmux/client-ui/components/Button'
import { useLauncherState } from '../lib/launcher-state'
import { useScheduleRecords } from '../lib/schedule-controller'
import { useScheduleClock } from '../lib/schedule-clock'
import { scheduleCreatorKey } from '../lib/schedule-sources'
import { ScheduleArrangementRow } from './ScheduleArrangementRow'
import { ScheduleCreateForm } from './ScheduleCreateForm'
import { useAppStore } from '../store'
import { resolveAutomationPreferences, automationCalendarTimezone } from '../../../shared/automation-preferences'

export type CalendarScheduleStatus = 'checking' | 'not-configured' | 'inactive' | 'active' | 'paused' | 'unconfirmed' | 'save-unconfirmed'
type AutomationEditor = 'new' | 'progress' | 'request'
const CreateIcon = semanticIconComponent('action.create')
const EditIcon = semanticIconComponent('action.edit')
const BackIcon = semanticIconComponent('navigation.back')

/** Session and sourced-Idea arrangements share the same rows, form and operation owner. */
export function CalendarScheduleControl({ target, mote, onStatusChange, initialMessage, initialMessageContext, onMessageChange, presented = true, observing = presented, detailsPresented = true, unified, progress, progressForm, progressConfigured }: {
  target?: ContinuousProgressTarget | undefined; mote?: { target: MotePreferencesTarget | null; title: string; path?: string | undefined } | undefined; onStatusChange?: (status: CalendarScheduleStatus) => void
  initialMessage?: string; initialMessageContext?: string; onMessageChange?: (message: string) => void
  presented?: boolean
  observing?: boolean
  /** The source stays mounted; its details start at first use and then remain retained. */
  detailsPresented?: boolean
  unified?: boolean
  progress?: ReactNode
  progressForm?: ReactNode
  progressConfigured?: boolean
}) {
  const draftKey = useMemo(() => 'schedule-create:' + (initialMessageContext ? 'source:' : '') + JSON.stringify(target ?? mote?.target), [target, mote?.target, !!initialMessageContext])
  const [hiddenPersonal, setHiddenPersonal] = useState<string>()
  const personalKey = target && !mote ? scheduleCreatorKey(target) : undefined
  const personalVisible = !personalKey || hiddenPersonal !== personalKey
  const [creationKind, setCreationKind] = useState<'schedule' | 'progress'>('schedule')
  const [opened, setOpened] = useState<{ mode: AutomationEditor; draftKey: string } | null>(null)
  const editor = opened?.draftKey === draftKey ? opened.mode : null
  const createButton = useRef<HTMLButtonElement>(null)
  const editButton = useRef<HTMLButtonElement>(null)
  const requestButton = useRef<HTMLButtonElement>(null)
  const editorHeading = useRef<HTMLHeadingElement>(null)
  const typeName = useId()
  function openEditor(mode: AutomationEditor) {
    setCreationKind(mode === 'progress' ? 'progress' : 'schedule')
    setOpened({ mode, draftKey })
  }
  useEffect(() => {
    if (editor) { editorHeading.current?.focus({ preventScroll: true }); editorHeading.current?.scrollIntoView?.({ block: 'nearest' }) }
  }, [editor])
  function back() {
    setOpened(null)
    requestAnimationFrame(() => {
      const button = editor === 'progress' ? editButton.current : editor === 'request' ? requestButton.current : null
      const restoreFocus = button ?? createButton.current
      restoreFocus?.focus({ preventScroll: true })
    })
  }
  const source = useScheduleRecords(mote ? mote.target ? [{ mote: mote.target }] : [] : target ? [{ target }] : [], observing)
  const now = useScheduleClock(presented)
  const pendingCreation = useLauncherState(state => state.drafts[draftKey]?.schedule?.pending?.action === 'create')
  const status: CalendarScheduleStatus = pendingCreation ? 'save-unconfirmed' : source.error || source.records.some(record => record.lastOutcome === 'unknown')
    ? 'unconfirmed' : !source.observed ? 'checking' : source.records.some(record => record.status === 'active') ? 'active' : source.records.some(record => record.status === 'paused') ? 'paused' : source.records.length ? 'inactive' : 'not-configured'
  useEffect(() => { onStatusChange?.(status) }, [status, onStatusChange])
  function renderArrangements() {
    const timezone = automationCalendarTimezone(resolveAutomationPreferences(useAppStore.getState().config?.automation))
    const visible = personalVisible ? source.records : source.records.filter(record =>
      !record.createdByAgent || scheduleCreatorKey(record.createdByAgent) !== personalKey)
    if (!visible.length) return <p className="continuous-progress-control__help">No visible arrangements.</p>
    return <ol className="calendar-schedules__list">{visible.map(record =>
      <ScheduleArrangementRow key={record.loopId} schedule={record} timezone={timezone} now={now} onReceipt={source.accept} quickActions={!!unified} />)}</ol>
  }
  if (!detailsPresented) return null
  const empty = source.observed && !source.records.length
  return <section className="calendar-schedules" aria-label={unified ? 'Agent automation' : 'Calendar arrangements'} data-schedule-state={status} data-unified={unified || undefined} hidden={!presented}>
    <div className="automation-overview" data-automation-view="overview" hidden={unified && editor !== null}>
      {presented ? <>
        <header className="calendar-schedules__heading"><h3>{unified ? 'Your automations' : 'Arrangements'}</h3>
          {unified ? <button type="button" ref={createButton} className="automation-button automation-button--primary" onClick={() => openEditor('new')}><CreateIcon size={14} aria-hidden="true" />New automation</button>
            : <span>{source.observed ? source.records.length + ' saved' : 'Unconfirmed'}</span>}
        </header>
        {unified && pendingCreation ? <div className="calendar-schedules__notice" role="status">
          <p>Scheduled message save unconfirmed</p>
          <button type="button" ref={requestButton} className="automation-button" onClick={() => openEditor('request')}>Review original request</button>
        </div> : null}
        {source.error ? <div className="calendar-schedules__notice" role="status"><p>{source.error} Last confirmed arrangements and manual input remain available.</p><Button type="button" onClick={source.refresh}>Retry arrangements</Button></div> : null}
        {progress ? <div className="automation-progress-row">{progress}
          {progressConfigured ? <button type="button" ref={editButton} className="automation-button automation-progress-edit" aria-label="Edit continuous progress" onClick={() => openEditor('progress')}><EditIcon size={13} aria-hidden="true" />Edit</button> : null}
        </div> : null}
        {personalKey ? <label className="calendar-schedules__personal-filter">
          <input type="checkbox" checked={personalVisible} onChange={event => setHiddenPersonal(event.target.checked ? undefined : personalKey)} />
          <span>Personal calendar</span>
        </label> : null}
        {source.records.length > 0 && renderArrangements()}
        {empty && !unified && <p className="continuous-progress-control__help automation-empty">{mote ? 'No saved arrangements for this Mote.' : 'No saved arrangements for this Agent.'}</p>}
        {empty && unified && !pendingCreation && !progress && <div className="automation-empty">
          <strong>No automations yet</strong><p className="continuous-progress-control__help">Schedule a message or set up continuous progress.</p>
        </div>}
        {!source.observed && !source.error && <p className="continuous-progress-control__help">Reading arrangements…</p>}
      </> : null}
    </div>
    {unified ? <div className="automation-editor" data-automation-view="editor" hidden={editor === null}>
      <header className="automation-editor__heading"><button type="button" className="automation-button automation-editor__back" aria-label="Back to automations" onClick={back}><BackIcon size={14} aria-hidden="true" /><span>All automations</span></button>
        <h3 ref={editorHeading} tabIndex={-1}>{editor === 'progress' ? 'Edit continuous progress' : editor === 'request' ? 'Original request' : 'New automation'}</h3>
      </header>
      <div className="automation-create__body">
        <fieldset className="automation-choice" aria-label="Automation type" hidden={editor !== 'new'}>
          <legend>Action</legend>
          <label><input type="radio" name={typeName} value="schedule" checked={creationKind === 'schedule'} onChange={() => setCreationKind('schedule')} /><span>Send a message</span></label>
          <label><input type="radio" name={typeName} value="progress" checked={creationKind === 'progress'} onChange={() => setCreationKind('progress')} /><span>{progressConfigured ? 'Continue work · Edit' : 'Continue work'}</span></label>
        </fieldset>
        {editor !== 'request' ? <p className="continuous-progress-control__help">{creationKind === 'schedule' ? 'Sent to this Agent when due and input is available.' : 'Continue after completed work. Busy checks are skipped.'}</p> : null}
        <div hidden={creationKind !== 'schedule'}><ScheduleCreateForm key={draftKey} draftKey={draftKey} target={target} mote={mote} onReceipt={source.accept} records={source.records}
          initialMessage={initialMessage} initialMessageContext={initialMessageContext} onMessageChange={onMessageChange} embedded reviewOriginal={editor === 'request'} /></div>
        <div hidden={creationKind !== 'progress'}>{progressForm}</div>
      </div>
    </div> : <ScheduleCreateForm key={draftKey} draftKey={draftKey} target={target} mote={mote} onReceipt={source.accept} records={source.records}
      initialMessage={initialMessage} initialMessageContext={initialMessageContext} onMessageChange={onMessageChange} />}
  </section>
}
