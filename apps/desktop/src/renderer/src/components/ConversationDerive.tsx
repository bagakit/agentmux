import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ConversationMenuCommand, ConversationMenuContribution } from '@agentmux/client-ui/components/ConversationMessage'
import { conversationRevision, publicFinalReplyText, type AgentConversationRecord, type ConversationItemRef } from '@agentmux/core/conversation'
import { nativeSourceUnconfirmed } from '../../../shared/agent-native-source'
import type { Answer } from '../lib/focus-replies'
import type { SelectedFocusAgent } from '../lib/focus-selection'
import { deriveRuntimeId } from '../lib/derive-source-identity'
import { selectedAgentSession } from '../lib/session-presentation'
import { useAppStore } from '../store'
import { ConversationDeriveStage } from './ConversationDeriveStage'
import { isolateDerivedBackground, restoreDerivedFocus } from './DerivedActionPage'

type Selection = { agent: SelectedFocusAgent; answer: Answer; trigger: HTMLButtonElement; region: HTMLElement }
const SelectReply = createContext<((selection: Selection) => void) | null>(null)

// The reading window may evict a row while the user edits. Keep its exact selection on this workface.
export function ConversationDeriveScope({ agent, children }: { agent: SelectedFocusAgent | undefined; children: ReactNode }) {
  const [selection, select] = useState<Selection | null>(null)
  const surface = useRef<HTMLDivElement>(null)
  const current = selection && agent && agent.hostId === selection.agent.hostId &&
    agent.sid === selection.agent.sid && agent.contextId === selection.agent.contextId ? selection : null
  useLayoutEffect(() => {
    if (selection && !current) select(null)
    const node = surface.current
    if (!current || !node) return
    const restore = isolateDerivedBackground(node)
    return () => {
      restore()
      restoreDerivedFocus(node, current.trigger.isConnected ? current.trigger :
        current.region.querySelector<HTMLElement>('.activity-feed[data-workbench-reading-scroll]'))
    }
  }, [selection, current])
  return <SelectReply.Provider value={select}>
    {children}
    {current && createPortal(<div ref={surface} data-conversation-derive="">
      <ConversationDeriveStage agent={current.agent} answer={current.answer} close={() => select(null)} />
    </div>, current.region)}
  </SelectReply.Provider>
}

function currentSource(agent: SelectedFocusAgent, reference: ConversationItemRef) {
  if (reference.source.kind !== 'native' || agent.sid !== reference.agentSessionId) return false
  const session = selectedAgentSession(useAppStore.getState().sessions, {
    hostId: agent.hostId, sessionId: agent.sid, presentationSessionId: agent.contextId
  })
  return session && !nativeSourceUnconfirmed(session) && session.nativeHandle?.kind === 'provider' &&
    session.nativeHandle.providerId === reference.source.providerId &&
    session.nativeHandle.sessionId === reference.source.nativeSessionId
}

export function ConversationDeriveAction({ agent, reference, record }: {
  agent: SelectedFocusAgent; reference: ConversationItemRef; record: AgentConversationRecord
}) {
  const select = useContext(SelectReply)
  return <ConversationMenuContribution section="knowledge">{() => {
    // Only inspect public content for the open menu. Preserve the source Host in the citation
    // separately from the execution route and the local presentation identity.
    if (!select || reference.hostId !== record.sourceHostId || agent.hostId !== record.executionHostId ||
        !currentSource(agent, reference)) return null
    const text = publicFinalReplyText(record)
    if (!text) return null
    return <ConversationMenuCommand icon="object.derived-actions" label="从整条回复派生" next onSelect={trigger => {
      const region = trigger.closest<HTMLElement>('.agent-surface')
      if (!region || !currentSource(agent, reference)) return
      const runtimeId = deriveRuntimeId(useAppStore.getState(), agent.hostId)
      select({ region, trigger, agent: { ...agent, runtimeId }, answer: { state: 'reply', text,
        location: { record: reference, revision: conversationRevision([reference, text]) } } })
    }} />
  }}</ConversationMenuContribution>
}
