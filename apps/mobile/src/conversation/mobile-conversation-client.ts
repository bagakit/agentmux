import type { AgentMuxHostedClient } from '@agentmux/core/hosted'

/** The actual capabilities consumed by this view. A member never borrows a
 * missing operation from the connected Source's namesake Session. */
export type MobileConversationClient = Pick<AgentMuxHostedClient, 'dispose' | 'readAgentInputEpoch' | 'readAgentConversation' | 'conversationCheckpoint' |
  'readConversationChanges' | 'releaseConversationView' | 'observeConversation' | 'readAgentSessionHistory' | 'sessionHistoryResource' | 'readAgentInputMailbox'> & Partial<Pick<AgentMuxHostedClient,
  'connect' | 'captureControlConnection' | 'agentSession' | 'agentSessions' | 'catalog' | 'providers' | 'onEvent' | 'runtimeOwnerIdentity' |
  'statusAgent' | 'readAgentSession' | 'sessionHistorySources' | 'sessionObservation' |
  'forwardRpc' | 'readMessage' | 'inspectMoteInput' | 'submitAgentPrompt' | 'inspectAgentInput' |
  'inspectAgentPromptSubmission' | 'stopAgentInputWaiting' | 'rejoinAgentInputWaiting' |
  'inspectAgentInteractionOperation' | 'respondAgentInteraction' | 'replySessionQuestion' |
  'inspectAgentPosture' | 'setAgentPosture' | 'signalAgent' | 'ensureAgentContinuity' |
  'runtimeIdentity' | 'reattachAgent' | 'readRunReplay' | 'releaseRunAttachment' | 'writeAgent' | 'resizeAgent'>> & {
  /** A read-only member can scope local drafts without acquiring a control channel. */
  readonly memberRuntimeId?: string
  readonly questionOnlyInteractions?: boolean
}

export type MobileTerminalClient = Partial<Pick<AgentMuxHostedClient, 'runtimeOwnerIdentity' | 'runtimeIdentity' |
  'agentSession' | 'readAgentSession' | 'onEvent' | 'reattachAgent' | 'readRunReplay' | 'releaseRunAttachment' | 'writeAgent' | 'resizeAgent'>>

export function hasMobileTerminalReader(client: MobileTerminalClient): client is MobileTerminalClient &
  Pick<AgentMuxHostedClient, 'onEvent' | 'reattachAgent' | 'releaseRunAttachment'> {
  return (typeof client.agentSession === 'function' || typeof client.readAgentSession === 'function') &&
    typeof client.onEvent === 'function' && typeof client.reattachAgent === 'function' && typeof client.releaseRunAttachment === 'function'
}

export function mobileTerminalActions(client: MobileTerminalClient | null) {
  const identified = typeof client?.runtimeIdentity === 'function' &&
    (typeof client.agentSession === 'function' || typeof client.readAgentSession === 'function')
  return { write: identified && typeof client?.writeAgent === 'function', resize: identified && typeof client?.resizeAgent === 'function' }
}

export function hasMobileTerminal(client: MobileConversationClient | null): boolean {
  if (!client) return false
  const actions = mobileTerminalActions(client)
  return hasMobileTerminalReader(client) || actions.write || actions.resize
}

export function mobileCapability<K extends keyof MobileConversationClient>(client: MobileConversationClient | null | undefined,
  method: K): NonNullable<MobileConversationClient[K]> {
  const operation = client?.[method]
  if (typeof operation !== 'function') throw Object.assign(new Error('原目标尚未提供这项操作能力；原对话和草稿保持不变。'), { code: 'MOBILE_MEMBER_CAPABILITY_UNCONFIRMED', capability: method })
  return operation.bind(client) as NonNullable<MobileConversationClient[K]>
}
