import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { Textarea } from '@agentmux/client-ui/input'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import type { SelectedFocusAgent } from '../lib/focus-selection'
import './focus-query.css'

type Agents = readonly SelectedFocusAgent[]
export function recipientIdentity(agent: SelectedFocusAgent) {
  return [agent.source?.runtimeId ?? agent.hostId, agent.runtimeId, agent.sid ?? 'Identity unconfirmed'].filter(Boolean).join(' · ')
}

export function recipientNames(agents: Agents) {
  const names = new Set<string>(), duplicates = new Set<string>()
  for (const { name } of agents) {
    if (names.has(name)) duplicates.add(name)
    names.add(name)
  }
  return (agent: SelectedFocusAgent) => duplicates.has(agent.name) ? agent.name + ' · ' + recipientIdentity(agent) : agent.name
}

export function QueryComposer({ agents, text, onEdit, submit, followUp, delivery }: {
  agents: Agents; text: string; onEdit(text: string): void; submit(): void; followUp?: boolean
  delivery?: { actions: ReactNode; receipt(agent: SelectedFocusAgent): ReactNode; problem: string } | undefined
}) {
  const editor = useRef<HTMLTextAreaElement>(null)
  const [expanded, setExpanded] = useState(false)
  const submitted = useRef(false)
  const sent = !!delivery
  useLayoutEffect(() => {
    submitted.current = sent
    setExpanded(false)
    editor.current?.focus({ preventScroll: true })
  }, [sent])
  function send() {
    if (submitted.current || !text.trim()) return
    submitted.current = true
    submit()
  }
  const count = agents.length === 1 ? '1 Agent' : agents.length + ' Agents'
  const name = useMemo(() => recipientNames(agents), [agents])
  return <div className="query-compose__body">
    {!delivery && <button className="query-recipients" aria-expanded={expanded} type="button" onClick={() => setExpanded(!expanded)}>
      <span>To</span>
      <span className="query-recipients__names">
        {agents.slice(0, 4).map((agent, index) => <span key={index} title={recipientIdentity(agent)}
          data-qualified={name(agent) !== agent.name || undefined}><i />{name(agent)}</span>)}
        {agents.length > 4 && <small>+{agents.length - 4}</small>}
      </span>
      <span>{expanded ? 'Hide details' : count} <span aria-hidden="true">{expanded ? '⌃' : '⌄'}</span></span>
    </button>}
    {(delivery || expanded) && <ul className="focus-query-agents" aria-label="Recipients" aria-live="polite">
      {agents.map((agent, index) => <li key={index}>
        <span><strong>{agent.name}</strong><small>{recipientIdentity(agent)}</small></span>
        {delivery?.receipt(agent)}
      </li>)}
    </ul>}
    {delivery?.problem && <small role="alert">{delivery.problem}</small>}
    {followUp && <small>Only this message goes to each conversation.</small>}
    <div className="query-paper" data-sent={sent || undefined}>
      <Textarea ref={editor} aria-label={followUp ? 'Follow-up question' : 'Query'} value={text} readOnly={sent}
        placeholder={followUp ? 'What would you like to ask next?' : 'What would you like to ask?'}
        onChange={event => onEdit(event.currentTarget.value)} onKeyDown={event => {
          if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || isImeOwnedKeyboardEvent(event)) return
          event.preventDefault()
          send()
        }} />
      <div className={followUp ? 'derive-recipient__actions focus-replies__actions' : 'derive-recipient__actions'}>
        {delivery ? delivery.actions : <><small>⌘ / Ctrl + Enter</small>
          <Button type="button" variant="primary" title="Send · ⌘ / Ctrl + Enter" onClick={send} disabled={!text.trim()}>
            <SemanticIcon name="action.send" size={14} /> Send to {count}
          </Button></>}
      </div>
    </div>
  </div>
}
