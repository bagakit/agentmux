import { dirname, isAbsolute } from 'node:path'
import { AgentMuxError, type ContextCapability, type UserContextChannel } from '@agentmux/core'
import { agentContextCapabilities, createUserContextChannels } from '@agentmux/connectors'

/** Resolve only user-identity adapters, even when an Agent connector has the same platform ID. */
export function humanChannels(path: string, channels: readonly UserContextChannel[] =
  createUserContextChannels(isAbsolute(path) ? dirname(path) : undefined)) {
  return {
    channel(adapterId: string) {
      const matches = channels.filter(channel => channel.adapterId === adapterId)
      if (matches.length !== 1) throw new AgentMuxError('Check the user channel adapter on the original Host. Saved events are retained.', 'CONTROL_UNAVAILABLE')
      return matches[0]!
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
