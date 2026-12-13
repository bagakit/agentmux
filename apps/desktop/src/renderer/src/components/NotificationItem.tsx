import { useMemo, useState, type ReactNode } from 'react'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { useContentCopyAction } from '@agentmux/client-ui/use-content-copy-action'
import { NoticeIcon, NoticeSurface } from '@agentmux/client-ui/components/Notice'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { serviceNoticeAriaLive, serviceNoticeTone, type ServiceNoticeKind } from '../lib/service-window-notice'
import { notificationPreview } from '../lib/notification-preview'
import { notificationLevels, type notificationTimestamp } from '../lib/notification-center'

const CopyIcon = semanticIconComponent('action.copy')
const ReadIcon = semanticIconComponent('status.selected')
const ChevronIcon = semanticIconComponent('navigation.disclosure')

export type NotificationItemProps = {
  title: string
  kind: ServiceNoticeKind
  detail: string
  summary?: string | undefined
  impact?: string | undefined
  children?: ReactNode
  action?: { label: string; run(): void } | undefined
  actions?: ReactNode
  eventId?: string | undefined
  noticeId?: string | undefined
  unread?: boolean | undefined
  onRead?: (() => void) | undefined
  timestamp?: ReturnType<typeof notificationTimestamp>
  occurrences?: number | undefined
  subjectHeading?: ReactNode
}

// Mount only for the open original. A copy receipt cannot follow a changed body or a new reader.
function NotificationCopy({ detail }: { detail: string }) {
  const copy = useContentCopyAction(detail, copyTextToClipboard)
  const busy = copy.state === 'copying'
  return <div className="notification-item__copy">
    <button type="button" className="content-copy" aria-disabled={busy || undefined} aria-busy={busy || undefined}
      onClick={() => void copy.copy(detail)}>
      <CopyIcon size={13} aria-hidden="true" />Copy details
    </button>
    <span role="status">{busy ? 'Copying…' : copy.state === 'copied' ? 'Copied'
      : copy.state === 'failed' ? `Copy failed: ${presentError(copy.error)}. Select Copy details to try again.` : null}</span>
  </div>
}

/** Shared compact presentation. Reading, copying and navigation never settle the original issue. */
export function NotificationItem({ title, kind, detail, summary, impact, children, action, actions, eventId, noticeId, unread, onRead, timestamp, occurrences, subjectHeading }: NotificationItemProps) {
  const [expanded, setExpanded] = useState(false)
  const volume = serviceNoticeAriaLive(kind)
  const heading = useMemo(() => notificationPreview(title, 'title'), [title])
  return <NoticeSurface as="article" appearance="row" className="notification-item" data-kind={kind} data-unread={unread ?? false} data-event-id={eventId} data-notice-id={noticeId}
    role={volume === 'assertive' ? 'alert' : 'status'} aria-live={volume}>
    <div className="notification-item__body">
      {subjectHeading || action || actions ? <div className="notification-item__toolbar">
        {subjectHeading}
        <div className="notification-item__actions">
          {action ? <button type="button" className="notification-item__action" title={`${action.label}: ${heading}`} onClick={action.run}>{action.label}</button> : null}
          {actions}
        </div>
      </div> : null}
      <div className="notification-item__reading">
        <details className="notification-item__details" onToggle={event => {
          if (event.target === event.currentTarget) {
            setExpanded(event.currentTarget.open)
            if (event.currentTarget.open) onRead?.()
          }
        }}>
          <summary className="notification-item__headline" aria-label={`${notificationLevels[kind].label}. Details: ${heading}`} title={heading}>
            <NoticeIcon tone={serviceNoticeTone(kind)} size={14} />
            <span className="notification-item__level">{notificationLevels[kind].label}</span>
            <strong className="notification-item__title">{heading}</strong>
            <ChevronIcon size={12} className="notification-item__disclosure" aria-hidden="true" />
          </summary>
          {expanded ? <div className="notification-item__original" tabIndex={0} aria-label={`Complete details: ${heading}`}>
            <NotificationCopy detail={detail} />
            {title !== heading && title !== summary && !detail.includes(title) ? <p>{title}</p> : null}
            {summary && !detail.includes(summary) ? <p>{summary}</p> : null}
            {impact && !detail.includes(impact) ? <p>{impact}</p> : null}
            {children ?? <p>{detail}</p>}
          </div> : null}
        </details>
        {unread && onRead ? <button type="button" className="notification-item__read" aria-label={`Mark read: ${heading}`} title={`Mark read: ${heading}`} onClick={onRead}><ReadIcon size={14} /></button> : null}
      </div>
      {timestamp || occurrences && occurrences > 1 ? <div className="notification-item__meta">
        {timestamp ? <time dateTime={timestamp.dateTime} title={timestamp.title}>{timestamp.label}</time> : null}
        {occurrences && occurrences > 1 ? <span title="Repeated observations of this original event">{occurrences} observations</span> : null}
      </div> : null}
    </div>
  </NoticeSurface>
}
