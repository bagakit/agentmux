import type { AgentMuxClient, AgentMuxRunRef, AgentMuxAgentSession, AgentMuxClientEvent, AgentMuxRunDataEvent } from '@agentmux/core'
import { hostedPromptAdmissionSummary } from '@agentmux/core/hosted'
import type { AgentMuxContinuityOperation } from '@agentmux/core/agent-session-recovery'
import {
  DESKTOP_CONTINUITY_OPERATION_FIELDS,
  type DesktopContinuityFacts, type DesktopContinuityOperation,
  type DesktopRecoverySession, type DesktopRuntimeEvent, type SessionReplayResult
} from '../shared/contracts'

export function projectContinuityOperation(operation: AgentMuxContinuityOperation): DesktopContinuityOperation {
  const display: Record<string, unknown> = {}
  for (const field of DESKTOP_CONTINUITY_OPERATION_FIELDS) {
    if (Object.hasOwn(operation, field)) display[field] = operation[field]
  }
  return display as DesktopContinuityOperation
}

export function projectSessionContinuity(session: Pick<AgentMuxAgentSession, 'continuity' | 'continuityOperations'>): DesktopContinuityFacts {
  const { continuity, continuityOperations } = session
  return {
    ...(continuity ? { continuity: projectContinuityOperation(continuity) } : {}),
    ...(continuityOperations ? { continuityOperations: Object.fromEntries(Object.entries(continuityOperations)
      .map(([id, operation]) => [id, projectContinuityOperation(operation)])) } : {})
  }
}

export function projectDesktopRecoverySession(session: AgentMuxAgentSession): DesktopRecoverySession {
  const { continuity: _continuity, continuityOperations: _operations, ...fields } = session
  return { ...fields, ...projectSessionContinuity(session) }
}

export async function readDesktopReplay(client: Pick<AgentMuxClient, 'readRunReplay'>,
  run: AgentMuxRunRef, afterByte: number, throughByte?: number): Promise<SessionReplayResult> {
  const result = throughByte === undefined
    ? await client.readRunReplay(run, afterByte)
    : await client.readRunReplay(run, afterByte, 'raw', throughByte)
  if (result.run.runId !== run.runId) throw new Error('Retained history returned a different Run.')
  return { replay: 'terminal' in result ? projectDesktopReplay(result.replay) : result.replay, gap: result.gap }
}

export function projectDesktopReplay(replay: readonly AgentMuxRunDataEvent[]): SessionReplayResult['replay'] {
  return replay.map(({ data: _text, ...chunk }) => chunk)
}

export function projectDesktopRuntimeEvent(event: AgentMuxClientEvent): DesktopRuntimeEvent {
  if (event.type === 'terminal-output') {
    const { data: _text, ...output } = event
    return output
  }
  if (event.type === 'terminal-snapshot') return { ...event, replay: projectDesktopReplay(event.replay) }
  if (event.type !== 'agent-session') return event
  const { promptCompletionAdmission, ...session } = projectDesktopRecoverySession(event.session)
  return { ...event, session: { ...session,
    ...(promptCompletionAdmission ? { promptCompletionAdmission: hostedPromptAdmissionSummary(promptCompletionAdmission) } : {}) } }
}
