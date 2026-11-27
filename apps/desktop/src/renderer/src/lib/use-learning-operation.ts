import { useLayoutEffect, useState } from 'react'
import type { AgentLearningOperation } from '@agentmux/core/agent-learning'

type Observer = (operation: AgentLearningOperation) => void
const observers = new Map<string, Set<Observer>>()

/** Deliver Host receipts to the currently mounted reviews for this source. Reopening always reads the Host. */
export function useLearningOperation(sourceKey: string) {
  const [operation, setOperation] = useState<AgentLearningOperation | null>(null)
  useLayoutEffect(() => {
    const listeners = observers.get(sourceKey) ?? new Set<Observer>()
    const observe: Observer = value => setOperation(previous => {
      if (previous?.operationId !== value.operationId) return value
      // Approval is durable and does not advance the candidate revision.
      return previous.revision > value.revision || previous.approved && !value.approved ? previous : value
    })
    listeners.add(observe)
    observers.set(sourceKey, listeners)
    return () => {
      listeners.delete(observe)
      if (!listeners.size) observers.delete(sourceKey)
    }
  }, [sourceKey])
  const publish = (value: AgentLearningOperation) => observers.get(sourceKey)?.forEach(observe => observe(value))
  return [operation, publish] as const
}
