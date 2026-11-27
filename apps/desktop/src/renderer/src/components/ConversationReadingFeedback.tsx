import { Button } from '@agentmux/client-ui/components/Button'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { ServiceNoticeDisclosure } from './ServiceNoticeDisclosure'
import type { ServiceNoticeItem } from '../lib/use-service-notices'
import { FullPageLoadingSurface } from './FullPageLoadingSurface'
import { ConversationLoadingFlow } from './ConversationLoadingFlow'
import type { ConversationIssueKind } from '../lib/session-conversation-window'

const recovery = {
  read: { title: 'Conversation reading interrupted', action: 'Retry reading', pending: 'Retrying…' },
  source: { title: 'Conversation source changed', action: 'Open current source', pending: 'Opening…' },
  updates: { title: 'Live updates unconfirmed', action: 'Recheck live updates', pending: 'Checking…' },
  disconnected: { title: 'Live updates disconnected', action: 'Reconnect live updates', pending: 'Reconnecting…' },
  'saved-input': { title: 'Saved input updates unconfirmed', action: 'Recheck saved inputs', pending: 'Checking…' }
} satisfies Record<ConversationIssueKind, { title: string; action: string; pending: string }>

/** Each entry belongs to an existing read owner; presentation never combines its outcome. */
export type ConversationReadIssue = {
  id: string
  kind: ConversationIssueKind
  label: string
  reasons: readonly string[]
  loading: boolean
  actionLabel?: string
  openCurrent?(): void
  onAction(): void
}

type ReadingFeedback = { phase: 'opening'; visible: boolean } | {
  phase: 'interrupted'; visible: boolean; scope: string; issues: readonly ConversationReadIssue[]; hasContent: boolean
}

/** The first read and recoverable interruption share one presentation owner. */
export function ConversationReadingFeedback(props: ReadingFeedback) {
  if (props.phase === 'opening') return <FullPageLoadingSurface className="activity-feed__empty-reading" scope="region"
    phase="loading" eyebrow="Conversation reading" title="Reading conversation…" detail="">
    <ConversationLoadingFlow visible={props.visible} />
    <div className="activity-feed__reading-caption"><strong>Reading conversation…</strong></div>
  </FullPageLoadingSurface>

  const { scope, issues, hasContent, visible } = props
  // Switching sources is explicit navigation. A retry for another owner must retain this window.
  const retryable = issues.filter(issue => issue.kind !== 'source')
  const primary = retryable.length ? retryable : issues
  const kind = primary.every(issue => issue.kind === primary[0]!.kind) ? primary[0]!.kind
    : primary.some(issue => issue.kind === 'read') ? 'read' : 'updates'
  const { title, action, pending } = recovery[kind]
  const retrying = primary.every(issue => issue.loading)
  const retry = <button type="button" className="small-button conversation-reading-retry" aria-label={action}
    disabled={retrying || !visible} aria-busy={primary.some(issue => issue.loading) || undefined}
    onMouseDown={event => event.preventDefault()} onClick={() => {
      for (const issue of primary) if (!issue.loading) issue.onAction()
    }}>
    {retrying ? <SemanticIcon name="status.loading" animation="spin" size={12} aria-hidden="true" /> : null}
    {retrying ? pending : action}
  </button>
  const details = <div className="conversation-read-issues">
    {issues.map(issue => <section className="conversation-read-issues__source" key={issue.id}
      aria-label={issue.label} aria-busy={issue.loading || undefined}>
      <strong>{issue.label}</strong>
      {issue.reasons.map((reason, index) => <p key={index}>{reason}</p>)}
      <Button type="button" disabled={issue.loading || !visible}
        aria-label={issue.actionLabel ?? recovery[issue.kind].action} onMouseDown={event => event.preventDefault()} onClick={issue.onAction}>
        {issue.loading ? recovery[issue.kind].pending : issue.actionLabel ?? recovery[issue.kind].action}
      </Button>
      {issue.openCurrent ? <Button type="button" disabled={issue.loading || !visible}
        onMouseDown={event => event.preventDefault()} onClick={issue.openCurrent}>读取当前记录</Button> : null}
    </section>)}
  </div>
  const notices: ServiceNoticeItem[] = issues.map(issue => ({ id: issue.id, cause: issue.id,
    notice: { kind: 'indeterminate', notice: { step: issue.label, mode: issue.reasons.join('\n'), restore: issue.actionLabel ?? recovery[issue.kind].action } } }))
  return <ServiceNoticeDisclosure scope={scope} notices={notices} visible={visible}
    title={title} compact persistentTitle className="activity-feed__reading-service" inlineActions={retry}>
    <p className="conversation-read-issues__kept">{hasContent ? 'Loaded messages, your reading position and draft are kept.' : kind === 'read' ? 'The original records are unavailable right now. Your Session, draft and available controls are kept.' : 'Your Session and draft are kept.'}</p>
    {details}
  </ServiceNoticeDisclosure>
}
