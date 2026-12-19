import { createContext, useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { FocusGroupDiscussion } from './FocusGroupDiscussion'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import { Button } from '@agentmux/client-ui/components/Button'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { Textarea } from '@agentmux/client-ui/input'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { describeError } from '@agentmux/client-ui/error-presentation'
import type { FocusContext } from '../lib/focus-context'
import { copyFocusAgents, focusSelectionReferences, focusRecipients, type QueryReceipt, type SelectedFocusAgent } from '../lib/focus-selection'
import { DerivedActionPage, restoreDerivedFocus } from './DerivedActionPage'
import { FocusWorkspaceStage } from './FocusWorkspaceStage'
import { openOriginalReply, sendQuery } from '../lib/focus-replies'
import { FocusReplyPage } from './FocusReplyPage'
import './agent-task-review.css'
import { DeriveLines } from './MaterialDerivePage'
import './focus-query.css'

export const QueryIcon = semanticIconComponent('action.send')
export const CopyAgentsIcon = semanticIconComponent('action.copy')
const DeriveIcon = semanticIconComponent('object.derived-actions')
const ClearIcon = semanticIconComponent('action.close')

type Agents = readonly SelectedFocusAgent[]
export const FocusSelectionActions = createContext<{
  compose(trigger: HTMLElement | null): void
  copy(): void
} | null>(null)

type Draft = {
  agents: Agents
  trigger: HTMLElement | null
  text: string
  roundId?: string
  results?: Map<SelectedFocusAgent, QueryReceipt>
  issues?: Map<SelectedFocusAgent, string>
}

export function FocusSelectionTools({ active, selection, sources, clear, children }: {
  active: boolean; selection: ReadonlyMap<string, SelectedFocusAgent>; sources: readonly FocusContext[]
  clear(): void; children: ReactNode
}) {
  const agents = useMemo(() => focusRecipients(selection), [selection])
  const [draft, setDraft] = useState<Draft>()
  const [reading, setReading] = useState<string>()
  const [copied, setCopied] = useState<Agents>()
  const bar = useRef<HTMLDivElement>(null)
  const dismiss = useCallback(() => { setReading(undefined); setDraft(value => value && { ...value, trigger: null }) }, [])
  const actions = useMemo(() => ({
    compose(trigger: HTMLElement | null) {
      setDraft(value => value?.agents === agents ? { ...value, trigger } : { agents, trigger, text: value?.results ? '' : value?.text ?? '' })
    },
    async copy() {
      setCopied(undefined)
      if (await copyFocusAgents(agents)) setCopied(agents)
    }
  }), [agents])
  const open = active && draft?.trigger
  useLayoutEffect(() => {
    const row = bar.current
    if (!row || !active || open) return
    const doc = row.ownerDocument, main = row.closest('.global-focus-main')
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || isImeOwnedKeyboardEvent(event)) return
      const target = event.target as HTMLElement | null
      if (target !== doc.body && (!target || !main?.contains(target) ||
        target.closest('textarea, input:not([type="checkbox"]), [contenteditable], [role="menu"], [role="dialog"]'))) return
      event.preventDefault()
      clear()
    }
    doc.addEventListener('keydown', cancel)
    return () => doc.removeEventListener('keydown', cancel)
  }, [active, clear, open, agents.length])
  return <FocusSelectionActions.Provider value={actions}>
    {children}
    {active && agents.length ? <div ref={bar} className="focus-batch" role="group" aria-label="Selected Agents">
      <strong>{agents.length}<span> selected</span></strong>
      <button type="button" title="Copy Agent links" aria-label="Copy Agent links" onClick={actions.copy}>
        <CopyAgentsIcon size={14} /><span role="status">{copied === agents ? 'Copied' : 'Copy links'}</span>
      </button>
      {selection.size > 1 ? <SelectionDerive selection={selection} /> : null}
      <button className="focus-batch__query" type="button" title="Send query to selected Agents" aria-label="Send query to selected Agents"
        onClick={event => actions.compose(event.currentTarget)}><QueryIcon size={14} /><span>Send query</span></button>
      <IconButton type="button" className="focus-derive-selection-clear" aria-label={`Clear selection, ${agents.length} selected`}
        title="Clear selection · Esc" onClick={clear}><ClearIcon size={13} /></IconButton>
    </div> : null}
    {open && draft ? <FocusWorkspaceStage trigger={open} onNavigateAway={dismiss}>
      {reading ? <FocusReplyPage id={reading} sources={sources} close={() => {
        dismiss()
        queueMicrotask(() => open.isConnected && open.focus({ preventScroll: true }))
      }} /> :
      <QueryPage sources={sources} draft={draft} close={dismiss} read={setReading} onEdit={text => setDraft({ agents: draft.agents, trigger: open, text })}
        submit={() => {
          const issues = new Map<SelectedFocusAgent, string>()
          const { round, results } = sendQuery(draft.agents, draft.text, sources, undefined, (agent, error) => {
            issues.set(agent, describeError(error).message)
            setDraft(current => current?.issues === issues ? { ...current } : current)
          })
          setDraft({ ...draft, roundId: round.id, results, issues })
        }} />}
    </FocusWorkspaceStage> : null}
  </FocusSelectionActions.Provider>
}

function SelectionDerive({ selection }: { selection: ReadonlyMap<string, SelectedFocusAgent> }) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  const [references, setReferences] = useState<ReturnType<typeof focusSelectionReferences>>()
  const [open, setOpen] = useState(false)
  const escape = useRef(false)
  return <><DropdownMenu.Root modal={false} open={open} onOpenChange={next => {
    if (next) { escape.current = false; setReferences(focusSelectionReferences(selection)) }
    setOpen(next)
  }}>
    <DropdownMenu.Trigger asChild><button type="button" aria-label="Derive from selected Agents" title="Derive from selected Agents" ref={trigger}>
      <DeriveIcon size={15} /><span>Derive</span>
    </button></DropdownMenu.Trigger>
    <DocumentOverlayPortal component={DropdownMenu.Portal}>
      <DropdownMenu.Content role="dialog" aria-label="Derive from selected Agents" className="tab-context-menu focus-derive-menu"
        data-focus-has-derive="" side="top" sideOffset={6} collisionPadding={8}
        onKeyDownCapture={event => { if (event.key === 'Tab') event.stopPropagation() }}
        onEscapeKeyDown={() => { escape.current = true }}
        onCloseAutoFocus={event => { event.preventDefault(); if (escape.current) trigger.current?.focus({ preventScroll: true }) }}>
        <div ref={setContainer} />
      </DropdownMenu.Content>
    </DocumentOverlayPortal>
  </DropdownMenu.Root>{references ? <FocusGroupDiscussion references={references} active={open} container={open ? container : null}
    origin={{ trigger: trigger.current, dismiss: () => setOpen(false) }} /> : null}</>
}

function QueryPage({ draft, onEdit, submit, read, close, sources }: {
  sources: readonly FocusContext[]
  read(id: string): void
  draft: Draft; onEdit(text: string): void; submit(): void; close(): void
}) {
  const { trigger, text, results, issues } = draft
  const agents = results ? [...results.keys()] : draft.agents
  const surface = useRef<HTMLElement>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  const submitted = useRef(false)
  const [expanded, setExpanded] = useState(false)
  const [problem, setProblem] = useState('')
  async function open(agent: SelectedFocusAgent) {
    setProblem('')
    try {
      const destination = await openOriginalReply(agent, sources)
      if (destination?.kind === 'unavailable') setProblem(destination.message)
      else close()
    } catch (error) { setProblem(describeError(error).message) }
  }
  useLayoutEffect(() => {
    const node = surface.current
    submitted.current = !!results
    editor.current?.focus({ preventScroll: true })
    // The covered trigger only becomes focusable after the workspace stage detaches.
    return () => { if (node) queueMicrotask(() => {
      if (!node.isConnected) restoreDerivedFocus(node, trigger)
    }) }
  }, [trigger, results])
  const send = () => {
    if (submitted.current || !text.trim()) return
    submitted.current = true
    submit()
  }
  const count = agents.length === 1 ? '1 Agent' : `${agents.length} Agents`
  const attention = results && agents.filter(a => results.get(a) !== 'Queued' || issues?.has(a)).length
  return <DerivedActionPage active surfaceRef={surface} className="session-takeover--handoff agent-task-review query-compose"
    aria-label="Send query" closeLabel="Close query" onClose={close} artwork={<DeriveLines />}
    heading={<><h2>{results ? 'Delivery status' : 'Send query'}</h2>
      <p>{results ? (agents.length - (attention ?? 0)) + ' queued' + (attention ? ' · ' + attention + ' to check' : '') :
        'Each Agent receives a separate message.'}</p></>}>
    <div className="query-compose__body">
      {!results && <button className="query-recipients" aria-expanded={expanded} type="button" onClick={() => setExpanded(!expanded)}>
        <span>To</span>
        <span className="query-recipients__names">
          {agents.slice(0, 4).map((agent, index) => <span key={index} title={agent.name}><i />{agent.name}</span>)}
          {agents.length > 4 && <small>+{agents.length - 4}</small>}
        </span>
        <span>{expanded ? 'Hide details' : count} <span aria-hidden="true">{expanded ? '⌃' : '⌄'}</span></span>
      </button>}
      <ul hidden={!results && !expanded} className="focus-query-agents" aria-label="Recipients" aria-live="polite">
        {agents.map((agent, index) => {
          const issue = issues?.get(agent)
          const status = results?.get(agent)
          return <li key={index}>
            <span><strong>{agent.name}</strong><small>{agent.source?.runtimeId ?? agent.hostId} · {agent.sid ?? 'Identity unconfirmed'}</small></span>
            {status ? <span data-issue={!!issue || status !== 'Queued' || undefined}>{issue && status === 'Queued' ? 'Check conversation' : status}
              {issue ? <small>{issue}</small> : status === 'Not queued' ? <small>Check the original Agent and select it again.</small> : null}
              {issue || status !== 'Queued' ? <button className="query-review" type="button" onClick={() => void open(agent)}>Open conversation ↗</button> : null}</span> : null}
          </li>
        })}
      </ul>
      {problem && <small role="alert">{problem}</small>}
      <div className="query-paper" data-sent={!!results || undefined}>
        <Textarea ref={editor} aria-label="Query" value={text} readOnly={!!results} placeholder="What would you like to ask?"
          onChange={event => onEdit(event.currentTarget.value)} onKeyDown={event => {
            if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || isImeOwnedKeyboardEvent(event)) return
            event.preventDefault()
            send()
          }} />
        <div className="derive-recipient__actions">
          {results ? <><Button type="button" onClick={() => { setExpanded(false); onEdit('') }}>New query</Button>
            {draft.roundId ? <Button type="button" variant="primary" onClick={() => read(draft.roundId!)}>View replies</Button> : null}
            <Button type="button" onClick={close}>Done</Button></>
            : <><small>⌘ / Ctrl + Enter</small>
              <Button type="button" variant="primary" title="Send · ⌘ / Ctrl + Enter" onClick={send} disabled={!text.trim()}>
                <QueryIcon size={14} /> Send to {count}
              </Button></>}
        </div>
      </div>
    </div>
  </DerivedActionPage>
}
