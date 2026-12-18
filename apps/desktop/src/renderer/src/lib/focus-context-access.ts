import type { AgentTimelineSnapshot } from '@agentmux/core'
import type { SessionHistoryReference } from '../../../shared/contracts'
import type { SourceConversationPort } from './focus-source-conversation'
import type { FocusNameEditor } from './focus-name-edit'
import type { SessionSnapshot } from '../../../shared/contracts'
import type { SourceAgentLocation, SpaceMountRecord } from '../../../shared/space-mount'
import type { WorkbenchProjectionSelection } from './workbench-projection'

/** Original-source adapter for the common card. Absence never selects local access. */
export type FocusContextAccess = {
  identity: { runtimeId: string | null; agentSessionId: string }
  locations: readonly { source: SpaceMountRecord; tabId: string; regionId: string; reference?: WorkbenchProjectionSelection; originalPosition?: SourceAgentLocation['position'] }[]
  inputTarget?: import('../../../shared/space-mount').SpaceMountMemberTarget
  session?: SessionSnapshot
  /** Last exact member metadata for reading identity, never live control. */
  retainedSession?: SessionSnapshot
  /** Presentation of original protocol observations; never a control grant. */
  observation?: 'current' | 'unconfirmed' | 'unavailable' | 'changed'
  /** Host ID in the original Source's namespace, separate from its Runtime ID. */
  executionHostId?: string
  /** Exact Desktop route witnessed at the Agent's execution Runtime. */
  executionRouteHostId?: string
  timeline?: AgentTimelineSnapshot
  nameRevision?: number
  issue?: string
  reveal?: import('./mailbox-message-navigation').RevealConversationItem
  select(location?: FocusContextAccess['locations'][number]): void
  open(location?: FocusContextAccess['locations'][number]): void
  close?(location?: FocusContextAccess['locations'][number]): void
  isCurrent?(): boolean
  refresh(): void
  rename?: FocusNameEditor
  /** Observe the bounded original recap for the lifetime of this card body. */
  readConversation?(consumer: AbortSignal): void
  conversationPort?: SourceConversationPort
  conversationReference?: SessionHistoryReference
}
