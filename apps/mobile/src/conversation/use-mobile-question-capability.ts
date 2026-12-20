import { useEffect, useMemo, useReducer, useState } from 'react'
import type { AgentCapabilities } from '@agentmux/core'
import { nativeTargetSourceUnconfirmed } from '@agentmux/core/agent-status'
import { errorMessage } from './delivery'
import type { MobileConversationClient } from './mobile-conversation-client'
import type { useHostedConversation } from './use-hosted-conversation'

type Capability = { route?: AgentCapabilities['asyncQuestionReply']; issue?: string }

/** A missing directory can be bypassed by an exact declaration read. A Provider
 * that already declared its capabilities owns the answer, including no route. */
export function useMobileQuestionCapability(client: MobileConversationClient | null, sessionId: string | null,
  reading: ReturnType<typeof useHostedConversation>, active: boolean, local: Capability & { declared: boolean }) {
  const [revision, retry] = useReducer(value => value + 1, 0)
  const { page, pageOwner, session } = reading
  const providerId = session?.providerId, nativeSessionId = page?.source.nativeSessionId
  const hostId = session?.hostId, runId = session?.run.runId
  const hasQuestion = useMemo(() => !local.declared && page?.items.some(item =>
    item.turnId && item.questionRequest?.delivery === 'async'), [local.declared, page])
  const needed = active && hasQuestion && client && session && page && !client.memberRuntimeId && !client.questionOnlyInteractions &&
    Boolean(client.replySessionQuestion && client.forwardRpc) && pageOwner?.client === client &&
    pageOwner.agentSessionId === sessionId && page.agentSessionId === sessionId && session.agentSessionId === sessionId &&
    reading.frame?.sourceHostId === hostId && page.source.providerId === providerId && !nativeTargetSourceUnconfirmed(session) &&
    session.nativeHandle?.kind === 'provider' && session.nativeHandle.providerId === providerId &&
    session.nativeHandle.sessionId === nativeSessionId
  const owner = needed ? client?.runtimeOwnerIdentity?.() : null
  const runtimeId = owner?.runtimeId, ownerInstanceId = owner?.ownerInstanceId
  // Scope a result to this visit, even when the new client has the same SID.
  const query = useMemo(() => needed && client && runtimeId && providerId ? { client, runtimeId, ownerInstanceId, providerId } : null,
    [needed, client, runtimeId, ownerInstanceId, providerId, sessionId, hostId, runId, nativeSessionId, revision])
  const [result, setResult] = useState<Capability & { query: NonNullable<typeof query> }>()
  useEffect(() => {
    if (!query) return
    const { client, runtimeId, ownerInstanceId, providerId } = query
    const controller = new AbortController()
    const current = () => {
      if (controller.signal.aborted) return false
      const identity = client.runtimeOwnerIdentity?.()
      return identity?.runtimeId === runtimeId && identity.ownerInstanceId === ownerInstanceId
    }
    void (async () => {
      try {
        // Like the original conversation read, "local" addresses this authenticated Runtime.
        const observation = await client.forwardRpc!('agent.provider.ls', { hostId: 'local', providerId },
          { signal: controller.signal }, ownerInstanceId ? { runtimeId, ownerInstanceId } : undefined)
        if (!current()) return
        const [entry] = observation.catalog
        if (observation.routeHostId !== 'local' || observation.runtimeId !== runtimeId ||
            observation.catalog.length !== 1 || entry?.id !== providerId) throw new Error('尚未确认原执行端的提问能力，请重新核对。')
        setResult({ query, route: entry.capabilities.asyncQuestionReply })
      } catch (error) {
        if (current()) setResult({ query, issue: errorMessage(error) })
      }
    })()
    return () => controller.abort()
  }, [query])
  const answer = query ? result?.query === query ? result : undefined : local
  return { route: answer?.route, issue: answer?.issue, retry }
}
