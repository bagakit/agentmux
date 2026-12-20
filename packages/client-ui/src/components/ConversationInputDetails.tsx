import type { AgentSessionUserMessage, AgentSessionUserMessageSource } from '@agentmux/core'
import { ConversationDetailPopover } from './ConversationDetailPopover.js'
import { SemanticIcon } from '../theme/icons.js'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { ConversationSenderDetails, ConversationSpeaker, DescribeSpeaker } from '../lib/conversation-speaker.js'
import { useClientUiPlatform } from '../platform.js'
import { describeConversationInputSource } from '../lib/conversation-input-source.js'

/** Opening this disclosure never changes the message's author. */
export function ConversationInputDetails({ language, messageId, source, publicContent, executionHostId, speaker, declaredAgentSessionId, sourceDeclaration, describeSpeaker, recordedIdentity = false, revealSourceKey, protocolDetails, floating = false, children }: {
  language?: 'en' | 'zh' | undefined
  recordedIdentity?: boolean
  /** An exact original contribution was located inside this disclosure. */
  revealSourceKey?: string | undefined
  floating?: boolean
  children?: ReactNode
  protocolDetails?: ReactNode
  messageId: string
  source?: AgentSessionUserMessageSource | undefined
  publicContent?: AgentSessionUserMessage['publicContent'] | undefined
  /** Current receiving session address; not historical sender or execution attribution. */
  executionHostId?: string | undefined
  speaker?: ConversationSpeaker | undefined
  declaredAgentSessionId?: string | null | undefined
  /** Authored source label, independent of recorded identity. */
  sourceDeclaration?: string | undefined
  describeSpeaker?: DescribeSpeaker | undefined
}) {
  const zh = language === 'zh'
  const platform = useClientUiPlatform()
  const senderId = speaker?.role === 'agent' ? speaker.id : declaredAgentSessionId
  const declared = speaker?.role !== 'agent' && Boolean(senderId)
  const identity = JSON.stringify([messageId, source, speaker, senderId])
  const origin = source ? describeConversationInputSource(source) : undefined
  const [opened, setOpened] = useState<{ identity: string; details?: ConversationSenderDetails } | null>(null)
  const contentId = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const open = opened?.identity === identity
  function readDetails() {
    const details = senderId ? describeSpeaker?.({ role: 'agent', id: senderId }, undefined, declared ? 'declared' : undefined).readDetails?.() : undefined
    return { identity, ...(details && details.sessionId === senderId ? { details } : {}) }
  }
  useEffect(() => {
    if (revealSourceKey) setOpened(previous => previous?.identity === identity ? previous : readDetails())
  }, [identity, revealSourceKey])
  if (!source && !senderId && !children && !protocolDetails && !recordedIdentity) return null

  function toggle(): void {
    if (open) { setOpened(null); return }
    setOpened(readDetails())
  }
  const details = open ? opened.details : undefined
  const channelRead = open && speaker?.external ? describeSpeaker?.(speaker) : undefined
  const channel = channelRead?.channelProfile
  const recordFacts = open && (source || speaker?.external) ? <>
      {source ? <dl className="conversation-input-details__facts">
        <dt>Source</dt><dd>{source.kind === 'native' ? `Provider native input · ${source.providerId}` : 'AgentMux recorded message'}</dd>
        <dt>Record</dt><dd><code>{source.kind === 'native' ? source.recordId : source.submissionId}</code></dd>
        {source.kind === 'native' ? <><dt>Native session</dt><dd><code>{source.nativeSessionId}</code></dd></> : null}
        {!floating ? <><dt>输入渠道</dt><dd>{origin!.channelLabel}</dd></> : null}
        {!floating || !origin!.device?.name ? <><dt>发送设备</dt><dd>{origin!.device?.name ?? '未记录'}</dd></> : null}
        <dt>设备 ID</dt><dd><code>{origin!.device?.deviceId ?? '未记录'}</code></dd>
        <dt>来源 Host</dt><dd><code>{origin!.device?.hostId ?? '未记录'}</code></dd>
        <dt>当前执行 Host</dt><dd><code>{executionHostId ?? '未知'}</code></dd>
        <dt>Recorded author</dt><dd>{speaker?.role === 'unknown' ? recordedIdentity ? 'Not recorded' : sourceDeclaration ? 'Not recorded · source declared in message' : `Not recorded · shown as ${platform.conversationSelfName ?? 'You'}` : speaker?.role ?? 'Not recorded'}</dd>
        {publicContent === undefined ? null : <><dt>User content boundary</dt><dd>{publicContent === 'confirmed' ? 'Recorded separately from generated context' : 'Unconfirmed · original text retained'}</dd>
          <dt>Sharing</dt><dd>Requires the original audience and sharing authorization</dd></>}
      </dl> : null}
      {speaker?.external ? <dl className="conversation-input-details__facts">
        {channel ? <><dt>Current profile</dt><dd>{channel.profile?.name ?? 'Name not observed'} · {!channel.profile?.name && !channel.profile?.avatarUrl ? 'Not observed' : channelRead?.channelProfileReadIssue ? 'Saved · current read unconfirmed' : channel.freshness === 'current' ? 'Current' : channel.freshness === 'stale' ? 'Saved · refresh unconfirmed' : 'Not observed'}</dd></> : null}
        {channelRead?.channelProfileReadIssue ? <><dt>Profile observation</dt><dd>{channelRead.channelProfileReadIssue}</dd></> : null}
        <dt>External application</dt><dd>{speaker.external.actor.application.domain} · {speaker.external.actor.application.appId}</dd>
        <dt>External actor</dt><dd>{speaker.external.actor.idType} · {speaker.external.actor.userId}</dd>
        <dt>External conversation</dt><dd>{speaker.external.externalConversationId}</dd>
        {channelRead?.channelConversation ? <><dt>Current conversation</dt><dd>{channelRead.channelConversation.profile?.name ?? 'Name not observed'} · {channelRead.channelConversation.freshness}</dd></> : null}
        {channelRead?.channelConversationReadIssue ? <><dt>Conversation profile observation</dt><dd>{channelRead.channelConversationReadIssue}</dd></> : null}
        <dt>External message</dt><dd>{speaker.external.externalMessageId}</dd>
        <dt>Original binding</dt><dd>{speaker.external.bindingId} · {speaker.external.bindingRevision}</dd>
        {'grantId' in speaker.external ? <><dt>Original grant</dt><dd>{speaker.external.grantId} · {speaker.external.grantRevision}</dd></> : <><dt>Processing permission</dt><dd>Recorded separately from message attribution</dd></>}
      </dl> : null}
  </> : null
  const panel = open ? <section id={floating ? undefined : contentId} className="conversation-input-details__body" data-amux-protocol={protocolDetails ? true : undefined} aria-label="Message details">
      {protocolDetails}
      {floating && origin ? <dl><dt>输入渠道</dt><dd>{origin.channelLabel}</dd>
        {origin.device?.name ? <><dt>发送设备</dt><dd>{origin.device.name}</dd></> : null}
      </dl> : null}
      {floating ? null : recordFacts}
      {children}
      {floating && recordFacts ? <details className="conversation-input-details__records conversation-protocol-disclosure"><summary>
        <SemanticIcon name="navigation.disclosure" size={12} className="conversation-protocol-disclosure__chevron" aria-hidden="true" />来源与原始记录</summary>{recordFacts}</details> : null}
      {senderId ? <div className="conversation-input-details__sender">
        <h4>{declared ? (zh ? '消息头中的当前资料' : 'Current details from message header') : (zh ? '当前发言人' : 'Current sender')}</h4>
        {details ? <>
          <div className="conversation-input-details__identity">
            {details.project ? platform.renderProjectIcon(details.project) : null}
            <span><strong>{details.label}</strong>{details.project ? platform.renderProjectLabel(details.project) : <small>{zh ? '未记录项目' : 'Project not recorded.'}</small>}</span>
          </div>
          <dl><dt>{zh ? '会话' : 'Session'}</dt><dd><code>{details.sessionId}</code></dd><dt>{zh ? '提供方' : 'Provider'}</dt><dd>{details.providerId}</dd>
            <dt>{zh ? '创建时间' : 'Lifecycle start'}</dt><dd>{Number.isFinite(details.createdAt) ? new Date(details.createdAt).toLocaleString() : zh ? '未知' : 'Unknown'}</dd>
            <dt>{zh ? '结束时间' : 'Lifecycle end'}</dt><dd>{zh ? '未记录' : 'Not recorded'}</dd></dl>
          {details.goals.length ? <div className="conversation-input-details__goals"><h4><SemanticIcon name="object.goal" size={11} aria-hidden="true" />{zh ? '已关联目标' : 'Explicitly linked goals'}</h4>
            <ul>{details.goals.map((goal) => <li key={goal.id}>{goal.title}</li>)}</ul></div> : <p>{zh ? '没有已记录的关联目标' : 'No linked goal recorded.'}</p>}
          <p className="conversation-input-details__notice">{zh ? '此处显示当前资料。发送时的名称、项目和目标未记录。' : 'Current metadata; title, project and goals at message time were not recorded.'}</p>
        </> : <p>{zh ? '当前没有这条会话的发言人资料。' : 'No current sender metadata for this exact session.'}</p>}
        {declared ? <p className="conversation-input-details__notice">The message header is a source declaration. This lookup does not authenticate its author.</p> : null}
      </div> : null}
  </section> : null
  return <div className="conversation-input-details">
    <button ref={trigger} type="button" aria-haspopup={floating ? "dialog" : undefined} className="conversation-input-details__toggle" title="消息信息" aria-label="Message details"
      aria-expanded={open} aria-controls={contentId} onClick={toggle}><SemanticIcon name="status.info" size={14} aria-hidden="true" /></button>
    {floating ? panel && trigger.current && <ConversationDetailPopover anchor={trigger.current}
      avoidOverlapWith={trigger.current.closest<HTMLElement>('[data-a2a-original-message-id], [data-conversation-event-kind]')}
      title="消息信息" id={contentId} onClose={() => setOpened(null)}>{panel}</ConversationDetailPopover> : panel}
  </div>
}
