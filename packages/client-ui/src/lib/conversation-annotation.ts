import type { ConversationItemRef } from '@agentmux/core/conversation'

/** The selection is a view fact; the host owns its draft and destination. */
export type ConversationAnnotationSelection = {
  messageId: string
  intent?: 'edit'
  quote: string
  range: Range
  contextElement: HTMLElement
  reference?: ConversationItemRef
  answer?: true
}
