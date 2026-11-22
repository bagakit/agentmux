import { mintObjectId } from '@agentmux/core/object-id'
import type { AgentProviderId } from '@agentmux/core/provider-id'
import { AgentProviderIcon, agentProviderLabel } from '@agentmux/client-ui/components/AgentProviderIcon'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useState } from 'react'
import { useAppStore } from '../store'
import { agentMenuSession, agentMenuRunMatches, retainAgentMenuTarget, type AgentMenuTarget } from '../lib/agent-menu-target'
import { agentOperationsForSubject } from '../lib/agent-operation'
import { restartSessionInBackground } from '../lib/agent-operation-feedback'
import { originalSessionRestart } from '../lib/session-original-recovery'
import { workspaceForSession } from '../lib/workbench-tabs'
import { ConfirmationDialog } from './ConfirmationDialog'

const ProjectIcon = semanticIconComponent('object.folder')

/** The dialog owns consent. Original-operation feedback owns the request after confirmation. */
export function useSessionRestart(active = true) {
  const [request, setRequest] = useState<{
    target: ReturnType<typeof retainAgentMenuTarget>; name: string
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
    setRequest({ target: retainAgentMenuTarget({ ...target, control: target.control }), name,
      identity: { providerId: session.providerId,
        executorName: state.config?.executors[session.executorId]?.label ?? agentProviderLabel(session.providerId),
        ...(projectName !== undefined ? { projectName } : {}) } })
  }

  function confirmRestart() {
    if (!request) return
    const control = request.target.control
    const current = agentMenuSession(useAppStore.getState().sessions, request.target)
    if (!agentMenuRunMatches(current, control)) {
      setFeedback('The Run changed while this confirmation was open. No restart was sent. Close and review the current Session.')
      return
    }
    setRequest(null)
    if (current && inspectRetainedRestart(current)) return
    void restartSessionInBackground({ kind: 'restart', operationId: mintObjectId(), control, subject: { hostId: control.hostId, agentSessionId: control.agentSessionId },
      phase: 'pending', startedAt: Date.now() }, 'submit')
  }

  return {
    requestRestart,
    dialog: request !== null ? <ConfirmationDialog open={request !== null} title="Restart Session?"
      subject={request.identity.projectName ? <span className="confirmation-dialog__object">
        <span className="confirmation-dialog__object-part" data-confirmation-object="executor" aria-label={`Executor: ${request.identity.executorName}`}>
          <AgentProviderIcon providerId={request.identity.providerId} size={15} /><span>{request.identity.executorName}</span>
        </span>
        <span className="confirmation-dialog__object-part" data-confirmation-object="project" aria-label={`Project: ${request.identity.projectName}`}>
          <span className="confirmation-dialog__object-separator" aria-hidden="true">·</span><ProjectIcon size={15} aria-hidden="true" /><span>{request.identity.projectName}</span>
        </span>
      </span> : request.name}
      description="Stop this Session’s current Run and restore the same conversation. Running work will be interrupted; previous messages will not be sent again."
      confirmLabel="Restart Session"
      feedback={feedback ? <p role="status" className="confirmation-dialog__description">{feedback}</p> : undefined}
      onCancel={() => setRequest(null)} onConfirm={confirmRestart} /> : null
  }
}

function inspectRetainedRestart(session: NonNullable<ReturnType<typeof agentMenuSession>>): boolean {
  const state = useAppStore.getState()
  const operations = agentOperationsForSubject(state.agentOperations, session.control)
  // Held in the renderer before any async IPC, so a second confirmation cannot race the first.
  const held = operations.find(operation => operation.kind === 'restart' && operation.control.run.runId === session.control.run.runId &&
    (operation.phase === 'pending' || operation.phase === 'unconfirmed'))
  if (held?.kind === 'restart') {
    // Preserve an already verified recovery action until the person explicitly chooses it.
    if (!held.canContinue) void restartSessionInBackground(held, 'inspect')
    return true
  }
  try {
    const original = originalSessionRestart(session)
    if (!original || operations.some(operation => operation.kind === 'restart' &&
      operation.operationId === original.operationId && (operation.phase === 'failed' || operation.phase === 'succeeded'))) return false
    void restartSessionInBackground({ kind: 'restart', operationId: original.operationId,
      control: { ...session.control, run: original.previousRun }, subject: { hostId: session.control.hostId, agentSessionId: session.control.agentSessionId }, phase: 'unconfirmed',
      startedAt: Date.now() }, 'inspect')
  } catch (error) {
    state.reportError(error, { kind: 'indeterminate', subject: session.control })
  }
  return true
}
