import { dirname, isAbsolute } from 'node:path'
import { AgentMuxError, type ContextCapability, type ContextSource, type UserContextChannel } from '@agentmux/core'
import { agentContextCapabilities, createUserContextChannels } from '@agentmux/connectors'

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
        const capabilities: ContextCapability[] = channel.capabilities ? [...channel.capabilities] : ['account','history']
        if (channel.send && !capabilities.includes('send')) capabilities.push('send')
        return { adapterId: channel.adapterId, identity: 'human' as const, capabilities }
      })] }
    }
  }
}
