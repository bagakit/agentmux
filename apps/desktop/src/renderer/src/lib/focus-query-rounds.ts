import type { ConversationItemRef } from '@agentmux/core/conversation'
import type { SelectedFocusAgent, QueryReceipt } from './focus-selection'

// An interrupted Agent can accept an operation before Core reports the delivery Run.
export type QueryAddress = { operationId: string; runId?: string }
export type ReplyLocation = { record: ConversationItemRef; revision: string }
export type QueryRecipient = {
  agent: SelectedFocusAgent
  receipt: QueryReceipt | 'Edited in queue'
  input?: QueryAddress
  seen?: string
  reply?: ReplyLocation
}
export type StoredInput =
  | { kind: 'reference'; agent: SelectedFocusAgent }
  | { kind: 'excerpt'; agent: SelectedFocusAgent; location: ReplyLocation; resultId?: string }
export type QuerySummary = {
  id: string
  createdAt: number
  actionId: string
  label: string
  citations: boolean
  recipient: QueryRecipient
  inputs: StoredInput[]
}
export type FocusQueryRound = {
  id: string
  createdAt: number
  text: string
  recipients: QueryRecipient[]
  parent?: string
  summary?: QuerySummary
  history?: QuerySummary[]
  materialOnly?: boolean
}

/** The operation may now belong to an earlier result. Never silently move it to the latest step. */
export function updateQueryRecipient(round: FocusQueryRound, operationId: string, change: (item: QueryRecipient) => QueryRecipient) {
  const index = round.recipients.findIndex(r => r.input?.operationId === operationId)
  if (index >= 0) {
    const before = round.recipients[index]!, after = change(before)
    if (after === before) return round
    const recipients = round.recipients.slice()
    recipients[index] = after
    return { ...round, recipients }
  }
  if (round.summary?.recipient.input?.operationId === operationId) {
    const recipient = change(round.summary.recipient)
    return recipient === round.summary.recipient ? round : { ...round, summary: { ...round.summary, recipient } }
  }
  const step = round.history?.find(item => item.recipient.input?.operationId === operationId)
  if (!step) return round
  const recipient = change(step.recipient)
  return recipient === step.recipient ? round : { ...round, history: round.history!.map(item => item === step ? { ...step, recipient } : item) }
}

// Only the authored question and original references survive reload. The conversation owns every answer.
export const recentQueryLimit = 24
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const id = (v: unknown): v is string => typeof v === 'string' && !!v && !v.includes('\0')
function location(value: unknown, sid: unknown) {
  if (!object(value) || !id(value.revision) || !object(value.record)) return false
  const { source, hostId, agentSessionId } = value.record
  return id(hostId) && agentSessionId === sid && object(source) && source.kind === 'native' &&
    id(source.recordId) && id(source.nativeSessionId) && id(source.providerId)
}
function recipient(value: unknown): value is QueryRecipient {
  if (!object(value) || !object(value.agent)) return false
  const { agent, input, receipt, reply, seen } = value
  return id(agent.hostId) && id(agent.contextId) && typeof agent.name === 'string' &&
    (agent.runtimeId === undefined || id(agent.runtimeId)) &&
    (agent.sid === undefined || id(agent.sid)) &&
    (agent.source === undefined || object(agent.source) && (agent.source.runtimeId === null || id(agent.source.runtimeId)) &&
      id(agent.sid) && agent.source.agentSessionId === agent.sid) &&
    (receipt === 'Queued' || receipt === 'Not queued' || receipt === 'Check conversation' ||
      receipt === 'Edited in queue' && input === undefined && reply === undefined) &&
    (input === undefined || id(agent.sid) && object(input) && id(input.operationId) && (input.runId === undefined || id(input.runId))) &&
    (seen === undefined || id(seen)) && (reply === undefined || location(reply, agent.sid))
}

export function sameLocation(a: ReplyLocation | undefined, b: ReplyLocation) {
  const x = a?.record, y = b.record
  return a?.revision === b.revision && x?.hostId === y.hostId && x?.agentSessionId === y.agentSessionId &&
    x?.source.kind === 'native' && y.source.kind === 'native' && x.source.providerId === y.source.providerId &&
    x.source.nativeSessionId === y.source.nativeSessionId && x.source.recordId === y.source.recordId
}

export function validStoredInput(input: unknown): input is StoredInput {
  if (!object(input) || !object(input.agent) || !id(input.agent.sid) || !recipient({ agent: input.agent, receipt: 'Queued' })) return false
  if (input.kind === 'reference') return input.resultId === undefined && !input.agent.source
  return input.kind === 'excerpt' && location(input.location, input.agent.sid) &&
    (input.resultId === undefined || id(input.resultId))
}

export function matchesMaterialResult(parent: QueryRecipient, origin: Extract<StoredInput, { kind: 'excerpt' }>) {
  const { agent } = origin
  return parent.agent.hostId === agent.hostId && parent.agent.sid === agent.sid &&
    (parent.agent.runtimeId === undefined || parent.agent.runtimeId === agent.runtimeId) &&
    parent.agent.source?.runtimeId === agent.source?.runtimeId && sameLocation(parent.reply, origin.location)
}

// Process oldest first. A result may cite a frozen output of an earlier step, never itself or a future step.
function restoreStep(value: unknown, earlier: Map<string, QuerySummary>, round: FocusQueryRound): QuerySummary | undefined {
  if (!object(value) || !recipient(value.recipient)) return
  if (Array.isArray(value.sources) && !value.inputs && !value.id && !earlier.size) {
    const inputs: StoredInput[] = []
    for (const ref of value.sources) {
      if (!object(ref) || typeof ref.index !== 'number' || !Number.isInteger(ref.index)) return
      const original = round.recipients[ref.index]
      if (!original || !location(ref.location, original.agent.sid)) return
      inputs.push({ kind: 'excerpt', agent: original.agent, location: ref.location as ReplyLocation })
    }
    if (inputs.length) return { id: value.recipient.input?.operationId ?? round.id, createdAt: round.createdAt,
      actionId: 'reply-summary', label: 'Summary', citations: true, recipient: value.recipient, inputs }
    return
  }
  if (!id(value.id) || earlier.has(value.id) || !Number.isSafeInteger(value.createdAt) || !id(value.actionId) ||
      !id(value.label) || typeof value.citations !== 'boolean' || !Array.isArray(value.inputs) || !value.inputs.length) return
  const inputs: StoredInput[] = []
  for (const input of value.inputs) {
    if (!validStoredInput(input)) return
    const { agent } = input
    if (input.kind === 'reference') {
      if (value.citations) return
      inputs.push({ kind: 'reference', agent })
      continue
    }
    if (input.resultId !== undefined) {
      const parent = earlier.get(input.resultId)?.recipient
      if (!parent || !matchesMaterialResult(parent, input)) return
    }
    inputs.push({ kind: 'excerpt', agent, location: input.location, ...(input.resultId ? { resultId: input.resultId } : {}) })
  }
  return { id: value.id, actionId: value.actionId, label: value.label, createdAt: value.createdAt as number,
    citations: value.citations, recipient: value.recipient, inputs }
}

export function restoreFocusQueries(input: unknown): FocusQueryRound[] {
  if (!Array.isArray(input)) return []
  const known = new Set<string>(), rounds: FocusQueryRound[] = []
  for (const item of input) {
    if (!object(item) || !id(item.id) || known.has(item.id) || !Number.isSafeInteger(item.createdAt) ||
        typeof item.text !== 'string' || !item.text.trim() || item.parent !== undefined && !id(item.parent) ||
        !Array.isArray(item.recipients) || !item.recipients.length || !item.recipients.every(recipient)) continue
    const round: FocusQueryRound = { id: item.id, createdAt: item.createdAt as number, text: item.text, recipients: item.recipients,
      ...(item.parent ? { parent: item.parent } : {}), ...(item.materialOnly === true ? { materialOnly: true } : {}) }
    const earlier = new Map<string, QuerySummary>()
    for (const step of [...(Array.isArray(item.history) ? item.history : []), item.summary]) {
      const value = restoreStep(step, earlier, round)
      if (value) earlier.set(value.id, value)
    }
    const history = [...earlier.values()], summary = history.pop()
    if (summary) round.summary = summary
    if (history.length) round.history = history
    known.add(item.id)
    rounds.push(round)
    if (rounds.length === recentQueryLimit) break
  }
  return rounds
}
