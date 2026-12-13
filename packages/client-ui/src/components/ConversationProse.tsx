import { useState, type ReactNode } from 'react'
import { presentError } from '../lib/error-presentation.js'
import { parseHttpLinkUrl } from '../lib/link-url.js'
import { SemanticIcon } from '../theme/icons.js'

export function conversationLinkTarget(href: string) {
  const url = parseHttpLinkUrl(href)
  if (!url) return null
  const target = new URL(url)
  return target.username || target.password ? null : target
}

/** Preserve the text node boundaries of the originating message. The host
 * supplies prose URL boundaries and navigation. No page or title reads. */
export function ConversationLink({ href, label, children, open }: {
  href: string; label: string; children?: ReactNode; open(url: string): Promise<void>
}) {
  const [error, fail] = useState('')
  const target = conversationLinkTarget(href)
  if (!target) return children ?? label
  const url = target.href
  const destination = label && label !== href && label !== url ? target.host : undefined
  return <>
    <button type="button" className="conversation-inline-link" role="link" title={url}
      data-destination={destination} aria-description={destination} onClick={() => {
        fail('')
        void open(url).catch(cause => fail(presentError(cause) || 'Could not open this link.'))
      }}>
      {children ?? label}{destination && <SemanticIcon name="action.open-external" size={11} aria-hidden="true" />}
    </button>
    {error && <small role="alert">{error}</small>}
  </>
}

/** A reply can identify a parent outside the visible history. Only the
 * caller can determine whether the original message is available. */
export function ConversationQuote({ className, title, selected, onOpen, children }: {
  className?: string; title: string; selected: boolean; onOpen(button: HTMLButtonElement): void; children: ReactNode
}) {
  return <button type="button" className={'conversation-quote ' + (className ?? '')} aria-expanded={selected} title={title}
    onClick={event => onOpen(event.currentTarget)}>
    <SemanticIcon name="action.reply" size={13} aria-hidden="true" />
    <span>{children}</span>
  </button>
}
