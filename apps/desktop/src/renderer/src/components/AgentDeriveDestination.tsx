import { useRef, useState, type ReactNode } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import type { AgentDeriveRoute, AgentDeriveTargetKind } from '@agentmux/core/agent-derived-actions'
import type { AgentTakeoverDelivery } from '@agentmux/core/agent-takeover'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { ownsTakeoverSource, takeoverInput, takeoverOperationSubject, type TakeoverSource } from '../lib/session-takeover'
import { existingTakeoverRecipient, prepareExistingTakeover, runExistingTakeover } from '../lib/existing-takeover'
import { handoffAgentTask } from '../lib/agent-task-handoff'
import { requestAgentConversationFloatingOpen } from '../lib/pmo-teams-topic-floating'
import type { ExistingAgentTarget } from '../lib/session-presentation'
import { ExistingAgentField } from './ExistingAgentField'
import { AgentTaskAction } from './AgentTaskAction'

const labels = { 'new-agent': 'New Agent', 'existing-agent': 'Existing Agent', mote: 'Mote' }
type Selection = { target: ExistingAgentTarget; recipient: AgentTakeoverDelivery['recipient'] }
type Receipt = { operation?: Awaited<ReturnType<typeof prepareExistingTakeover>>; complete: boolean; message: string }

export function AgentDeriveDestination({ source, routes, active, disabled, container, choices, children }: {
  source: TakeoverSource; routes: readonly AgentDeriveRoute[]; active: boolean; disabled: boolean; container: HTMLElement | null
  choices?: ReactNode; children: ReactNode
}) {
  const [selected, setKind] = useState<AgentDeriveTargetKind>()
  const [selection, setSelection] = useState<Selection>()
  const [receipt, setReceipt] = useState<Receipt>()
  const [issue, setIssue] = useState<string>()
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const root = useRef<HTMLDivElement>(null)
  const live = useRef(active)
  live.current = active
  const subject = takeoverOperationSubject(source)
  const sources = subject.agentSessionId ? [{ hostId: subject.hostId, agentSessionId: subject.agentSessionId }] : []
  const targets = routes.flatMap<AgentDeriveTargetKind>(({ target, trigger }) => {
    if (target === 'new-agent' && (trigger === 'choose-executor' || trigger === 'launch-if-ready')) return [target]
    if (source.derived && trigger === 'send-task' && (target === 'existing-agent' || target === 'mote')) return [target]
    if (!source.derived && trigger === 'confirm-handoff' && target === 'existing-agent') return [target]
    return []
  })
  const kind = selected ?? targets[0]
  const route = routes.find(item => item.target === kind)
  if (!route || !kind || !targets.includes(kind)) return <p role="status">This action is unavailable for the original source. Reopen the Agent menu to review the action.</p>
  const formal = route.trigger === 'confirm-handoff'
  const locked = busy || disabled || !!receipt
  function select(target: ExistingAgentTarget) {
    setIssue(undefined)
    try { setSelection({ target, recipient: existingTakeoverRecipient(target) }) }
    catch (cause) { setSelection(undefined); setIssue(presentError(cause)) }
  }
  function task(recipientHostId: string) {
    if (!ownsTakeoverSource(source)) throw new Error('The original Agent changed. Reopen the action to review the source.')
    return takeoverInput(source, recipientHostId).prompt
  }
  async function submit(mode: 'deliver' | 'inspect') {
    if (!selection || sending.current || disabled || !active || receipt?.complete) return
    sending.current = true
    setBusy(true)
    setIssue(undefined)
    let operation = receipt?.operation
    try {
      if (!formal && source.derived) {
        let rejected = false
        const reply = handoffAgentTask(selection.target, { prompt: task(selection.target.hostId) }, failure => {
          rejected = true
          setReceipt({ complete: false, message: failure.detail + ' ' + failure.reason })
        }, sources, source.derived.allowedExecutorIds)
        if (rejected) return
        if (reply.state === 'not-queued') setIssue(reply.detail)
        else if (reply.state !== 'superseded') setReceipt({ complete: reply.state === 'queued', message: reply.detail ?? 'Task queued.' })
        return
      }
      if (!operation) {
        if (mode === 'inspect') return
        operation = await prepareExistingTakeover(source, selection.recipient, () => live.current && !!root.current?.isConnected)
      }
      const result = await runExistingTakeover(operation, mode)
      setReceipt({ ...result, operation })
    } catch (cause) {
      if (operation) setReceipt({ operation, complete: false, message: presentError(cause) })
      else setIssue(presentError(cause))
    } finally { sending.current = false; setBusy(false) }
  }
  return <div ref={root} className="derive-recipient">
    <div className="derive-recipient__modes" role="group" aria-label="Recipient">
      {targets.map(value => <button type="button" key={value} data-derive-target={value} disabled={locked}
        aria-pressed={kind === value} onClick={() => { setKind(value); setIssue(undefined) }}>{labels[value]}</button>)}
    </div>
    {kind === 'new-agent' ? children : kind === 'mote' && source.derived ? <AgentTaskAction
      active={active} existingAgentSources={sources} scopeKey={JSON.stringify([subject, source.derived])} actions={[{
        id: source.derived.id, label: 'Send task', routes: [route], allowedExecutorIds: source.derived.allowedExecutorIds,
        createTask: async recipient => {
          if (recipient.kind !== 'mote' || !recipient.hostId) throw new Error('Choose a Mote with a confirmed Host to send this task.')
          return task(recipient.hostId)
        }
      }]} /> : <div className="derive-recipient__existing">
      <ExistingAgentField sources={sources} target={selection?.target ?? null} busy={locked}
        allowedExecutorIds={source.derived?.allowedExecutorIds} container={container} onSelect={select} />
      {formal && choices ? <fieldset disabled={locked}>{choices}
        {source.handoff?.['transfer-automation'] ? <small>To transfer Automation, choose an Agent working in the same directory on this device.</small> : null}
      </fieldset> : null}
      {issue ? <p role="alert">{issue}</p> : null}
      {receipt ? <p role="status">{receipt.message}</p> : null}
      <div className="derive-recipient__actions">
        {!receipt ? <Button variant="primary" type="button" disabled={!selection || locked} onClick={() => void submit('deliver')}>
          {busy ? 'Sending…' : formal ? 'Hand over' : 'Send task'}
        </Button> : <>
          {receipt.operation && !receipt.complete ? <>
            <Button type="button" disabled={busy} onClick={() => void submit('inspect')}>Check handoff</Button>
            <Button type="button" disabled={busy} onClick={() => void submit('deliver')}>Continue handoff</Button>
          </> : null}
          {selection ? <Button type="button" onClick={() => requestAgentConversationFloatingOpen(selection.target.sessionId, selection.target.hostId)}>Open conversation</Button> : null}
        </>}
      </div>
    </div>}
  </div>
}
