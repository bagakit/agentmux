import type { AgentSessionHistoryItem, AgentSessionHistoryPage } from '@agentmux/core'
import { conversationItemRef, type ConversationItemRef } from '@agentmux/core/conversation'
import type { AcceptedConversationGroup, ConversationReadingSequence } from '@agentmux/client-ui/components/ConversationView'
import { conversationAutomaticTrigger, projectConversationRecords, type ConversationRecord } from '@agentmux/client-ui/conversation-records'
import { parseAgentMuxMessagePrefix, type AmuxTriggerKind } from '@agentmux/core/agent-message-render'
import { speakerOfUserMessage, type ConversationSpeaker } from '@agentmux/client-ui/conversation-speaker'
import { createRulerScale } from './activity-ruler'
import { conversationMessageSourceKey } from '@agentmux/client-ui/conversation-message-location'
import { sessionHistoryTextForReading } from '@agentmux/core/session-user-messages'
import type { ConversationAxisItem, RulerAxisItem } from './conversation-axis'

export type RulerRecord = {
  id: string
  kind: 'ruler-record'
  recordedAt?: number
  speaker: ConversationSpeaker | null
  trigger?: AmuxTriggerKind | undefined
  /** Exact rendered message source. Only used to associate disposable visual observations. */
  sourceKey?: string | undefined
  /** Existing Core source revisions survive IPC object reallocation. */
  revision?: string
  target: { kind: 'native'; source: string; recordId: string } | { kind: 'observed'; index: number }
    | { kind: 'outline'; groupId: string; revision: string; count: number; position: number; reference: ConversationItemRef }
  record: AgentSessionHistoryItem | Exclude<ConversationAxisItem, RulerRecord> | import('@agentmux/core/conversation').ConversationProcessHeader['item']
}
export const RULER_WINDOWS = { '6h': 6 * 3_600_000, '12h': 12 * 3_600_000, '24h': 24 * 3_600_000,
  '3d': 3 * 86_400_000, '7d': 7 * 86_400_000, all: Infinity }
export type RulerWindow = keyof typeof RULER_WINDOWS

function rulerRecord(record: ConversationRecord, target: RulerRecord['target']): RulerRecord {
  return { id: record.id, kind: 'ruler-record', target,
    record: record.original.kind === 'deferred' ? record.original.item.item : record.original.item,
    sourceKey: conversationMessageSourceKey(record.agentSessionId, record.source),
    ...(record.event ? { revision: record.event.revision } : record.records?.length ? { revision: JSON.stringify(record.records.map(source => [source.id, source.revision])) } : {}),
    ...(record.recordedAt === undefined ? {} : { recordedAt: record.recordedAt }),
    speaker: record.role === 'message' || record.role === 'notice' ? record.speaker ?? null : null,
    trigger: record.role === 'message' ? conversationAutomaticTrigger(record.input?.declaredTrigger, record.speaker) : undefined }
}

/** References only. The committed reading surfaces keep their own source order and bodies. */
export function conversationRulerRecords(sessionId: string | undefined, page: AgentSessionHistoryPage | null | undefined,
  observed: readonly Exclude<ConversationAxisItem, RulerRecord>[], accepted?: readonly ConversationRecord[]): RulerRecord[] {
  const native = page && page.agentSessionId === sessionId ? page : undefined
  const captured = observed.filter((item): item is Exclude<ConversationAxisItem, import('@agentmux/core').AgentSessionUserMessage> => !('author' in item))
  const projected = accepted ?? projectConversationRecords({ agentSessionId: sessionId ?? '', historyPage: native,
    timeline: { agentSessionId: sessionId ?? '', revision: 0, items: [...captured] } })
  const indices = new Map(observed.map((item, index) => [item.id, index]))
  const records = projected.map(record => rulerRecord(record, record.source.kind === 'native'
    ? { kind: 'native', source: JSON.stringify([record.source.providerId, record.source.nativeSessionId]), recordId: record.rawId }
    : { kind: 'observed', index: indices.get(record.rawId)! }))
  observed.forEach((record, index) => {
    if (!('author' in record)) return
    const speaker = speakerOfUserMessage(record)
    records.push({ id: JSON.stringify(['observed', sessionId, record.id]), kind: 'ruler-record', record,
      sourceKey: conversationMessageSourceKey(sessionId, { kind: 'captured', recordId: record.id }),
      ...(record.recordedAt === undefined ? {} : { recordedAt: record.recordedAt }), speaker,
      trigger: conversationAutomaticTrigger(record.declaredTrigger, speaker), target: { kind: 'observed', index } })
  })
  return records
}

/** Insert only admitted child members where their group owns the committed sequence. */
export function withAcceptedProcessSteps(records: readonly RulerRecord[], presentation: ConversationReadingSequence | null,
  groups: ReadonlyMap<string, AcceptedConversationGroup>): readonly RulerRecord[] {
  if (!presentation || !groups.size) return records
  const parent = new Map(records.map(record => [record.id, record]))
  const ordered: RulerRecord[] = [], used = new Set<string>()
  function append(id: string, point: RulerRecord | undefined = parent.get(id)): void {
    if (!point || used.has(id)) return
    used.add(id); ordered.push(point)
  }
  for (const row of presentation.sequence.rows) {
    if (row.kind === 'record') append(row.record.id)
    else if (row.kind === 'process') for (const record of row.records) append(record.id)
    else if (row.kind === 'anchor' && row.insertion.group) {
      const { group, peers } = row.insertion, page = groups.get(group.id)
      if (!page || page.revision !== group.revision || page.count !== group.count) {
        for (const peer of peers ?? []) append(peer.record.id)
        continue
      }
      for (const { record, position } of page.members) {
        if (position === undefined) { append(record.id); continue }
        const reference = conversationItemRef(record)
        if (!reference) continue
        const point = rulerRecord(record, { kind: 'outline', groupId: group.id, revision: group.revision, count: group.count, position, reference })
        append(record.id, { ...point, id: JSON.stringify(['outline', group.id, group.revision, record.id]) })
      }
    }
  }
  for (const record of records) append(record.id, record)
  return ordered
}

export function conversationRulerWindow(records: readonly RulerRecord[], window: RulerWindow, visible?: ReadonlySet<string>, atCurrentTail = false) {
  const known = records.filter(r => r.recordedAt !== undefined && Number.isFinite(r.recordedAt))
  const untimed = records.filter(r => r.recordedAt === undefined || !Number.isFinite(r.recordedAt))
  let latest = -Infinity, firstVisible = Infinity, lastVisible = -Infinity
  for (const record of known) {
    const time = record.recordedAt!
    latest = Math.max(latest, time)
    if (visible?.has(record.id)) {
      firstVisible = Math.min(firstVisible, time)
      lastVisible = Math.max(lastVisible, time)
    }
  }
  // A late capture can be newer than every timed original on screen.
  const span = RULER_WINDOWS[window]
  const end = atCurrentTail && lastVisible >= latest - span ? latest : Math.min(latest, firstVisible + span)
  // All-unknown records remain navigable in source order, without a fabricated time domain.
  const items = known.length === 0 ? [...records] : known.filter(r => r.recordedAt! >= end - span && r.recordedAt! <= end)
  const scale = createRulerScale(items.map(r => r.recordedAt), 1)
  const recentStart = latest - 3_600_000
  return { items, untimed: known.length ? untimed : [], scale,
    recentFraction: scale.axis === 'temporal' ? (recentStart - scale.origin) / scale.span
      : known.length === 0 ? null : items[0]!.recordedAt! < recentStart ? Infinity : 0 }
}

/** At most 48 displayed bins; count is recorded density, never execution time. */
export function conversationRulerDensity(items: readonly RulerAxisItem[], width: number) {
  const scale = createRulerScale(items.map(r => 'createdAt' in r ? r.createdAt : r.recordedAt), 1)
  if (scale.axis !== 'temporal' || width <= 0) return []
  const count = Math.max(1, Math.min(48, Math.floor(width / 10)))
  const bins = Array<number>(count).fill(0)
  for (let index = 0; index < items.length; index++) bins[Math.min(count - 1, Math.floor(scale.fractionOf(index) * count))]!++
  const max = Math.max(...bins)
  return bins.map((value, index) => ({ count: value, left: index / count, width: 1 / count, strength: Math.sqrt(value / max) }))
}

export function rulerRecordTrigger(item: RulerAxisItem): AmuxTriggerKind | undefined {
  return 'kind' in item && item.kind === 'ruler-record' ? item.trigger : undefined
}

/** Called only for a requested excerpt, never while projecting the overview. */
export function rulerRecordQuote(item: RulerAxisItem): string | null {
  const record = 'kind' in item && item.kind === 'ruler-record' ? item.record : item
  if ('questionAnswers' in record && record.questionAnswers?.length) {
    let quote = ''
    for (const answer of record.questionAnswers) {
      if (quote) quote += '\n\n'.slice(0, 280 - quote.length)
      quote += answer.answer.slice(0, 280 - quote.length)
      if (quote.length >= 280) break
    }
    return quote.trim() || null
  }
  if ('content' in record) return record.content?.trim().slice(0, 280) || null
  if ('contentParts' in record && Array.isArray(record.contentParts)) {
    const trigger = rulerRecordTrigger(item)
    let quote = ''
    for (const part of record.contentParts) if (part.kind === 'text' || part.kind === 'reasoning') {
      let text = part.kind === 'text' ? sessionHistoryTextForReading(part) : part.text
      if (trigger && part === record.contentParts[0]) {
        const prefix = parseAgentMuxMessagePrefix(text)
        if (prefix?.declaredTrigger === trigger) text = prefix.body
      }
      quote += (quote ? '\n' : '') + text.slice(0, 280 - quote.length)
      if (quote.length >= 280) break
    }
    return quote.trim() || ('title' in record ? record.title ?? null : null)
  }
  return null
}
