import { sessionHistoryTextForReading } from '@agentmux/core/session-user-messages'
import { useMemo } from 'react'
import { useOfflineReading } from '../recovery/offline-reading'
import type { MobileConversationBodyProps } from './mobile-conversation-reader'

type Reading = MobileConversationBodyProps['reader']['reading']
type Excerpt = { from: '回复' | '提问'; text: string }
const lines = 6, characters = 1024

// Use only visible plain text from the latest accepted window. In particular,
// never serialize a record, tool output, attachment, Question or its controls.
function excerpts(records: NonNullable<Reading['projection']>['records'], id: string) {
  const page: Excerpt[] = []
  for (let i = records.length - 1; i >= Math.max(0, records.length - 24) && page.length < lines; --i) {
    const record = records[i]!
    if (record.agentSessionId !== id || record.role !== 'message' || record.original.kind !== 'native') continue
    const item = record.original.item
    if (item.questionRequest || item.questionAnswers || record.input?.questionAnswers ||
      item.questionDiagnostic || item.conversationDiagnostic || item.recordPurpose || item.collaboration) continue
    const from = record.kind === 'assistant-message' ? '回复'
      : record.kind === 'user-message' && record.speaker?.role === 'human' ? '提问' : null
    if (!from) continue
    let text = ''
    for (const part of record.contentParts) {
      if (part.kind !== 'text' || part.contentRole || part.contentEligibility && part.contentEligibility !== 'public') continue
      text += sessionHistoryTextForReading(part).slice(0, characters - text.length)
      if (text.length === characters) break
    }
    if (text.trim()) page.push({ from, text })
  }
  return page.reverse()
}

export function OfflineConversation({ reading, client, id, visible }: {
  reading: Reading; client: MobileConversationBodyProps['client']; id: string; visible: boolean
}) {
  const latest = reading.pageOwner?.client === client && reading.pageOwner?.agentSessionId === id && !reading.olderWindow
  const records = latest && visible ? reading.projection?.records : undefined
  const deleted = reading.id === id && reading.metadataClient === client && reading.metadata.state === 'deleted'
  const current = useMemo(() => deleted ? [] : records && excerpts(records, id), [records, id, deleted])
  const saved = useOfflineReading('conversation', id, current, visible)
  if (reading.frame || !Array.isArray(saved) || !saved.length || saved.length > lines ||
    !saved.every(line => (line?.from === '回复' || line?.from === '提问') && typeof line.text === 'string' && line.text.length <= characters)) return null
  return <section className="mobile-local-reading" aria-label="上次阅读的对话">
    <small>{client ? '上次阅读 · 正在更新' : '上次阅读 · 连接后可发送'}</small>
    {saved.map((line, index) => <p key={index}><small>{line.from}</small>{line.text}{line.text.length === characters ? '…' : ''}</p>)}
  </section>
}
