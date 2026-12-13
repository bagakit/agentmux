import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ContextReadScope, ContextSubscription, HumanSource, UserContextParamsMap } from '@agentmux/core'
import { api } from '../../../lib/api'

export const levels = { metadata: 'Metadata only', summary: 'Text previews', full: 'Full messages' }

export function contextRetentionNotice(current: HumanSource['retention'] | undefined, read: ContextReadScope['read']) {
  if (!current)
    return `Source retention is separate from this grant. The Host may keep full messages locally, while this Mote can read ${levels[read].toLowerCase()} within the grant.`
  return current === 'metadata'
    ? `Source retention is metadata only for new records. This Mote grant is ${levels[read].toLowerCase()}, but full message bodies are unavailable for new records.`
    : `Current source retention allows full messages for new records. This Mote can read ${levels[read].toLowerCase()} within the grant.`
}

export function defaultPolicy() {
  return { read: 'metadata' as ContextReadScope['read'], history: false, draft: { from: '', to: '' }, receiving: false }
}

export async function subscribe(input: UserContextParamsMap['context.subscribe']): Promise<
  { item: ContextSubscription; error?: never } | { error: string; item?: never }
> {
  try {
    const item = await api.userContext.call('context.subscribe', input)
    return item.active ? { item } : { error: 'This grant was revoked. Check the current access list.' }
  } catch (cause) { return { error: presentError(cause) } }
}

export type GrantLookup = { item: ContextSubscription | null } | { error: string }

// A failed lookup says nothing about the previous choice. Only a new choice
// may start a new request for a grant that the user has already seen.
export function grantDecision(lookup: GrantLookup | undefined, seen: boolean, freshReceipt?: ContextSubscription) {
  const current = lookup && 'item' in lookup ? lookup.item : undefined
  const shared = current ?? freshReceipt
  const issue = lookup && 'error' in lookup ? lookup.error : undefined
  const action = shared ? 'manage' : seen ? 'reselect' : current === null ? 'grant' : issue !== undefined ? 'verify' : 'wait'
  return { shared, issue, action, removed: action === 'reselect' && current === null }
}
