import { Button } from '@agentmux/client-ui/components/Button'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { ServiceNoticeDisclosure } from './ServiceNoticeDisclosure'
import type { ServiceNoticeItem } from '../lib/use-service-notices'
import { FullPageLoadingSurface } from './FullPageLoadingSurface'
import { ConversationLoadingFlow } from './ConversationLoadingFlow'

/** Each entry belongs to an existing read owner; presentation never combines its outcome. */
export type ConversationReadIssue = {
  id: string
  label: string
  reasons: readonly string[]
  loading: boolean
  retryLabel: string
  openCurrent?(): void
  retry(): void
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
  const title = 'Conversation reading interrupted'
  const retrying = issues.every(issue => issue.loading)
  const retry = <button type="button" className="small-button conversation-reading-retry" aria-label="Retry reading"
    disabled={retrying || !visible} aria-busy={issues.some(issue => issue.loading) || undefined}
    onMouseDown={event => event.preventDefault()} onClick={() => {
      for (const issue of issues) if (!issue.loading) issue.retry()
    }}>
    {retrying ? <SemanticIcon name="status.loading" animation="spin" size={12} aria-hidden="true" /> : null}
    {retrying ? 'Retrying…' : 'Retry reading'}
  </button>
  const details = <div className="conversation-read-issues">
    {issues.map(issue => <section className="conversation-read-issues__source" key={issue.id}
      aria-label={issue.label} aria-busy={issue.loading || undefined}>
      <strong>{issue.label}</strong>
      {issue.reasons.map((reason, index) => <p key={index}>{reason}</p>)}
      <Button type="button" disabled={issue.loading || !visible}
        aria-label={issue.retryLabel} onMouseDown={event => event.preventDefault()} onClick={issue.retry}>
        {issue.loading ? 'Retrying…' : issue.retryLabel}
      </Button>
      {issue.openCurrent ? <Button type="button" disabled={issue.loading || !visible}
        onMouseDown={event => event.preventDefault()} onClick={issue.openCurrent}>读取当前记录</Button> : null}
    </section>)}
  </div>
  const notices: ServiceNoticeItem[] = issues.map(issue => ({ id: issue.id, cause: issue.id,
    notice: { kind: 'indeterminate', notice: { step: issue.label, mode: issue.reasons.join('\n'), restore: issue.retryLabel } } }))
  return <ServiceNoticeDisclosure scope={scope} notices={notices} visible={visible}
    title={title} compact persistentTitle className="activity-feed__reading-service" inlineActions={retry}>
    <p className="conversation-read-issues__kept">{hasContent ? 'Loaded messages, your reading position and draft are kept.' : 'The original records are unavailable right now. Your Session, draft and available controls are kept.'} This read failure does not confirm the Agent’s availability.</p>
    {details}
  </ServiceNoticeDisclosure>
}
