import type { ContextSource } from '@agentmux/core'

export function sourceKey({ adapterId, accountId, channelId }: ContextSource) {
  return JSON.stringify([adapterId, accountId, channelId])
}
