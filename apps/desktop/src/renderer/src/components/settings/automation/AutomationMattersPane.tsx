import { useEffect, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { NativeSelect } from '@agentmux/client-ui/input'
import { presentError } from '@agentmux/client-ui/error-presentation'
import type { AutomationMatter as Matter, AutomationMatterFilter as Filter, AutomationMatterPage,
  AutomationMatterPlan as Plan, AutomationMatterRequest } from '@agentmux/core'
import { api } from '../../../lib/api'
import { forGrant, isTransientContextError, readContext } from '../../../lib/context-observation'
import { hookLabels } from '../../../lib/mote-automation'
import { ContextSyncStatus } from '../../ContextSyncStatus'
import type { SettingsPaneProps } from '../settings-catalog'
import { LocalMotePane, type Home } from '../context/LocalMotePane'
import { conversationLabel, GrantTarget } from '../context/ContextConversation'
import { includeSaved, missingCommitments, moment, PlanFields, PlanSummary, stages, validateDraft } from './MatterPlan'
import { AutomationOwner } from './AutomationOwner'
import { activityStatus } from './HookActivity'
import './automation-matters.css'

const filters = {
  active: 'Active follow-ups', review: 'Needs review', promises: 'Open commitments', overdue: 'Overdue commitments',
  ...stages, all: 'All follow-ups'
} satisfies Record<Filter, string>
type Draft = { base: Matter; plan: Plan }
type Session = { draft?: Draft; saving?: number; error?: string; saved?: { message: string } }
type Target = Home & { id: string }
type BoardProps = Pick<SettingsPaneProps, 'active' | 'onNavigate'> & {
  home: Target; session: Session; update(value: Session): void
  commit(row: Matter, change: NonNullable<AutomationMatterRequest['change']>): void
}

function Origin({ home, row, onNavigate }: Pick<BoardProps, 'home' | 'onNavigate'> & { row: Matter }) {
  return <details className="matter-origin">
    <summary>{hookLabels[row.event]} · {row.source && <><bdi>{conversationLabel(row.source, row.displayName)}</bdi> · </>}
      <span>{activityStatus[row.status]}</span></summary>
    <p>First event #{row.receiptId} <time>{moment(row.at)}</time> · Latest receipt #{row.latestReceiptId} <time>{moment(row.latestAt)}</time></p>
    <p>{row.observingUntil ? <>Observation until <time>{moment(row.observingUntil)}</time>.</> : 'No observation window reported.'}
      {' '}Watching for updates does not close the plan.</p>
    {row.source && <GrantTarget name={home.name} source={row.source} displayName={row.displayName} />}
    <p>Subscription <code>{row.subscriptionId}</code></p>
    <Button aria-label={'View source rules for ' + (row.displayName || hookLabels[row.event]) + ' · #' + row.receiptId}
      onClick={() => onNavigate('automation-hooks', JSON.stringify({ target: home.target, subscriptionId: row.subscriptionId }))}>
      View source rules
    </Button>
  </details>
}

function Entry({ row, home, update, commit, disabled, onNavigate }: Pick<BoardProps, 'home' | 'update' | 'commit' | 'onNavigate'> & {
  row: Matter; disabled: boolean
}) {
  const { proposal, plan, revision } = row
  const missing = proposal && missingCommitments(row, proposal).length
  const edit = (next: Plan) => update({ draft: { base: row, plan: includeSaved(row, next) } })
  return <li className="matter-entry">
    {plan ? <PlanSummary plan={plan} /> : !proposal && <h3>Needs review · {hookLabels[row.event]}</h3>}
    {proposal && <div className="matter-suggestion">
      <strong>Main’s suggestion · Awaiting your review</strong>
      <PlanSummary plan={proposal} proposal />
      {plan && !missing && <p>Accepting replaces the saved plan with this suggestion.</p>}
      {!!missing && <p>Edit the suggestion to include the saved commitments it leaves out.</p>}
      {!home.archived && <div className="context-actions">
        {!missing && <Button disabled={disabled} variant="primary"
          onClick={() => commit(row, { revision, action: 'accept' })}>Accept suggestion</Button>}
        <Button disabled={disabled} onClick={() => edit(proposal)}>Edit suggestion</Button>
        <Button disabled={disabled} onClick={() => commit(row, { revision, action: 'dismiss' })}>Dismiss</Button>
      </div>}
    </div>}
    <div className="matter-tools">
      <Origin row={row} home={home} onNavigate={onNavigate} />
      {!home.archived && (plan || !proposal) && <div className="context-actions">
        {plan?.state === 'closed' && <Button disabled={disabled} onClick={() => edit({ ...plan, state: 'open' })}>Reopen</Button>}
        <Button disabled={disabled} onClick={() => edit(plan ?? { title: '', state: 'open', commitments: [] })}>
          {plan ? 'Edit plan' : 'Create plan'}
        </Button>
      </div>}
    </div>
  </li>
}

function Editor({ draft, latest, disabled, busy, update, commit }: Pick<BoardProps, 'update' | 'commit'> & {
  draft: Draft; latest: Matter | undefined; disabled: boolean; busy: boolean
}) {
  const { base, plan } = draft
  const changed = latest && latest.revision !== base.revision
  const issue = validateDraft(plan)
  function save() {
    const { nextStep, ...rest } = plan
    commit(base, { action: 'save', revision: base.revision, plan: nextStep?.trim() ? plan : rest })
  }
  return <div className="matter-editor">
    {changed && <div className="matter-suggestion">
      <p role="alert">This follow-up changed. Review the latest version before saving your draft.</p>
      {latest.plan && <PlanSummary plan={latest.plan} />}
      {latest.proposal && <><strong>Main’s latest suggestion</strong><PlanSummary plan={latest.proposal} proposal /></>}
      {!latest.plan && !latest.proposal && <p>No plan or suggestion is saved.</p>}
      <Button disabled={disabled} onClick={() => update({ draft: { base: latest, plan: includeSaved(latest, plan) } })}>
        Keep draft for review
      </Button>
      <p>Saving will replace the latest version. Any missing commitments will be included.</p>
    </div>}
    <fieldset disabled={disabled}>
      <PlanFields base={base} plan={plan} onChange={plan => update({ draft: { base, plan } })} />
    </fieldset>
    <p>Saving updates this private board only. Closing a follow-up leaves its observation window unchanged.
      {base.proposal && ' Saving also clears Main’s suggestion.'}</p>
    {issue && <p role="status">{issue}</p>}
    <div className="context-actions">
      <Button variant="primary" disabled={disabled || !!changed || !!issue} onClick={save}>Save plan</Button>
      <Button disabled={busy} onClick={() => update({})}>Discard draft</Button>
    </div>
  </div>
}

function Board({ home, active, onNavigate, session, update, commit }: BoardProps) {
  const { draft, saving, error, saved } = session
  const [filter, setFilter] = useState<Filter>('active')
  const [pages, setPages] = useState<number[]>([])
  const [version, refresh] = useState(0)
  const [confirmed, show] = useState<{ scope: string; page: AutomationMatterPage }>()
  const [issue, warn] = useState('')
  const [reading, setReading] = useState(true)
  const before = pages.at(-1)
  const receiptId = draft?.base.receiptId
  const busy = saving !== undefined
  const blocked = busy || reading || !!issue || !!error || home.archived
  const scope = JSON.stringify([filter, before, receiptId])
  const page = confirmed?.scope === scope ? confirmed.page : undefined
  const current = page?.items.find(item => item.receiptId === receiptId)
  useEffect(() => {
    if (!active || busy || error) return
    const matches = forGrant(home.target)
    setReading(true)
    return readContext(change => change.kind === 'activity' && matches(change), async valid => {
      try {
        const target = home.target
        const result = receiptId === undefined
          ? await api.automation.call('automation.matters', { target, filter, ...(before !== undefined && { before }) })
          : { items: [await api.automation.call('automation.matter', { target, receiptId })], next: null }
        if (!valid()) return
        show({ scope, page: result })
        warn('')
        setReading(false)
      } catch (cause) {
        if (!valid()) return
        if (!isTransientContextError(cause)) show(undefined)
        warn(presentError(cause))
        setReading(false)
      }
    })
  }, [active, home.id, scope, version, busy, error, saved])

  useEffect(() => {
    if (!active || receiptId !== undefined || busy || error || !page) return
    // In the overdue view the next arrival is absent from the visible rows.
    // A late response may repeat a deadline that has already fired.
    const now = Date.now()
    let deadline = filter === 'overdue' && page.nextDueAt && page.nextDueAt > now ? page.nextDueAt : Infinity
    for (const row of page.items) {
      for (const item of row.plan?.commitments ?? []) {
        if (item.state === 'open' && item.dueAt && item.dueAt > now) deadline = Math.min(deadline, item.dueAt)
      }
    }
    if (!Number.isFinite(deadline)) return
    let timer: ReturnType<typeof setTimeout>
    function schedule() {
      const remaining = deadline - Date.now()
      if (remaining <= 0) refresh(v => v + 1)
      else timer = setTimeout(schedule, Math.min(remaining, 2_147_483_647))
    }
    schedule()
    return () => clearTimeout(timer)
  }, [active, busy, error, filter, page, receiptId])

  function reload() {
    if (error) update(draft ? { draft } : {})
    refresh(v => v + 1)
  }
  function move(cursors: number[], nextFilter = filter) {
    setPages(cursors)
    setFilter(nextFilter)
    show(undefined)
    warn('')
    update({})
  }
  return <section className="matter-board">
    <ContextSyncStatus />
    <div className="matter-tools">
      {draft ? <h3>Plan for receipt #{receiptId}</h3> : <NativeSelect aria-label="Show follow-ups"
        value={filter} disabled={busy} onChange={e => move([], e.target.value as Filter)}>
        {Object.entries(filters).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
      </NativeSelect>}
      <div className="context-actions">
        <Button disabled={busy} onClick={reload}>{issue || error ? 'Read latest' : 'Refresh'}</Button>
      </div>
    </div>
    {busy ? <p role="status">Saving follow-up #{saving}…</p> : error ? <p role="alert">Change unconfirmed. {error} Read the latest version before trying again.</p>
      : saved && <p role="status">{saved.message} Only the board changed. No message was sent or task scheduled.</p>}
    {reading && !busy && <p role="status">Checking follow-ups…</p>}
    {issue && <p role="alert">{issue} {page && 'Showing the last confirmed version.'}</p>}
    {draft ? <>
      <Origin home={home} onNavigate={onNavigate} row={current ?? draft.base} />
      <Editor draft={draft} latest={current} disabled={blocked || !current} busy={busy} update={update} commit={commit} />
    </> : <>
      <p className="matter-hint">Triggers can start a run. Track what still needs doing here, even after the run ends. Saving a plan never sends a reply or schedules work.</p>
      {page && (page.items.length ? <ul className="matter-list">
        {page.items.map(row => <Entry onNavigate={onNavigate} key={row.receiptId} home={home} row={row} update={update} commit={commit} disabled={blocked} />)}
      </ul> : <p className="matter-empty">{before ? 'No older follow-ups in this view.' : filter === 'all' ?
        'No follow-ups yet. Review your event rules to see what can reach this Mote.' : 'No matching follow-ups. Try All follow-ups.'}</p>)}
      {(before || page?.next) && <div className="context-actions">
        {before && <Button disabled={busy} onClick={() => move(pages.slice(0, -1))}>Previous page</Button>}
        {page?.next && <Button disabled={busy || reading || !!issue} onClick={() => move([...pages, page.next!])}>Next page</Button>}
      </div>}
    </>}
  </section>
}

export function AutomationMattersPane({ active, navigationRequest, onNavigate }: SettingsPaneProps) {
  // Keep drafts and in-flight operations scoped to their exact Home across navigation.
  const [sessions, setSessions] = useState(() => new Map<string, Session>())
  const pending = useRef(new Set<string>())
  return <LocalMotePane active={active} navigationRequest={navigationRequest} onNavigate={onNavigate}
    renderHomes={selection => <AutomationOwner {...selection} onNavigate={onNavigate} board />}>
    {home => {
      const session = sessions.get(home.id) ?? {}
      const update = (next: Session) => setSessions(previous => new Map(previous).set(home.id, next))
      const commit: BoardProps['commit'] = async (row, change) => {
        if (pending.current.has(home.id) || home.archived) return
        pending.current.add(home.id)
        update({ ...session, saving: row.receiptId })
        try {
          const result = await api.automation.call('automation.matter', { target: home.target, receiptId: row.receiptId, change })
          const message = change.action === 'dismiss' ? 'Suggestion dismissed.' : result.plan?.state === 'closed' ? 'Follow-up closed.' : 'Plan saved.'
          update({ saved: { message } })
        } catch (cause) {
          update({ ...session, error: presentError(cause) })
        } finally {
          pending.current.delete(home.id)
        }
      }
      return <Board key={home.id} active={active} onNavigate={onNavigate} home={home} session={session} update={update} commit={commit} />
    }}
  </LocalMotePane>
}
