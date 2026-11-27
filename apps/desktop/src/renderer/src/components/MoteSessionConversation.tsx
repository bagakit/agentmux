import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useConversationView } from '@agentmux/client-ui/use-conversation-view'
import { projectConversationWindow } from '@agentmux/client-ui/conversation-records'
import type { ConversationPresentationController } from '@agentmux/client-ui/use-conversation-record-layout'
import { ConversationView } from '@agentmux/client-ui/components/ConversationView'
import { ConversationLatestButton } from '@agentmux/client-ui/components/ConversationLatestButton'
import { InputMailboxRecords } from '@agentmux/client-ui/components/InputMailboxRecords'
import { useAgentInputMailbox } from '@agentmux/client-ui/use-agent-input-mailbox'
import { Button } from '@agentmux/client-ui/components/Button'
import { api } from '../lib/api'
import { useConversationReadingPosition } from '@agentmux/client-ui/use-conversation-reading-position'
import { OriginalInputWaitingControl } from './OriginalInputWaitingControl'
import type { ConversationReadSource } from '../../../shared/conversation-read'

/** One exact original Session. Reading never creates, recovers or retargets it. */
export function MoteSessionConversation({ hostId, agentSessionId, identity, active, source }: {
  hostId: string; agentSessionId: string; identity: string; active: boolean
  source?: ConversationReadSource
}) {
  const reference = useMemo(() => ({ hostId, agentSessionId }), [hostId, agentSessionId])
  const sourceHost = source?.hostId, runtimeId = source?.expectedRuntimeId
  const port = useMemo(() => sourceHost && runtimeId ? api.conversation.atSource({ hostId: sourceHost, expectedRuntimeId: runtimeId }) : api.conversation,
    [sourceHost, runtimeId])
  const readingIdentity = runtimeId ? JSON.stringify([runtimeId, identity]) : identity
  const scroll = useConversationReadingPosition(JSON.stringify([hostId, agentSessionId, readingIdentity]), active)
  const presentation = useRef<ConversationPresentationController | null>(null)
  const view = useConversationView(port, reference, active, { identity: readingIdentity,
    beforeCommit: (frame, operation) => presentation.current?.canPresent(projectConversationWindow(frame), {
      preserveAnchor: operation === 'changes' || operation === 'resume' || operation === 'reopen'
    }) !== false })
  const presentationPort = useMemo(() => ({ controller: presentation, pending: view.held, onRelease: view.acceptHeld }), [view.held, view.acceptHeld])
  const resume = () => { if (view.historical || view.newerAvailable) void view.returnToLatest(); else view.acceptHeld() }
  scroll.resumeAtBottom.current = resume
  const reading = view.snapshot ? projectConversationWindow(view.snapshot) : null
  useLayoutEffect(() => {
    if (!reading) return
    const end = reading.records.at(-1)
    scroll.committed({ itemCount: reading.records.length, lastItemId: end?.id ?? null,
      lastItemLength: end?.contentParts.reduce((length, part) => length + Object.values(part).reduce<number>((size, value) => size + (typeof value === 'string' ? value.length : 0), 0), 0) ?? 0 })
  }, [reading, active, scroll.committed])
  const earlier = () => { scroll.detach(); void view.earlier(undefined, { preserveCurrent: true }) }
  const latest = () => { if (scroll.latest()) resume() }
  const reread = view.snapshot && !view.error && !view.observationError ? view.returnToLatest : view.retry
  const [receiptsOpen, setReceiptsOpen] = useState(false)
  return <section className="mote-session-conversation" aria-label="原对话" data-mote-session-conversation={JSON.stringify(reference)}>
    <div ref={scroll.viewport} className="mote-session-conversation__scroll" data-workbench-reading-scroll role="region" tabIndex={0} aria-label="对话消息"><div ref={scroll.content} className="mote-session-conversation__content">
    {view.error || view.observationError ? <p role="status" className="mote-conversation__issue">{(view.error ?? view.observationError)?.message} 原对话与已读内容保留。</p> : null}
    {reading ? <ConversationView sessionId={agentSessionId} executionHostId={hostId} records={reading.records} originalRecords={reading.originalRecords}
      presentation={presentationPort} readingGeometry={scroll.readingGeometry}
      page={reading.historyPage ?? null} coverage={reading.timeline.coverage} coverageSummary="阅读范围与来源"
      active={active} readProcessDetail={view.readProcessDetail} detailsOnlyMetadata sourceLabelsInDetails />
      : <p className="mote-conversation__muted">{view.loading ? '读取原对话…' : view.error ? '原来源暂不可读，可重读同一会话。' : '此读取范围尚无对话记录。'}</p>}
    <div ref={scroll.tail} data-mote-conversation-tail aria-hidden="true" /></div>
    <div className="mote-session-conversation__footer"><div className="mote-chat-actions">{view.hasMore ? <Button type="button" disabled={view.loading} onClick={earlier}>更早的消息</Button> : null}
      <Button type="button" disabled={view.loading} onClick={() => void reread()}>重读原对话</Button></div>
    <details><summary>原会话来源</summary><code>{runtimeId ?? hostId} / {agentSessionId}</code></details>
    {source ? null : <details onToggle={event => setReceiptsOpen(event.currentTarget.open)}><summary>输入回执</summary><MoteSessionInputs hostId={hostId} agentSessionId={agentSessionId} active={active && receiptsOpen} /></details>}
    </div></div>
    {!scroll.atTail || view.historical || view.newerAvailable || view.held ? <ConversationLatestButton className="mote-session-conversation__latest" onClick={latest} /> : null}
  </section>
}

function MoteSessionInputs({ hostId, agentSessionId, active }: { hostId: string; agentSessionId: string; active: boolean }) {
  const read = useCallback<Parameters<typeof useAgentInputMailbox>[0]['read']>(input => api.sessions.inputMailbox({ hostId, agentSessionId }, input), [hostId, agentSessionId])
  const mailbox = useAgentInputMailbox({ hostId, agentSessionId, enabled: active, read })
  return <section className="mote-chat-inputs" aria-label="原输入与回执"><InputMailboxRecords mailbox={mailbox} hostId={hostId} compact renderRelated={item => item.kind === 'controlled' && item.receipt ? <OriginalInputWaitingControl hostId={hostId} receipt={item.receipt} onRefresh={mailbox.refresh} /> : null} /></section>
}
