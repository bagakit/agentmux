import type { ConversationProcessGroup } from '@agentmux/core/conversation'
import { conversationRecordTurnOutcome, type ConversationRecord } from './conversation-records.js'

/** View-only slots never carry another source's conversation records. */
export type ConversationOutlinePeer = { after: number; record: ConversationRecord; before: readonly string[]; boundary: boolean }
export type ConversationSequenceInsertion = { key: string; beforeRecordId?: string; role?: 'anchor' | 'message'; group?: ConversationProcessGroup; peers?: readonly ConversationOutlinePeer[] }
export type ConversationSequenceEntry =
  | { kind: 'record'; record: ConversationRecord }
  | { kind: 'anchor'; insertion: ConversationSequenceInsertion }
  | { kind: 'boundary' }
export type ConversationRecordSequenceRow = ConversationSequenceEntry
  | { kind: 'process'; id: string; records: readonly ConversationRecord[]; entries: readonly ConversationSequenceEntry[] }
export type ConversationSequence = { rows: readonly ConversationRecordSequenceRow[]; groups: ReadonlyMap<string, string> }
type IndexMember = { id: string; count: number; recordCount: number; loaded?: boolean }
export type ConversationProcessIndex = { head: string; first: string; groups: readonly string[]; steps: number; loaded?: boolean }

/** A visible index groups headings only. Each member keeps its own original read and placement. */
export function indexConversationProcessGroups(rows: ConversationSequence['rows'], previous: ReadonlyMap<string, ConversationProcessIndex>,
  memberOf: (row: ConversationRecordSequenceRow) => IndexMember | 'hidden' | undefined): ReadonlyMap<string, ConversationProcessIndex> {
  const indices = new Map<string, ConversationProcessIndex>()
  let groups: string[] = [], steps = 0, recordCount = 0, loaded = false
  function flush() {
    if (groups.length > 1) {
      const first = groups[0]!, members = new Set(groups)
      const head = groups.map(id => previous.get(id)?.head).find(id => id !== undefined && members.has(id)) ?? first
      const index = { head, first, groups, steps: loaded ? recordCount : steps, ...(loaded ? { loaded } : {}) }
      for (const id of groups) indices.set(id, index)
    }
    groups = []; steps = 0; recordCount = 0; loaded = false
  }
  for (const row of rows) {
    const member = memberOf(row)
    if (!member) flush()
    else if (member !== 'hidden') { groups.push(member.id); steps += member.count; recordCount += member.recordCount; loaded ||= member.loaded === true }
  }
  flush()
  return indices
}

export const conversationPresentationKey = (record: ConversationRecord): string => record.presentationKey ?? record.id
/** Original peers stay exposed inside a process interval; their Core roles do not change. */
export const conversationProcessPeer = (record: ConversationRecord): boolean => record.role === 'observation'
  || record.role === 'message' && record.original.kind === 'native' && record.original.item.collaboration?.kind === 'message'

/** One presentation projection over Core's ordered records; no source merge. */
export function projectConversationRecordSequence(
  records: readonly ConversationRecord[], sourceKey: string,
  previous: ReadonlyMap<string, string> = new Map(), beforeRecordId?: string,
  anchors: readonly ConversationSequenceInsertion[] = [], previousStandalone: ReadonlySet<string> = new Set()
): ConversationSequence {
  const groups = new Map<string, string>(), usedGroups = new Set<string>()
  const rows: ConversationRecordSequenceRow[] = []
  let process: ConversationSequenceEntry[] = []
  let knownSource: string | undefined, knownTurn: string | undefined, priorGroup: string | undefined
  function flush(): void {
    if (!process.length) return
    // A reading cut belongs inside a process only when actual members span it.
    // A real source/turn/parent boundary keeps the separator between root rows.
    const boundary = process.at(-1)?.kind === 'boundary' ? process.pop() : undefined
    const members = process.flatMap(entry => entry.kind === 'record' ? [entry.record] : [])
    const prior = members.map(record => previous.get(conversationPresentationKey(record))).find(id => id !== undefined && !usedGroups.has(id))
    const id = prior ?? JSON.stringify([sourceKey, 'process', conversationPresentationKey(members[0]!)])
    usedGroups.add(id)
    for (const record of members) groups.set(conversationPresentationKey(record), id)
    rows.push({ kind: 'process', id, records: members, entries: process })
    if (boundary) rows.push(boundary)
    process = []; knownSource = undefined; knownTurn = undefined; priorGroup = undefined
  }
  const before = new Map<string | undefined, ConversationSequenceInsertion[]>()
  const ids = new Set(records.map(conversationPresentationKey))
  for (const anchor of anchors) {
    const id = anchor.beforeRecordId && ids.has(anchor.beforeRecordId) ? anchor.beforeRecordId : undefined
    before.set(id, [...before.get(id) ?? [], anchor])
  }
  function insert(id?: string): void {
    for (const insertion of before.get(id) ?? []) {
      const entry = { kind: 'anchor' as const, insertion }
      if (insertion.group || insertion.role === 'message') flush()
      if (process.length) process.push(entry); else rows.push(entry)
    }
  }
  for (const record of records) {
    const key = conversationPresentationKey(record)
    insert(key)
    if (beforeRecordId === key) {
      if (process.length) process.push({ kind: 'boundary' }); else rows.push({ kind: 'boundary' })
    }
    // A recorded failure is readable even when the surrounding process is folded.
    if (conversationRecordTurnOutcome(record)?.status === 'failed') { flush(); rows.push({ kind: 'record', record }); continue }
    // Loading earlier steps must not move an already independent peer into a parent.
    if (conversationProcessPeer(record) && previousStandalone.has(key)) { flush(); rows.push({ kind: 'record', record }); continue }
    if (record.role === 'process' || record.role !== 'observation' && conversationProcessPeer(record)) {
      const native = record.original.kind === 'native' ? record.original.item : record.original.kind === 'deferred' && record.original.item.kind === 'native' ? record.original.item.item : undefined
      const source = record.source.kind === 'native'
        ? JSON.stringify([record.sourceHostId, record.source.providerId, record.source.nativeSessionId]) : undefined
      const turn = native?.turnId
      const prior = previous.get(key)
      // Never combine two already mounted parents. A retained member owns its group.
      if (knownSource !== undefined && source !== undefined && knownSource !== source
        || knownTurn !== undefined && turn !== undefined && knownTurn !== turn
        || priorGroup !== undefined && prior !== undefined && priorGroup !== prior) flush()
      // A report without a pending actual step stays an independent original record.
      if (record.role !== 'process' && !process.length) { rows.push({ kind: 'record', record }); continue }
      process.push({ kind: 'record', record })
      if (source !== undefined) knownSource = source
      if (turn !== undefined) knownTurn = turn
      if (prior !== undefined) priorGroup = prior
    } else if (record.role === 'observation' && process.length) process.push({ kind: 'record', record })
    else { flush(); rows.push({ kind: 'record', record }) }
  }
  insert(); flush()
  return { rows, groups }
}
