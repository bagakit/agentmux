/**
 * 对话体里唯一的说话人判定与身份映射。
 *
 * 说话人身份由 `(role, id)` 共同表达：
 * - `id` 是稳定身份标识，用于寻址、资料解析与头像色相派生。
 * - `role` 决定类别与表示形状（'human'、'agent'、'unknown'）。
 *
 * 全来源原生用户输入与未记录作者如实表达为 `role: 'unknown'`，已知 Agent 作者使用其真实 agentSessionId，
 * 绝不再从 `source=user` 或原生角色盲目猜测 Human。
 */

import type { AgentProviderId, AgentSessionUserMessage, AgentSessionHistoryCollaboration } from '@agentmux/core'
import { sameConnectionApplication, channelActorKey, type ChannelActorProfileObservation, type ChannelConversationProfileObservation, type ConnectionApplication } from '@agentmux/core/connections'
import { parseAgentMuxMessagePrefix, type AgentMuxMessagePrefix } from '@agentmux/core/agent-message-render'
import { createContext, type ReactNode } from 'react'

/**
 * 说话人的类别。**不是身份**——身份是 {@link ConversationSpeaker.id}。
 *
 * `'agent'` 为已知 Agent，`'unknown'` 为未记录或原生用户输入，`'human'` 仅在确知人类身份时保留。
 * 绝不再从 `source=user` 或原生角色盲目猜测 Human。
 */
export type SpeakerRole = 'human' | 'agent' | 'external' | 'unknown' | 'system'

/**
 * 对话体里的一个说话人。
 *
 * `id` 是身份，用于寻址与取头像；`role` 只用于选表示形状。二者分开是「显示名与身份严格分离」
 * 的同一条约束：不要用 role 当身份（那样所有 Agent 会挤成一个），也不要用 id 选形状（那样每
 * 新增一个身份都得改渲染分支）。
 */
export type ConversationSpeaker = {
  role: SpeakerRole
  /** 这个说话人的稳定标识。agent 为其 agentSessionId，unknown 为 UNKNOWN_SPEAKER_ID。 */
  id: string
  /** Public name supplied by this original human input. */
  humanName?: string
  /** Original Inbox namespace. Older local envelopes have no Runtime qualifier. */
  inboxSender?: { runtimeId?: string }
  external?: Extract<AgentSessionUserMessage['author'], { kind: 'external' }>
  /** Original Provider reading facts, never an AgentMux Session identity or input grant. */
  nativeCollaboration?: Extract<AgentSessionHistoryCollaboration, { kind: 'message' }>
}

/**
 * 代表「这台机器前面的人」的身份。
 */
export const HUMAN_SPEAKER_ID = 'human'

/**
 * 未知输入作者的哨兵标识。
 */
export const UNKNOWN_SPEAKER_ID = 'unknown'

/** The producing system, separate from session identities. */
export const AGENTMUX_SYSTEM_SPEAKER_ID = 'agentmux'

/** User-requested display default; recorded authorship remains unchanged. */
export function speakerForDisplay(speaker: ConversationSpeaker): ConversationSpeaker {
  return speaker.role === 'unknown' && !speaker.nativeCollaboration ? { role: 'human', id: HUMAN_SPEAKER_ID } : speaker
}

/** A saved public author name belongs to the original input, even when viewed on another client. */
export function conversationHumanName(speaker: ConversationSpeaker, selfLabel = 'You'): string {
  return speaker.humanName ?? selfLabel
}

/** Current metadata, never a snapshot of the sender at delivery time. */
export type ConversationSenderDetails = {
  sessionId: string
  label: string
  providerId: AgentProviderId
  createdAt: number
  project?: { workspaceId: string; name: string; path: string; branch?: string }
  goals: readonly { id: string; title: string }[]
}

/**
 * 把一个身份解析成「叫什么、画哪个 provider」。
 */
export type DescribeSpeaker = (speaker: ConversationSpeaker, avatarSize?: number, attribution?: 'declared') => {
  name: string
  /** A verified Mote display identity for the original record. */
  identifiedMote?: true
  channelProfile?: ChannelActorProfileObservation
  channelProfileReadIssue?: string
  channelConversation?: ChannelConversationProfileObservation
  /** Source label from an exact original chat, where the reader has that scope. */
  channelConversationLabel?: string
  channelConversationReadIssue?: string
  avatar?: ReactNode
  project?: ConversationSenderDetails['project']
  providerId?: AgentProviderId
  /** Invoked only when the reader explicitly opens this sender's details. */
  readDetails?: () => ConversationSenderDetails | undefined
}

export const ConversationSpeakerScope = createContext<{ sessionId: string; describeSpeaker: DescribeSpeaker } | undefined>(undefined)

export type ConversationChannelScope = {
  application: ConnectionApplication
  externalConversationId: string
  kind: 'private' | 'group'
  name?: string
}

/**
 * 共同 speaker resolver：按真实 speaker.id 解析 Agent 资料，缺失时保留原 id 与未知说明，
 * 不用收件人当前资料代填发件人。
 */
export function createSpeakerResolver(options?: {
  selfLabel?: string
  originalChannel?: ConversationChannelScope | undefined
  lookupExternal?: (author: NonNullable<ConversationSpeaker['external']>) => { observation?: ChannelActorProfileObservation; conversation?: ChannelConversationProfileObservation; issue?: string; conversationIssue?: string } | undefined
  lookupAgent?: (agentSessionId: string, speaker: ConversationSpeaker) => {
    label?: string
    project?: ConversationSenderDetails['project']
    providerId?: AgentProviderId
    readDetails?: () => ConversationSenderDetails | undefined
  } | undefined
  currentSession?: { id: string; label?: string; providerId?: AgentProviderId } | undefined
}): DescribeSpeaker {
  return (recordedSpeaker: ConversationSpeaker) => {
    if (recordedSpeaker.nativeCollaboration) return { name: recordedSpeaker.nativeCollaboration.sender ?? 'Native sender not recorded',
      providerId: recordedSpeaker.nativeCollaboration.source.providerId }
    const speaker = speakerForDisplay(recordedSpeaker)
    if (speaker.role === 'human') return { name: conversationHumanName(speaker, options?.selfLabel) }
    if (speaker.role === 'external') {
      const read = speaker.external ? options?.lookupExternal?.(speaker.external) : undefined
      const observation = read?.observation
      const exact = observation && speaker.external && channelActorKey(observation.actor) === channelActorKey(speaker.external.actor) ? observation : undefined
      const room = read?.conversation, author = speaker.external
      const conversation = room && author && sameConnectionApplication(room.application, author.actor.application) && room.externalConversationId === author.externalConversationId ? room : undefined
      const scope = options?.originalChannel
      const originalRoom = scope && author?.externalConversationId === scope.externalConversationId &&
        sameConnectionApplication(scope.application, author.actor.application) ? scope : undefined
      const roomLabel = originalRoom?.kind === 'private' ? '私聊' : conversation?.profile?.name ?? originalRoom?.name
      return { name: exact?.profile?.name ?? externalSpeakerLabel(speaker), ...(exact ? { channelProfile: exact } : {}),
        ...(conversation ? { channelConversation: conversation } : {}), ...(roomLabel ? { channelConversationLabel: roomLabel } : {}),
        ...(read?.issue ? { channelProfileReadIssue: read.issue } : {}),
        ...(read?.conversationIssue ? { channelConversationReadIssue: read.conversationIssue } : {}) }
    }
    if (speaker.role === 'system') return { name: speaker.id === AGENTMUX_SYSTEM_SPEAKER_ID ? 'AgentMux' : speaker.id }
    if (options?.lookupAgent) {
      const found = options.lookupAgent(speaker.id, speaker)
      if (found) {
        return {
          name: found.label ?? speaker.id,
          ...(found.project ? { project: found.project } : {}),
          ...(found.readDetails ? { readDetails: found.readDetails } : {}),
          ...(found.providerId ? { providerId: found.providerId } : {})
        }
      }
    }
    if (options?.currentSession && options.currentSession.id === speaker.id) {
      return {
        name: options.currentSession.label ?? speaker.id,
        ...(options.currentSession.providerId ? { providerId: options.currentSession.providerId } : {})
      }
    }
    return { name: speaker.id }
  }
}

/**
 * 从 AgentSessionUserMessage 得到规范说话人。
 */
export function externalSpeakerLabel(speaker: ConversationSpeaker): string {
  return speaker.external ? `${speaker.external.actor.userId} · ${speaker.external.actor.application.domain}` : speaker.id
}

export function speakerOfExternalAuthor(author: Extract<AgentSessionUserMessage['author'], { kind: 'external' }>): ConversationSpeaker {
  return { role: 'external', id: JSON.stringify([author.actor.application.domain, author.actor.application.appId, author.actor.idType, author.actor.userId, ...(author.actor.application.issuer === undefined ? [] : [author.actor.application.issuer])]), external: author }
}

export function speakerOfUserMessage(message: Pick<AgentSessionUserMessage, 'author' | 'authorProfile'>): ConversationSpeaker {
  if (message.author.kind === 'external') return speakerOfExternalAuthor(message.author)
  if (message.author.kind === 'human') {
    return { role: 'human', id: HUMAN_SPEAKER_ID, ...(message.authorProfile?.name ? { humanName: message.authorProfile.name } : {}) }
  }
  if (message.author.kind === 'agent') {
    return { role: 'agent', id: message.author.agentSessionId }
  }
  return { role: 'unknown', id: UNKNOWN_SPEAKER_ID }
}

/** A recorded Agent wins over a declared reference; this never changes recorded authorship. */
export function conversationAgentReference(speaker: ConversationSpeaker | undefined, prefix: AgentMuxMessagePrefix | null):
  { speaker: ConversationSpeaker; declared: boolean } | undefined {
  if (speaker?.role === 'agent' && speaker.id.length > 0) return { speaker, declared: false }
  if (speaker?.role === 'unknown' && prefix?.kind === 'content' && prefix.declaredAgentSessionId) {
    return { speaker: { role: 'agent', id: prefix.declaredAgentSessionId }, declared: true }
  }
  return undefined
}

/** Only the existing bounded input projection is examined; no source or identity is discovered. */
export function agentSessionIdsOfUserMessages(messages: readonly AgentSessionUserMessage[]): string[] {
  const ids = new Set<string>()
  for (const message of messages) {
    const speaker = speakerOfUserMessage(message)
    const reference = conversationAgentReference(speaker, speaker.role === 'unknown' ? parseAgentMuxMessagePrefix(message.content) : null)
    if (reference) ids.add(reference.speaker.id)
  }
  return [...ids]
}
