import { collaborationSubjectKey } from './agent-collaboration'
import type { FocusContext } from './focus-context'
import type { CollaborationPulse } from './use-collaboration-reading'

export type FocusListActivity = { pulse: CollaborationPulse; direction: 'sent' | 'received' | 'self' | 'updated' }

export function focusListActivityKey(context: Pick<FocusContext, 'id' | 'hostId' | 'control'>) {
  return collaborationSubjectKey({ hostId: context.control?.hostId ?? context.hostId, agentSessionId: context.control?.agentSessionId ?? context.id })
}

function indexFocusListActivity(pulses: readonly CollaborationPulse[], previous: ReadonlyMap<string, FocusListActivity>) {
  const next = new Map<string, FocusListActivity>()
  for (const pulse of pulses) {
    for (const agentSessionId of new Set([pulse.sender, pulse.recipient])) {
      const key = collaborationSubjectKey({ hostId: pulse.hostId, agentSessionId })
      const direction = pulse.kind === 'supervision' ? 'updated' : pulse.sender === pulse.recipient ? 'self' : agentSessionId === pulse.sender ? 'sent' : 'received'
      const held = previous.get(key)
      next.set(key, held?.pulse === pulse && held.direction === direction ? held : { pulse, direction })
    }
  }
  return next
}

/** A short-lived reading cue updates only its original Host-qualified endpoints. */
export function createFocusListActivity() {
  let current = new Map<string, FocusListActivity>()
  const listeners = new Map<string, Set<() => void>>()
  return {
    read: (key: string) => current.get(key),
    subscribe(key: string, notify: () => void) {
      const matched = listeners.get(key) ?? new Set()
      matched.add(notify)
      listeners.set(key, matched)
      return () => {
        matched.delete(notify)
        if (!matched.size) listeners.delete(key)
      }
    },
    publish(pulses: readonly CollaborationPulse[]) {
      const previous = current
      current = indexFocusListActivity(pulses, previous)
      for (const key of new Set([...previous.keys(), ...current.keys()])) {
        if (previous.get(key) !== current.get(key)) listeners.get(key)?.forEach(notify => notify())
      }
    }
  }
}
