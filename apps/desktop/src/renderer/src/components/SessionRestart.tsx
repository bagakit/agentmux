import { mintObjectId } from '@agentmux/core/object-id'
import type { AgentProviderId } from '@agentmux/core/provider-id'
import { AgentProviderIcon, agentProviderLabel } from '@agentmux/client-ui/components/AgentProviderIcon'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useState } from 'react'
import { useAppStore } from '../store'
import { agentMenuSession, agentMenuRunMatches, retainAgentMenuTarget, type AgentMenuTarget } from '../lib/agent-menu-target'
import { inspectRetainedRestart } from '../lib/agent-operation-feedback'
import { workspaceForSession } from '../lib/workbench-tabs'
import { AgentOperationConfirmation, type AgentOperationSubmission } from './AgentOperationConfirmation'

const ProjectIcon = semanticIconComponent('object.folder')

/** The dialog owns consent. Original-operation feedback owns the request after confirmation. */
export function useSessionRestart(active = true) {
  const [request, setRequest] = useState<{
    target: ReturnType<typeof retainAgentMenuTarget>; name: string; operationId: string
    identity: { providerId: AgentProviderId; executorName: string; projectName?: string }
  } | null>(null)
  const [feedback, setFeedback] = useState<string | null>(null)
  useEffect(() => { if (!active) setRequest(null) }, [active])

  function requestRestart(target: AgentMenuTarget | null | undefined, name: string, origin: HTMLElement | null = null) {
    const state = useAppStore.getState()
    const session = agentMenuSession(state.sessions, target)
    if (!session || !target?.control) {
      state.reportError(new Error('The original Agent Run is not confirmed. Re-read this Session before restarting it.'), { kind: 'indeterminate',
        ...(target?.control ? { subject: target.control } : {}),
        summary: 'The original work surface and draft are kept. Refresh this Agent’s observation, then review Restart Session again.' })
      return
    }
    if (inspectRetainedRestart(session)) return
    if (!agentMenuRunMatches(session, target.control)) {
      state.reportError(new Error('The original Agent Run changed or is unavailable. No restart request was sent.'), {
        kind: 'indeterminate', subject: target.control,
        summary: 'The original work surface and draft are kept. Refresh this Agent’s observation, then review its current Run.'
      })
      return
    }
    origin?.focus({ preventScroll: true })
    setFeedback(null)
    const projectName = workspaceForSession(state.config, session)?.name
    setRequest({ target: retainAgentMenuTarget({ ...target, control: target.control }), name, operationId: mintObjectId(),
      identity: { providerId: session.providerId,
        executorName: state.config?.executors[session.executorId]?.label ?? agentProviderLabel(session.providerId),
        ...(projectName !== undefined ? { projectName } : {}) } })
  }

  function decideRestart(): AgentOperationSubmission | null {
    if (!request) return null
    const control = request.target.control
    const current = agentMenuSession(useAppStore.getState().sessions, request.target)
    if (!agentMenuRunMatches(current, control)) {
      setFeedback('The Run changed while this confirmation was open. No restart was sent. Close and review the current Session.')
      return null
    }
    return { kind: 'restart', target: request.target, operationId: request.operationId }
  }

  return {
    requestRestart,
    dialog: request !== null ? <AgentOperationConfirmation key={request.operationId} title="Restart Session?"
      subject={<>
        <span className="confirmation-dialog__agent" data-confirmation-object="agent">{request.name}</span>
        <span className="confirmation-dialog__address">
          <span data-confirmation-object="host">Host {request.target.control.hostId}</span>
          <span data-confirmation-object="session">Session {request.target.control.agentSessionId}</span>
        </span>
        <span className="confirmation-dialog__object">
          <span className="confirmation-dialog__object-part" data-confirmation-object="executor" aria-label={`Executor: ${request.identity.executorName}`}>
            <AgentProviderIcon providerId={request.identity.providerId} size={15} /><span>{request.identity.executorName}</span>
          </span>
          {request.identity.projectName ? <span className="confirmation-dialog__object-part" data-confirmation-object="project" aria-label={`Project: ${request.identity.projectName}`}>
            <span className="confirmation-dialog__object-separator" aria-hidden="true">·</span><ProjectIcon size={15} aria-hidden="true" /><span>{request.identity.projectName}</span>
          </span> : null}
        </span>
      </>}
      description="Stop this Session’s current Run and restore the same conversation. Running work will be interrupted; previous messages will not be sent again."
      confirmLabel="Restart Session"
      feedback={feedback ? <p role="status" className="confirmation-dialog__description">{feedback}</p> : undefined}
      step={{ kind: 'confirm', decide: decideRestart }} release={() => { setRequest(null); return undefined }} /> : null
  }
}
