import { useMemo, useState, type ReactNode } from 'react'
import { SemanticIcon } from '../theme/icons.js'
import { DeliveryLogDetails } from './DeliveryLogDetails.js'
import { messageDeliveryDiagnosticExport, messageDeliveryDiagnosticReport, presentMessageDeliveryFailure, type MessageDeliveryDiagnostic } from '../lib/message-delivery-presentation.js'

export type MessageDeliveryFailureProps = MessageDeliveryDiagnostic & {
  copyText(text: string): Promise<boolean>
  onRetry?: (() => void) | undefined
  onDismiss?: (() => void) | undefined
  /** Host-selected density; facts, eligibility and the complete report are unchanged. */
  compact?: boolean
  /** The original message row provides its own status and disclosure. */
  embedded?: boolean
  originalActions?: ReactNode
  originalRecord?: ReactNode
  /** In a pending card, keep the original between the first actions and technical detail. */
  pendingMessage?: ReactNode
}

function disclosureStatusIcon(kind?: string): 'action.confirm' | 'object.terminal' | 'status.warning' | 'status.info' {
  if (kind === 'native-admitted' || kind === 'admitted') return 'action.confirm'
  if (kind === 'terminal-confirmed' || kind === 'launch-carried') return 'object.terminal'
  if (kind === 'unknown' || kind === 'failed' || kind === 'condition-changed' || kind === 'recovery-required' || kind === 'preparation') return 'status.warning'
  return 'status.info'
}

/** A recorded input owns the short status; the open detail owns its explanation. */
export function MessageDeliveryDisclosure({ summary, children, preserveOnClose = false, kind,
  className = 'message-delivery-disclosure', contentClassName = 'message-delivery-disclosure__body' }: {
  summary: ReactNode
  children: ReactNode
  preserveOnClose?: boolean
  kind?: string | undefined
  className?: string
  contentClassName?: string
}) {
  const [view, setView] = useState<'initial' | 'open' | 'closed'>('initial')
  const open = view === 'open'
  return <details className={className} data-kind={kind} onToggle={event => {
    const expanded = event.currentTarget.open
    setView(previous => expanded ? 'open' : previous === 'initial' ? previous : 'closed')
  }}>
    <summary>{typeof summary === 'string'
      ? <><SemanticIcon name={disclosureStatusIcon(kind)} size={14} className="message-delivery-disclosure__status-icon" aria-hidden="true" /><span className="message-delivery-disclosure__title">{summary}</span><SemanticIcon name="navigation.disclosure" size={12} className="message-delivery-disclosure__chevron" aria-hidden="true" /></>
      : summary}</summary>
    {open || preserveOnClose && view === 'closed'
      ? <div className={contentClassName} hidden={!open}>{children}</div> : null}
  </details>
}

type CopyKind = 'summary' | 'full'
type CopyResult = { source: MessageDeliveryDiagnostic; kind: CopyKind; state: 'copying' | 'copied' | 'failed' }
const idleCopy = { kind: 'summary', state: 'idle' } as const

export function MessageDeliveryFailure({ copyText, onRetry, onDismiss, compact = false, embedded = false, originalActions, originalRecord, pendingMessage,
  error, errorCode, logId, log, preparationReason, inputUnconfirmed, unappliedRecovery, originalDeliveryRunChanged,
  inputReceipt, inputSubmission, nativeAdmitted, inputStopReceipt, originalReadFailure, context
}: MessageDeliveryFailureProps) {
  const failedItem = originalReadFailure?.item
  const retainedItem = originalReadFailure?.retained
  const { diagnostic, readSummary, readFull } = useMemo(() => {
    const diagnostic = { error, errorCode, logId, log, preparationReason, inputUnconfirmed, unappliedRecovery, originalDeliveryRunChanged,
      inputReceipt, inputSubmission, nativeAdmitted, inputStopReceipt, context,
      originalReadFailure: failedItem ? { item: failedItem, retained: retainedItem === true } : undefined }
    let summary: string | undefined, full: string | undefined
    return { diagnostic, readSummary: () => summary ??= messageDeliveryDiagnosticReport(diagnostic),
      readFull: () => full ??= messageDeliveryDiagnosticExport(diagnostic) }
  }, [error, errorCode, logId, log, preparationReason, inputUnconfirmed, unappliedRecovery, originalDeliveryRunChanged,
    inputReceipt, inputSubmission, nativeAdmitted, inputStopReceipt, failedItem, retainedItem, context])
  const summary = presentMessageDeliveryFailure(diagnostic)
  const informational = summary.kind === 'native-admitted' || summary.kind === 'saved-waiting' || summary.kind === 'stopped' || summary.kind === 'admitted' || summary.kind === 'terminal-confirmed' || summary.kind === 'launch-carried'
  const compactCause = 'compactCause' in summary ? summary.compactCause : undefined
  const continueHandoff = diagnostic.inputReceipt?.persistence === 'confirmed' && diagnostic.inputReceipt.continuation === 'continue-handoff'
  const retryLabel = continueHandoff ? '继续原投递' : summary.kind === 'saved-waiting' || summary.kind === 'stopped' ? '继续确认' : compact ? '重试' : '重试此操作'
  const canRetry = onRetry && !['condition-changed', 'recovery-required', 'terminal-confirmed', 'admitted', 'launch-carried', 'not-applied'].includes(summary.kind)
  const [technicalOpen, setTechnicalOpen] = useState(false)
  const [originalOpen, setOriginalOpen] = useState(false)
  const [copyResult, setCopy] = useState<CopyResult | null>(null)
  const copy = copyResult?.source === diagnostic ? copyResult : idleCopy
  const copying = (kind: CopyKind) => copy.kind === kind && copy.state === 'copying'
  async function copyReport(kind: CopyKind) {
    if (copying(kind)) return
    const attempt = { source: diagnostic, kind, state: 'copying' } as const
    setCopy(attempt)
    let copied = false
    try { copied = await copyText(kind === 'summary' ? readSummary() : readFull()) === true } catch { /* Visible failure; no Input replay. */ }
    setCopy(current => current === attempt ? { ...attempt, state: copied ? 'copied' : 'failed' } : current)
  }
  function copyLabel(kind: CopyKind) {
    if (embedded) return kind === 'summary' ? '复制诊断摘要' : '复制完整资料'
    if (copy.kind !== kind || copy.state === 'idle') return kind === 'summary' ? '复制诊断' : '复制完整资料'
    return copy.state === 'copied' ? '已复制' : copy.state === 'failed' ? '复制失败' : '复制中'
  }
  const pending = embedded && pendingMessage != null
  const feedback = copy.state === 'copied' ? `${copy.kind === 'summary' ? '诊断摘要' : '完整资料'}已复制`
    : copy.state === 'failed' ? (pending ? '复制失败，请重试或展开技术资料手动复制。' : '复制失败，请重试或在详情中选取原文。') : copy.state === 'copying' ? '正在复制…' : ''
  const primaryCopy = !embedded || pending
  const copyFeedback = <span role="status" aria-live="polite" data-copy-state={copy.state} data-copy-kind={copy.kind}>{feedback}</span>
  const copySummary = <button type="button" className="message-delivery-failure__copy" onClick={() => void copyReport('summary')}
    disabled={!embedded && copying('summary')} aria-disabled={embedded && copying('summary') || undefined} aria-label="复制诊断摘要">
    <SemanticIcon name={copy.kind === 'summary' && copy.state === 'copied' ? 'action.confirm' : 'action.copy'} size={13} aria-hidden="true" />{copyLabel('summary')}
  </button>
  const copyFullReport = <>
    <button type="button" onClick={() => void copyReport('full')}
      disabled={!embedded && copying('full')} aria-disabled={embedded && copying('full') || undefined} aria-label="复制完整资料">
      <SemanticIcon name="action.copy" size={13} aria-hidden="true" />{copyLabel('full')}
    </button>
    {!embedded ? <span role="status" aria-live="polite" data-full-copy-state={copy.kind === 'full' ? copy.state : 'idle'}>{copy.kind === 'full' ? feedback : ''}</span> : null}
  </>
  return <section className="message-delivery-failure" data-compact={compact && !embedded || undefined} data-embedded={embedded || undefined} data-pending={pending || undefined} data-kind={summary.kind} aria-label="Message Tool 操作说明">
    {!embedded ? <div className="message-delivery-failure__heading" role={compact ? informational ? 'status' : 'alert' : undefined} title={compact ? summary.state : undefined}><SemanticIcon name={informational ? 'status.info' : 'status.warning'} size={15} aria-hidden="true" />
      <strong>{summary.title}{compact && compactCause ? ` · ${compactCause}` : ''}</strong>
    </div> : null}
    {!compact || embedded ? <><div className="message-delivery-failure__state" role={embedded ? undefined : informational ? 'status' : 'alert'}>{summary.state}</div>
      <p className="message-delivery-failure__next">{summary.action}</p></> : null}
    {primaryCopy || canRetry || originalActions ? <div className="message-delivery-failure__actions">
      {canRetry ? <button type="button" onClick={onRetry}>{retryLabel}</button> : null}
      {originalActions}
      {primaryCopy ? copySummary : null}
      {onDismiss && !embedded ? <button type="button" className="message-delivery-failure__dismiss" onClick={onDismiss} aria-label="关闭操作说明" title="关闭操作说明"><SemanticIcon name="action.close" size={14} /></button> : null}
      {!embedded || pending && copy.kind === 'summary' ? copyFeedback : null}
    </div> : null}
    {pendingMessage}
    <details className="message-delivery-failure__details" onToggle={event => {
      const open = event.currentTarget.open
      setTechnicalOpen(open)
      if (embedded && !open) setCopy(current => pending && current?.kind === 'summary' ? current : null)
    }}>
      <summary><span>{embedded ? '原回执与技术资料' : compact ? '详情' : '技术详情'}</span><SemanticIcon name="navigation.disclosure" size={12} className="message-delivery-failure__chevron" aria-hidden="true" /></summary>
      {compact && !embedded ? <><p className="message-delivery-failure__state">{summary.state}</p><p className="message-delivery-failure__next">{summary.action}</p></> : null}
      {!embedded || technicalOpen ? originalRecord : null}
      {embedded ? <div className="message-delivery-failure__actions">
        {!pending ? copySummary : null}
        {copyFullReport}
        {!pending || copy.kind === 'full' ? copyFeedback : null}
      </div> : null}
      {diagnostic.logId ? <DeliveryLogDetails logId={diagnostic.logId} log={diagnostic.log} copyText={copyText} /> : null}
      <pre tabIndex={0} aria-label="诊断摘要">{technicalOpen ? readSummary() : ''}</pre>
      <details className="message-delivery-failure__original" onToggle={event => setOriginalOpen(event.currentTarget.open)}>
        <summary><span>{embedded ? '查看完整诊断原文' : '完整技术资料'}</span><SemanticIcon name="navigation.disclosure" size={12} className="message-delivery-failure__chevron" aria-hidden="true" /></summary>
        {embedded ? null : copyFullReport}
        <pre tabIndex={0} aria-label="完整诊断原文">{technicalOpen && originalOpen ? readFull() : ''}</pre>
      </details>
    </details>
  </section>
}
