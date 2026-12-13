import { useMemo } from 'react'
import { collaborationSubjectKey } from './agent-collaboration'
import type { FocusContext } from './focus-context'

/** Route all map operations by the same original identity, including contexts
 * whose presentation ID belongs to a different host. */
export function focusMapSubject(context: FocusContext) {
  return {
    hostId: context.control?.hostId ?? context.hostId,
    agentSessionId: context.control?.agentSessionId ?? context.id,
  }
}

export function useFocusMapRoute(address: string | null, contexts: readonly FocusContext[],
  matches: readonly FocusContext[] | null, suggest: boolean) {
  // Filtering hides candidates without redirecting the workface.
  const addressedContext = useMemo(() => address
    ? contexts.find(row => collaborationSubjectKey(focusMapSubject(row)) === address) : undefined, [address, contexts])
  const { scope, choices } = useMemo(() => {
    const choices: { id: string; name: string; detail: string }[] = []
    if (!matches) return { scope: undefined, choices }
    const scope = new Set<string>()
    for (const row of matches) {
      const subject = focusMapSubject(row)
      const id = collaborationSubjectKey(subject)
      if (scope.has(id)) continue
      scope.add(id)
      if (suggest) choices.push({ id, name: row.name, detail: subject.hostId + ' · ' + subject.agentSessionId })
    }
    return { scope, choices }
  }, [matches, suggest])
  return { addressedContext, scope, choices }
}
