import type { ContextSource } from '@agentmux/core'

export function invalidRequest(error: unknown) {
  return !!error && typeof error === 'object' && 'code' in error && error.code === 'INVALID_CONTROL_REQUEST'
}

export function sourceKey({ adapterId, accountId, channelId }: ContextSource) {
  return JSON.stringify([adapterId, accountId, channelId])
}
