import { useEffect, useId, useState, type ComponentPropsWithRef, type ReactElement, type ReactNode } from 'react'
import type { AgentSessionHistoryCollaboration } from '@agentmux/core'
import type { ConversationSpeaker } from '../lib/conversation-speaker.js'
import { SemanticIcon } from '../theme/icons.js'
import { ConversationPersonIdentity } from './ConversationPersonIdentity.js'

export { ConversationReactionSummary } from './ConversationReactionSummary.js'
export { ConversationProfileTrigger } from './ConversationPersonIdentity.js'
export { ConversationThreadPreview } from './ConversationThreadPreview.js'
export { ConversationAttachment, type ConversationAttachmentGallery } from './ConversationAttachment.js'
export { ConversationLink, ConversationQuote, conversationLinkTarget } from './ConversationProse.js'

type MessageCardSlots = {
  avatar: ReactNode
  interactiveAvatar?: boolean
  badges: ReactNode
  time: ReactNode
  actions: ReactNode
  feedback?: ReactNode
  details: ReactNode
  metadata: ReactNode
}
type MessageCardBody = { renderBody(contentId?: string): ReactNode }

/** Public speech and original records share the same surface. A containing row can own alignment. */
export function ConversationMessageSurface({ className, notice, speakerRole, personIdentity, bubble, alignWithinRow, ...props }: ComponentPropsWithRef<'div'> & {
  notice?: boolean | undefined
  speakerRole?: ConversationSpeaker['role'] | undefined
  personIdentity?: boolean | undefined
  bubble?: boolean | undefined
  alignWithinRow?: boolean | undefined
}) {
  const surface = notice ? 'conversation-a2a-notice' : 'log-turn'
  return <div {...props} className={className ? `${surface} ${className}` : surface}
    data-speaker-role={speakerRole} data-person-identity={personIdentity || undefined}
    data-message-bubble={bubble || undefined} data-aligned-in-row={alignWithinRow || undefined} />
}

export function ConversationMessageBody(props: Omit<ComponentPropsWithRef<'div'>, 'className'>) {
  return <div {...props} className="log-turn__body" />
}

export function ConversationMessageText(props: Omit<ComponentPropsWithRef<'div'>, 'className'>) {
  return <div {...props} className="log-turn__text" />
}

/** Card chrome does not own record identity, body readers, copying or source details. */
function MessageCardFrame({ avatar, interactiveAvatar, heading, badges, time, actions, feedback, details, metadata, children, hasSenderIdentity, bodyFirst, personInHeading }: MessageCardSlots & {
  heading: ReactNode; children: ReactNode; hasSenderIdentity?: boolean; bodyFirst?: boolean; personInHeading?: boolean
}) {
  return <>
    {bodyFirst ? <>{children}{metadata}</> : personInHeading ? null : <span className="log-turn__node" aria-hidden={interactiveAvatar ? undefined : true}>{avatar}</span>}
    <div className="log-turn__head" data-speech-heading={!bodyFirst || undefined} data-sender-identity={hasSenderIdentity || undefined}>
      <div className="log-turn__identity"><div className="log-turn__title">{heading}{badges}</div>{time}</div>
      {actions}{details}{feedback}
    </div>
    {bodyFirst ? null : <>{metadata}{children}</>}
  </>
}

export function ConversationSpeechCard({ sender, senderIdentity, person, renderBody, bodyFirst, ...slots }: MessageCardSlots & MessageCardBody & {
  sender: ReactNode; senderIdentity: ReactElement | null; bodyFirst: boolean
  person?: { name: string; identified: boolean; key: string; sessionId?: string | undefined } | undefined
}) {
  const author = person ? <ConversationPersonIdentity key={person.key} avatar={slots.avatar} name={person.name} identified={person.identified} sessionId={person.sessionId} /> : sender
  return <MessageCardFrame {...slots} bodyFirst={bodyFirst} personInHeading={Boolean(person)} hasSenderIdentity={senderIdentity !== null}
    heading={author || senderIdentity ? <span className="log-turn__sender">{author}{senderIdentity}</span> : null}>{renderBody()}</MessageCardFrame>
}

/** The owning disclosure supplies the heading, and the record retains its own actions and provenance. */
export function ConversationRecordContent({ badges, time, actions, feedback, details, metadata, renderBody, bodyFirst = false }: MessageCardSlots & MessageCardBody & { bodyFirst?: boolean }) {
  const controls = <div className="log-turn__head"><div className="log-turn__identity">{badges}{time}</div>{actions}{details}{feedback}</div>
  return <>{bodyFirst ? null : controls}{metadata}{renderBody()}{bodyFirst ? controls : null}</>
}

/** One timeline event. Only additional original content earns a disclosure. */
export function ConversationEventCard({ identity, title, icon, summary, fold, reveal, renderBody,
  badges, time, receipt, actions, feedback, details, metadata }: MessageCardSlots & {
  identity: object; title: string; icon: 'object.notifications' | 'object.schedule' | 'object.automation' | 'action.resume'
  summary: string | undefined; fold: boolean; reveal: boolean; receipt: ReactNode; renderBody?: MessageCardBody['renderBody'] | undefined
}) {
  const [expanded, setExpanded] = useState<{ identity: object; open: boolean; presented: boolean } | null>(null)
  const open = expanded?.identity === identity && expanded.open
  useEffect(() => { setExpanded(null) }, [identity])
  useEffect(() => { if (reveal) setExpanded({ identity, open: true, presented: true }) }, [identity, reveal])
  const contentId = useId()
  return <>
    <div className="log-turn__head">
      <div className="log-turn__event-label"><span className="log-turn__event-icon" aria-hidden="true"><SemanticIcon name={icon} size={15} /></span>
        <span className="log-turn__event-title">{title}</span></div>
      {time || receipt ? <div className="log-turn__event-time">{time}{receipt}</div> : null}
      {actions || details ? <div className="log-turn__event-actions">{actions}{details}</div> : null}
      {badges}{feedback}
    </div>
    {summary || fold || renderBody ? <div className="log-turn__event-reading">
      {!open && summary ? <p className="log-turn__system-summary">{summary}</p> : null}
      {fold ? <div id={contentId} className="log-turn__system-body" hidden={!open} inert={!open}>
        {open || expanded?.identity === identity && expanded.presented ? renderBody?.() : null}
      </div> : renderBody?.()}
      {fold ? <button type="button" className="log-turn__system-toggle" aria-expanded={open} aria-controls={contentId}
        onClick={() => setExpanded({ identity, open: !open, presented: true })}>
        {open ? '收起原文' : '展开原文'}<SemanticIcon name="navigation.disclosure" size={11} aria-hidden="true" />
      </button> : null}
    </div> : null}
    {metadata}
  </>
}

export function SubagentReportCard({ language, identity, collaboration, located, preview, hasResources, emptyText, renderBody, ...slots }: MessageCardSlots & MessageCardBody & {
  identity: object
  language?: 'en' | 'zh' | undefined
  collaboration: Extract<AgentSessionHistoryCollaboration, { kind: 'message' }>
  located: boolean
  preview: string
  hasResources: boolean
  emptyText: boolean
}) {
  const [disclosure, setDisclosure] = useState({ identity, open: located, presented: located })
  const current = disclosure.identity === identity ? disclosure : { identity, open: located, presented: located }
  const open = current.open
  const english = language === 'en'
  const sender = collaboration.sender ?? (english ? 'Path not recorded' : '路径未记录')
  const disclosureLabel = english ? (open ? 'Collapse' : 'Expand') : (open ? '收起' : '展开')
  const contentId = useId()
  useEffect(() => { setDisclosure({ identity, open: located, presented: located }) }, [identity])
  useEffect(() => { if (located) setDisclosure({ identity, open: true, presented: true }) }, [located])
  function show(open: boolean) { setDisclosure({ identity, open, presented: true }) }
  return <>
    <div className="log-turn__head log-turn__collaboration-head">
      <button type="button" className="log-turn__collaboration-toggle"
        aria-label={`${disclosureLabel} Subagent ${sender}`}
        aria-expanded={open} aria-controls={contentId} onClick={() => show(!open)}>
        <span className="log-turn__collaboration-node"><SemanticIcon name="navigation.disclosure" className="log-turn__collaboration-chevron" size={12} aria-hidden="true" /></span>
        <span className="log-turn__collaboration-label"><SemanticIcon name="object.subagent" size={12} aria-hidden="true" />Subagent</span>
        {slots.time}
        <code className="log-turn__collaboration-path" title={collaboration.sender}>{sender}</code>
        {!open && (preview || hasResources) ? <span className="log-turn__collaboration-preview">
          {preview || (english ? 'Expand to load content' : '包含按需读取的内容 · 展开查看')}
        </span> : null}
        {slots.badges}
      </button>
      {slots.actions}{slots.details}{slots.feedback}
    </div>
    {slots.metadata}
    <div id={contentId} className="log-turn__collaboration-content" hidden={!open} inert={!open}>
      {current.presented || open ? <>
        <dl className="log-turn__collaboration-participants">
          <div><dt>{english ? 'Sender' : '发送者'}</dt><dd><code>{sender}</code></dd></div>
          {collaboration.recipient ? <div><dt>{english ? 'Recipient' : '接收者'}</dt><dd><code>{collaboration.recipient}</code></dd></div> : null}
        </dl>
        {emptyText ? <p className="log-turn__collaboration-empty">{english ? 'No readable message text. Open message details to view the original record.' : '原生记录未提供可读正文，可在消息详情中查看原始内容。'}</p> : null}
        {renderBody()}
      </> : null}
    </div>
  </>
}
