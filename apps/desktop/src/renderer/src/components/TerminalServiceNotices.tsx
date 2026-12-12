import { Button } from '@agentmux/client-ui/components/Button'
import type { SessionControl } from '../../../shared/contracts'
import { TerminalStorageDetails } from './TerminalStorageDetails'
import type { ReactNode } from 'react'
import type { RenderableServiceNotice } from '../lib/service-window-notice'
import type { TerminalHistoryRead } from '../lib/terminal-replay'
import type { ServiceNoticeItem } from '../lib/use-service-notices'
import { SessionStatusDisclosure } from './ContinuitySupervisionNotice'
import { ServiceWindowNotice } from './ServiceWindowNotice'
import { AgentLifecycleNoticeActions, useAgentLifecycleNotice, type AgentLifecycleFeedbackProps } from './AgentLifecycleFeedback'

/** Only this Terminal's existing facts. No classifier, subscription, recovery action or error owner. */
export function TerminalServiceNotices({ scope, visible = true, available = true,
  reveal, replayGeometry, viewportSync, continuation,
  attachment, writeObservation, sessionRefresh, sessionObservation, hookIngress, hookDelivery, causes = {}, historyNotice, historyContent, historyRead, onHistoryAction,
  refreshingObservation = false, onRefreshObservation, storageControl, continuationReason, connectionObservations = [], resumeFeedback }: {
  scope: string
  visible?: boolean
  available?: boolean
  reveal: RenderableServiceNotice | null
  replayGeometry: RenderableServiceNotice | null
  viewportSync: RenderableServiceNotice | null
  continuation: RenderableServiceNotice | null
  attachment?: RenderableServiceNotice | null
  writeObservation?: RenderableServiceNotice | null
  sessionRefresh?: RenderableServiceNotice | null
  sessionObservation?: RenderableServiceNotice | null
  hookIngress?: RenderableServiceNotice | null
  hookDelivery?: RenderableServiceNotice | null
  causes?: Partial<Record<'attachment' | 'writeObservation' | 'sessionRefresh' | 'sessionObservation' | 'hookIngress' | 'hookDelivery' | 'reveal' | 'replayGeometry' | 'viewportSync' | 'continuation', string>>
  historyNotice?: ServiceNoticeItem | null
  historyContent?: ReactNode
  historyRead?: TerminalHistoryRead
  onHistoryAction?(action: 'read' | 'close'): void
  refreshingObservation?: boolean
  storageControl?: SessionControl
  continuationReason?: string | undefined
  connectionObservations?: readonly ServiceNoticeItem[]
  resumeFeedback?: AgentLifecycleFeedbackProps
  onRefreshObservation?(): void
}) {
  const storage = storageControl ? <TerminalStorageDetails control={storageControl} scope={scope} visible={visible} continuationReason={continuationReason} /> : null
  const readComplete = historyRead && historyRead.page?.end === historyRead.throughByte
  const resume = useAgentLifecycleNotice(resumeFeedback?.owner)
  const terminal: ServiceNoticeItem[] = (Object.entries({ attachment, writeObservation, sessionRefresh, sessionObservation, hookIngress, hookDelivery, reveal, replayGeometry, viewportSync, continuation }) as
    [keyof typeof causes, RenderableServiceNotice | null | undefined][]).flatMap(([id, notice]) => notice
      ? [{ id, notice, ...(causes[id] ? { cause: causes[id] } : {}) }] : [])
  if (historyNotice) terminal.push(historyNotice)
  terminal.push(...connectionObservations)
  const notices = resume ? [resume, ...terminal] : terminal
  // Keep the public receipt owner mounted even with no current notices: confirmed recovery clears
  // acknowledgements, while an unavailable observation retains them. No empty track is rendered.
  return <SessionStatusDisclosure active={Boolean(resumeFeedback)} scope={scope} visible={visible} available={available} notices={notices}
    compact className="terminal-service-window session-status-float" detailsTitle="Session notices"
    title={notices.length === 1 ? notices[0]!.notice.notice.step : `Session notices (${notices.length})`}
    actions={<>
      {resume && resumeFeedback ? <AgentLifecycleNoticeActions owner={resumeFeedback.owner}
        {...(resumeFeedback.retry ? { retry: resumeFeedback.retry } : {})} busy={resumeFeedback.busy ?? false} /> : null}
      {historyRead && onHistoryAction ? <Button type="button" disabled={historyRead.pending}
        onClick={() => onHistoryAction(readComplete ? 'close' : 'read')}>
        {historyRead.pending ? 'Reading…' : readComplete ? 'Close output' : historyRead.page ? 'Read next part' : 'Retry reading history'}
      </Button> : null}
      {onRefreshObservation && (terminal.length || resume) ? <Button type="button" disabled={refreshingObservation}
        onClick={onRefreshObservation}>{refreshingObservation ? 'Refreshing observation…' : 'Refresh observation'}</Button> : null}
    </>}>
    <ServiceWindowNotice notice={resume?.notice ?? null} />
    <ServiceWindowNotice notice={attachment ?? null} />
    <ServiceWindowNotice notice={writeObservation ?? null} />
    <ServiceWindowNotice notice={sessionRefresh ?? null} />
    <ServiceWindowNotice notice={sessionObservation ?? null} />
    <ServiceWindowNotice notice={hookIngress ?? null} />
    <ServiceWindowNotice notice={hookDelivery ?? null} />
    <ServiceWindowNotice notice={reveal} />
    <ServiceWindowNotice notice={replayGeometry} />
    <ServiceWindowNotice notice={viewportSync} />
    <ServiceWindowNotice notice={continuation} />
    {connectionObservations.map(item => <ServiceWindowNotice key={item.id} notice={item.notice} />)}
    {historyContent}
    {historyRead?.page ? <div className="terminal-history-recovered">
      {historyRead.firstAvailableByte !== undefined ? <p>Earlier bytes are no longer retained.</p> : null}
      <pre tabIndex={0} aria-label="Earlier terminal output">{historyRead.page.text}</pre>
      <small>Output bytes {historyRead.page.start + 1}–{historyRead.page.end}</small>
    </div> : null}
    {historyRead && storage ? <details className="terminal-history-storage">
      <summary>Storage details</summary>
      {storage}
    </details> : storage}
  </SessionStatusDisclosure>
}
