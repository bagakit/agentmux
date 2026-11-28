import { useEffect, useState } from 'react'
import type { AgentMuxSpaceAgentTarget } from '@agentmux/core'
import type { AgentMuxHostExecutorDescriptor } from '@agentmux/core/executor-contract'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { api } from '../lib/api'

/** Only an expanded, selected device gets an inventory reader. The Launcher owns all selection and launch effects. */
export function OutpostExecutorPreview({ hostId, sourceRuntimeId, target }: {
  hostId: string; sourceRuntimeId: string; target: AgentMuxSpaceAgentTarget
}) {
  const [open, setOpen] = useState(false)
  return <details className="agent-work-outpost" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Executors on this device</summary>
    {open ? <OutpostInventory hostId={hostId} sourceRuntimeId={sourceRuntimeId} target={target} /> : null}
  </details>
}

function OutpostInventory({ hostId, sourceRuntimeId, target }: Parameters<typeof OutpostExecutorPreview>[0]) {
  const [entries, setEntries] = useState<AgentMuxHostExecutorDescriptor[]>(), [issue, setIssue] = useState<string>()
  useEffect(() => {
    const controller = new AbortController()
    const source = { hostId, expectedRuntimeId: sourceRuntimeId, view: 'outpost' as const }
    const read = target.adoptedRoute
      ? api.spaceMounts.call('routeExecutors', { ...source, agentTarget: { ...target, adoptedRoute: target.adoptedRoute } }, controller.signal).then(reply => reply.inventory)
      : api.spaceMounts.call('executors', { ...source, agentHostId: target.hostId }, controller.signal)
    void read.then(inventory => {
      if (controller.signal.aborted) return
      if (target.runtimeId && inventory.runtimeId !== target.runtimeId) setIssue('The device reported a different Runtime. Review its saved connection.')
      else setEntries(inventory.executors)
    }).catch(error => { if (!controller.signal.aborted) setIssue(presentError(error)) })
    return () => controller.abort()
  }, [hostId, sourceRuntimeId, target])
  if (issue) return <p role="status">Executor support is unconfirmed. {issue}</p>
  if (!entries) return <p role="status">Reading this device’s executors…</p>
  const supported = entries.filter(entry => entry.outpostAgent === true)
  const unknown = entries.some(entry => entry.outpostAgent === undefined)
  return <div className="agent-work-setup__note">
    <p>{supported.length ? 'Executors with an Outpost adapter' : unknown ? 'Outpost adapter support is unconfirmed.' : 'This device lists no executor with an Outpost adapter.'}</p>
    {supported.length ? <ul>{supported.map(entry => <li key={entry.executorId}>{entry.label}{entry.label.toLowerCase() === entry.providerId.toLowerCase() ? '' : ` · ${entry.providerId}`}</li>)}</ul> : null}
    {supported.length > 0 && unknown ? <p>Some executors have unconfirmed support.</p> : null}
    <p>Launch checks native tools and project access for this task.</p>
  </div>
}
