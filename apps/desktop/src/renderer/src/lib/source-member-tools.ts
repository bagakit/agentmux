import type { SpaceMountPort, SpaceMountSessionTarget, SpaceMountMemberTarget, SpaceMountMemberSurface, SpaceMountReadingTarget } from '../../../shared/space-mount'
import type { SessionMailReading } from './use-session-messages'
import type { OriginalContinuousProgressControl } from '../../../shared/continuous-progress'
import type { ComposerImageRetention } from './use-composer-attachments'
import type { SpaceMemberAgentInputTarget } from '../../../shared/contracts'
import type { AgentPromptInputKey } from '@agentmux/core'

export function sourceMemberInputRoute(member: SpaceMountMemberTarget, key?: AgentPromptInputKey): SpaceMemberAgentInputTarget {
  const { expectedAdmission, agentSessionId, expectedRun } = member.target
  if (!expectedAdmission) throw Object.assign(new Error(
    'Source input must retain its original creation C or association L. The original Agent, draft and input are kept.'),
    { code: 'SPACE_MEMBER_ADMISSION_UNCONFIRMED' })
  if (key && key.agentSessionId !== agentSessionId) throw Object.assign(new Error(
    'The original input belongs to another Agent. Refresh its original member. The input is kept.'),
    { code: 'SPACE_MEMBER_TARGET_MISMATCH' })
  return { kind: 'space-member-target', target: { hostId: member.hostId,
    target: { ...member.target, expectedAdmission, expectedRun: key?.expectedRun ?? expectedRun } } }
}

export function sourceMemberMail(port: Pick<SpaceMountPort, 'reading'>, member: SpaceMountReadingTarget): SessionMailReading {
  const participant = { hostId: 'local', participantSessionId: member.target.agentSessionId, participantRuntimeId: member.target.runtimeId }
  const call = async <M extends import('@agentmux/core/space-member').SpaceMemberNativeMailMethod>(method: M, input: import('@agentmux/core').AgentMuxRpcParams<M>) => {
    const surface = await port.reading(member, () => {})
    try { return await surface.call(method, input) }
    finally { await surface.dispose() }
  }
  return { identity: JSON.stringify(member), runtimeId: member.target.runtimeId,
    reference: { hostId: 'local', agentSessionId: member.target.agentSessionId },
    list: input => call('message.ls', { ...input, ...participant }),
    read: messageId => call('message.read', { messageId, ...participant }),
    dispatches: input => call('message.dispatch.ls', { ...input, ...participant }),
    dispatch: sourceMessageId => call('message.dispatch.read', { sourceMessageId, ...participant }) }
}

/** Original tool calls reuse the existing fixed member surface. A durable Session
 * purpose is explicit and does not borrow its conversation reader's grant. */
export function sourceMemberProgress(port: Pick<SpaceMountPort, 'member' | 'reading'>, member: SpaceMountSessionTarget,
  metadata: { providerId: string; workspacePath: string }): OriginalContinuousProgressControl {
  const target = { hostId: 'local', agentSessionId: member.target.agentSessionId, ...metadata }
  const original = (value: typeof target) => {
    if (['hostId', 'agentSessionId', 'providerId', 'workspacePath'].some(key => value[key as keyof typeof target] !== target[key as keyof typeof target]))
      throw new Error('This arrangement belongs to another original Session or workspace. Its original request is kept.')
  }
  const call = async <M extends import('@agentmux/core').AgentProgressMethod>(method: M, input: import('@agentmux/core').AgentProgressParams[M]) => {
    original(input.target)
    const surface = await port.member(member, () => {})
    try { return await surface.call(method, input) }
    finally { await surface.dispose() }
  }
  return { identity: JSON.stringify([member, metadata.providerId, metadata.workspacePath]), target, executionState: 'unknown',
    port: {
      list: (target, operationId) => call('agent.progress.list', { target, ...(operationId === undefined ? {} : { operationId }) }),
      create: input => call('agent.progress.create', input),
      update: input => call('agent.progress.update', input),
      action: (target, loopId, action, expectedLoop, operationId) => call('agent.progress.action', { target, loopId, action, expectedLoop, operationId })
    },
    readInputEpoch: async () => {
      const surface = await port.reading({ ...member, target: { ...member.target, kind: 'conversation' } }, () => {})
      try { return await surface.call('inputEpoch', {}) }
      finally { await surface.dispose() }
    }
  }
}

/** The original Core checks this explicit Run at upload; no observer path is sent. */
export function sourceMemberImageRetention(port: Pick<SpaceMountPort, 'member'>, target: SpaceMountMemberTarget,
  existing?: SpaceMountMemberSurface): ComposerImageRetention {
  return async (bytes, mimeType) => {
    const surface = existing ?? await port.member(target, () => {})
    try { return await surface.call('retainImage', { bytes, mimeType }) }
    finally { if (!existing) await surface.dispose() }
  }
}
