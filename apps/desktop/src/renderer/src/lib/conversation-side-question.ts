import { conversationRecordId } from '@agentmux/core/conversation'
import type { ConversationAnnotationSelection } from '@agentmux/client-ui/conversation-annotation'
import type { SessionSnapshot } from '../../../shared/contracts'
import type { CurrentForkSession } from './agent-current-fork'
import { agentSessionPresentationIndex, uniqueSessionPresentation } from './session-presentation'

export type ConversationQuoteBack = {
  available(selection: ConversationAnnotationSelection): boolean
  append(selection: ConversationAnnotationSelection): boolean
}

export function selectedConversationMessageId(selection: ConversationAnnotationSelection): string {
  return selection.reference ? conversationRecordId(selection.reference) : selection.messageId
}

export function forkAnswerDraftOwner(sessions: readonly SessionSnapshot[], displayed: CurrentForkSession,
  selection: ConversationAnnotationSelection) {
  const { reference } = selection
  const child = uniqueSessionPresentation(sessions, displayed.id)
  if (!selection.answer || !reference || child?.kind !== 'agent' || child.hostId !== child.control.hostId ||
    reference.hostId !== child.control.hostId || reference.agentSessionId !== child.control.agentSessionId ||
    displayed.control.hostId !== child.control.hostId || displayed.control.agentSessionId !== child.control.agentSessionId ||
    !child.forkedFrom || child.forkedFrom.agentSessionId !== displayed.forkedFrom?.agentSessionId) return null
  const parentId = child.forkedFrom.agentSessionId
  if (parentId === child.control.agentSessionId) return null
  // A native Fork retains the source's execution Host. Drafts use the Desktop
  // presentation key, so a conflicting key cannot authorize writing either row.
  const parents = agentSessionPresentationIndex(sessions).get(parentId)?.filter(parent =>
    parent.control.agentSessionId === parentId && parent.control.hostId === child.control.hostId && parent.hostId === child.control.hostId)
  const parent = parents?.length === 1 ? parents[0] : undefined
  if (!parent || uniqueSessionPresentation(sessions, parent.id) !== parent) return null
  return parent.id
}

export function formatForkAnswerQuote(quote: string): string {
  return quote.split(/\r\n|\r|\n/u).map(line => line ? `> ${line}` : '>').join('\n')
}
