import type { ConversationProcessMember } from '@agentmux/client-ui/components/ConversationRecordSequence'

/** Read the original published source references; accepted IDs remain opaque. */
export function processNativeRecordIds(node: Element): string[] {
  const members = JSON.parse(node.getAttribute('data-conversation-process-members') ?? '[]') as ConversationProcessMember[]
  return members.flatMap(member => member.sources.flatMap(reference => reference.source.kind === 'native' ? [reference.source.recordId] : []))
}

/** Native message rows can be wrapped; a process group already lists all of its original members. */
export function threadNativeRecordIds(thread: Element): string[] {
  return [...thread.children].flatMap(child => {
    if (child.hasAttribute('data-conversation-process-members')) return processNativeRecordIds(child)
    const row = child.matches('[data-native-record-id]') ? child : child.querySelector('[data-native-record-id]')
    return row ? [row.getAttribute('data-native-record-id')!] : []
  })
}
