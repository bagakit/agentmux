import { presentError } from '@agentmux/client-ui/error-presentation'
import type { ContextSubscription, HumanSource, UserContextParamsMap } from '@agentmux/core'
import { api } from '../../../lib/api'
import { parseRange } from './ContextRange'
import { larkDocument } from './HumanConnectorCatalog'
import type { defaultPolicy } from './grantPolicy'

type Grant = UserContextParamsMap['context.subscribe']

export function grantRequest(target: Grant['target'], source: Grant['source'], subscriptionId: string,
  policy: ReturnType<typeof defaultPolicy>, expectedRetention?: HumanSource['retention']): Grant {
  const range = policy.history ? parseRange(policy.draft) : undefined
  if (policy.history && !range) throw new Error('Choose valid dates before granting archive access.')
  return {
    subscriptionId, target, userId: 'local', source, receiving: policy.receiving,
    ...(expectedRetention && { expectedRetention }),
    scope: { read: source.adapterId === larkDocument.id ? 'metadata' : policy.read, ...(range && { range }) }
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
