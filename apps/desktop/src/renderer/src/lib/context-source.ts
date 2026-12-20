import type { ContextSource, HumanSource } from '@agentmux/core'

export function invalidRequest(error: unknown) {
  return !!error && typeof error === 'object' && 'code' in error && error.code === 'INVALID_CONTROL_REQUEST'
}

export function sourceKey({ adapterId, accountId, channelId }: ContextSource) {
  return JSON.stringify([adapterId, accountId, channelId])
}

/** The saved timing (or editor selection) does not confirm support or a successful check. */
export function collectionTiming({ enabled, continuous }: Pick<HumanSource, 'enabled' | 'continuous'>) {
  return !enabled ? 'off' : continuous ? 'background' : 'on'
}

/** A failed first date page can have no continuation. A finished range can remain on the receipt. */
export function hasPendingBackfill({ range, coverage }: Pick<HumanSource, 'range' | 'coverage'>) {
  return !!range && coverage === 'partial'
}

export function hasPendingCollection(item: Pick<HumanSource, 'range' | 'coverage' | 'more'>) {
  return item.more || hasPendingBackfill(item)
}
