import type { AgentSessionHistoryReadPage, AgentSessionHistorySource } from '@agentmux/core'

export type ComposerFollowUpSource = {
  scope: string
  settled: boolean
  /** A successful empty page withdraws the choices. A failed check can be retried. */
  read(signal: AbortSignal): Promise<FollowUpReply | undefined | null | 'source-changed'>
  observe(onChange: (available: boolean) => void, signal: AbortSignal): Promise<{ closed?: AbortSignal; dispose(): void } | undefined>
  insert(text: string, isCurrent: () => boolean): Promise<void>
}
export type FollowUpReply = NonNullable<AgentSessionHistoryReadPage['followUpReply']> & { revision: string }

export const followUpLine = (text: string) => text.split(/\r\n?|\n|\u2028|\u2029/u).map(line => line.trim()).filter(Boolean).join(' ')

export function followUpDraftLines(draft: string): string[] {
  return draft.split(/\r\n?|\n|\u2028|\u2029/u).map(value => value.trim())
}

export function followUpAlreadyInDraftLines(draftLines: readonly string[], suggestionLine: string): boolean {
  return Boolean(suggestionLine && draftLines.some(value => value === suggestionLine))
}

export function followUpAlreadyInDraft(draft: string, suggestion: string): boolean {
  return followUpAlreadyInDraftLines(followUpDraftLines(draft), followUpLine(suggestion))
}

export function followUpInsertion(draft: string, suggestion: string): string | null {
  const line = followUpLine(suggestion)
  if (!line || followUpAlreadyInDraftLines(followUpDraftLines(draft), line)) return null
  return draft && !draft.endsWith('\n') ? `\n${line}` : line
}

export type FollowUpTarget = {
  hostId: string; agentSessionId: string; runId: string; nativeSource: AgentSessionHistorySource; settled: boolean; turnId?: string | undefined
}

type FollowUpReading = {
  reference: { hostId: string; agentSessionId: string }
  readHistory: import('./use-agent-input-history.js').InputHistoryRead
  conversation: { reference: { hostId: string; agentSessionId: string }
    port: Pick<import('./use-conversation-view.js').ConversationViewClient, 'observeConversation'> }
  onFailure(error: unknown): void
}

/** Both input surfaces read the same original native tail. Observation only invalidates draft suggestions. */
export function composerFollowUpReading(target: FollowUpTarget, original: FollowUpReading): Pick<ComposerFollowUpSource, 'read' | 'observe' | 'settled'> {
  const { agentSessionId, nativeSource, runId, settled, turnId } = target
  const reference = original.reference
  const sameSource = (value: AgentSessionHistorySource | undefined) => value?.providerId === nativeSource.providerId &&
    value.nativeSessionId === nativeSource.nativeSessionId
  const unavailable = (error: unknown, signal: AbortSignal) => {
    if (!signal.aborted) original.onFailure(error)
  }
  const sourceChanged = { code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' }
  return {
    settled,
    async read(signal) {
      const options = { source: 'native', kind: 'follow-ups', limit: 12, expectedRun: { runId } } as const
      try {
        const page = await original.readHistory(options, signal)
        if (page.hostId !== reference.hostId || page.agentSessionId !== agentSessionId || !sameSource(page.nativeSource)) {
          unavailable(sourceChanged, signal)
          return 'source-changed'
        }
        if (page.kind !== options.kind) { unavailable({ code: 'CONTROL_PROTOCOL_ERROR' }, signal); return null }
        const reply = page.followUpReply
        if (!reply) return
        // Native activity can still point at the original reply while the background turn settles.
        const latestTurn = reply.throughTurnId ?? reply.turnId
        if (turnId && latestTurn && turnId !== latestTurn && turnId !== reply.turnId) return
        return { ...reply, revision: page.revision }
      } catch (error) { unavailable(error, signal); return null }
    },
    async observe(onChange, signal) {
      try {
        const conversation = original.conversation
        // Opening may replay newer native notifications before the handle resolves.
        let nativeAvailable: boolean | undefined
        const handle = await conversation.port.observeConversation(conversation.reference, value => {
          if (value.agentSessionId !== agentSessionId) return
          if (value.source.kind === 'native' && sameSource(value.source)) {
            nativeAvailable = value.kind === 'invalidated'
            onChange(nativeAvailable)
          } else if (!settled && nativeAvailable !== false && value.source.kind === 'captured' && value.kind === 'invalidated') onChange(true)
        }, { signal })
        const coverage = handle.coverage.find(value => value.source.kind === 'native' && sameSource(value.source))
        if (!coverage) {
          handle.dispose()
          throw sourceChanged
        }
        if (coverage.current === 'unsupported') {
          handle.dispose()
          return
        }
        if (nativeAvailable === undefined && coverage.current === 'unavailable') {
          nativeAvailable = false
          onChange(false)
        }
        return handle
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code === 'AGENT_SESSION_HISTORY_OBSERVATION_UNSUPPORTED') return
        unavailable(error, signal)
        throw error
      }
    }
  }
}
