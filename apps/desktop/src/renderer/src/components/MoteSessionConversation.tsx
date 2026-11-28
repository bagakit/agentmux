import { useCallback, useMemo, useState, type ComponentProps } from 'react'
import { InputMailboxRecords } from '@agentmux/client-ui/components/InputMailboxRecords'
import { useAgentInputMailbox } from '@agentmux/client-ui/use-agent-input-mailbox'
import { MotePeriodConversation, type MotePeriodConversationProps } from '@agentmux/client-ui/components/MotePeriodConversation'
import { createSpeakerResolver, type DescribeSpeaker } from '@agentmux/client-ui/conversation-speaker'
import { api } from '../lib/api'
import type { OpenHttpLink } from '@agentmux/client-ui/components/AgentMarkdown'
import { ActivityView } from './ActivityView'
import { OriginalInputWaitingControl } from './OriginalInputWaitingControl'
import type { ConversationReadSource } from '../../../shared/conversation-read'

/** A frozen role period uses the same reading surface over an already bounded source. */
export function DesktopMotePeriodConversation({ source, name, visible, onOpenOriginal }: Pick<MotePeriodConversationProps,
  'source' | 'name' | 'visible' | 'onOpenOriginal'>) {
  const reference = { hostId: source.reference.hostId, agentSessionId: source.reference.sessionId }
  const identity = JSON.stringify(['mote-period', source.identity, source.period?.id, reference])
  return <MotePeriodConversation source={source} name={name} visible={visible} onOpenOriginal={onOpenOriginal} client={api.conversation}
    renderRange={(range, describeSpeaker) => <ActivityView sessionId={reference.agentSessionId} executionHostId={reference.hostId}
      capability="complete-events" conversationReading={{ reference, identity, enabled: visible, opened: true, range }} describeSpeaker={describeSpeaker} />} />
}

/** One exact original Session. Reading never creates, recovers or retargets it. */
export function MoteSessionConversation({ hostId, agentSessionId, identity, active, source, originalSessionName, openHttpLink, originalChannel, inspectLoadedProse }: {
  hostId: string; agentSessionId: string; identity: string; active: boolean
  source?: ConversationReadSource
  originalSessionName?: string
  openHttpLink?: OpenHttpLink
  originalChannel?: ComponentProps<typeof ActivityView>['originalChannel']
  inspectLoadedProse?: boolean
}) {
  const reference = useMemo(() => ({ hostId, agentSessionId }), [hostId, agentSessionId])
  const sourceHost = source?.hostId, runtimeId = source?.expectedRuntimeId
  const port = useMemo(() => sourceHost && runtimeId ? api.conversation.atSource({ hostId: sourceHost, expectedRuntimeId: runtimeId }) : undefined,
    [sourceHost, runtimeId])
  const readingIdentity = JSON.stringify([hostId, agentSessionId, sourceHost, runtimeId, identity])
  const describeSpeaker = useMemo<DescribeSpeaker | undefined>(() => {
    if (!originalSessionName) return undefined
    const describe = createSpeakerResolver()
    return (speaker, size) => {
      const original = describe(speaker, size)
      return speaker.role === 'agent' && speaker.id === agentSessionId ? { ...original, name: originalSessionName } : original
    }
  }, [agentSessionId, originalSessionName])
  return <section className="mote-session-conversation" aria-label="原对话" data-mote-session-conversation={JSON.stringify(reference)}
    data-mote-earlier-source={originalSessionName ? JSON.stringify(reference) : undefined}>
    <ActivityView key={readingIdentity} sessionId={agentSessionId} executionHostId={hostId} capability="complete-events"
      {...(inspectLoadedProse ? { inspectLoadedProse } : {})}
      conversationReading={{ reference, identity: readingIdentity, enabled: active, opened: true, readCaptured: true, ...(port ? { port } : {}) }}
      {...(openHttpLink ? { openHttpLink } : {})}
      readingNotice={originalSessionName ? <header className="mote-conversation__handoff">
        <span>{originalSessionName} · 原 Agent 对话</span><small>原 Session 全段，可能包含其他时期的工作</small>
      </header> : null}
      {...(describeSpeaker ? { describeSpeaker } : {})}
      {...(originalChannel ? { originalChannel } : {})}
      readingAction={<MoteSessionSources key={readingIdentity} hostId={hostId} agentSessionId={agentSessionId} active={active} runtimeId={runtimeId} />} />
  </section>
}

function MoteSessionSources({ hostId, agentSessionId, active, runtimeId }: {
  hostId: string; agentSessionId: string; active: boolean; runtimeId: string | undefined
}) {
  const [sourceOpen, setSourceOpen] = useState(false)
  const [receiptsOpen, setReceiptsOpen] = useState(false)
  return <details className="mote-session-source" onToggle={event => setSourceOpen(event.currentTarget.open)}>
    <summary>原会话与回执</summary><code>{runtimeId ?? hostId} / {agentSessionId}</code>
    {runtimeId ? null : <details onToggle={event => setReceiptsOpen(event.currentTarget.open)}>
      <summary>输入回执</summary><MoteSessionInputs hostId={hostId} agentSessionId={agentSessionId} active={active && sourceOpen && receiptsOpen} />
    </details>}
  </details>
}

function MoteSessionInputs({ hostId, agentSessionId, active }: { hostId: string; agentSessionId: string; active: boolean }) {
  const read = useCallback<Parameters<typeof useAgentInputMailbox>[0]['read']>(input => api.sessions.inputMailbox({ hostId, agentSessionId }, input), [hostId, agentSessionId])
  const mailbox = useAgentInputMailbox({ hostId, agentSessionId, enabled: active, read })
  return <section className="mote-chat-inputs" aria-label="原输入与回执"><InputMailboxRecords mailbox={mailbox} hostId={hostId} compact renderRelated={item => item.kind === 'controlled' && item.receipt ? <OriginalInputWaitingControl hostId={hostId} receipt={item.receipt} onRefresh={mailbox.refresh} /> : null} /></section>
}
