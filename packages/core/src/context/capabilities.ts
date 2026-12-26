import type { ContextSignal } from './human.js'

/** Reserved wire identity for a system notice without a native actor. */
export const contextSystemSender = 'system'

/** Personal profiles are projected for authors of original messages only. */
export function hasContextAuthor(event: Pick<ContextSignal, 'senderId' | 'kind' | 'deleted' | 'retained'>) {
  return !event.deleted && !event.retained && event.kind !== 'document' && event.senderId !== contextSystemSender
}

const originalCapabilities = ['account', 'discover', 'search-groups', 'search-direct', 'history', 'topic-history', 'range', 'edits', 'deletions', 'send', 'automation', 'document', 'on-demand', 'ingress', 'publish', 'rooms', 'api'] as const
export const contextCapabilities = [...originalCapabilities, 'message-reactions', 'scheduled-history', 'all-history', 'media-archive'] as const
/** Older clients strictly validate their vocabulary. Send new tokens only to readers that accept them. */
export function contextCapabilitiesForReader(capabilities: readonly ContextCapability[], accept?: readonly string[]) {
  return capabilities.filter(key => originalCapabilities.some(original => original === key) || accept?.includes(key))
}
export type ContextCapability = typeof contextCapabilities[number]

/** Only a personal history check can opt in separately on an otherwise on-demand channel. */
export function supportsPersonalChecks(capabilities: readonly ContextCapability[] | undefined): boolean {
  return !!capabilities && (!capabilities.includes('on-demand') ||
    capabilities.includes('history') && capabilities.includes('scheduled-history'))
}

/** Mixed channels still have conversation history. Document-only sources expose edit metadata. */
export function isDocumentOnlyChannel(capabilities: readonly ContextCapability[] | undefined) {
  return !!capabilities?.includes('document') && !capabilities.includes('history')
}
