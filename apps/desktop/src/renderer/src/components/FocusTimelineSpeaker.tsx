import { useMemo } from 'react'
import type { ConversationRecord } from '@agentmux/client-ui/conversation-records'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '../store'
import { useObservedAppStore } from '../lib/use-observed-app-store'
import { ConversationMessageAvatar } from './ConversationMessageAvatar'
import { useChannelActorProfiles, channelProfileKey } from '../lib/use-channel-actor-profiles'
import { useConversationSelfLabel } from '@agentmux/client-ui/platform'
import { createSpeakerResolver } from '@agentmux/client-ui/conversation-speaker'
import { createConversationSpeakerFactsSelector, createConversationSpeakerMetadataReader, currentConversationSenderDetails, type FocusDescribeSpeaker } from '../lib/conversation-sender-details'

// Keep the temporary Store snapshot outside the long-lived resolver's closure scope.
function focusSpeakerMetadata(ids: readonly string[]) {
  const state = useAppStore.getState()
  const read = createConversationSpeakerMetadataReader({
    sessions: state.sessions, config: state.config, workspaces: state.config?.workspaces ?? [],
    agentNames: state.agentNames, timelines: state.timelines, scratchTopicSnapshots: state.scratchTopicSnapshots,
    spaceObjectIcons: state.spaceObjectIcons
  })
  return new Map(ids.map(id => [id, read(id)]))
}

export function focusSpeakerResolver(selfLabel: string, profiles?: ReturnType<typeof useChannelActorProfiles>, metadataById?: ReturnType<typeof focusSpeakerMetadata>, local = false): FocusDescribeSpeaker {
  const original = createSpeakerResolver({ selfLabel, lookupExternal: author => profiles?.get(channelProfileKey(author)), lookupAgent: id => {
    const metadata = metadataById?.get(id)
    return metadata ? { ...metadata, readDetails: () => {
      const current = useAppStore.getState()
      return currentConversationSenderDetails(id, { sessions: current.sessions, config: current.config, workspaces: current.config?.workspaces ?? [], agentNames: current.agentNames, timelines: current.timelines, scratchTopicSnapshots: current.scratchTopicSnapshots, spaceObjectIcons: current.spaceObjectIcons, demands: current.demands })
    } } : undefined
  } })
  // Shared ConversationMessage already accepts an avatar ReactNode; Space facts stay Desktop-owned.
  return speaker => {
    if (speaker.role === 'unknown' && !speaker.nativeCollaboration) return { name: 'Author unknown' }
    const described = original(speaker)
    const identity = speaker.role === 'agent' ? metadataById?.get(speaker.id) : undefined
    const { mote, executorId } = identity ?? {}
    if (!mote && !executorId && !(local && speaker.role === 'human')) return described
    return { ...described, ...(mote && { mote }), ...(executorId && { executorId }),
      avatar: <ConversationMessageAvatar speaker={speaker} name={described.name} mote={mote}
        executorId={executorId} providerId={described.providerId} project={described.project} /> }
  }
}

// Subscribe only to the canonical authors in this mounted input surface. Session
// output/status and other senders cannot re-render it or start avatar reads.
export function useFocusSpeakerResolver(messages: readonly ConversationRecord[], visible: boolean, local = true): FocusDescribeSpeaker {
  const external = useMemo(() => messages.flatMap(message => message.author?.kind === 'external' ? [message.author] : []), [messages])
  const owner = useMemo(() => {
    const records = messages.filter(message => message.author?.kind === 'external'), first = records[0]
    return first?.executionHostId && first.sourceHostId && records.every(record => record.executionHostId === first.executionHostId && record.sourceHostId === first.sourceHostId)
      ? { hostId: first.executionHostId, sourceHostId: first.sourceHostId } : undefined
  }, [messages])
  const profiles = useChannelActorProfiles(external, owner, visible)
  const stableIds = useShallow((ids: string[]) => ids)
  const authors = useMemo(() => [...new Set(messages.flatMap(message =>
    message.speaker?.role === 'agent' ? [message.speaker.id] : []))], [messages])
  const ids = stableIds(authors)
  const selectFacts = useMemo(() => createConversationSpeakerFactsSelector(ids), [ids])
  const scope = useMemo(() => ({ sessionIds: visible ? ids : [], navigation: false }), [ids, visible])
  const facts = useObservedAppStore('speaker', visible, scope, useShallow(selectFacts))
  const topics = useObservedAppStore('speaker', visible, scope, state => state.scratchTopicSnapshots)
  const icons = useObservedAppStore('speaker', visible, scope, state => state.spaceObjectIcons)
  const selfLabel = useConversationSelfLabel()
  return useMemo(() => {
    return focusSpeakerResolver(selfLabel, profiles, ids.length ? focusSpeakerMetadata(ids) : undefined, local)
  }, [ids, facts, topics, icons, profiles, selfLabel, local])
}
