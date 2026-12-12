import type { AgentSessionHistoryReadPage, AgentSessionHistorySource } from '@agentmux/core'
import { api } from './api'
import { clientIncidentDispatcher, createClientIncidentRecorder } from './client-incident-recorder'
import type { ComposerInputReading } from './use-composer-input-history'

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

type FollowUpTarget = {
  hostId: string; agentSessionId: string; runId: string; nativeSource: AgentSessionHistorySource; settled: boolean; turnId?: string | undefined
}

/** Both input surfaces read the same original native tail. Observation only invalidates draft suggestions. */
export function composerFollowUpReading(target: FollowUpTarget, original?: ComposerInputReading): Pick<ComposerFollowUpSource, 'read' | 'observe' | 'settled'> {
  const { agentSessionId, nativeSource, runId, settled, turnId } = target
  const reference = original?.reference ?? { hostId: target.hostId, agentSessionId }
  const sameSource = (value: AgentSessionHistorySource | undefined) => value?.providerId === nativeSource.providerId &&
    value.nativeSessionId === nativeSource.nativeSessionId
  const diagnostics = createClientIncidentRecorder({
    hostId: reference.hostId, agentSessionId, runId, regionId: () => null, read: () => ({}), send: report => clientIncidentDispatcher().send(report)
  })
  const unavailable = (error: unknown, signal: AbortSignal) => {
    if (!signal.aborted) diagnostics.capture('follow-up-read-failed', 'follow-up-read', error)
  }
  const sourceChanged = { code: 'AGENT_SESSION_HISTORY_SOURCE_CHANGED' }
  return {
    settled,
    async read(signal) {
      const options = { source: 'native', kind: 'follow-ups', limit: 12, expectedRun: { runId } } as const
      try {
        const page = await (original ? original.readHistory(options, signal) : api.sessions.readHistory(reference, options, { signal }))
        if (page.hostId !== reference.hostId || page.agentSessionId !== agentSessionId || !sameSource(page.nativeSource)) {
          unavailable(sourceChanged, signal)
          return 'source-changed'
        }
        if (page.kind !== options.kind) { unavailable({ code: 'CONTROL_PROTOCOL_ERROR' }, signal); return null }
        const reply = page.followUpReply
        if (reply && (!turnId || !reply.turnId || turnId === reply.turnId))
          return { ...reply, revision: page.revision }
      } catch (error) { unavailable(error, signal); return null }
    },
    async observe(onChange, signal) {
      try {
        const conversation = original?.conversation ?? { reference, port: api.conversation }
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
