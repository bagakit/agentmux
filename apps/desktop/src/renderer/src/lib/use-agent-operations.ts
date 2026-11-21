import { useMemo } from 'react'
import { agentOperationsForSubject, type AgentOperationFeedback, type AgentOperationReferences, type AgentOperationSubject } from './agent-operation'
import { useObservedAppStore, type RetainedConsumerScope } from './use-observed-app-store'

const NO_OPERATIONS: readonly AgentOperationFeedback[] = []
const OPERATION_SCOPE: RetainedConsumerScope = { sessionIds: [], navigation: false }

/** Read the original operations for this presentation only when their owning field changes. */
export function useAgentOperations(subject: AgentOperationSubject | null): readonly AgentOperationFeedback[] {
  const hostId = subject?.hostId, agentSessionId = subject?.agentSessionId, regionId = subject?.regionId
  const select = useMemo(() => {
    const original = hostId === undefined ? null : { hostId, agentSessionId, regionId }
    let selected = NO_OPERATIONS
    return ({ agentOperations }: { agentOperations: AgentOperationReferences }) => {
      if (!original) return NO_OPERATIONS
      const next = agentOperationsForSubject(agentOperations, original)
      if (next.length !== selected.length || next.some((operation, index) => operation !== selected[index])) selected = next
      return selected
    }
  }, [hostId, agentSessionId, regionId])
  return useObservedAppStore('agentOperation', true, OPERATION_SCOPE, select)
}
