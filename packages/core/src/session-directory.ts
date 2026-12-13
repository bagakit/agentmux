import { splitPastedImageReferences } from './pasted-images.js'
import type { AgentMuxStoredAgentSession, AgentTimelineItem } from './types.js'

/** Durable directory display facts. Carries no Run authority. */
export type AgentSessionDirectoryEntry = Pick<AgentMuxStoredAgentSession, 'agentSessionId' | 'hostId' | 'providerId' | 'executorId' | 'workspacePath'> & {
  state: 'active' | 'retired'
  promptTitle?: string
  /** Lower bound from accepted task evidence in the same Session, including its prior Runs. */
  retainedTaskActivityAt?: number
  /** Last confirmed entry into done, even when a later task is in progress. */
  retainedTaskCompletedAt?: number
}

const PROMPT_DERIVED_MAX_LENGTH = 48

/** Match the first meaningful line after leading pasted images in the original prompt. */
export function deriveNameFromPrompt(prompt: string | null | undefined): string | null {
  if (!prompt) return null
  let start = 0
  while (start < prompt.length) {
    const newline = prompt.indexOf('\n', start)
    const line = prompt.slice(start, newline < 0 ? prompt.length : newline)
    const parts = splitPastedImageReferences(line)
    const firstText = parts.findIndex(part => part.kind === 'text' && part.text.trim().length > 0)
    if (firstText >= 0) {
      const title = parts.slice(firstText).map(part => part.text).join('').trim().replace(/\s+/gu, ' ')
      return title.length > PROMPT_DERIVED_MAX_LENGTH ? title.slice(0, PROMPT_DERIVED_MAX_LENGTH - 1).trimEnd() + '…' : title
    }
    if (newline < 0) break
    start = newline + 1
  }
  return null
}

/** Only readable user content is eligible for an automatically derived display name. */
export function directoryPromptText(item: AgentTimelineItem | undefined): string | null {
  if (item?.kind !== 'user_message' || item.contentEligibility === 'private' || item.contentEligibility === 'unconfirmed') return null
  return item.content ?? item.title ?? null
}
