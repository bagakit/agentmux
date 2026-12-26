import type { ContextSignal } from './human.js'
import type { ContextMessagePart } from './message-content.js'

/** Reserved wire identity for a system notice without a native actor. */
export const contextSystemSender = 'system'

/** Only original authors are eligible for profile collection. */
export function hasContextAuthor(event: Pick<ContextSignal, 'senderId' | 'kind' | 'deleted' | 'retained'>) {
  return !event.deleted && !event.retained && event.kind !== 'document' && event.senderId !== contextSystemSender
}

/** Additional IDs eligible for local display only on an identified personal page.
 * No profile requests. Bound mention fan-out independently of the number of runs. */
export function contextCachedProfileIds(rows: readonly (Pick<ContextSignal,'senderId'|'kind'|'deleted'|'retained'|'mentions'> &
  {parts?: readonly ContextMessagePart[]})[]) {
  const ids = new Set<string>()
  for (const row of rows) {
    if (row.retained || row.kind === 'document') continue
    if (row.deleted && row.senderId !== contextSystemSender) ids.add(row.senderId)
  }
  const limit = ids.size + 50
  for (const row of rows) {
    if (!hasContextAuthor(row) || !row.mentions?.length || !row.parts) continue
    const recipients = new Set(row.mentions)
    for (const part of row.parts) {
      const id = part.kind === 'text' && part.style?.role === 'mention' && part.style.mentionId
      if (id && id !== contextSystemSender && recipients.has(id)) ids.add(id)
      if (ids.size >= limit) return ids
    }
  }
  return ids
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
