import { conversationRevision, type ConversationSourceCoverage, type ConversationTimeline } from './conversation-stream.js'
import type { ConversationUnit, ConversationFrontier } from './conversation-changes.js'

export type ConversationProcessGroup = {
  id: string
  revision: string
  count: number
  recordCount: number
  failureCount: number
  startedAt?: number
  updatedAt?: number
  status?: 'failed' | 'running' | 'interrupted' | 'complete'
  systemOnly: boolean
  sources: readonly ('native' | 'captured')[]
  peers?: readonly { eventId: string; after: number }[]
  read: string
}
export type ConversationGroupEntry = { kind: 'group'; group: ConversationProcessGroup }
export type ConversationOutlineRow = ConversationGroupEntry | { kind: 'unit'; unit: ConversationUnit }
export type ConversationGroupSpan = {
  entry: ConversationGroupEntry
  members: readonly ConversationUnit[]
  checkpoint: ConversationFrontier
  coverage: ConversationSourceCoverage[]
  order: ConversationTimeline['order']
}
export type ConversationOutlineFrame = {
  rows: (ConversationUnit | ConversationGroupEntry)[]
  groups: Map<string, ConversationGroupSpan>
  parents: Map<string, string>
  locations: Map<string, { group: string; offset: number }>
}
export function isConversationOutlinePeer(unit: ConversationUnit) {
  const primary = unit.records.find(record => record.id === unit.event.anchorId)
  if (!primary || unit.event.diagnostics?.length || unit.records.some(record => {
    const original = record.original.kind === 'deferred' ? record.original.item : record.original
    return original.item.turnOutcome?.status === 'failed'
  })) return false
  return unit.event.role === 'observation' || unit.event.role === 'message' && primary.original.kind === 'native' && primary.original.item.collaboration?.kind === 'message'
}

/** Process disclosure only assigns reading positions. The graph owns events, relations and order. */
export function projectConversationOutline(units: readonly ConversationUnit[], checkpoint: ConversationFrontier, coverage: ConversationSourceCoverage[],
  order: ConversationTimeline['order'], previous: ConversationOutlineFrame | undefined, reuseGroups: boolean, groupId: () => string,
  read: (id: string, revision: string) => string, nativeRecordAvailable: boolean, visible: (unit: ConversationUnit) => ConversationUnit): ConversationOutlineFrame {
  const rows: ConversationOutlineFrame['rows'] = [], groups = new Map<string, ConversationGroupSpan>(), parents = new Map<string, string>()
  const locations: ConversationOutlineFrame['locations'] = new Map()
  const standalone = new Set(previous?.rows.flatMap(row => 'event' in row && !previous.parents.has(row.event.id) ? [row.event.id] : []))
  let members: ConversationUnit[] = [], peers: { unit: ConversationUnit; after: number }[] = [], priorId: string | undefined, turn: string | undefined
  let startedAt: number | undefined, updatedAt: number | undefined, timed = true, failureCount = 0, systemOnly = true
  const sources = new Set<'captured' | 'native'>(), states = new Set<ConversationProcessGroup['status']>()
  function flush() {
    if (!members.length) return
    const id = priorId && !groups.has(priorId) ? priorId : groupId()
    const known = reuseGroups ? previous?.groups.get(id) : undefined
    const placements = known?.entry.group.peers
    // The graph reuses a unit only with its exact original records and event.
    // Members accumulate oldest first, but the frozen child reads newest first.
    let span: ConversationGroupSpan
    if (known && known.members.length === members.length && members.every((unit, i) => known.members[members.length - 1 - i] === unit) &&
        peers.length === (placements?.length ?? 0) && peers.every(({ unit, after }, i) => placements![i]!.eventId === unit.event.id && placements![i]!.after === after)) {
      span = known
    } else {
      const positions = peers.map(({ unit, after }) => ({ eventId: unit.event.id, after }))
      const revision = conversationRevision([members.map(unit => [unit.event.id, unit.event.revision]), positions])
      const status = !sources.has('captured') ? (['failed', 'running', 'interrupted'] as const).find(value => states.has(value))
        ?? (states.size === 1 && states.has('complete') ? 'complete' : undefined) : undefined
      const entry: ConversationGroupEntry = { kind: 'group', group: {
        id, revision, count: members.length, recordCount: members.length, failureCount, sources: [...sources], read: read(id, revision), systemOnly: systemOnly && !failureCount,
        ...(status ? { status } : {}), ...(timed && startedAt !== undefined ? { startedAt, updatedAt: updatedAt! } : {}), ...(positions.length ? { peers: positions } : {}) } }
      span = { entry, members: members.reverse(), checkpoint, coverage, order }
    }
    span.members.forEach((unit, offset) => {
      parents.set(unit.event.id, id)
      for (const record of unit.records) locations.set(record.id, { group: id, offset })
    })
    for (const peer of peers) parents.set(peer.unit.event.id, id)
    rows.push(span.entry, ...peers.map(peer => peer.unit))
    groups.set(id, span)
    members = []; peers = []; priorId = undefined; turn = undefined; startedAt = undefined; updatedAt = undefined; timed = true; failureCount = 0; systemOnly = true
    sources.clear(); states.clear()
  }
  for (let i = units.length - 1; i >= 0; i--) {
    const unit = units[i]!, primary = unit.records.find(record => record.id === unit.event.anchorId) ?? unit.records[0]!
    const original = primary.original.kind === 'deferred' ? primary.original.item : primary.original
    const native = original.kind === 'native' ? original : undefined
    const captured = original.kind === 'captured' ? original.item : undefined
    const parts = native && ('parts' in native ? native.parts : native.item.contentParts)
    const collaboration = native && ('parts' in native ? native.collaboration : native.item.collaboration)
    const previousId = previous?.parents.get(unit.event.id), recordedTurn = native?.item.turnId
    if (recordedTurn && turn && turn !== recordedTurn || priorId && previousId && priorId !== previousId) flush()
    if (isConversationOutlinePeer(unit) && members.length && !standalone.has(unit.event.id)) {
      peers.push({ unit, after: members.length })
      if (previousId) priorId = previousId
      if (recordedTurn) turn = recordedTurn
      continue
    }
    if (unit.event.role !== 'process' || unit.records.length !== 1 || unit.event.diagnostics?.length || unit.event.inputAdoption ||
        native && (!nativeRecordAvailable || native.item.metrics || native.item.metricsDiagnostic || native.item.turnOutcomeDiagnostic ||
          native.item.conversation?.nativeInput || native.item.conversation?.adoptedInput) || original.item.turnOutcome) {
      flush(); rows.push(visible(unit)); continue
    }
    if (previousId) priorId = previousId
    if (recordedTurn) turn = recordedTurn
    if (captured?.status === 'failed' || collaboration?.kind === 'operation' && collaboration.status === 'failed' || parts?.some(part => part.kind === 'tool-result' && part.failed)) failureCount++
    const status = collaboration?.kind === 'operation' ? collaboration.status : undefined
    states.add(status === 'completed' ? 'complete' : status)
    members.push(unit); sources.add(original.kind)
    systemOnly &&= native ? native.item.recordPurpose === 'system-event' || collaboration?.kind === 'agent-activity' : captured?.kind === 'lifecycle'
    const at = native?.item.startedAt ?? captured?.createdAt, end = native?.item.completedAt ?? captured?.updatedAt ?? at
    if (members.length === 1) startedAt = at
    timed &&= at !== undefined
    if (end !== undefined) updatedAt = updatedAt === undefined ? end : Math.max(updatedAt, end)
  }
  flush()
  return { rows: rows.reverse(), groups, parents, locations }
}
