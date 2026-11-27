import { expect } from 'vitest'
import type { AgentMuxAgentSession } from '@agentmux/core'
import type { AgentMuxContinuityOperation } from '@agentmux/core/agent-session-recovery'
import { AgentProviderRegistry } from '../../../../packages/core/src/agent-provider.js'
import { agentLifecycleOperationIdentity } from '../../../../packages/core/src/agent-session-identity.js'
import { prepareContinuityLaunchInput } from '../../../../packages/core/src/agent-session-recovery/input.js'
import { projectDesktopRuntimeEvent } from '../../src/main/session-continuity-display'
import type { DesktopRuntimeEvent, SessionSnapshot } from '../../src/shared/contracts'

type SessionEvent = Extract<DesktopRuntimeEvent, { type: 'agent-session' }>

export function recoveryInputEvent(session: AgentMuxAgentSession, throughWire: boolean, prompt?: string): SessionEvent {
  // The older synthetic case deliberately bypasses the Main projection.
  if (!throughWire) return { type: 'agent-session', session: session as SessionEvent['session'] }
  let original = session
  if (prompt !== undefined) {
    if (!session.continuity) throw new Error('Expected original recovery operation in the fixture')
    expect(session.continuity.messageInput?.message.userContent === prompt, 'The Core fixture must include the private input').toBe(true)
    const operation = { ...session.continuity, trigger: 'input' }
    const catalog = new AgentProviderRegistry().get(session.providerId).catalog
    const launchInput = prepareContinuityLaunchInput(operation, catalog,
      agentLifecycleOperationIdentity('resume', session.agentSessionId, operation.operationId),
      { prompt, submissionId: operation.operationId, authorHuman: true })
    if (!launchInput) throw new Error('Core did not freeze the original launch input')
    original = { ...session, continuity: { ...operation, launchInput } }
  }
  const projected = projectDesktopRuntimeEvent({ type: 'agent-session', session: original })
  if (projected.type !== 'agent-session') throw new Error('Main must publish the original Session event')
  expect(projected.session.continuity?.messageInput).toBeUndefined()
  expect(projected.session.continuity?.launchInput?.message.userContent === prompt, 'Main must retain the exact authored launch input').toBe(true)
  return projected
}

export function recoveryInputMessage(session: Extract<SessionSnapshot, { kind: 'agent' }>, throughWire: boolean) {
  const operation: AgentMuxContinuityOperation | undefined = session.continuity
  const message = throughWire ? operation?.launchInput?.message : operation?.messageInput?.message
  if (!message) throw new Error('Renderer did not retain the original recovery input for the mounted fixture')
  return message
}
