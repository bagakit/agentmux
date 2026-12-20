import { dirname, isAbsolute } from 'node:path'
import { AgentMuxError, isDetailedHistory, legacyContextParts, type ContextHistoryFormat, type ContextSignal, type ContextCapability, type ContextSource, type UserContextChannel } from '@agentmux/core'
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

/** Resolve only user-identity adapters, even when an Agent connector has the same platform ID. */
export function humanChannels(path: string, channels: readonly UserContextChannel[] =
  createUserContextChannels(isAbsolute(path) ? dirname(path) : undefined)) {
  function resolve(adapterId: string) {
    const matches = channels.filter(channel => channel.adapterId === adapterId)
    return matches.length === 1 ? matches[0] : undefined
  }
  return {
    channel(adapterId: string, live = false) {
      const channel = resolve(adapterId)
      if (!channel) throw new AgentMuxError('Check the user channel adapter on the original Host. Saved events are retained.', 'CONTROL_UNAVAILABLE')
      if (live && channel.capabilities?.includes('on-demand'))
        throw new AgentMuxError('Collect on demand. Only dated local history can be shared for this connector.', 'CONTROL_PERMISSION_DENIED')
      return channel
    },
    canPreviewImages(adapterId: string) {
      const channel = resolve(adapterId)
      return !!channel?.resource && !!channel.messageParts
    },
    canCollectTopic(adapterId: string) {
      const channel = resolve(adapterId)
      return !!channel?.collectTopic && channel.capabilities?.includes('topic-history')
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
      if (!target || target.capabilities?.includes('on-demand')) return
      const from = origin?.nativeAccount?.(source.accountId)
      const to = target.nativeAccount?.(candidate.accountId)
      if (from && to && from.namespace === to.namespace && from.accountId === to.accountId) return candidate
    },
    connectors() {
      return { connectors: [...agentContextCapabilities(), ...channels.map(channel => {
        const capabilities: ContextCapability[] = channel.capabilities?.filter(
          capability => !isDiscovery(capability) || supportsDiscovery(channel, capability)
        ) ?? ['account', 'history']
        if (channel.send && !capabilities.includes('send')) capabilities.push('send')
        return { adapterId: channel.adapterId, identity: 'human' as const, capabilities }
      })] }
    }
  }
}
