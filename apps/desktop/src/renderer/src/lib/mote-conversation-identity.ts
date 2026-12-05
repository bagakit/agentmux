import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { SessionSnapshot } from '../../../shared/contracts'
import { scratchTopicIdentityPath, scratchTopicLogicalPath, scratchTopicPhysicalPath } from '@agentmux/host/mote-model'
import { useAppStoreWhen, useWorkfaceField } from './use-observed-app-store'
import { sessionPresentationSettings } from './session-presentation'
import { publishedTopicDirectory, scratchTopicKind, scratchTopicsScope } from './scratch-topic-snapshots'
import { topicSpaceIconTarget, type SpaceIconChoice } from './space-object-appearance'

export type MoteConversationIdentity = {
  workspaceId: string; topicId: string; objectKey: string; name: string; icon: SpaceIconChoice | null
}
export type MoteConversationOwner = MoteConversationIdentity & {
  hostId: string; identityDirectoryPath: string; physicalDirectoryPath: string; confirmedDirectoryPaths?: readonly string[]
}

/** Original Tab/Topic facts work even when the retained View paints in another portal. */
export function useMoteConversationOwner(workspaceId: string, tabId: string | undefined, visible: boolean): MoteConversationOwner | null {
  const facts = useAppStoreWhen(visible && Boolean(tabId), useShallow(state => {
    const tab = visible && tabId ? state.tabs[tabId] : undefined
    const topicId = tab?.workspaceId === workspaceId ? tab.topicId : undefined
    if (!topicId) return null
    const snapshot = publishedTopicDirectory(state.scratchTopicSnapshots[workspaceId])
    return { topicId, scope: snapshot?.scope, topics: snapshot?.topics,
      workspaces: sessionPresentationSettings(state)?.workspaces, bindings: state.spaceZoneBindings }
  }))
  const owner = useMemo(() => {
    if (!facts) return null
    const workspace = facts.workspaces?.find(item => item.id === workspaceId)
    const topics = workspace && facts.scope === scratchTopicsScope(workspace) ? facts.topics : null
    const topic = topics?.find(item => item.id === facts.topicId)
    if (!workspace || !topic || !topics || scratchTopicKind(topic.id, topics) !== 'mote' ||
      scratchTopicLogicalPath(workspace, topic) === null) return null
    const target = topicSpaceIconTarget(workspace, topic, facts.bindings)
    if (!target) return null
    const identityDirectoryPath: string = JSON.parse(target.key)[1], physicalDirectoryPath = scratchTopicPhysicalPath(workspace, topic)
    return { workspaceId, topicId: topic.id, objectKey: target.key, name: topic.title,
      hostId: workspace.hostId, identityDirectoryPath, physicalDirectoryPath, ...(topic.confirmedDirectoryPaths ? { confirmedDirectoryPaths: topic.confirmedDirectoryPaths } : {}) }
  }, [facts, workspaceId])
  const icon = useWorkfaceField('spaceObjectIcons', icons => owner ? icons[owner.objectKey] ?? null : null)
  return useMemo(() => owner ? { ...owner, icon } : null, [owner, icon])
}

/** Display identity never changes the recorded Session author or its details. */
export function moteConversationIdentity(owner: MoteConversationOwner | null, session: SessionSnapshot | undefined): MoteConversationIdentity | undefined {
  if (!owner || session?.kind !== 'agent' || session.hostId !== owner.hostId ||
    (session.workspacePath !== owner.identityDirectoryPath && session.workspacePath !== owner.physicalDirectoryPath && !owner.confirmedDirectoryPaths?.includes(session.workspacePath))) return undefined
  return owner
}
