import { publicFinalReplyText, conversationItemRef, conversationPromptReply, rereadConversationReply, conversationRevision, projectConversationWindow, type ConversationItemRef } from '@agentmux/core/conversation'
import { mintObjectId } from '@agentmux/core/object-id'
import { readTemporaryConversation } from '@agentmux/client-ui/read-conversation-frame'
import { useAppStore, type AppState } from '../store'
import { findSteer } from './agent-steer-index'
import { api } from './api'
import type { FocusContext } from './focus-context'
import { matchesDeriveRuntime } from './derive-source-identity'
import { originalSourceInputOwnerKey } from './original-space-navigation'
import { selectedAgentSession } from './session-presentation'
import { focusRecipients, queueFocusQuery, snapshotFocusAgent, type SelectedFocusAgent } from './focus-selection'
import { recentQueryLimit, type QueryRecipient, type FocusQueryRound, type QueryAddress, type ReplyLocation } from './focus-query-rounds'

export function updateQuery(id: string, change: (round: FocusQueryRound) => FocusQueryRound) {
  useAppStore.setState(state => {
    const round = state.focusQueryRounds.find(item => item.id === id)
    if (!round) return state
    const next = change(round)
    return next === round ? state : { focusQueryRounds: state.focusQueryRounds.map(item => item === round ? next : item) }
  })
}

export function sendQuery(selection: readonly SelectedFocusAgent[], text: string, sources: readonly FocusContext[],
  parent: string | undefined, issue: (agent: SelectedFocusAgent, error: unknown) => void) {
  const agents = focusRecipients(new Map(selection.map((agent, i) => [String(i), agent])))
  const frozen = agents.map(snapshotFocusAgent)
  const inputs = new Map<SelectedFocusAgent, QueryAddress>()
  const results = queueFocusQuery(agents, text, sources, issue, (agent, input) => inputs.set(agent, input))
  const recipients = agents.map((agent, i) => {
    const input = inputs.get(agent)
    return { agent: frozen[i]!, receipt: results.get(agent)!, ...(input ? { input } : {}) }
  })
  const round = { id: mintObjectId(), createdAt: Date.now(), text, recipients, ...(parent ? { parent } : {}) }
  useAppStore.setState(state => ({ focusQueryRounds: [round, ...state.focusQueryRounds].slice(0, recentQueryLimit) }))
  return { round, results }
}

export type Answer = { state: 'reply'; text: string; location: ReplyLocation }
export type Reading = Answer | { state: 'queued' | 'waiting' | 'progress' | 'ambiguous' | 'unknown' | 'no-answer' |
  'failed' | 'interrupted' | 'unavailable' | 'not-queued' | 'checking' | 'manual' | 'edited' }

export function originalAccess(agent: SelectedFocusAgent, sources: readonly FocusContext[]) {
  if (!agent.source?.runtimeId) return
  const access = sources.find(c => c.hostId === agent.hostId && c.id === agent.contextId)?.access
  if (access && access.identity.runtimeId === agent.source.runtimeId && access.identity.agentSessionId === agent.sid &&
    access.isCurrent?.() !== false) return access
}

export async function openOriginalReply(agent: SelectedFocusAgent, sources: readonly FocusContext[], record?: ConversationItemRef,
  reveal?: import('./mailbox-message-navigation').RevealConversationItem) {
  const state = useAppStore.getState()
  if (record && record.agentSessionId !== agent.sid) return { kind: 'unavailable', message: 'This reply belongs to another Agent.' } as const
  if (agent.source) {
    const access = originalAccess(agent, sources)
    if (record && access?.reveal) return access.reveal(record)
    if (access && !record) { access.open(); return }
  } else if (agent.sid && matchesDeriveRuntime(state, agent)) {
    if (record) return reveal ? reveal(record, agent.hostId) : state.revealConversationItem(record, agent.hostId, state.focusExecutionSession)
    const original = selectedAgentSession(state.sessions, { hostId: agent.hostId, sessionId: agent.sid, presentationSessionId: agent.contextId })
    if (original && state.focusExecutionSession(original.id)) return
  }
  return { kind: 'unavailable', message: 'Open the original Agent to check this reply.' } as const
}

function queueState(item: QueryRecipient, queues: AppState['agentSteerQueues']) {
  const { input, agent: { source, sid, contextId } } = item
  if (!input || !sid) return item.receipt === 'Not queued' ? 'not-queued' : item.receipt === 'Edited in queue' ? 'edited' : 'unknown'
  const owner = source?.runtimeId ? originalSourceInputOwnerKey(source.runtimeId, sid) : contextId
  const entry = findSteer(queues[owner], input.operationId)
  if (!entry || entry.archived || entry.error || entry.inputReceipt || entry.resumeInputReceipt) return 'unknown'
  // A crash after intake can leave the local queue paused even though Core already accepted this operation.
  if (entry.awaitingExplicitSend) return entry.inputIntakeStarted ? 'unknown' : 'manual'
  return 'queued'
}

/** Queue-only facts need no history read. A pinned reply remains readable after restart. */
export function localQueryState(item: QueryRecipient, queues: AppState['agentSteerQueues']) {
  if (item.reply) return
  const state = queueState(item, queues)
  if (!item.input?.runId || state === 'manual') return state
}

type WindowRead = ReturnType<typeof readTemporaryConversation>
/** Owned by a single search. Only the recent conversation window is shared, never input evidence or replies. */
export type QueryReplyWindows = Map<string, { signal: AbortSignal; read: WindowRead }>

function recentWindow(windows: QueryReplyWindows, agent: SelectedFocusAgent, signal: AbortSignal, open: () => WindowRead) {
  signal.throwIfAborted()
  const id = JSON.stringify([agent.hostId, agent.sid, agent.runtimeId])
  const cached = windows.get(id)
  if (cached) windows.delete(id)
  if (cached?.signal === signal) {
    windows.set(id, cached)
    return cached.read
  }
  const read = open()
  if (windows.size >= 3) windows.delete(windows.keys().next().value!)
  windows.set(id, { signal, read })
  void read.catch(() => {
    if (windows.get(id)?.read === read) windows.delete(id)
  })
  return read
}

/** Reads never drive the input queue. Mounted readers must keep their original scoped port. */
export async function readQueryReply(item: QueryRecipient, sources: readonly FocusContext[], signal: AbortSignal,
  windows?: QueryReplyWindows): Promise<Reading> {
  const { input, agent } = item
  if (!input && item.reply) return (await readMaterialReplies(agent, sources, signal, item.reply))[0] ?? { state: 'unavailable' }
  const state = useAppStore.getState()
  const local = localQueryState(item, state.agentSteerQueues)
  if (local) return { state: local }
  if (!input?.runId || !agent.sid) return { state: 'unknown' }
  const { sid, contextId, hostId, source } = agent
  if (!source && !matchesDeriveRuntime(state, agent)) return { state: 'unavailable' }
  const access = originalAccess(agent, sources)
  const port = source ? access?.conversationPort : api.conversation
  const reference = source ? access?.conversationReference : { hostId, agentSessionId: sid }
  if (!port || !reference || reference.agentSessionId !== sid) return { state: 'unavailable' }
  const session = source ? access?.session : selectedAgentSession(state.sessions, { hostId, sessionId: sid, presentationSessionId: contextId })
  const key = { kind: 'prompt' as const, agentSessionId: sid, expectedRun: { runId: input.runId }, submissionId: input.operationId }
  const member = access?.inputTarget, admission = member?.target.expectedAdmission
  const target = source ? member && admission && member.target.runtimeId === source.runtimeId && member.target.agentSessionId === sid &&
    member.target.expectedRun.runId === input.runId ? { kind: 'space-member-target' as const,
      target: { hostId: member.hostId, target: { ...member.target, expectedAdmission: admission } } } : undefined
    : session?.kind === 'agent' ? session.control : undefined
  const inspect = async () => {
    if (!target) return
    try {
      const record = await api.sessions.inspectSubmission(target, key)
      if (record?.agentSessionId === sid && record.run.runId === input.runId && record.admission?.submissionId === input.operationId)
        return record.nativeResult
    } catch { /* The original conversation may independently confirm its input. */ }
  }
  const open = () => readTemporaryConversation(port, { ...reference, background: true, limit: 48, maxBytes: 256 * 1024,
    ...(item.reply ? { record: item.reply.record } : { processDetails: 'deferred' }) }, signal, () => {})
  const opening = windows && !source && !item.reply ? recentWindow(windows, agent, signal, open) : open()
  const [snapshot, result] = await Promise.all([opening, inspect()])
  signal.throwIfAborted()
  if (snapshot.hostId !== reference.hostId || snapshot.agentSessionId !== sid || access?.isCurrent?.() === false ||
      !source && !matchesDeriveRuntime(useAppStore.getState(), agent)) return { state: 'unavailable' }
  const reading = projectConversationWindow(snapshot)
  const reply = conversationPromptReply(reading.records, key, result)
  if (reply.state === 'reply') {
    const record = { hostId: snapshot.sourceHostId, agentSessionId: sid, source: reply.source }
    return { state: 'reply', text: reply.text, location: { record, revision: conversationRevision([record, reply.text]) } }
  }
  if (reply.state === 'unknown' && item.reply) {
    const text = rereadConversationReply(reading.records, item.reply.record, item.reply.revision)
    return text ? { state: 'reply', text, location: item.reply } : { state: 'unavailable' }
  }
  const unavailable = snapshot.coverage.some(c => c.source.kind === 'native' && c.current === 'unavailable')
  if (unavailable && (reply.state === 'no-answer' || reply.state === 'unknown')) return { state: 'unavailable' }
  if (reply.state !== 'unknown') return reply
  return { state: queueState(item, useAppStore.getState().agentSteerQueues) }
}

/** A user-initiated picker or a single version check. Neither installs a subscription. */
export async function readMaterialReplies(agent: SelectedFocusAgent, sources: readonly FocusContext[], signal: AbortSignal,
  location?: ReplyLocation): Promise<Answer[]> {
  const { sid, hostId, source } = agent
  if (!sid || !source && !matchesDeriveRuntime(useAppStore.getState(), agent)) return []
  const access = originalAccess(agent, sources)
  const port = source ? access?.conversationPort : api.conversation
  const reference = source ? access?.conversationReference : { hostId, agentSessionId: sid }
  if (!port || !reference || reference.agentSessionId !== sid) return []
  const snapshot = await readTemporaryConversation(port, { ...reference, background: true, limit: 48, maxBytes: 256 * 1024,
    ...(location ? { record: location.record } : { processDetails: 'deferred' }) }, signal, () => {})
  signal.throwIfAborted()
  if (snapshot.hostId !== reference.hostId || snapshot.agentSessionId !== sid || access?.isCurrent?.() === false ||
      !source && !matchesDeriveRuntime(useAppStore.getState(), agent)) return []
  const records = projectConversationWindow(snapshot).records
  if (location) {
    const text = rereadConversationReply(records, location.record, location.revision)
    return text ? [{ state: 'reply', text, location }] : []
  }
  return records.flatMap<Answer>(row => {
    const record = conversationItemRef(row), text = publicFinalReplyText(row)
    if (!record || !text || record.agentSessionId !== sid || record.hostId !== snapshot.sourceHostId) return []
    return [{ state: 'reply', text, location: { record, revision: conversationRevision([record, text]) } }]
  }).reverse().slice(0, 12)
}
