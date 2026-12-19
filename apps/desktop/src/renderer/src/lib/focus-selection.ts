import type { AgentMuxFocusContextReference } from '@agentmux/core/focus-control'
import { agentRelationKey } from '@agentmux/core/agent-derived-actions'
import { deriveRuntimeId, matchesDeriveRuntime } from './derive-source-identity'
import { formatSessionAddress } from './agent-address'
import { focusContextIdentityKey } from './focus-context-identity'
import type { FocusContext } from './focus-context'
import { originalSourceInputOwnerKey } from './original-space-navigation'
import { selectedAgentSession } from './session-presentation'
import { copyTextToClipboard } from './clipboard-copy'
import { useAppStore } from '../store'

/** Keep the identity witnessed at check time, without retaining a live card or its history. */
export type SelectedFocusAgent = AgentMuxFocusContextReference & {
  name: string
  sid: string | undefined
  runtimeId?: string | undefined
  source?: { runtimeId: string | null; agentSessionId: string }
}
export function selectFocusAgent(context: FocusContext): SelectedFocusAgent {
  const source = context.access?.identity
  const runtimeId = !source && context.control?.hostId === context.hostId
    ? deriveRuntimeId(useAppStore.getState(), context.hostId) : undefined
  return { hostId: context.hostId, contextId: context.id, name: context.name,
    sid: source?.agentSessionId ?? context.control?.agentSessionId, ...(source ? { source } : runtimeId ? { runtimeId } : {}) }
}

export function focusSelectionReferences(selection: ReadonlyMap<string, AgentMuxFocusContextReference>) {
  return [...selection.keys()].sort().map(key => {
    const { hostId, contextId } = selection.get(key)!
    return { hostId, contextId }
  })
}

// Keep the object used by the selection/receipt map. History also needs facts confirmed since selection.
export function snapshotFocusAgent(agent: SelectedFocusAgent): SelectedFocusAgent {
  if (agent.source || agent.runtimeId) return agent
  const runtimeId = deriveRuntimeId(useAppStore.getState(), agent.hostId)
  return runtimeId ? { ...agent, runtimeId } : agent
}

export function focusRecipients(selection: ReadonlyMap<string, SelectedFocusAgent>) {
  const agents = new Map<string, SelectedFocusAgent>()
  const state = useAppStore.getState()
  for (const [key, agent] of selection) {
    const identity = agent.sid ? agentRelationKey({ hostId: agent.hostId, agentSessionId: agent.sid },
      agent.source ? agent.source.runtimeId ?? undefined : agent.runtimeId ?? deriveRuntimeId(state, agent.hostId)) : key
    if (!agents.has(identity)) agents.set(identity, agent)
  }
  return [...agents.values()]
}

export async function copyFocusAgents(agents: readonly SelectedFocusAgent[]) {
  const { reportError } = useAppStore.getState()
  const links: string[] = []
  for (const agent of agents) {
    if (!agent.sid) {
      reportError(new Error(`Cannot confirm the Agent link for ${agent.name}. Refresh its identity and try again. The clipboard is unchanged.`))
      return false
    }
    // A mounted Source shares the same Runtime-qualified identity as its individual menu.
    links.push(agent.source ? JSON.stringify(agent.source) : formatSessionAddress(agent.sid))
  }
  return copyTextToClipboard(links.join('\n'), reportError)
}

export type QueryReceipt = 'Queued' | 'Not queued' | 'Check conversation'

/** One ordinary conversation input per original Agent. Never answer a native question or take a draft. */
export function queueFocusQuery(agents: readonly SelectedFocusAgent[], text: string, sources: readonly FocusContext[],
  onIssue: (agent: SelectedFocusAgent, error: unknown) => void,
  admitted?: (agent: SelectedFocusAgent, address: import('./focus-query-rounds').QueryAddress) => void) {
  const results = new Map<SelectedFocusAgent, QueryReceipt>()
  const mounted = new Map<string, FocusContext>()
  if (agents.some(agent => agent.source)) {
    for (const context of sources) mounted.set(focusContextIdentityKey(context.hostId, context.id), context)
  }
  for (const agent of agents) {
    const { hostId, contextId, sid, source } = agent
    const state = useAppStore.getState()
    const reject = (error: unknown) => onIssue(agent, error)
    const capture = (runId: string) => (operationId: string) => admitted?.(agent, { runId, operationId })
    results.set(agent, 'Not queued')
    if (!sid) continue
    try {
      let queued: boolean
      if (source) {
        const access = mounted.get(focusContextIdentityKey(hostId, contextId))?.access
        const member = access?.inputTarget, session = access?.session
        if (!member || access?.isCurrent?.() === false || !source.runtimeId || member.target.runtimeId !== source.runtimeId || member.target.agentSessionId !== sid ||
          session?.kind !== 'agent' || session.control.agentSessionId !== sid || session.control.run.runId !== member.target.expectedRun.runId) continue
        queued = state.send(originalSourceInputOwnerKey(source.runtimeId, sid), text, reject, 'manual', undefined,
          { taskDelivery: true, onAdmitted: capture(session.control.run.runId), originalSession: session, originalMember: member })
      } else {
        const session = selectedAgentSession(state.sessions, { hostId, sessionId: sid, presentationSessionId: contextId })
        if (!session || !matchesDeriveRuntime(state, agent)) continue
        queued = state.send(session.id, text, reject, 'manual', undefined, { taskDelivery: true, onAdmitted: capture(session.control.run.runId) })
      }
      if (queued) results.set(agent, 'Queued')
    } catch (error) {
      results.set(agent, 'Check conversation')
      reject(error)
    }
  }
  return results
}
