import { Button } from '@agentmux/client-ui/components/Button'
import type { SessionSnapshot, TerminalRecoveryNotice as Recovery } from '../../../shared/contracts'
import { ServiceNoticeDisclosure } from './ServiceNoticeDisclosure'
import { ServiceWindowNotice } from './ServiceWindowNotice'

/** The original raw Terminal receipt stays readable without participating in terminal geometry. */
export function TerminalRecoveryNotice({ session, recovery, visible, busy, onRecover }: {
  session: Extract<SessionSnapshot, { kind: 'terminal' }>
  recovery: Recovery
  visible: boolean
  busy: boolean
  onRecover?: ((inspect: boolean) => void) | undefined
}) {
  const pending = recovery.kind === 'pending' ? recovery : null
  const original = recovery.kind === 'replaced' ? recovery.originalRunId : session.control.runId
  const title = recovery.kind === 'replaced'
    ? recovery.interrupted ? 'New shell after interruption' : 'New shell opened'
    : 'Recovery unconfirmed'
  const notice = { kind: 'indeterminate' as const, notice: {
    step: title,
    mode: pending ? 'Checking won’t start a shell.'
      : 'A new shell opened in the original directory. It did not resume the previous command.',
    restore: pending ? 'Continue creation may open a new shell if the first request did not take effect.'
      : 'Check both runs below.'
  } }
  return <ServiceNoticeDisclosure className="terminal-recovery-notice" visible={visible}
    scope={JSON.stringify(['terminal-recovery', session.control.hostId, original])}
    notices={[{ id: session.control.runId, notice, cause: pending?.receipt?.phase ?? title }]}
    title={title} detailsTitle={pending ? 'Terminal recovery' : 'Previous terminal'}
    inlineActions={pending && onRecover ? <Button type="button" disabled={busy} onClick={() => onRecover(true)}>
      {busy ? 'Checking…' : 'Check recovery'}
    </Button> : null}
    actions={pending && onRecover ? <Button type="button" disabled={busy} onClick={() => onRecover(false)}>Continue creation</Button> : null}>
    <ServiceWindowNotice notice={notice} />
    <div className="terminal-storage-details">
      {pending?.error ? <p>{pending.error}</p> : null}
      <dl className="terminal-storage-details__identity">
        <div><dt>Directory</dt><dd>{session.workspacePath}</dd></div>
        <div><dt>Original run</dt><dd>{original}</dd></div>
        {pending ? <div><dt>Operation</dt><dd>{pending.operationId}</dd></div>
          : <div><dt>New run</dt><dd>{session.control.runId}</dd></div>}
        {pending?.receipt ? <div><dt>Last phase</dt><dd>{pending.receipt.phase}</dd></div> : null}
        {pending?.receipt?.replacementRun ? <div><dt>Replacement run</dt><dd>{pending.receipt.replacementRun.runId}</dd></div> : null}
      </dl>
      {pending?.receipt?.message ? <p>{pending.receipt.message}</p> : null}
    </div>
  </ServiceNoticeDisclosure>
}
