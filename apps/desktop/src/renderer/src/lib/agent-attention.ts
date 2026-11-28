import type { SessionSnapshot } from '../../../shared/contracts'
import { attentionSortRank } from './attention-event'
import { needsYou } from '@agentmux/client-ui/agent-presentation'

/** Only the live Dock badge consumes this rollup; it needs the original request count. */
export function summarizeAgentAttention(sessions: readonly SessionSnapshot[]): { needsYou: number } {
  let count = 0
  for (const session of sessions) if (session.kind === 'agent' && needsYou(session)) count++
  return { needsYou: count }
}

export function hasAttentionItem(session: SessionSnapshot): boolean {
  return session.kind === 'agent' && (needsYou(session) || session.status.state === 'error')
}

/**
 * Advance the original needs-you/error queue, ordered by attention class, observation and ID.
 * An external cursor enters at the first item; the last item wraps to the first. This ordering
 * does not claim which request has been waiting longest or infer current activity.
 */
export function nextAttentionSessionId(
  sessions: readonly SessionSnapshot[],
  from: string | null
): string | null {
  const queue = sessions
    .filter(hasAttentionItem)
    .sort((left, right) =>
      attentionSortRank(needsYou(left) ? 'needs-you' : 'error')
        - attentionSortRank(needsYou(right) ? 'needs-you' : 'error')
      || left.status.observedAt - right.status.observedAt
      // 同档同时刻时按 id 定序，让这个键的行为可重复——否则队列顺序取决于投影顺序，同一次按键
      // 在两次渲染之间可能走向不同的下一个。
      || left.id.localeCompare(right.id))
  if (queue.length === 0) return null
  const current = from === null ? -1 : queue.findIndex((session) => session.id === from)
  // 游标不在队里（你正看着一个不需要你的 Agent，或什么都没看）→ 队首。见上。
  if (current < 0) return queue[0]!.id
  return queue[(current + 1) % queue.length]!.id
}
