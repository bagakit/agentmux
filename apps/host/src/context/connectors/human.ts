import { dirname, isAbsolute } from 'node:path'
import { AgentMuxError, isDetailedHistory, isDocumentOnlyChannel, supportsPersonalChecks, legacyContextParts, type ContextHistoryFormat, type ContextMessagePart, type ContextSignal, type ContextCapability, type ContextSource, type UserContextChannel, type UserContextResultMap } from '@agentmux/core'
import { agentContextCapabilities, createUserContextChannels } from '@agentmux/connectors'

const discoveryMethods = {
  discover: 'discover',
  'search-groups': 'searchGroups',
  'search-direct': 'searchDirect'
} as const satisfies Partial<Record<ContextCapability, keyof UserContextChannel>>

type Discovery = keyof typeof discoveryMethods

/** A method alone never opts the user into a directory lookup. */
export function supportsDiscovery<K extends Discovery>(channel: UserContextChannel, operation: K):
  channel is UserContextChannel & Required<Pick<UserContextChannel, (typeof discoveryMethods)[K]>> {
  return !!channel.capabilities?.includes(operation) && typeof channel[discoveryMethods[operation]] === 'function'
}

function isDiscovery(capability: ContextCapability): capability is Discovery {
  return Object.hasOwn(discoveryMethods, capability)
}

/** A user-approved send is still subject to the mounted adapter's policy.
 * Older adapters declare their ability to send by implementing the method. */
export function supportsSend(channel: UserContextChannel): channel is UserContextChannel & Required<Pick<UserContextChannel, 'send'>> {
  return typeof channel.send === 'function' && !channel.capabilities?.includes('on-demand') &&
    !isDocumentOnlyChannel(channel.capabilities)
}

// A document observer can open a cursor for its latest observation. That
// does not authorize sending an old chat anchor or opening a dated backfill.
export function supportsTopic(channel: UserContextChannel): channel is UserContextChannel & Required<Pick<UserContextChannel, 'collectTopic'>> {
  return typeof channel.collectTopic === 'function' && !!channel.capabilities?.includes('topic-history') &&
    !isDocumentOnlyChannel(channel.capabilities)
}

export function supportsRange(channel: UserContextChannel): channel is UserContextChannel & Required<Pick<UserContextChannel, 'openWindow'>> {
  return typeof channel.openWindow === 'function' && !!channel.capabilities?.includes('range') &&
    !isDocumentOnlyChannel(channel.capabilities)
}

export function supportsReactions(channel: UserContextChannel) {
  return !!channel.capabilities?.includes('message-reactions') && !isDocumentOnlyChannel(channel.capabilities) &&
    (channel.inlineReactions === true || typeof channel.messageReactions === 'function')
}

export function documentAutomationEvents(channel: UserContextChannel) {
  return channel.automationEvents?.filter(event => event === 'document' || event === 'document-mention') ?? []
}

function supportsAutomation(channel: UserContextChannel) {
  return !!channel.capabilities?.includes('automation') && !channel.capabilities.includes('on-demand') &&
    (!isDocumentOnlyChannel(channel.capabilities) || documentAutomationEvents(channel).length > 0)
}

function capabilities(channel: UserContextChannel): ContextCapability[] {
  const result = new Set<ContextCapability>(channel.capabilities ?? ['account', 'history'])
  for (const capability of result) {
    if (isDiscovery(capability) && !supportsDiscovery(channel, capability)) result.delete(capability)
  }
  // Only the personal archive can offer a writable local archive.
  result.delete('media-archive')
  if (!supportsRange(channel)) result.delete('range')
  if (!result.has('history') || typeof channel.openLiveWindow !== 'function') result.delete('all-history')
  if (!supportsTopic(channel)) result.delete('topic-history')
  if (!result.has('history')) result.delete('scheduled-history')
  if (!supportsReactions(channel)) result.delete('message-reactions')
  if (!supportsAutomation(channel)) result.delete('automation')
  if (supportsSend(channel)) result.add('send')
  else result.delete('send')
  return [...result]
}

/** Resolve only user-identity adapters, even when an Agent connector has the same platform ID. */
export function humanChannels(path: string, channels: readonly UserContextChannel[] =
  createUserContextChannels(isAbsolute(path) ? dirname(path) : undefined)) {
  // Duplicate Human registrations have no authoritative owner. Keep other
  // channels readable, including an Agent adapter with the same identifier.
  const mounted = new Map<string, UserContextChannel | undefined>()
  for (const channel of channels)
    mounted.set(channel.adapterId, mounted.has(channel.adapterId) ? undefined : channel)
  function resolve(adapterId: string) {
    return mounted.get(adapterId)
  }
  return {
    capabilities(adapterId: string) {
      const channel = resolve(adapterId)
      return channel && capabilities(channel)
    },
    supportsAutomation(adapterId: string) {
      const channel = resolve(adapterId)
      return !!channel && supportsAutomation(channel)
    },
    channel(adapterId: string, live: boolean | 'scheduled' = false) {
      const channel = resolve(adapterId)
      if (!channel) throw new AgentMuxError('Check the user channel adapter on the original Host. Saved events are retained.', 'CONTROL_UNAVAILABLE')
      if (live === 'scheduled' && !supportsPersonalChecks(capabilities(channel)))
        throw new AgentMuxError('Scheduled personal checks are unavailable. Collect this source manually.', 'CONTROL_PERMISSION_DENIED')
      if (live === true && channel.capabilities?.includes('on-demand'))
        throw new AgentMuxError('Collect on demand. Only dated local history can be shared for this connector.', 'CONTROL_PERMISSION_DENIED')
      return channel
    },
    canArchiveMedia(adapterId: string) {
      const channel = resolve(adapterId)
      return !!channel?.streamResource && !!channel.messageParts && !isDocumentOnlyChannel(channel.capabilities)
    },
    canPreviewImages(adapterId: string) {
      const channel = resolve(adapterId)
      return !!channel?.resource && !!channel.messageParts && !isDocumentOnlyChannel(channel.capabilities)
    },
    canCollectTopic(adapterId: string) {
      const channel = resolve(adapterId)
      return !!channel && supportsTopic(channel)
    },
    messageParts(adapterId: string, event: ContextSignal, rich: ContextHistoryFormat | false = false) {
      if (event.deleted || event.retained || event.kind === 'document') return
      const channel = resolve(adapterId)
      const format = rich === 'detailed' || rich === 'structured' && !channel?.structuredParts ? 'styled' : rich
      const parts = channel?.messageParts?.(event, format)
      if (!parts) return
      if (!rich) return legacyContextParts(parts)
      if (isDetailedHistory(rich) || !parts.some(part => 'disclosure' in part)) return parts
      return parts.map(part => {
        if (!('disclosure' in part)) return part
        const { disclosure: _, ...visible } = part
        return visible
      })
    },
    messagePresentation(adapterId: string, event: ContextSignal, parts: readonly ContextMessagePart[]) {
      return resolve(adapterId)?.messagePresentation?.(event, parts)
    },
    selfSenderId({ adapterId, accountId }: ContextSource) {
      return resolve(adapterId)?.selfSenderId?.(accountId)
    },
    nativeAccount({ adapterId, accountId }: ContextSource) {
      return resolve(adapterId)?.nativeAccount?.(accountId)
    },
    backgroundSource(source: ContextSource) {
      const origin = resolve(source.adapterId)
      const candidate = origin?.backgroundSource?.({ ...source })
      if (!candidate || candidate.adapterId === source.adapterId || candidate.channelId !== source.channelId) return
      const target = resolve(candidate.adapterId)
      if (!target || target.capabilities?.includes('on-demand') ||
          isDocumentOnlyChannel(origin?.capabilities) !== isDocumentOnlyChannel(target.capabilities)) return
      const from = origin?.nativeAccount?.(source.accountId)
      const to = target.nativeAccount?.(candidate.accountId)
      if (from && to && from.namespace === to.namespace && from.accountId === to.accountId) return candidate
    },
    connectors() {
      const connectors: UserContextResultMap['context.connectors']['connectors'] = agentContextCapabilities()
      for (const [adapterId, channel] of mounted) if (channel)
        connectors.push({ adapterId, identity: 'human', capabilities: capabilities(channel) })
      return { connectors }
    }
  }
}
