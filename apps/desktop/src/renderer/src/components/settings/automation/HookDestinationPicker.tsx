import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { SearchInput, Textarea } from '@agentmux/client-ui/input'
import type { AutomationHook } from '@agentmux/core'
import { sameMotePreferencesTarget, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { api } from '../../../lib/api'
import { hookLabels, threadLabels } from '../../../lib/mote-automation'

type Props = {
  kind: 'agent' | 'thread'
  target: MotePreferencesTarget
  hooks: readonly AutomationHook[]
  value: string
  onChange(id: string): void
}
type Request = { source: 'schedules'; cursor?: string } | { source: 'hooks'; before?: number }
type Page = { ids: Map<string, string>; next?: Request; incomplete?: boolean }

async function readSchedules({ target, kind }: Props, cursor?: string): Promise<Page> {
  const ids = new Map<string, string>()
  const { schedules, moteScope, nextCursor } = await api.schedule.list({ mote: target, limit: 20, ...(cursor && { cursor }) })
  for (const { hostId, moteWork, threadSpace, threadMigration, targetAgentId, lastMotePublication } of schedules) {
    if (hostId !== target.expectedResource.hostId) continue
    if (moteWork && (moteWork.kind !== 'internal' || !sameMotePreferencesTarget(moteWork.mote, target))) continue
    if (kind === 'thread') {
      if (moteWork?.kind !== 'internal' || moteWork.thread === 'per-occurrence' || threadMigration || !lastMotePublication) continue
      ids.set(lastMotePublication.conversationId, `${threadLabels[moteWork.thread]} · ${new Date(lastMotePublication.occurrenceAt).toLocaleString()}`)
    } else if (targetAgentId && moteScope?.status === 'confirmed') {
      if (threadSpace && (threadSpace.spaceId !== target.spaceId || threadSpace.zoneId !== target.zoneId ||
        threadSpace.expectedResource.workspaceId !== target.expectedResource.workspaceId)) continue
      ids.set(targetAgentId, 'Scheduled Agent')
    }
  }
  return { ids, incomplete: moteScope?.status !== 'confirmed', ...(nextCursor && { next: { source: 'schedules', cursor: nextCursor } }) }
}

async function readHooks({ target, kind, hooks }: Props, before?: number): Promise<Page> {
  const { events, next } = await api.automation.call('automation.history', {
    target, from: 0, to: Number.MAX_SAFE_INTEGER, limit: 20, ...(before !== undefined && { before })
  })
  const ids = new Map<string, string>()
  const subscriptions = new Map(hooks.map(hook => [hook.subscriptionId, hook]))
  for (const { execution, subscriptionId, at } of events) {
    if (!execution || (execution.status !== 'accepted' && execution.status !== 'completed')) continue
    const { destination, threadId, event, revision } = execution
    let id: string | undefined
    if (kind === 'agent' && destination?.kind === 'agent') id = destination.agentId
    if (kind === 'thread' && threadId) {
      if (destination?.kind === 'thread' && destination.threadId === threadId) id = threadId
      if (!destination) {
        const rule = subscriptions.get(subscriptionId)?.rules?.find(item => item.event === event && item.revision === revision)
        if (rule && !rule.access && (rule.thread === 'reuse' || rule.thread === 'shared')) id = threadId
      }
    }
    if (id && !ids.has(id)) ids.set(id, `${hookLabels[event]} · ${new Date(at).toLocaleString()}`)
  }
  return { ids, ...(next !== null && { next: { source: 'hooks', before: next } }) }
}

function HookDestinations({ source, ...props }: Props & { source: Request['source'] }) {
  const [request, read] = useState<Request>({ source })
  const [page, setPage] = useState<Page>()
  const [state, setState] = useState<'reading' | 'ready' | 'failed'>('reading')
  const [query, search] = useState('')
  useEffect(() => {
    let current = true
    setState('reading')
    const reading = request.source === 'schedules' ? readSchedules(props, request.cursor) : readHooks(props, request.before)
    void reading.then(result => {
      if (!current) return
      setPage(result)
      search('')
      setState('ready')
    }, () => { if (current) setState('failed') })
    return () => { current = false }
  }, [request])
  const candidates = useMemo(() => {
    const ids = new Map(page?.ids)
    if (source === 'hooks') {
      for (const hook of props.hooks) {
        for (const { destination, enabled, event } of hook.rules ?? []) {
          if (!enabled || destination?.kind !== props.kind) continue
          const id = destination.kind === 'agent' ? destination.agentId : destination.threadId
          if (!ids.has(id)) ids.set(id, `Saved rule · ${hookLabels[event]}`)
        }
      }
    }
    return [...ids]
  }, [page, source, props.hooks, props.kind])
  const term = query.trim().toLowerCase()
  const matches = candidates.filter(([id]) => id.toLowerCase().includes(term))
  const label = source === 'schedules' ? 'schedules' : 'hook history'
  const next = page?.next
  const first = request.source === 'schedules' ? !request.cursor : request.before === undefined
  return <div className="hook-destination__choices">
    <p>IDs from this Home’s {source === 'schedules' ? 'schedules' : 'loaded rules and hook history'}. Choosing an ID only fills the draft. Current access is unconfirmed.</p>
    {page?.incomplete && <p role="status">Some schedule locations are unconfirmed. Reopen schedules to check again.</p>}
    {(candidates.length > 1 || query) && <SearchInput aria-label="Filter destination IDs" placeholder="Filter this page by ID"
      spellCheck={false} value={query} onValueChange={search} clearLabel="Clear filter" />}
    {!!matches.length && <div className="hook-destination__rows" role="group" aria-label="Hook destinations">
      {matches.map(([id, detail]) => <button key={id} type="button" aria-current={id === props.value} onClick={() => props.onChange(id)}>
        <code>{id}</code><span>{detail}</span>
      </button>)}
    </div>}
    {state === 'reading' ? <p role="status">Reading {label}…</p> :
      state === 'failed' ? <div className="context-line">
        <p role="alert">Couldn’t confirm {label}. {page && 'Showing the previous page. '}You can still enter an ID.</p>
        <Button onClick={() => read({ ...request })}>Retry</Button>
      </div> :
      <div className="context-line">
        {!matches.length && <p role="status">{term ? 'No matches on this page.' : `No ${props.kind === 'agent' ? 'Agent' : 'Thread'} IDs on this page.`}</p>}
        <div className="context-actions">
          {!first && <Button onClick={() => read({ source })}>Back to first page</Button>}
          {next ? <Button onClick={() => read(next)}>Next {source === 'schedules' ? 'schedules' : 'hook runs'}</Button> :
            first && <Button onClick={() => read({ source })}>Refresh {label}</Button>}
        </div>
      </div>}
  </div>
}

export function HookDestinationPicker(props: Props) {
  const [source, show] = useState<Request['source']>()
  const field = useId()
  const input = useRef<HTMLTextAreaElement>(null)
  const agent = props.kind === 'agent'
  return <div className="hook-destination">
    <div className="context-line">
      <label htmlFor={field}>{agent ? 'Persistent Agent ID' : 'Thread ID'}</label>
      <div className="context-actions">
        <Button aria-expanded={source === 'schedules'} onClick={() => show(source === 'schedules' ? undefined : 'schedules')}>From schedules</Button>
        <Button aria-expanded={source === 'hooks'} onClick={() => show(source === 'hooks' ? undefined : 'hooks')}>From hooks</Button>
      </div>
    </div>
    {source && <HookDestinations {...props} key={source} source={source} onChange={id => {
      props.onChange(id)
      show(undefined)
      input.current?.focus({ preventScroll: true })
    }} />}
    <Textarea ref={input} id={field} rows={2} spellCheck={false} autoComplete="off" aria-label="Hook destination ID" value={props.value}
      placeholder={agent ? 'Enter a persistent Agent ID' : 'Enter a Thread ID'} onChange={event => props.onChange(event.target.value.trim())} />
    <p>{agent ? 'Only private members of this Home. The rule follows the Agent across Sessions.' :
      'Only reusable internal Threads in this Home without message access.'} Count only.
      {' '}The Host checks eligibility when you enable the rule and again before delivery.</p>
    <details><summary>Where can I find another ID?</summary>
      <p>{agent ? <>Use <code>targetAgentId</code> from <code>amux schedule inspect</code>.</> :
        <>Use <code>threadId</code> from <code>amux schedule history</code> or <code>amux automation history</code>.</>}</p>
    </details>
  </div>
}
