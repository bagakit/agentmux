import { dirname, isAbsolute } from 'node:path'
import { AgentMuxError, type UserContextChannel } from '@agentmux/core'
import { createUserContextChannels } from '@agentmux/connectors'

/** Resolve only user-identity adapters, even when an Agent connector has the same platform ID. */
export function userChannelLookup(path: string, channels: readonly UserContextChannel[] =
  createUserContextChannels(isAbsolute(path) ? dirname(path) : undefined)) {
  return (adapterId: string) => {
    const matches = channels.filter(channel => channel.adapterId === adapterId)
    if (matches.length !== 1) throw new AgentMuxError('Check the user channel adapter on the original Host. Saved events are retained.', 'CONTROL_UNAVAILABLE')
    return matches[0]!
  }
}
