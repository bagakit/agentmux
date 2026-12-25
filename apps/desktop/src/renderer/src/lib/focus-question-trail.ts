import { conversationMessageEvidence, type ConversationRecord } from '@agentmux/client-ui/conversation-records'
import { focusMessageVoice } from './focus-message-markers'
import { focusClipCues, focusClipInput, focusPeerExcerpt, groupClipEvents } from './focus-work-clips'
import { projectFocusWorkHistory, type FocusWorkFacts } from './focus-work-history'

export type TimedRecord = ConversationRecord & { recordedAt: number }
export type QuestionTrail = { kind: 'turn' | 'segment'; records: readonly TimedRecord[] }

// Store addresses only. Event revisions and timestamps belong to the loaded
// reader, so the same snapshot works for ordinary searches and for a trail.
export function focusRecordAddress(record: TimedRecord) {
  return { id: record.id, at: record.recordedAt, revision: record.event?.revision }
}

function uniqueRecords(records: readonly ConversationRecord[]) {
  const byId = new Map<string, ConversationRecord | undefined>()
  for (const record of records) byId.set(record.id, byId.has(record.id) ? undefined : record)
  return byId
}

function sameVersion(item: ConversationRecord | undefined, address: ReturnType<typeof focusRecordAddress>) {
  return item?.recordedAt === address.at && item.event?.revision === address.revision
}

export function resolveFocusMatches(hits: readonly ReturnType<typeof focusRecordAddress>[], page: readonly ConversationRecord[], trail: boolean) {
  const byId = uniqueRecords(page)
  const records = hits.map(hit => {
    const record = byId.get(hit.id)
    return sameVersion(record, hit) ? record : undefined
  })
  // A refreshed page may contain the old follow-ups beside a different root.
  if (trail && (!records[0] || records[0] !== page[0])) records.fill(undefined)
  return { records, matches: new Set(records.filter(record => record !== undefined)) }
}

function timed(record: ConversationRecord, now: number): record is TimedRecord {
  return record.recordedAt !== undefined && Number.isFinite(record.recordedAt) && record.recordedAt <= now
}

// Only the open reader's original records participate. A work segment can
// explain what happened alongside a question. It cannot establish a reply.
export function focusQuestionTrail(selected: ConversationRecord, messages: readonly ConversationRecord[],
  work: FocusWorkFacts | undefined, now: number, selection?: readonly ConversationRecord[]): QuestionTrail | undefined {
  if (focusMessageVoice(selected) !== 'user' || !timed(selected, now)) return
  const records = messages.filter(item => item.agentSessionId === selected.agentSessionId &&
    item.sourceHostId === selected.sourceHostId && item.executionHostId === selected.executionHostId)
  const byId = uniqueRecords(records)
  const question = byId.get(selected.id)
  const allowed = selection && uniqueRecords(selection)
  const root = focusRecordAddress(selected)
  if (!question || !timed(question, now) || !sameVersion(question, root) ||
    (allowed && !sameVersion(allowed.get(root.id), root)) || focusMessageVoice(question) !== 'user' ||
    question.kind !== 'user-message' || question.input?.declaredTrigger) return
  const at = question.recordedAt
  const native = question.original.kind === 'native' ? question.original.item : undefined
  const turn = native?.turnId
  const source = question.source
  let candidates: TimedRecord[]
  if (turn) {
    if (source.kind !== 'native' || native.conversation?.adoptedInput?.trigger) return
    // Even an undated second input makes this turn ambiguous.
    const sameTurn = records.filter(item => item.original.kind === 'native' && item.original.item.turnId === turn &&
      item.source.kind === 'native' && item.source.providerId === source.providerId && item.source.nativeSessionId === source.nativeSessionId)
    if (sameTurn.some(item => item !== question && focusMessageVoice(item) === 'user')) return
    candidates = sameTurn.filter((item): item is TimedRecord => timed(item, now))
  } else {
    if (!work?.items.length || focusClipCues([question], question.agentSessionId)[0]?.source !== 'Query') return
    const history = projectFocusWorkHistory(work.items.filter(item => item.agentSessionId === question.agentSessionId), [], { now })
    const events = records.flatMap(item => {
      if (!timed(item, now) || item.recordedAt < at) return []
      const { key, runId } = focusClipInput(item)
      if (key && key.agentSessionId !== question.agentSessionId) return []
      return [{ item, at: item.recordedAt, runId }]
    }).sort((a, b) => a.at - b.at)
    const matched = groupClipEvents(history.segments, events, now)
    const group = [...matched].find(([span, items]) => span.startKnown && items.some(event => event.item === question))
    if (!group) return
    candidates = group[1].map(event => event.item)
  }
  const stop = candidates.find(item => item !== question && focusMessageVoice(item) === 'user')
  // A pinned group sets the scope, but only the current reader can
  // confirm each retained record and provide the objects used by the track.
  const follow = candidates.filter(item => {
    if (!byId.get(item.id) || (allowed && !sameVersion(allowed.get(item.id), focusRecordAddress(item)))) return false
    if (item.recordedAt <= at || stop && item.recordedAt >= stop.recordedAt) return false
    const voice = focusMessageVoice(item)
    if (voice === 'agent') return focusClipCues([item], item.agentSessionId)[0]?.source === 'Reply'
    if (voice !== 'a2a' || item.role !== 'message') return false
    if (item.speaker?.nativeCollaboration) return item.original.kind === 'native' && item.original.item.collaboration?.kind === 'message'
    return !!conversationMessageEvidence(item).directMessage && !!focusPeerExcerpt(item)
  })
  // Keep the original address resolvable if its last follow-up leaves
  // the window during navigation. The reader only offers multiple steps.
  return { kind: turn ? 'turn' : 'segment', records: [question, ...follow.sort((a, b) => a.recordedAt - b.recordedAt)] }
}
