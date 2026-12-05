import { useRef, useState, type ReactNode } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import { agentDeriveTargets, type AgentDeriveTargetKind } from '@agentmux/core/agent-derived-actions'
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

export function AgentDeriveDestination({ source, active, disabled, container, choices, children }: {
  source: TakeoverSource; active: boolean; disabled: boolean; container: HTMLElement | null
  choices?: ReactNode; children: ReactNode
}) {
  const [kind, setKind] = useState<AgentDeriveTargetKind>('new-agent')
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
  const targets = agentDeriveTargets(source.derived ? 'task' : 'take-over', 1)
  const locked = busy || disabled || !!receipt
  function select(target: ExistingAgentTarget) {
    setIssue(undefined)
    try { setSelection({ target, recipient: existingTakeoverRecipient(target) }) }
    catch (cause) { setSelection(undefined); setIssue(presentError(cause)) }
  }
  function task() {
    if (!ownsTakeoverSource(source)) throw new Error('The original Agent changed. Reopen the action to review the source.')
    return takeoverInput(source).prompt
  }
  async function submit(mode: 'deliver' | 'inspect') {
    if (!selection || sending.current || disabled || !active || receipt?.complete) return
    sending.current = true
    setBusy(true)
    setIssue(undefined)
    let operation = receipt?.operation
    try {
      if (source.derived) {
        let rejected = false
        const reply = handoffAgentTask(selection.target, { prompt: task() }, failure => {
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
    {kind === 'new-agent' ? children : kind === 'mote' ? <AgentTaskAction
      active={active} scopeKey={JSON.stringify([subject, source.derived])} actions={[{
        id: source.derived!.id, label: 'Send task', allowedExecutorIds: source.derived!.allowedExecutorIds, createTask: async () => task()
      }]} /> : <div className="derive-recipient__existing">
      <ExistingAgentField sources={sources} target={selection?.target ?? null} busy={locked}
        allowedExecutorIds={source.derived?.allowedExecutorIds} container={container} onSelect={select} />
      <fieldset disabled={locked}>{choices}
        {source.handoff?.['transfer-automation'] ? <small>To transfer Automation, choose an Agent working in the same directory on this device.</small> : null}
      </fieldset>
      {issue ? <p role="alert">{issue}</p> : null}
      {receipt ? <p role="status">{receipt.message}</p> : null}
      <div className="derive-recipient__actions">
        {!receipt ? <Button variant="primary" type="button" disabled={!selection || locked} onClick={() => void submit('deliver')}>
          {busy ? 'Sending…' : source.derived ? 'Send task' : 'Hand over'}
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
