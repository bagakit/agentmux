import type { ComponentProps } from 'react'
import type { AgentSessionHistoryItem, AgentTimelineItem } from '@agentmux/core'
import { CONVERSATION_MAX_READ_BYTES, projectConversationTimeline, type ConversationOutlineRow, type ConversationUnit, type ConversationWindowSnapshot } from '@agentmux/core/conversation'
import { ConversationView } from '@agentmux/client-ui/components/ConversationView'
import { ClientUiProvider, useClientUiPlatform } from '@agentmux/client-ui/platform'
import { projectConversationWindow } from '@agentmux/client-ui/conversation-records'

const ref = { hostId: 'local', agentSessionId: 'gallery-mixed-process' }
const source = { providerId: 'example-provider', nativeSessionId: 'gallery-mixed-native' }
const speech = (id: string, kind: AgentSessionHistoryItem['kind'], text: string): AgentSessionHistoryItem =>
  ({ id, kind, contentParts: [{ kind: 'text', text }] })
const step = (id: string, text: string): AgentSessionHistoryItem =>
  ({ id, kind: 'activity', contentParts: [{ kind: 'reasoning', text }] })
const answer = '原记录和用量已核对，详细过程可逐段查看。'
const story: (AgentSessionHistoryItem | { id: string; steps: AgentSessionHistoryItem[] })[] = [
  speech('process-request', 'user-message', '核对原记录和用量，再给我一段结论。'),
  { id: 'record-inspection', steps: [step('inspect-original', '先核对静态示例的原记录。')] },
  speech('system-notice', 'system-message', '原始记录采用只读方式检查。'),
  { id: 'record-review', steps: [step('review-order', '核对原记录的顺序。'), step('review-source', '核对每条记录的来源。')] },
  { id: 'review-usage', kind: 'activity', turnId: 'review', contentParts: [],
    metrics: { scope: 'turn', usage: { inputTokens: 47, outputTokens: 13, totalTokens: 60 } } },
  { id: 'record-finish', steps: [step('finish-review', '回到原发言，确认结论仍可读。')] },
  { ...speech('process-reply', 'assistant-message', answer), turnId: 'reply', messagePhase: 'final' },
  { id: 'reply-usage', kind: 'activity', turnId: 'reply', contentParts: [],
    metrics: { scope: 'turn', usage: { inputTokens: 25, outputTokens: 8, totalTokens: 33 } } }
]
const snapshots: AgentTimelineItem[] = ['reply-snapshot-first', 'reply-snapshot-second'].map((id, index) => ({
  id, agentSessionId: ref.agentSessionId, kind: 'assistant_message', source: 'native-hook', eventName: 'Stop',
  title: 'Assistant response', content: answer, status: 'complete', createdAt: 1000 + index, updatedAt: 1000 + index
}))

const timeline = projectConversationTimeline({
  agentSessionId: ref.agentSessionId,
  historyPage: { agentSessionId: ref.agentSessionId, sourceHostId: ref.hostId, source, nextCursor: null,
    items: story.flatMap(entry => 'steps' in entry ? entry.steps : [entry]) },
  timeline: { agentSessionId: ref.agentSessionId, sourceHostId: ref.hostId, revision: 1, items: snapshots }
})
const records = new Map(timeline.records.map(record => [record.id, record]))
const original = new Map(timeline.events.map(event => {
  const record = records.get(event.anchorId)!
  return [record.original.item.id, { event, records: event.recordIds.map(id => records.get(id)!) }]
}))
const checkpoint = { ...ref, sourceHostId: ref.hostId, frontier: { ...ref, scope: timeline.scope,
  cuts: [{ kind: 'native' as const, checkpoint: { agentSessionId: ref.agentSessionId, source, cursor: 'gallery-cut' } }] } }
const windowFor = (id: string, units: ConversationUnit[]): ConversationWindowSnapshot => ({
  ...ref, sourceHostId: ref.hostId, units, scope: timeline.scope, coverage: timeline.coverage,
  order: { ...timeline.order, direction: 'newest-first' }, budgetBytes: CONVERSATION_MAX_READ_BYTES, nextCursor: null,
  window: { id, revision: 1, itemCount: units.length, complete: true, view: null, replay: id, checkpoint,
    navigation: { older: null, newer: null }, outside: { older: null, newer: null } }
})
const childPages = new Map<string, ConversationWindowSnapshot>()
const outline: ConversationOutlineRow[] = [...story, ...snapshots].reverse().map(entry => {
  if (!('steps' in entry)) return { kind: 'unit', unit: original.get(entry.id)! }
  const units = [...entry.steps].reverse().map(item => original.get(item.id)!)
  const position = { id: entry.id, revision: 'gallery-original', count: units.length }
  const child = windowFor(entry.id, units)
  child.window.group = { ...position, offset: 0 }
  childPages.set(entry.id, child)
  return { kind: 'group', group: { ...position, recordCount: units.length, failureCount: 0, systemOnly: false, sources: ['native'], read: entry.id } }
})
const root = windowFor(ref.agentSessionId, outline.flatMap(row => row.kind === 'unit' ? [row.unit] : []))
const projection = projectConversationWindow({ ...root, outline })
const openGroup: NonNullable<ComponentProps<typeof ConversationView>['openProcessGroup']> = () => ({
  async read(cursor, signal) {
    signal.throwIfAborted()
    const page = childPages.get(cursor)
    if (!page) throw new Error('找不到这个示例过程。')
    return page
  },
  async locate() { throw new Error('此示例只支持从所属段展开原步骤。') },
  close() {}
})

/** The developer Gallery supplies accepted static records to the shared conversation. */
export function ConversationProcessExample() {
  const platform = useClientUiPlatform()
  return <article id="mixed-conversation-process" className="observation-sample observation-sample--full" aria-label="混排执行过程">
    <div className="observation-sample__label">混排执行过程</div>
    <div className="observation-sample__body">
      <ClientUiProvider platform={{ ...platform, conversationDetailLevel: 'simple' }}>
        <ConversationView sessionId={ref.agentSessionId} executionHostId={ref.hostId} page={projection.historyPage!}
          coverageSummary="阅读范围与来源" detailsOnlyMetadata sourceLabelsInDetails showInputSource={false}
          records={projection.records} originalRecords={projection.originalRecords} outline={outline} openProcessGroup={openGroup} />
      </ClientUiProvider>
    </div>
  </article>
}
