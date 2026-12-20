import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ContextSubscription, HumanSource, UserContextParamsMap } from '@agentmux/core'
import { api } from '../../../lib/api'
import { parseRange } from './ContextRange'
import { isDocumentOnlyChannel, type ContextCapability } from '@agentmux/core/context-capabilities'
import type { defaultPolicy } from './grantPolicy'

export type Grant = UserContextParamsMap['context.subscribe']

export function grantRequest(target: Grant['target'], source: Grant['source'], policy: ReturnType<typeof defaultPolicy>,
  expectedRetention: HumanSource['retention'] | undefined, capabilities: readonly ContextCapability[], original?: Grant): Grant {
  // A retry preserves the exact range (including the original UTC endpoints).
  // Retention is the Host's precondition for creating a new row only.
  if (original) return expectedRetention ? { ...original, expectedRetention } : original
  const range = policy.history ? parseRange(policy.draft) : undefined
  if (policy.history && !range) throw new Error('Choose valid dates before granting archive access.')
  return {
    subscriptionId: crypto.randomUUID(), target, userId: 'local', source, receiving: policy.receiving,
    ...(expectedRetention && { expectedRetention }),
    scope: { read: isDocumentOnlyChannel(capabilities) ? 'metadata' : policy.read, ...(range && { range }) }
  }
}

export type GrantFailure = { error: string; item?: never; revoked?: boolean }
export async function subscribe(input: Grant): Promise<
  { item: ContextSubscription; error?: never; revoked?: never } | GrantFailure
> {
  try {
    const item = await api.userContext.call('context.subscribe', input)
    return item.active ? { item } : { revoked: true, error: 'This grant was revoked.' }
  } catch (cause) { return { error: presentError(cause) } }
}
