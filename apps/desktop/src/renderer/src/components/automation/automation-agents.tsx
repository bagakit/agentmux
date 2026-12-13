import { useMemo } from 'react'
import { shallow } from 'zustand/vanilla/shallow'
import { resolveAgentPresentationName } from '@agentmux/client-ui/display-name'
import { nameTargetKey } from '@agentmux/core/spatial-graph'
import type { AutomationHostView } from '@agentmux/client-ui/automation'
import type { Row } from '@agentmux/automation'
import type { SessionHistoryReference } from '../../../../shared/contracts'
import { useAppStore, type AppState } from '../../store'
import { originalSessionNameMetadata, sessionNameMetadataKey } from '../../lib/session-name-metadata'
import { agentSessionPresentationIndex, createFirstPromptSelector, uniqueSessionPresentation } from '../../lib/session-presentation'
import { executorAvatarAppearance, ResolvedAgentAvatar } from '../AgentAvatar'
import { FocusListLine } from '../FocusListLine'

type Reference = SessionHistoryReference
const key = (ref: Reference) => sessionNameMetadataKey(ref.hostId, ref.agentSessionId)

export function agentReference(row: Row): Reference | undefined {
  if (!row.agentSessionId || (row.target.kind !== 'agent' && row.target.kind !== 'legacy')) return
  const hostId = row.targetHostId ?? row.ref.hostId
  // A second Host named by a remote owner is in that owner's namespace.
  if (row.ref.hostId !== 'local' && row.ref.hostId !== hostId) return
  return { hostId, agentSessionId: row.agentSessionId }
}

function identify(state: AppState, ref: Reference, prompt: (id: string) => string | null) {
  const { hostId, agentSessionId } = ref
  const matches = agentSessionPresentationIndex(state.sessions).forAgent(hostId, agentSessionId)
  const session = matches.length === 1 ? matches[0] : undefined
  const id = session && uniqueSessionPresentation(state.sessions, session.id) === session ? session.id : undefined
  const retained = originalSessionNameMetadata(state.sessionNameMetadata, ref)
  const source = session ?? retained
  if (!source) return
  const userName = id ? state.agentNames[id] : undefined
  const promptTitle = retained?.promptTitle
  const timeline = id && !userName && !promptTitle ? state.timelines[id] : undefined
  const name = resolveAgentPresentationName({
    userName,
    durableLabel: id ? state.nameLabels[nameTargetKey({ kind: 'agent-session', id })] : undefined,
    promptTitle,
    firstPrompt: id && timeline?.agentSessionId === agentSessionId && (!timeline.sourceHostId || timeline.sourceHostId === hostId)
      ? prompt(id) : undefined,
    fallback: source.label.trim() || source.providerId
  })
  const { providerId, executorId, workspacePath } = source
  const workspace = state.config?.workspaces.find(item => item.hostId === hostId && item.path === workspacePath)
  const project = workspace?.name || workspacePath.split('/').filter(Boolean).at(-1)
  return { ...name, providerId, executorId, project, hostId, appearance: executorAvatarAppearance(state.config, executorId) }
}

type Identity = NonNullable<ReturnType<typeof identify>>

/** Only the original subjects in the open view. Activity, output and object churn do not repaint the agenda. */
export function createAutomationAgentSelector(refs: readonly Reference[]) {
  const subjects = new Map(refs.map(ref => [key(ref), ref]))
  const prompts = new Map<string, ReturnType<typeof createFirstPromptSelector>>()
  let current = new Map<string, Identity>()
  let inputs: readonly unknown[] = []
  return (state: AppState) => {
    const nextInputs = [state.sessions, state.agentNames, state.nameLabels, state.sessionNameMetadata, state.timelines, state.config]
    if (nextInputs.every((value, i) => value === inputs[i])) return current
    inputs = nextInputs
    let next = current
    for (const [k, ref] of subjects) {
      const identity = identify(state, ref, id => {
        let read = prompts.get(id)
        if (!read) { read = createFirstPromptSelector(id); prompts.set(id, read) }
        return read(state)
      })
      if (shallow(identity, current.get(k))) continue
      if (next === current) next = new Map(current)
      if (identity) next.set(k, identity)
      else next.delete(k)
    }
    current = next
    return current
  }
}

export function useAutomationAgents(refs: readonly Reference[]) {
  const select = useMemo(() => createAutomationAgentSelector(refs), [refs])
  const agents = useAppStore(select)
  return useMemo(() => (ref?: Reference) => ref && agents.get(key(ref)), [agents])
}

/** A repeated rule for one target is not a second Agent. Qualify only real namesakes. */
export function agentLabels(hosts: readonly AutomationHostView[], identify: ReturnType<typeof useAutomationAgents>) {
  const names = new Map<string, Set<string>>()
  const projects = new Map<string, Set<string>>()
  function register(index: Map<string, Set<string>>, label: string, owner: string) {
    const seen = index.get(label)
    if (seen) seen.add(owner)
    else index.set(label, new Set([owner]))
  }
  const projectKey = (agent: Identity) => JSON.stringify([agent.name, agent.project])
  for (const host of hosts) for (const row of host.page?.rows ?? []) {
    const agent = identify(agentReference(row))
    if (!agent) continue
    const owner = JSON.stringify([host.hostId, agent.hostId, row.target.kind, row.target.id])
    register(names, agent.name, owner)
    register(projects, projectKey(agent), owner)
  }
  return (row: Row) => {
    const agent = identify(agentReference(row))
    if (!agent) return
    const namesake = names.get(agent.name)!.size > 1
    const mark = namesake && (!agent.project || projects.get(projectKey(agent))!.size > 1) ? row.target.id.slice(-6) : undefined
    const label = namesake ? [agent.name, mark ?? agent.project].join(' · ') : agent.name
    return { agent, label, mark }
  }
}

export function AgentTarget({ agent, mark }: { agent: Identity; mark: string | undefined }) {
  const context = [mark, agent.project, agent.hostId !== 'local' && agent.hostId].filter(Boolean).join(' · ')
  return <FocusListLine identity={<span aria-hidden="true"><ResolvedAgentAvatar label={agent.name} providerId={agent.providerId}
    executorId={agent.executorId} appearance={agent.appearance} size={18} /></span>}
    title={agent.name} agentTitleSource={agent.nameSource}
    supporting={context && <span className="focus-task-list__summary">{context}</span>} />
}
