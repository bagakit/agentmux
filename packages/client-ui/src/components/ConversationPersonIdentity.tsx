import { useId, useState, type ReactNode } from 'react'
import { useContentCopyAction } from '../lib/use-content-copy-action.js'
import { useMarkdownCopyText } from '../platform.js'
import { SemanticIcon } from '../theme/icons.js'
import { ConversationDetailPopover } from './ConversationDetailPopover.js'

function PersonProfile({ avatar, name, sessionId }: { avatar: ReactNode; name: string; sessionId?: string | undefined }) {
  return <div className="conversation-person-profile">
    <div className="conversation-person-profile__name"><span aria-hidden="true">{avatar}</span><strong>{name}</strong></div>
    {sessionId ? <code className="conversation-person-profile__address">{sessionId}</code> : null}
    <ProfileCopy value={name} label="姓名" />
    {sessionId ? <ProfileCopy value={sessionId} label="会话 ID" /> : null}
  </div>
}

function ProfileCopy({ value, label }: { value: string; label: string }) {
  const writer = useMarkdownCopyText()
  const copy = useContentCopyAction(value, writer)
  return writer ? <button type="button" onClick={() => void copy.copy(value)}>
    <SemanticIcon name={copy.state === 'copied' ? 'action.confirm' : 'action.copy'} size={14} aria-hidden="true" />
    <span aria-live="polite">{copy.state === 'copied' ? `已复制${label}` : copy.state === 'failed' ? `复制${label}失败，重试` : `复制${label}`}</span>
  </button> : null
}

/** Speaker details share the same keyboard, dismissal and positioning behavior.
 * The host supplies presentation only, including the scope of the identity. */
export function ConversationProfileTrigger({ className, label, title, children, profile }: {
  className: string; label: string; title: string; children: ReactNode; profile: ReactNode | ((close: () => void) => ReactNode)
}) {
  const id = useId()
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null)
  return <>
    <button type="button" className={className} title={label} aria-label={label}
      aria-haspopup="dialog" aria-expanded={Boolean(anchor)} aria-controls={anchor ? id : undefined}
      onClick={event => setAnchor(anchor ? null : event.currentTarget)}>{children}</button>
    {anchor ? <ConversationDetailPopover anchor={anchor} id={id} title={title} onClose={() => setAnchor(null)}>
      {typeof profile === 'function' ? profile(() => setAnchor(null)) : profile}
    </ConversationDetailPopover> : null}
  </>
}

/** An unattributed input can share the reading layout without acquiring a person's profile. */
export function ConversationPersonIdentity({ avatar, name, identified, sessionId }: { avatar: ReactNode; name: string; identified: boolean; sessionId?: string | undefined }) {
  const identity = <><span className="conversation-person__face" aria-hidden="true">{avatar}</span><span className="log-turn__who">{name}</span></>
  if (!identified) return <span className="conversation-person">{identity}</span>
  return <ConversationProfileTrigger className="conversation-person" label={`查看${name}的资料`} title="发言人"
    profile={<PersonProfile avatar={avatar} name={name} sessionId={sessionId} />}>
    {identity}
  </ConversationProfileTrigger>
}
