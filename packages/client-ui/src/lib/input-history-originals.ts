import type { AgentSessionHistoryReadPage, AgentSessionUserMessage, AgentTimelineItem, AgentTimelineSnapshot } from '@agentmux/core'
import { conversationRecordId, type ConversationWindowSnapshot } from '@agentmux/core/conversation'
import { conversationMessageSourceKey } from './conversation-message-location.js'

export type Cut = { sourceHostId: string; epoch: string; sequence: number }
export type InputHistoryReading = {
  inputs?: readonly import('@agentmux/core/conversation').ConversationInputEntity[]
  messages: readonly AgentSessionUserMessage[]
  captured?: Cut & { agentSessionId: string; items: readonly AgentTimelineItem[] }
}

export function conversationInputReading(messages: readonly AgentSessionUserMessage[],
  snapshot?: ConversationWindowSnapshot | null, timeline?: AgentTimelineSnapshot | null, inputs?: InputHistoryReading['inputs']): InputHistoryReading {
  const cut = snapshot?.window.checkpoint.frontier.cuts.find(cut => cut.kind === 'captured')
  if (!cut || !timeline?.sourceHostId || timeline.sourceHostId !== snapshot?.sourceHostId ||
    timeline.agentSessionId !== snapshot.agentSessionId) return { messages }
  return { messages, ...(inputs ? { inputs } : {}), captured: { agentSessionId: timeline.agentSessionId, sourceHostId: timeline.sourceHostId,
    epoch: cut.epoch, sequence: cut.sequence, items: timeline.items } }
}

export type OriginalInput = { message: AgentSessionUserMessage; cut?: Cut }
type Change = { cut: Cut } & ({ message: AgentSessionUserMessage } | { kind: Exclude<AgentTimelineItem['kind'], 'user_message'> })
export type InputChanges = ReadonlyMap<string, Change>
const changeKey = (id: string, cut: Cut) => JSON.stringify([cut.epoch, id])
export const readingCut = ({ sourceHostId, epoch, sequence }: Cut): Cut => ({ sourceHostId, epoch, sequence })

const key = (message: AgentSessionUserMessage) => message.sourceRecord?.record.source.kind === 'captured'
  ? conversationRecordId(message.sourceRecord.record)
  : conversationMessageSourceKey(message.agentSessionId, message.source) ?? message.id

function original(message: AgentSessionUserMessage, cut: Cut | undefined): OriginalInput {
  const record = message.sourceRecord?.record
  return cut && record?.hostId === cut.sourceHostId && record.agentSessionId === message.agentSessionId &&
    record.source.kind === 'captured' && message.source.kind === 'captured' &&
    message.rawId === record.source.recordId && message.source.submissionId === record.source.recordId
    ? { message, cut } : { message }
}

function newer(next: Cut | undefined, before: Cut): boolean {
  return !!next && next.sourceHostId === before.sourceHostId && next.epoch === before.epoch && next.sequence > before.sequence
}

function admit(entries: Map<string, OriginalInput>, row: OriginalInput) {
  const id = key(row.message), before = entries.get(id)
  if (!before || (before.cut ? newer(row.cut, before.cut)
    : !before.message.sourceRecord || before.message.source.kind === 'native' && row.message.sourceRecord)) entries.set(id, row)
}

/** A refresh cannot advance the proof of records outside the new query page. */
export function admitInputPage(held: readonly OriginalInput[], page: AgentSessionHistoryReadPage): OriginalInput[] {
  const entries = new Map(held.map(row => [key(row.message), row]))
  const stream = page.capturedStream
  const cut = stream && page.sourceHostId ? { sourceHostId: page.sourceHostId, epoch: stream.epoch, sequence: stream.sequence } : undefined
  for (const message of page.userMessages!) admit(entries, original(message, cut))
  return [...entries.values()]
}

/** Only the in-flight captured read and active older contributions can still
 * need an observed correction. Neither window order nor clipping is evidence. */
export function reconcileInputs<Page extends { source: string; loading: boolean; started?: readonly Cut[]; records: readonly OriginalInput[] }>(
  pages: readonly Page[], held: InputChanges | undefined, readings: readonly InputHistoryReading[], filtered: boolean
) {
  const pending = pages.find(page => page.source === 'captured' && page.loading)
  const changes = new Map(held)
  const observe = (id: string, fact: Change) => {
    const k = changeKey(id, fact.cut), before = changes.get(k)
    if (!before || newer(fact.cut, before.cut)) changes.set(k, fact)
  }

  const entries = new Map<string, OriginalInput>()
  for (const page of pages) for (const row of page.records) admit(entries, row)
  const live: { id: string; cut: Cut; message: AgentSessionUserMessage }[] = []
  const frames: { captured: NonNullable<InputHistoryReading['captured']>; cut: Cut; inFlight: boolean }[] = []
  for (const { messages, captured } of readings) {
    const cut = captured && readingCut(captured)
    const inFlight = !!pending && !!cut && !pending.started?.some(start =>
      start.sourceHostId === cut.sourceHostId && start.epoch === cut.epoch && start.sequence >= cut.sequence)
    for (const message of messages) {
      const row = original(message, cut)
      admit(entries, row)
      if (row.cut) {
        const id = key(message)
        live.push({ id, message, cut: row.cut })
        if (inFlight) observe(id, { message, cut: row.cut })
      }
    }
    if (captured && cut) frames.push({ captured, cut, inFlight })
  }
  for (const { captured, cut, inFlight } of frames) {
    if (!inFlight && !entries.size) continue
    for (const item of captured.items) {
      if (item.kind === 'user_message' || item.agentSessionId !== captured.agentSessionId) continue
      const id = conversationRecordId({ hostId: captured.sourceHostId, agentSessionId: item.agentSessionId,
        source: { kind: 'captured', recordId: item.id } })
      const prior = entries.get(id)?.cut
      if (inFlight || prior && newer(cut, prior)) observe(id, { kind: item.kind, cut })
    }
  }
  for (const [id, row] of entries) {
    if (!row.cut) continue
    const change = changes.get(changeKey(id, row.cut))
    if (!change || !newer(change.cut, row.cut)) continue
    if ('message' in change) entries.set(id, change)
    else entries.delete(id)
  }
  const acceptedPages = pages.map(page => {
    let records: OriginalInput[] | undefined
    for (const [index, row] of page.records.entries()) {
      const latest = row.cut ? entries.get(key(row.message)) : row
      if (!row.cut || latest && !newer(latest.cut, row.cut)) records?.push(row)
      else {
        records ??= page.records.slice(0, index)
        // The exact same revision may be restored after an intervening withdrawal.
        // Advance its proof without changing the query's text or membership.
        if (latest?.cut && latest.message.sourceRecord?.revision === row.message.sourceRecord?.revision)
          records.push({ message: row.message, cut: latest.cut })
        else if (latest && !filtered) records.push(latest)
      }
    }
    return records ? { ...page, records } : page
  })
  // The page has absorbed its correction. Only an outstanding read or a still
  // present older original needs it again. Release all other facts immediately.
  const keep = pending ? changes : new Map<string, Change>()
  for (const { id, cut, message } of live) {
    const latest = entries.get(id), k = changeKey(id, cut)
    if (latest && (!newer(latest.cut, cut) ||
      !held?.has(k) && latest.message.sourceRecord?.revision === message.sourceRecord?.revision)) continue
    if (latest?.cut) observe(id, { message: latest.message, cut: latest.cut })
    const change = changes.get(k)
    if (change) keep.set(k, change)
  }
  const corrections = !keep.size ? undefined
    : held?.size === keep.size && [...keep].every(([id, fact]) => held.get(id) === fact) ? held : keep
  const messages = filtered ? acceptedPages.flatMap(page => page.records.map(row => row.message))
    : Array.from(entries.values(), row => row.message)
  messages.sort((a, b) => a.recordedAt === undefined ? b.recordedAt === undefined ? 0 : 1
    : b.recordedAt === undefined ? -1 : b.recordedAt - a.recordedAt)
  return { messages, pages: acceptedPages, corrections }
}
