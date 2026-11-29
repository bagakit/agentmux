import { shallow } from 'zustand/shallow'
import type { ConversationReading } from './session-conversation-window'

type SourceFacts = ConversationReading['nativeSourceFacts']

function sameSourceFacts(previous: SourceFacts, current: SourceFacts): boolean {
  if (previous === current) return true
  if (!previous || !current) return false
  const { nativeHandle: before, ...previousFacts } = previous
  const { nativeHandle: after, ...currentFacts } = current
  return shallow(before, after) && shallow(previousFacts, currentFacts)
}

function sameReadingControls(previous?: ConversationReading, current?: ConversationReading): boolean {
  if (previous === current) return true
  if (!previous || !current) return false
  const { consumer: previousConsumer, nativeSourceFacts: before, ...previousControls } = previous
  const { consumer: currentConsumer, nativeSourceFacts: after, ...currentControls } = current
  return shallow(previousConsumer, currentConsumer) && shallow(previousControls, currentControls) && sameSourceFacts(before, after)
}

/** Hosts recreate placement and locator values. Callbacks and the accepted reading owner still compare by identity. */
export function sameActivityProps<T extends { conversationReading?: ConversationReading }>(previous: T, current: T): boolean {
  const { conversationReading: before, ...previousProps } = previous
  const { conversationReading: after, ...currentProps } = current
  return shallow(previousProps, currentProps) && sameReadingControls(before, after)
}
