import type { ReactNode } from 'react'

/** Local excerpts only. Opening one keeps the original message's navigation
 * and copy controls independent of the replies shown beneath it. */
export function ConversationThreadPreview({ replies, action, onOpen, label, expanded }: {
  replies: readonly { id: string; avatar?: ReactNode; sender?: string; excerpt: ReactNode }[]
  action: ReactNode
  onOpen(button: HTMLButtonElement, id: string): void
  label: string
  expanded: boolean
}) {
  return <div className="conversation-thread-preview" role="group" aria-label={label}>
    {replies.map(reply => <button type="button" className="conversation-thread-preview__reply"
      key={reply.id} aria-expanded={expanded} onClick={event => onOpen(event.currentTarget, reply.id)}>
      {reply.avatar && <span className="conversation-thread-preview__avatar" aria-hidden="true">{reply.avatar}</span>}
      {reply.sender && <bdi className="conversation-thread-preview__sender">{reply.sender}</bdi>}
      <span className="conversation-thread-preview__excerpt" dir="auto">{reply.excerpt}</span>
    </button>)}
    {action}
  </div>
}
