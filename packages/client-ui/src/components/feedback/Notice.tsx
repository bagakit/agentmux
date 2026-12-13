import type { HTMLAttributes, ReactNode } from 'react'
import { ContentCopyButton } from '../ContentCopyButton.js'
import { SemanticIcon } from '../../theme/semantic-icon.js'

const statusIcons = {
  info: 'status.info',
  success: 'status.completed',
  warning: 'status.warning',
  error: 'status.failed',
  unknown: 'status.unknown'
} as const

export type NoticeTone = keyof typeof statusIcons

type NoticeSurfaceProps = HTMLAttributes<HTMLElement> & {
  as?: 'div' | 'section' | 'aside' | 'article'
  density?: 'regular' | 'compact'
  appearance?: 'framed' | 'row'
}

/** Framing only. The caller owns the label, announcement, actions and lifetime. */
export function NoticeSurface({ as: Tag = 'div', density = 'regular', appearance = 'framed', className, ...attributes }: NoticeSurfaceProps) {
  return <Tag {...attributes} className={className ? `ui-notice ${className}` : 'ui-notice'}
    data-notice-density={density} data-notice-appearance={appearance} />
}

export function NoticeIcon({ tone, size = 16 }: { tone: NoticeTone; size?: number }) {
  return <span className="ui-notice__icon" data-notice-tone={tone} aria-hidden="true">
    <SemanticIcon name={statusIcons[tone]} size={size} />
  </span>
}

/** Read an original explanation in place. The browser owns disclosure and keyboard activation. */
export function NoticeDetails({ summary, children, className, scrollOnOpen = true }: {
  summary: ReactNode
  children: ReactNode
  className?: string
  scrollOnOpen?: boolean
}) {
  return <details className={className ? `ui-notice-details ${className}` : 'ui-notice-details'} onToggle={scrollOnOpen ? event => {
    if (event.currentTarget.open) event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  } : undefined}>
    <summary>
      <span className="ui-notice-details__label">{summary}</span>
      <SemanticIcon className="ui-notice-details__chevron" name="navigation.disclosure" size={14} aria-hidden="true" />
    </summary>
    <div className="ui-notice-details__body">{children}</div>
  </details>
}

/** An inline notice with an optional heading and the original caller-owned actions. */
export function Notice({ tone = 'info', heading, actions, children, messageRole, ...attributes }: NoticeSurfaceProps & {
  tone?: NoticeTone
  heading?: ReactNode
  actions?: ReactNode
  messageRole?: 'status' | 'alert'
}) {
  return <NoticeSurface {...attributes}>
    <div className="ui-notice__layout">
      <div className="ui-notice__message">
        <NoticeIcon tone={tone} />
        <div className="ui-notice__copy" role={messageRole}>
          {heading ? <strong className="ui-notice__heading">{heading}</strong> : null}
          {children}
        </div>
      </div>
      {actions ? <div className="ui-notice__actions">{actions}</div> : null}
    </div>
  </NoticeSurface>
}

/** Only the original, already displayable cause. Copying never runs the recovery action. */
export function NoticeDiagnostics({ text, identity, summary = '诊断详情', actionLabel = '复制诊断', copyLabel = actionLabel, scrollOnOpen = true, className }: {
  text: string
  identity?: string | undefined
  summary?: string
  copyLabel?: string
  actionLabel?: string
  scrollOnOpen?: boolean
  className?: string
}) {
  if (!text) return null
  return <div className={className ? `ui-notice-diagnostics ${className}` : 'ui-notice-diagnostics'}>
    <ContentCopyButton identity={identity} text={text} label={copyLabel} actionLabel={actionLabel} />
    <NoticeDetails key={identity} summary={summary} scrollOnOpen={scrollOnOpen}>
      <p>{text}</p>
    </NoticeDetails>
  </div>
}
