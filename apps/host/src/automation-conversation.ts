import type { AutomationTarget } from '@agentmux/cadence'
import { AgentMuxError, continuousProgressRequestDigest, type AutomationConversationChoice, type AutomationConversationTarget } from '@agentmux/core'
import type { MoteMainReader } from '@agentmux/core/mote-dialogue'
import { sameMotePreferencesTarget, type MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import type { createAutomationAgentOwner } from './automation-owner.js'
import { moteTargetKey } from './mote-main-observation.js'

export type MoteAutomationWork = { kind: 'internal'; mote: MotePreferencesTarget; readsMessages?: true } & AutomationConversationChoice
export type WorkspaceScheduleThread = { kind: 'workspace'; thread: 'reuse'; space: MotePreferencesTarget }
export type InternalScheduleThread = MoteAutomationWork | WorkspaceScheduleThread

export class ManualInputYield extends Error {
  constructor() { super('Manual input took priority on this Run. The original occurrence remains due.') }
}

export function createInputPreparations() {
  const preparing = new Map<string, Set<AbortController>>()
  const recent = new Map<string, number>()
  let resolving = 0
  let sequence = 0
  const address = (session: string, run: { runId: string }) => JSON.stringify([session, run.runId])
  return {
    yieldToInput(session: string, run: { runId: string }) {
      const target = address(session, run)
      if (resolving) recent.set(target, ++sequence)
      for (const controller of preparing.get(target) ?? []) controller.abort(new ManualInputYield())
    },
    begin(controller = new AbortController()) {
      const started = sequence
      resolving++
      let current: string | undefined
      let released = false
      function resolved() {
        if (--resolving === 0) recent.clear()
      }
      function release() {
        if (released) return
        released = true
        if (!current) return resolved()
        const group = preparing.get(current)!
        group.delete(controller)
        if (!group.size) preparing.delete(current)
      }
      return {
        bind(session: string, run: { runId: string }) {
          if (released || current) return
          current = address(session, run)
          const interrupted = (recent.get(current) ?? 0) > started
          resolved()
          const group = preparing.get(current) ?? new Set<AbortController>()
          group.add(controller)
          preparing.set(current, group)
          if (interrupted) controller.abort(new ManualInputYield())
        },
        signal: controller.signal,
        release
      }
    }
  }
}

export function assertScheduleInputEpoch(original: string | undefined, current: string | undefined) {
  if (original !== current) throw new AgentMuxError(
    'This arrangement belongs to a different input storage epoch. Its original requests are retained. Review them before creating a new arrangement.',
    'AGENT_PROMPT_INPUT_UNCONFIRMED')
}

const stable = (label: string, input: unknown) => label + '-' + continuousProgressRequestDigest(input)

// The spelling of persisted Thread addresses predates event rules. Do not rekey them.
export function conversationKey(work: InternalScheduleThread, rule: string, at: number) {
  if (work.kind === 'internal' && work.destination) {
    const target = work.destination
    if (target.kind === 'thread') return target.threadId
    if (target.kind === 'agent') return stable('automation-agent', target.agentId)
    return stable('automation-main', moteTargetKey(work.mote))
  }
  return work.thread === 'shared'
    ? stable('mote-automation-thread', moteTargetKey(work.mote))
    : stable('mote-schedule-thread', [rule, work.thread === 'reuse' ? null : at])
}

export function agentContentionTarget(hostId: string, agentId: string): AutomationTarget {
  return ['agent', hostId, agentId]
}

// A Hook's saved conversation address stays stable for receipt lookup. Admission
// shares the Agent's queue with Progress when that Agent is the explicit recipient.
export function conversationContentionTarget(hostId: string, work: InternalScheduleThread, rule: string, at: number): AutomationTarget {
  if (work.kind === 'internal' && work.destination?.kind === 'agent')
    return agentContentionTarget(hostId, work.destination.agentId)
  return ['mote-schedule-thread', hostId, conversationKey(work, rule, at)]
}

type AgentOwner = Pick<ReturnType<typeof createAutomationAgentOwner>, 'resolve'>
export type ConversationOwners = { main: MoteMainReader; agents: AgentOwner }

const waiting = (): never => { throw new AgentMuxError('Waiting for the original conversation’s current recipient.', 'AUTOMATION_RECIPIENT_UNCONFIRMED') }

/** Resolve a role or persistent Agent without adopting, creating or taking over a Session. */
export async function currentRecipient(owners: ConversationOwners | undefined, home: MotePreferencesTarget, moteId: string | undefined,
  target: Exclude<AutomationConversationTarget, { kind: 'thread' }>) {
  if (!owners || !moteId) return waiting()
  if (target.kind === 'mote') {
    const snapshot = await owners.main.readCurrentMoteMain(home)
    if (!sameMotePreferencesTarget(snapshot.target,home) || snapshot.status !== 'ready' || snapshot.identity?.moteId !== moteId || snapshot.identity.hostId !== 'local' ||
        snapshot.current?.hostId !== 'local' || !snapshot.roleRevision) return waiting()
    return { sessionId: snapshot.current.sessionId, confirm: () => owners.main.assertCurrent(snapshot) }
  }
  const read = async () => {
    const scope = await owners.agents.resolve({agentId:target.agentId})
    if (scope.retired || scope.agentId !== target.agentId || scope.target.hostId !== 'local') return waiting()
    return scope.target.agentSessionId
  }
  const sessionId = await read()
  return {sessionId, confirm: async () => { if (await read() !== sessionId) waiting() }}
}
